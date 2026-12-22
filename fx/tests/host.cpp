// Loads a built VST3 the way a host does: lists its parameters, checks state save/restore,
// renders a test signal through it and times the processing.
// Usage: fx_host <bundle.vst3> [out.wav|-] [param=value ...]
//   param is the parameter name without spaces, any case (delaytime=0.5, bit8=-1); value is in
//   the parameter's own units. The test signal: a 110 Hz saw at -6 dB with a noise burst each
//   half second, 6 s long; instruments get notes instead (FX_NOTES) (FX_SIGNAL=dc: a constant 0.5 instead). FX_SR and FX_BLOCK set the sample rate and block size. Exit 1 on NaN/inf, silence or a failed state round trip.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <chrono>

static juce::String key (const juce::String& s) { return s.toLowerCase().retainCharacters ("abcdefghijklmnopqrstuvwxyz0123456789"); }

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI init;
    if (argc < 2) { std::puts ("usage: fx_host <bundle.vst3> [out.wav|-] [param=value ...]"); return 2; }
    juce::VST3PluginFormat format;
    juce::OwnedArray<juce::PluginDescription> found;
    format.findAllTypesForFile (found, argv[1]);
    if (found.isEmpty()) { std::puts ("FAIL: no plug-in in bundle"); return 1; }
    auto d = *found[0];

    // FX_SR / FX_BLOCK override the sample rate and block size (defaults 48000 / 128)
    const double sr = std::getenv ("FX_SR") ? std::atof (std::getenv ("FX_SR")) : 48000.0;
    const int block = std::getenv ("FX_BLOCK") ? std::atoi (std::getenv ("FX_BLOCK")) : 128;
    juce::String err;
    auto p = format.createInstanceFromDescription (d, sr, block, err);
    if (!p) { std::printf ("FAIL: %s\n", err.toRawUTF8()); return 1; }
    auto& ps = p->getParameters();
    const bool quiet = argc > 3;
    if (! quiet)
    {
        std::printf ("plug-in: %s by %s\n", d.name.toRawUTF8(), d.manufacturerName.toRawUTF8());
        for (int i = 0; i < ps.size(); ++i)
            std::printf ("  %2d %-12s %s%s\n", i, ps[i]->getName (20).toRawUTF8(), ps[i]->getCurrentValueAsText().toRawUTF8(),
                         ps[i]->getNumSteps() < 100 ? juce::String::formatted ("  (%d steps)", ps[i]->getNumSteps()).toRawUTF8() : "");
    }

    // state round trip on the first two continuous parameters (stepped ones snap differently
    // in the host's cache than in the plug-in)
    std::vector<juce::AudioProcessorParameter*> cont;
    for (auto* q : ps)
        if (q->getNumSteps() >= 100 && cont.size() < 2)
            cont.push_back (q);
    bool stateOk = true;
    if (cont.size() == 2)
    {
        cont[0]->setValueNotifyingHost (0.25f); cont[1]->setValueNotifyingHost (0.75f);
        juce::MemoryBlock st; p->getStateInformation (st);
        cont[0]->setValueNotifyingHost (0.9f); cont[1]->setValueNotifyingHost (0.1f);
        p->setStateInformation (st.getData(), (int) st.getSize());
        stateOk = std::abs (cont[0]->getValue() - 0.25f) < 0.02f && std::abs (cont[1]->getValue() - 0.75f) < 0.02f;
        if (! stateOk)
            std::printf ("state: %s %.3f (want 0.25), %s %.3f (want 0.75)\n", cont[0]->getName (20).toRawUTF8(), cont[0]->getValue(), cont[1]->getName (20).toRawUTF8(), cont[1]->getValue());
    }
    for (auto* q : ps) q->setValueNotifyingHost (q->getDefaultValue());

    juce::String settings;
    for (int a = 3; a < argc; ++a)
    {
        auto arg = juce::String (argv[a]);
        auto name = key (arg.upToFirstOccurrenceOf ("=", false, false));
        auto value = arg.fromFirstOccurrenceOf ("=", false, false);
        bool ok = false;
        for (auto* q : ps)
            if (key (q->getName (40)) == name)
            {
                q->setValueNotifyingHost (q->getValueForText (value));
                settings << q->getName (20) << "=" << q->getCurrentValueAsText() << " ";
                ok = true;
            }
        if (! ok) { std::printf ("FAIL: no parameter %s\n", name.toRawUTF8()); return 1; }
    }

    const bool inst = d.isInstrument;
    p->setPlayConfigDetails (inst ? 0 : 2, 2, sr, block);
    p->prepareToPlay (sr, block);
    const int total = (int) (sr * 6);
    juce::AudioBuffer<float> outAll (2, total), buf (2, block);
    juce::MidiBuffer midi; juce::Random rng (1);
    // Instruments: let a background loader settle (a few silent blocks, a second apart), then
    // play FX_NOTES (comma-separated, default 60) one every 0.25 s, round robin.
    juce::Array<int> notes;
    for (auto& n : juce::StringArray::fromTokens (std::getenv ("FX_NOTES") ? std::getenv ("FX_NOTES") : "60", ",", ""))
        notes.add (n.getIntValue());
    if (inst)
        for (int k = 0; k < 8; ++k)
        {
            juce::AudioBuffer<float> warm (2, block);
            p->processBlock (warm, midi);
            juce::Thread::sleep (300);
        }
    double secs = 0, phase = 0; float peak = 0; bool finite = true;
    const bool dc = std::getenv ("FX_SIGNAL") && juce::String (std::getenv ("FX_SIGNAL")) == "dc";
    for (int pos = 0; pos < total; pos += block)
    {
        for (int i = 0; i < block; ++i)
        {
            const int t = pos + i;
            phase += 110.0 / sr; phase -= std::floor (phase);
            float x = (float) (phase * 2 - 1) * 0.5f;
            if (t % (int) (sr / 2) < (int) (sr * 0.03)) x += (rng.nextFloat() * 2 - 1) * 0.4f;
            if (dc) x = 0.5f;   // FX_SIGNAL=dc: constant input, so the output is the gain itself
            if (inst) x = 0.0f;
            buf.setSample (0, i, x); buf.setSample (1, i, x);
        }
        auto t0 = std::chrono::steady_clock::now();
        midi.clear();
        if (inst)
        {
            const int every = (int) (sr / 4);
            // FX_NOTELEN: seconds until each note-off (default: no note-offs)
            const int off = std::getenv ("FX_NOTELEN") ? (int) (std::atof (std::getenv ("FX_NOTELEN")) * sr) : -1;
            for (int i = 0; i < block; ++i)
            {
                const int note = notes[((pos + i) / every) % notes.size()];
                if (off > 0 && (pos + i) % every == off)
                    midi.addEvent (juce::MidiMessage::noteOff (1, note), i);
                if ((pos + i) % every == 0)
                    midi.addEvent (juce::MidiMessage::noteOn (1, note, (juce::uint8) 100), i);
            }
        }
        p->processBlock (buf, midi);
        secs += std::chrono::duration<double> (std::chrono::steady_clock::now() - t0).count();
        for (int ch = 0; ch < 2; ++ch)
            for (int i = 0; i < block && pos + i < total; ++i)
            {
                float v = buf.getSample (ch, i);
                if (! std::isfinite (v)) finite = false;
                peak = std::max (peak, std::abs (v));
                outAll.setSample (ch, pos + i, v);
            }
    }
    const float rmsL = outAll.getRMSLevel (0, 0, total), rmsR = outAll.getRMSLevel (1, 0, total);
    const bool ok = finite && stateOk && rmsL > 1e-4f;
    std::printf ("%-4s %s| rms L %.3f R %.3f peak %.3f | cpu %.2f%%%s%s\n", ok ? "ok" : "FAIL", settings.toRawUTF8(),
                 rmsL, rmsR, peak, 100 * secs / 6, finite ? "" : " NaN/inf!", stateOk ? "" : " state-round-trip-failed");
    if (argc > 2 && juce::String (argv[2]) != "-")
    {
        juce::WavAudioFormat wav;
        juce::File (argv[2]).deleteFile();   // createOutputStream appends to an existing file
        auto os = juce::File (argv[2]).createOutputStream();
        if (os != nullptr)
            if (auto* w = wav.createWriterFor (os.get(), sr, 2, 24, {}, 0))
            {
                os.release();
                std::unique_ptr<juce::AudioFormatWriter> writer (w);
                writer->writeFromAudioSampleBuffer (outAll, 0, total);
            }
    }
    p->releaseResources();
    return ok ? 0 : 1;
}
