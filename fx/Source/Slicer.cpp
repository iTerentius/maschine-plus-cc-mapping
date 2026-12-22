// Slicer: a sample-folder slicer instrument, ported from the Zynthian SC patch
// (~/Music/supercollider/0_startup/_includes/_zyn-patches/slicer-patch.scd).
//
// It plays from the Maschine+ sample library, "Native Instruments/User Content" on the SD card
// (MPLUS_SLICER_ROOT overrides). Pack picks a top-level folder there (808s_by_SHD, AKWF, ...), Folder
// one of the folders inside it that hold samples, shown by its path in the pack. Each note plays one
// file of that folder: the next one (Seq) or a random one, never the same twice in a row (Rand). The file is cut
// into Slices equal parts and the note picks the part: (note - 60) mod Slices, so C3 plays the
// first. Play: One-shot (as in the SC patch: the whole slice, note-offs ignored), Gate (stops at
// note-off or the slice end) or Loop (repeats the slice while the note is held, crossfading 5 ms at
// the loop point). Envelope: 1 ms attack, 50 ms release. Spread pans alternate slices left and right
// of Pan. Rate, Reverse, Amp, Pan and Spread also act on notes already sounding. Two LFO pages
// (Source/Lfo.h) can modulate Mode, Play, Slices, Rate, Reverse, Amp, Pan and Spread.
//
// Loading happens on a background thread; the audio thread only ever swaps a pointer. Files the
// folder can't hold (over 256 MB of audio in total) are skipped and listed in
// "Native Instruments/CC Bridge/slicer.log".
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <dlfcn.h>
#include <atomic>
#include <map>
#include <memory>
#include <vector>
#include "Lfo.h"

namespace
{
constexpr int maxPacks = 128;
constexpr int maxFolders = 256;
constexpr int maxVoices = 32;
constexpr size_t maxBankBytes = 256u * 1024u * 1024u;

// "Native Instruments" on the SD card: this library is <NI>/VST/Slicer.vst3/Contents/x86_64-linux/Slicer.so
juce::File niDir()
{
    Dl_info info {};
    if (dladdr (reinterpret_cast<void*> (&niDir), &info) != 0 && info.dli_fname != nullptr)
    {
        auto dir = juce::File (juce::String (info.dli_fname)).getParentDirectory();
        for (int i = 0; i < 4; ++i)
            dir = dir.getParentDirectory();
        return dir;
    }
    return {};
}

juce::File libraryRoot()
{
    if (auto* env = std::getenv ("MPLUS_SLICER_ROOT"))
        return juce::File (juce::String (env));
    return niDir().getChildFile ("User Content");
}

void log (const juce::String& line)
{
    auto dir = std::getenv ("MPLUS_SLICER_ROOT") ? libraryRoot() : niDir().getChildFile ("CC Bridge");
    if (! dir.isDirectory())
        return;
    auto f = dir.getChildFile ("slicer.log");
    if (f.getSize() > 100000)
        f.deleteFile();
    f.appendText (juce::Time::getCurrentTime().toString (true, true) + "  " + line + "\n");
}

bool isAudioFile (const juce::File& f)
{
    return ! f.getFileName().startsWithChar ('.')   // also macOS ._ files
        && f.hasFileExtension ("wav;aif;aiff;flac;ogg");
}

struct Sample
{
    juce::AudioBuffer<float> data;
    double rate = 44100.0;
};

struct Bank
{
    juce::String folder;
    std::vector<std::unique_ptr<Sample>> samples;
};

using mplus::SteppedParameter;
} // namespace

class SlicerProcessor : public juce::AudioProcessor, private juce::Thread
{
public:
    SlicerProcessor()
        : AudioProcessor (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
          juce::Thread ("Slicer loader")
    {
        formats.registerBasicFormats();

        addParameter (pack = new SteppedParameter ({ "pack", 1 }, "Pack", 0, maxPacks - 1, 0,
                                                   juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                       [this] (int v, int) { return packName (v); })));
        addParameter (folder = new SteppedParameter ({ "folder", 1 }, "Folder", 0, maxFolders - 1, 0,
                                                     juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                         [this] (int v, int) { return folderName (pack->get(), v); })));
        addParameter (mode = new SteppedParameter ({ "mode", 1 }, "Mode", 0, 1, 0,
                                                   juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                       [] (int v, int) { return juce::String (v == 0 ? "Seq" : "Rand"); })));
        addParameter (play = new SteppedParameter ({ "play", 1 }, "Play", 0, 2, 0,
                                                   juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                       [] (int v, int) { return juce::String (v == 0 ? "One-shot" : v == 1 ? "Gate" : "Loop"); })));
        addParameter (slices = new SteppedParameter ({ "slices", 1 }, "Slices", 1, 32, 8));
        juce::NormalisableRange<float> rateRange (0.25f, 4.0f);
        rateRange.setSkewForCentre (1.0f);
        addParameter (rate = new juce::AudioParameterFloat ({ "rate", 1 }, "Rate", rateRange, 1.0f,
                                                            juce::AudioParameterFloatAttributes().withStringFromValueFunction (
                                                                [] (float v, int) { return juce::String (v, 2) + "x"; })));
        addParameter (reverse = new SteppedParameter ({ "reverse", 1 }, "Reverse", 0, 1, 0,
                                                      juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                          [] (int v, int) { return juce::String (v ? "On" : "Off"); })));
        addParameter (amp = new juce::AudioParameterFloat ({ "amp", 1 }, "Amp", 0.0f, 1.0f, 0.5f));
        addParameter (pan = new juce::AudioParameterFloat ({ "pan", 1 }, "Pan", -1.0f, 1.0f, 0.0f));
        addParameter (spread = new juce::AudioParameterFloat ({ "spread", 1 }, "Spread", 0.0f, 1.0f, 0.0f));
        // LFO targets: everything but Pack and Folder (those load files). Order = the t* enum.
        lfos.create (*this, { mode, play, slices, rate, reverse, amp, pan, spread });

        startThread();
    }

    ~SlicerProcessor() override
    {
        stopThread (4000);
        published.store (nullptr);
    }

    // ---------------------------------------------------------------- audio
    void prepareToPlay (double sampleRate, int) override
    {
        hostRate = sampleRate;
        transport.rate = sampleRate;
        lfos.prepare (sampleRate);
        for (auto& v : voices)
            v.active = false;
        running.store (true);
    }

    void releaseResources() override { running.store (false); }

    bool isBusesLayoutSupported (const BusesLayout& l) const override
    {
        return l.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
    }

    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override
    {
        juce::ScopedNoDenormals noDenormals;
        buffer.clear();
        if (buffer.getNumChannels() < 2)
            return;

        // Take up a newly loaded folder: drop voices still reading the old one, then tell the loader
        // it may free it.
        if (auto* b = published.load (std::memory_order_acquire); b != live)
        {
            live = b;
            for (auto& v : voices)
                v.active = false;
            acked.store (b, std::memory_order_release);
        }

        // In chunks of 32 samples so LFO modulation moves within a block; MIDI at its sample.
        transport.beginBlock (getPlayHead());
        const int n = buffer.getNumSamples();
        auto it = midi.cbegin();
        for (int off = 0; off < n; off += chunk)
        {
            const int end = juce::jmin (off + chunk, n);
            lfos.update (transport, end - off);
            int pos = off;
            for (; it != midi.cend() && (*it).samplePosition < end; ++it)
            {
                const auto meta = *it;
                const int at = juce::jlimit (off, end, meta.samplePosition);
                render (buffer, pos, at);
                pos = at;
                const auto msg = meta.getMessage();
                if (msg.isNoteOn())
                    noteOn (msg.getNoteNumber(), msg.getFloatVelocity());
                else if (msg.isNoteOff())
                    noteOff (msg.getNoteNumber());
                else if (msg.isAllNotesOff() || msg.isAllSoundOff())
                    allOff();
            }
            render (buffer, pos, end);
            transport.advance (end - off);
        }
    }
    using juce::AudioProcessor::processBlock;

    // ---------------------------------------------------------------- plumbing
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 0.1; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    // State: parameter values, plus the pack's name and the folder's path so a project finds its
    // samples again when folders are added around them.
    void getStateInformation (juce::MemoryBlock& dest) override
    {
        juce::XmlElement xml ("Slicer");
        for (auto* p : getParameters())
            if (auto* r = dynamic_cast<juce::RangedAudioParameter*> (p))
                xml.setAttribute (r->paramID, (double) r->convertFrom0to1 (r->getValue()));
        // Names only once they're real: a project restored a moment ago may still be waiting for
        // the loader to find its pack, and a pack may still be scanning.
        juce::String pn, fp;
        {
            const juce::ScopedLock sl (foldersLock);
            pn = pendingPack;
            fp = pendingFolder;
        }
        const bool known = [this] { const juce::ScopedLock sl (foldersLock); return pack->get() < (int) packs.size(); }();
        if (pn.isEmpty() && known)
        {
            pn = packName (pack->get());
            fp = folderName (pack->get(), folder->get());
            if (fp.startsWithChar ('(') && fp != "(top)")
                fp = {};   // (scanning), (no samples)
        }
        if (pn.isNotEmpty())
        {
            xml.setAttribute ("packName", pn);
            xml.setAttribute ("folderPath", fp);
        }
        copyXmlToBinary (xml, dest);
    }

    void setStateInformation (const void* data, int size) override
    {
        auto xml = getXmlFromBinary (data, size);
        if (xml == nullptr)
            return;
        for (auto* p : getParameters())
            if (auto* r = dynamic_cast<juce::RangedAudioParameter*> (p))
                if (xml->hasAttribute (r->paramID))
                    r->setValueNotifyingHost (r->convertTo0to1 ((float) xml->getDoubleAttribute (r->paramID)));
        // Pack and folder are found again by name on the loader thread: scanning a pack can take a
        // moment, too long for the thread restoring the project.
        const juce::ScopedLock sl (foldersLock);
        pendingPack = xml->getStringAttribute ("packName");
        pendingFolder = xml->getStringAttribute ("folderPath");
        pendingKnobs = pack->get() * maxFolders + folder->get();   // dropped if the knobs move first
    }

private:
    struct Voice
    {
        bool active = false, held = false, releasing = false;
        const Sample* sample = nullptr;
        int note = 0, slice = 0, play = 0;
        float velocity = 1.0f;
        double pos = 0, sliceA = 0, sliceB = 0;   // slice bounds in file frames
        int t = 0, releaseT = 0;
        float releaseFrom = 1.0f;
        uint32_t age = 0;
    };

    enum Play { oneShot = 0, gate = 1, loop = 2 };
    enum Target { tMode, tPlay, tSlices, tRate, tReverse, tAmp, tPan, tSpread };
    float eff (Target t) const { return lfos.value ((size_t) t); }   // knob + LFOs

    // ---------------------------------------------------------------- voices
    void noteOn (int note, float velocity)
    {
        if (live == nullptr || live->samples.empty())
            return;
        const int count = (int) live->samples.size();
        int idx;
        if ((int) eff (tMode) == 0)
            idx = seqIndex++ % count;
        else
        {
            idx = random.nextInt (count);
            if (count > 1)
                while (idx == lastRandom)
                    idx = random.nextInt (count);
            lastRandom = idx;
        }
        const Sample* s = live->samples[(size_t) idx].get();

        const int n = juce::jmax (1, (int) eff (tSlices));
        const int slice = ((note - 60) % n + n) % n;
        const double sliceFrames = (double) s->data.getNumSamples() / n;

        // a free voice, else the oldest
        Voice* v = &voices[0];
        for (auto& c : voices)
        {
            if (! c.active) { v = &c; break; }
            if (c.age < v->age) v = &c;
        }
        *v = Voice {};
        v->active = v->held = true;
        v->sample = s;
        v->note = note;
        v->slice = slice;
        v->play = (int) eff (tPlay);
        v->velocity = velocity;
        v->age = ++ageCounter;
        v->sliceA = slice * sliceFrames;
        v->sliceB = (slice + 1) * sliceFrames;
        v->pos = eff (tReverse) > 0.5f ? v->sliceB - 1.0 : v->sliceA;
    }

    void noteOff (int note)
    {
        for (auto& v : voices)
            if (v.active && v.held && v.note == note)
            {
                v.held = false;
                if (v.play != oneShot)
                    startRelease (v);
            }
    }

    void allOff()
    {
        for (auto& v : voices)
            if (v.active)
            {
                v.held = false;
                startRelease (v);
            }
    }

    void startRelease (Voice& v)
    {
        if (v.releasing)
            return;
        v.releasing = true;
        v.releaseFrom = envelope (v);
        v.releaseT = 0;
    }

    float envelope (const Voice& v) const
    {
        const int attack = juce::jmax (1, (int) (0.001 * hostRate));
        if (v.releasing)
            return v.releaseFrom * (1.0f - (float) v.releaseT / (float) juce::jmax (1, (int) (0.05 * hostRate)));
        return v.t < attack ? (float) v.t / (float) attack : 1.0f;
    }

    static void read (const Sample& s, double pos, float& a, float& b)
    {
        const auto& d = s.data;
        const int i0 = (int) std::floor (pos);
        if (i0 < 0 || i0 + 1 >= d.getNumSamples())
        {
            a = b = 0.0f;   // silence outside the file, like PlayBuf without loop
            return;
        }
        const float f = (float) (pos - i0);
        const float* c0 = d.getReadPointer (0);
        const float* c1 = d.getReadPointer (juce::jmin (1, d.getNumChannels() - 1));
        a = c0[i0] + (c0[i0 + 1] - c0[i0]) * f;
        b = c1[i0] + (c1[i0 + 1] - c1[i0]) * f;
    }

    // Rate, Reverse, Amp, Pan and Spread are read every call, so they act on sounding notes too.
    void render (juce::AudioBuffer<float>& out, int from, int to)
    {
        if (to <= from)
            return;
        auto* L = out.getWritePointer (0);
        auto* R = out.getWritePointer (1);
        const double r = std::abs ((double) eff (tRate));
        const bool rev = eff (tReverse) > 0.5f;
        const float level = eff (tAmp);
        const int releaseLen = juce::jmax (1, (int) (0.05 * hostRate));
        for (auto& v : voices)
        {
            if (! v.active)
                continue;
            const Sample& s = *v.sample;
            const double inc = r * s.rate / hostRate * (rev ? -1.0 : 1.0);
            const double len = v.sliceB - v.sliceA;
            const double xf = juce::jmin (0.005 * s.rate, len * 0.25);   // loop crossfade, 5 ms
            const bool stereo = s.data.getNumChannels() > 1;
            // SC: Select(sliceIndex % 2, [-1, 1]) -> even slices go left of Pan, odd ones right
            const float p = juce::jlimit (-1.0f, 1.0f, eff (tPan) + eff (tSpread) * (v.slice % 2 == 0 ? -1.0f : 1.0f));
            const float angle = (p + 1.0f) * juce::MathConstants<float>::pi * 0.25f;   // equal power, like Pan2
            const float gL = std::cos (angle) * level * v.velocity, gR = std::sin (angle) * level * v.velocity;

            for (int i = from; i < to; ++i)
            {
                // the slice ends when playback leaves it in the direction it is going
                const bool pastEnd = inc >= 0 ? v.pos >= v.sliceB : v.pos < v.sliceA;
                if (v.play == loop && pastEnd)
                    v.pos += inc >= 0 ? -len : len;
                else if (pastEnd && ! v.releasing)
                    startRelease (v);   // One-shot and Gate stop at the slice end

                if (v.releasing && v.releaseT >= releaseLen)
                {
                    v.active = false;
                    break;
                }
                const float env = envelope (v);
                ++v.t;
                if (v.releasing)
                    ++v.releaseT;

                float a, b;
                read (s, v.pos, a, b);
                if (v.play == loop)
                {
                    // crossfade into the other end of the slice just before the loop point
                    float w = 0.0f, a2 = 0.0f, b2 = 0.0f;
                    if (inc >= 0 && v.pos >= v.sliceB - xf)
                    {
                        w = (float) ((v.pos - (v.sliceB - xf)) / xf);
                        read (s, v.pos - len, a2, b2);
                    }
                    else if (inc < 0 && v.pos < v.sliceA + xf)
                    {
                        w = (float) (((v.sliceA + xf) - v.pos) / xf);
                        read (s, v.pos + len, a2, b2);
                    }
                    if (w > 0.0f)
                    {
                        a = a * (1.0f - w) + a2 * w;
                        b = b * (1.0f - w) + b2 * w;
                    }
                }
                v.pos += inc;
                L[i] += a * gL * env;   // stereo files: Balance2-style, -3 dB at the centre
                R[i] += (stereo ? b : a) * gR * env;
            }
        }
    }

    // ---------------------------------------------------------------- folders
    // Packs: the top-level folders of the library. Folders: the folders inside a pack (the pack
    // itself included) that hold audio files directly, scanned on first use and cached.
    void scanPacks()
    {
        auto found = libraryRoot().findChildFiles (juce::File::findDirectories, false);
        found.removeIf ([] (const juce::File& f) { return f.getFileName().startsWithChar ('.'); });
        std::sort (found.begin(), found.end(), [] (const juce::File& a, const juce::File& b) {
            return a.getFileName().compareNatural (b.getFileName()) < 0;
        });
        const juce::ScopedLock sl (foldersLock);
        if (found.size() != (int) packs.size() || ! std::equal (packs.begin(), packs.end(), found.begin()))
        {
            packs.assign (found.begin(), found.end());
            folderCache.clear();
        }
    }

    std::vector<juce::File> foldersOf (int packIndex)
    {
        juce::File dir;
        {
            const juce::ScopedLock sl (foldersLock);
            if (auto it = folderCache.find (packIndex); it != folderCache.end())
                return it->second;
            if (packIndex < 0 || packIndex >= (int) packs.size())
                return {};
            dir = packs[(size_t) packIndex];
        }
        std::vector<juce::File> list;
        auto consider = [&list] (const juce::File& d) {
            for (const auto& e : juce::RangedDirectoryIterator (d, false, "*", juce::File::findFiles))
                if (isAudioFile (e.getFile()))
                {
                    list.push_back (d);
                    return;
                }
        };
        consider (dir);
        for (const auto& e : juce::RangedDirectoryIterator (dir, true, "*", juce::File::findDirectories))
            if (! e.getFile().getFileName().startsWithChar ('.'))
                consider (e.getFile());
        std::sort (list.begin(), list.end(), [&dir] (const juce::File& a, const juce::File& b) {
            return a.getRelativePathFrom (dir).compareNatural (b.getRelativePathFrom (dir)) < 0;
        });
        const juce::ScopedLock sl (foldersLock);
        folderCache[packIndex] = list;
        return list;
    }

    juce::String packName (int i)
    {
        const juce::ScopedLock sl (foldersLock);
        if (packs.empty())
            return "(scanning)";
        return i < (int) packs.size() ? packs[(size_t) i].getFileName() : juce::String ("-");
    }

    juce::String relativeName (int packIndex, const juce::File& dir)
    {
        const juce::ScopedLock sl (foldersLock);
        if (packIndex < 0 || packIndex >= (int) packs.size())
            return {};
        const auto& top = packs[(size_t) packIndex];
        return dir == top ? juce::String ("(top)") : dir.getRelativePathFrom (top);
    }

    // The folder knob wraps around a pack's folders, so every position plays something.
    juce::String folderName (int packIndex, int i)
    {
        std::vector<juce::File> list;
        {
            const juce::ScopedLock sl (foldersLock);
            if (packIndex >= (int) packs.size())
                return "-";
            auto it = folderCache.find (packIndex);
            if (it == folderCache.end())
                return "(scanning)";
            list = it->second;
        }
        if (list.empty())
            return "(no samples)";
        return relativeName (packIndex, list[(size_t) (i % (int) list.size())]);
    }

    // Point Pack and Folder at the names a restored project asked for.
    void resolvePending()
    {
        juce::String wantPack, wantFolder;
        {
            const juce::ScopedLock sl (foldersLock);
            wantPack.swapWith (pendingPack);
            wantFolder.swapWith (pendingFolder);
            if (pendingKnobs != pack->get() * maxFolders + folder->get())
                return;   // someone turned Pack or Folder since the restore: theirs wins
        }
        if (wantPack.isEmpty() || wantPack.startsWithChar ('(') || wantPack == "-")
            return;
        int pi = -1;
        {
            const juce::ScopedLock sl (foldersLock);
            for (int i = 0; i < (int) packs.size(); ++i)
                if (packs[(size_t) i].getFileName() == wantPack)
                    pi = i;
        }
        if (pi < 0 || pi >= maxPacks)
        {
            log ("project's pack not found: " + wantPack);
            return;
        }
        pack->setValueNotifyingHost (pack->convertTo0to1 ((float) pi));
        const auto list = foldersOf (pi);
        for (int i = 0; i < (int) list.size() && i < maxFolders; ++i)
            if (relativeName (pi, list[(size_t) i]) == wantFolder)
            {
                folder->setValueNotifyingHost (folder->convertTo0to1 ((float) i));
                return;
            }
        log ("project's folder not found: " + wantPack + "/" + wantFolder);
    }

    void run() override
    {
        scanPacks();
        int loaded = -1;
        while (! threadShouldExit())
        {
            resolvePending();
            const int want = pack->get() * maxFolders + folder->get();
            // Nothing loads until the host prepares for playback: Maschine's plug-in scan creates
            // every plug-in briefly, and a pack can hold hundreds of MB.
            if (want != loaded && running.load())
            {
                load (want);
                loaded = want;
            }
            wait (50);
        }
    }

    void load (int code)
    {
        const int packIndex = code / maxFolders;
        const auto list = foldersOf (packIndex);
        juce::File dir;
        if (! list.empty())
            dir = list[(size_t) ((code % maxFolders) % (int) list.size())];

        auto bank = std::make_unique<Bank>();
        bank->folder = dir.getFileName();
        if (dir.isDirectory())
        {
            auto files = dir.findChildFiles (juce::File::findFiles, false);
            files.removeIf ([] (const juce::File& f) { return ! isAudioFile (f); });
            std::sort (files.begin(), files.end(), [] (const juce::File& a, const juce::File& b) {
                return a.getFileName().compareNatural (b.getFileName()) < 0;
            });
            size_t bytes = 0;
            juce::StringArray skipped;
            for (auto& f : files)
            {
                if (threadShouldExit())
                    return;
                std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (f));
                if (reader == nullptr || reader->lengthInSamples <= 1)
                {
                    skipped.add (f.getFileName() + " (unreadable)");
                    continue;
                }
                const int ch = juce::jmin (2, (int) reader->numChannels);
                const size_t need = (size_t) reader->lengthInSamples * (size_t) ch * sizeof (float);
                if (bytes + need > maxBankBytes)
                {
                    skipped.add (f.getFileName() + " (over 256 MB in total)");
                    continue;
                }
                auto s = std::make_unique<Sample>();
                s->rate = reader->sampleRate;
                s->data.setSize (ch, (int) reader->lengthInSamples);
                reader->read (&s->data, 0, (int) reader->lengthInSamples, 0, true, ch > 1);
                bytes += need;
                bank->samples.push_back (std::move (s));
            }
            log ("loaded " + packName (packIndex) + "/" + relativeName (packIndex, dir) + ": " + juce::String ((int) bank->samples.size()) + " files, "
                 + juce::String ((double) bytes / 1048576.0, 1) + " MB"
                 + (skipped.isEmpty() ? juce::String() : "; skipped " + skipped.joinIntoString (", ")));
        }

        // Publish, then free the previous bank once the audio thread has let go of it (or at once
        // if audio isn't running).
        auto* fresh = bank.get();
        published.store (fresh, std::memory_order_release);
        for (int i = 0; i < 100 && running.load() && acked.load (std::memory_order_acquire) != fresh; ++i)
            wait (20);
        if (running.load() && acked.load() != fresh && current != nullptr)
            retired.push_back (std::move (current));   // audio stalled mid-swap: never free under it
        current = std::move (bank);                    // frees the previous bank here, on this thread
    }

    juce::AudioFormatManager formats;
    juce::CriticalSection foldersLock;
    std::vector<juce::File> packs;
    std::map<int, std::vector<juce::File>> folderCache;
    juce::String pendingPack, pendingFolder;   // from setStateInformation, for the loader
    int pendingKnobs = -1;

    std::unique_ptr<Bank> current;                 // owned by the loader thread
    std::vector<std::unique_ptr<Bank>> retired;
    std::atomic<const Bank*> published { nullptr };
    std::atomic<const Bank*> acked { nullptr };
    std::atomic<bool> running { false };
    const Bank* live = nullptr;                    // audio thread's view

    SteppedParameter *pack, *folder, *mode, *play, *slices, *reverse;
    juce::AudioParameterFloat *rate, *pan, *spread, *amp;

    static constexpr int chunk = 32;
    mplus::Transport transport;
    mplus::Lfos lfos;
    std::array<Voice, maxVoices> voices;
    uint32_t ageCounter = 0;
    int seqIndex = 0, lastRandom = -1;
    juce::Random random;
    double hostRate = 44100.0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (SlicerProcessor)
};

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new SlicerProcessor(); }
