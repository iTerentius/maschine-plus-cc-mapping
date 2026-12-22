// Slicer: a sample-folder slicer instrument, ported from the Zynthian SC patch
// (~/Music/supercollider/0_startup/_includes/_zyn-patches/slicer-patch.scd).
//
// It plays from the Maschine+ sample library, "Native Instruments/User Content" on the SD card
// (MPLUS_SLICER_ROOT overrides). Pack picks a top-level folder there (808s_by_SHD, AKWF, ...), Folder
// one of the folders inside it that hold samples, shown by its path in the pack. Each note plays one
// file of that folder: the next one (Seq) or a random one, never the same twice in a row (Rand). The file is cut
// into Slices equal parts and the note picks the part: (note - 60) mod Slices, so C3 plays the
// first. Voices are one-shot, like the SC patch: 1 ms attack, the slice, 50 ms release; note-offs
// are ignored. Spread pans alternate slices left and right of Pan.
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

// An integer parameter the host sees as stepped (VST3 stepCount).
struct SteppedParameter : juce::AudioParameterInt
{
    using juce::AudioParameterInt::AudioParameterInt;
    bool isDiscrete() const override { return true; }
};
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

        int pos = 0;
        for (const auto meta : midi)
        {
            const auto msg = meta.getMessage();
            render (buffer, pos, meta.samplePosition);
            pos = juce::jmax (pos, meta.samplePosition);
            if (msg.isNoteOn())
                noteOn (msg.getNoteNumber(), msg.getFloatVelocity());
        }
        render (buffer, pos, buffer.getNumSamples());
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
        bool active = false;
        const Sample* sample = nullptr;
        double pos = 0, inc = 0;
        int t = 0, attack = 1, sustain = 0, release = 1;
        float gainL = 0, gainR = 0;
        uint32_t age = 0;
    };

    // ---------------------------------------------------------------- voices
    void noteOn (int note, float velocity)
    {
        if (live == nullptr || live->samples.empty())
            return;
        const int count = (int) live->samples.size();
        int idx;
        if (mode->get() == 0)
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

        const int n = juce::jmax (1, slices->get());
        const int slice = ((note - 60) % n + n) % n;
        const double frames = s->data.getNumSamples();
        const double sliceFrames = frames / n;
        const bool rev = reverse->get() != 0;
        const double r = std::abs ((double) rate->get());

        // a free voice, else the oldest
        Voice* v = &voices[0];
        for (auto& c : voices)
        {
            if (! c.active) { v = &c; break; }
            if (c.age < v->age) v = &c;
        }
        v->active = true;
        v->sample = s;
        v->age = ++ageCounter;
        v->inc = r * s->rate / hostRate * (rev ? -1.0 : 1.0);
        v->pos = rev ? (slice + 1) * sliceFrames - 1.0 : slice * sliceFrames;
        v->t = 0;
        v->attack = juce::jmax (1, (int) (0.001 * hostRate));
        v->sustain = (int) (sliceFrames / s->rate / juce::jmax (0.0001, r) * hostRate);
        v->release = juce::jmax (1, (int) (0.05 * hostRate));

        // SC: Select(sliceIndex % 2, [-1, 1]) -> even slices go left of Pan, odd ones right
        const float p = juce::jlimit (-1.0f, 1.0f, pan->get() + spread->get() * (slice % 2 == 0 ? -1.0f : 1.0f));
        const float angle = (p + 1.0f) * juce::MathConstants<float>::pi * 0.25f;   // equal power, like Pan2
        const float level = amp->get() * velocity;
        v->gainL = std::cos (angle) * level;
        v->gainR = std::sin (angle) * level;
    }

    void render (juce::AudioBuffer<float>& out, int from, int to)
    {
        if (to <= from)
            return;
        auto* L = out.getWritePointer (0);
        auto* R = out.getWritePointer (1);
        for (auto& v : voices)
        {
            if (! v.active)
                continue;
            const auto& d = v.sample->data;
            const int len = d.getNumSamples();
            const float* c0 = d.getReadPointer (0);
            const float* c1 = d.getReadPointer (juce::jmin (1, d.getNumChannels() - 1));
            const bool stereo = d.getNumChannels() > 1;
            for (int i = from; i < to; ++i)
            {
                float env;
                if (v.t < v.attack)
                    env = (float) v.t / (float) v.attack;
                else if (v.t < v.attack + v.sustain)
                    env = 1.0f;
                else if (v.t < v.attack + v.sustain + v.release)
                    env = 1.0f - (float) (v.t - v.attack - v.sustain) / (float) v.release;
                else
                {
                    v.active = false;
                    break;
                }
                ++v.t;

                // linear interpolation; silence outside the file, like PlayBuf without loop
                float a = 0.0f, b = 0.0f;
                const int i0 = (int) std::floor (v.pos);
                if (i0 >= 0 && i0 + 1 < len)
                {
                    const float f = (float) (v.pos - i0);
                    a = c0[i0] + (c0[i0 + 1] - c0[i0]) * f;
                    b = c1[i0] + (c1[i0 + 1] - c1[i0]) * f;
                }
                v.pos += v.inc;
                if (stereo)
                {
                    L[i] += a * v.gainL * env;   // Balance2: equal power, -3 dB at the centre
                    R[i] += b * v.gainR * env;
                }
                else
                {
                    L[i] += a * v.gainL * env;
                    R[i] += a * v.gainR * env;
                }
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

    SteppedParameter *pack, *folder, *mode, *slices, *reverse;
    juce::AudioParameterFloat *rate, *pan, *spread, *amp;

    std::array<Voice, maxVoices> voices;
    uint32_t ageCounter = 0;
    int seqIndex = 0, lastRandom = -1;
    juce::Random random;
    double hostRate = 44100.0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (SlicerProcessor)
};

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new SlicerProcessor(); }
