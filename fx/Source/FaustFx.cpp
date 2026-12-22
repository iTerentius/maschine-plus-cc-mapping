// A stereo effect plug-in around one Faust dsp class. CMake passes the generated header as
// FAUST_HEADER and the class as FAUST_CLASS (see add_faust_fx in CMakeLists.txt).
// Every Faust slider becomes a plug-in parameter in declaration order, so Maschine's knob pages
// follow the order of the .dsp file. No editor: the Maschine+ has no screen for one.
// After them come two LFO pages (Source/Lfo.h) that can modulate any of those parameters.
// Sliders tagged [host:bpm], [host:beat] or [host:playing] are not parameters: the wrapper fills
// them every 32 samples from the host's transport (tempo, beat position at the block's first sample,
// 1 while playing). With the transport stopped the beat keeps counting at the last tempo, so
// tempo-synced effects keep running.
#include <juce_audio_processors/juce_audio_processors.h>
#include <cmath>
#include <map>
#include <memory>
#include <vector>

// Faust's generated code trips JUCE's strict warnings; they say nothing about this code.
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wfloat-equal"
#pragma GCC diagnostic ignored "-Wshadow"
#pragma GCC diagnostic ignored "-Wsign-conversion"
#pragma GCC diagnostic ignored "-Wconversion"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wzero-as-null-pointer-constant"
#pragma GCC diagnostic ignored "-Wold-style-cast"
#pragma GCC diagnostic ignored "-Wcast-align"
#pragma GCC diagnostic ignored "-Woverloaded-virtual"
#include FAUST_HEADER
#pragma GCC diagnostic pop

#include "Lfo.h"
using mplus::SteppedParameter;

namespace
{
struct Control
{
    std::string label;
    FAUSTFLOAT* zone;
    float init, min, max, step;
    bool toggle = false;
};

// Collects the sliders and their metadata ([unit:..], [scale:log]) from buildUserInterface.
struct Collector : public UI
{
    std::vector<Control> controls;
    std::map<FAUSTFLOAT*, std::map<std::string, std::string>> meta;

    void add (const char* label, FAUSTFLOAT* zone, FAUSTFLOAT init, FAUSTFLOAT min, FAUSTFLOAT max, FAUSTFLOAT step, bool toggle = false)
    {
        controls.push_back ({ label, zone, (float) init, (float) min, (float) max, (float) step, toggle });
    }

    void openTabBox (const char*) override {}
    void openHorizontalBox (const char*) override {}
    void openVerticalBox (const char*) override {}
    void closeBox() override {}
    void addButton (const char* l, FAUSTFLOAT* z) override { add (l, z, 0, 0, 1, 1, true); }
    void addCheckButton (const char* l, FAUSTFLOAT* z) override { add (l, z, 0, 0, 1, 1, true); }
    void addVerticalSlider (const char* l, FAUSTFLOAT* z, FAUSTFLOAT i, FAUSTFLOAT mn, FAUSTFLOAT mx, FAUSTFLOAT s) override { add (l, z, i, mn, mx, s); }
    void addHorizontalSlider (const char* l, FAUSTFLOAT* z, FAUSTFLOAT i, FAUSTFLOAT mn, FAUSTFLOAT mx, FAUSTFLOAT s) override { add (l, z, i, mn, mx, s); }
    void addNumEntry (const char* l, FAUSTFLOAT* z, FAUSTFLOAT i, FAUSTFLOAT mn, FAUSTFLOAT mx, FAUSTFLOAT s) override { add (l, z, i, mn, mx, s); }
    void addHorizontalBargraph (const char*, FAUSTFLOAT*, FAUSTFLOAT, FAUSTFLOAT) override {}
    void addVerticalBargraph (const char*, FAUSTFLOAT*, FAUSTFLOAT, FAUSTFLOAT) override {}
    void addSoundfile (const char*, const char*, Soundfile**) override {}
    void declare (FAUSTFLOAT* zone, const char* key, const char* value) override
    {
        if (zone != nullptr)
            meta[zone][key] = value;
    }
};

juce::String paramId (const std::string& label)
{
    return juce::String (label).toLowerCase().retainCharacters ("abcdefghijklmnopqrstuvwxyz0123456789");
}

juce::NormalisableRange<float> rangeFor (const Control& c, bool log)
{
    if (log && c.min > 0.0f)
    {
        const float lo = c.min, hi = c.max;
        return { lo, hi,
                 [] (float a, float b, float v) { return a * std::pow (b / a, v); },
                 [] (float a, float b, float v) { return std::log (v / a) / std::log (b / a); },
                 [] (float, float, float v) { return v; } };
    }
    // whole-number steps (switches, menus) stay discrete; everything else is continuous
    return { c.min, c.max, c.toggle ? 1.0f : (c.step >= 1.0f ? c.step : 0.0f) };
}

// [style:menu{'Shaper':0;'Delay':1}] -> {0: "Shaper", 1: "Delay"}
std::vector<std::pair<float, juce::String>> menuFor (const std::string& style)
{
    std::vector<std::pair<float, juce::String>> items;
    auto s = juce::String (style);
    if (! s.startsWith ("menu{"))
        return items;
    for (auto& item : juce::StringArray::fromTokens (s.fromFirstOccurrenceOf ("{", false, false).upToLastOccurrenceOf ("}", false, false), ";", "'"))
    {
        auto name = item.upToLastOccurrenceOf (":", false, false).trim().unquoted();
        auto value = item.fromLastOccurrenceOf (":", false, false).trim().getFloatValue();
        items.push_back ({ value, name });
    }
    return items;
}

bool isWhole (float v) { return std::abs (v - std::round (v)) < 1.0e-6f; }

juce::String formatValue (float v, const juce::String& unit)
{
    if (unit == "Hz" && std::abs (v) >= 1000.0f)
        return formatValue (v / 1000.0f, "kHz");
    // 3 significant digits: 1.36, 12.5, 440
    const int decimals = std::abs (v) >= 100 ? 0 : std::abs (v) >= 10 ? 1 : 2;
    auto s = juce::String (v, decimals);
    return unit.isEmpty() ? s : s + " " + unit;
}
} // namespace

class FaustFxProcessor : public juce::AudioProcessor
{
public:
    FaustFxProcessor()
        : AudioProcessor (BusesProperties()
                              .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                              .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
          fx (std::make_unique<FAUST_CLASS>())
    {
        // Initialised now, not first in prepareToPlay: a host that asks for audio before
        // preparing would otherwise run the dsp with uninitialised delay lengths and state.
        fx->init ((int) transport.rate);
        fx->buildUserInterface (&ui);
        for (auto& c : ui.controls)
        {
            auto& m = ui.meta[c.zone];
            if (m.count ("host"))
            {
                const auto& what = m["host"];
                (what == "bpm" ? hostBpm : what == "beat" ? hostBeat : hostPlaying) = c.zone;
                continue;
            }
            const bool log = m.count ("scale") && m["scale"] == "log";
            const auto unit = m.count ("unit") ? juce::String (m["unit"]) : juce::String();
            const auto menu = menuFor (m.count ("style") ? m["style"] : std::string());
            const juce::ParameterID id { paramId (c.label), 1 };
            auto text = [unit, toggle = c.toggle, menu, whole = c.step >= 1.0f] (float v) {
                if (toggle)
                    return juce::String (v >= 0.5f ? "On" : "Off");
                for (auto& [value, name] : menu)
                    if (std::abs (v - value) < 0.5f)
                        return name;
                if (whole) // counts (Steps, Shift): no decimals
                    return juce::String (juce::roundToInt (v)) + (unit.isEmpty() ? "" : " " + unit);
                return formatValue (v, unit);
            };
            // Switches, menus and counts are stepped parameters, so hosts (and Maschine's knobs)
            // click through their positions; everything else is a continuous float.
            const bool stepped = c.toggle || (c.step >= 1.0f && ! log && isWhole (c.min) && isWhole (c.max));
            juce::RangedAudioParameter* p;
            if (stepped)
                p = new SteppedParameter (id, c.label, (int) c.min, (int) c.max, juce::roundToInt (c.init),
                                                 juce::AudioParameterIntAttributes()
                                                     .withLabel (unit)
                                                     .withStringFromValueFunction ([text] (int v, int) { return text ((float) v); }));
            else
                p = new juce::AudioParameterFloat (id, c.label, rangeFor (c, log), c.init,
                                                   juce::AudioParameterFloatAttributes()
                                                       .withLabel (unit)
                                                       .withStringFromValueFunction ([text] (float v, int) { return text (v); }));
            addParameter (p);
            params.push_back (p);
            paramZones.push_back (c.zone);
        }
        lfos.create (*this, params);
    }

    void prepareToPlay (double sampleRate, int maxBlock) override
    {
        fx->init ((int) sampleRate);
        transport.rate = sampleRate;
        lfos.prepare (sampleRate);
        pushParams(); // init resets the zones to their defaults
        scratch.setSize (2, juce::jmax (maxBlock, 1));
    }

    void releaseResources() override {}

    bool isBusesLayoutSupported (const BusesLayout& l) const override
    {
        return l.getMainInputChannelSet() == juce::AudioChannelSet::stereo()
            && l.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
    }

    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) override
    {
        juce::ScopedNoDenormals noDenormals;
        const int n = buffer.getNumSamples();
        if (n <= 0 || buffer.getNumChannels() < 2)
            return; // only stereo is offered; never read past a smaller buffer
        if (scratch.getNumSamples() < n)
            scratch.setSize (2, n, false, false, true); // only if the host breaks its block size
        transport.beginBlock (getPlayHead());
        // Faust doesn't promise in-place processing: read from a copy of the input.
        for (int ch = 0; ch < 2; ++ch)
            scratch.copyFrom (ch, 0, buffer, ch, 0, n);
        // In chunks of 32 samples, so LFO modulation and the beat move smoothly within a block.
        for (int off = 0; off < n; off += chunk)
        {
            const int len = juce::jmin (chunk, n - off);
            lfos.update (transport, len);
            for (size_t i = 0; i < params.size(); ++i)
                *paramZones[i] = lfos.value (i);
            if (hostBpm) *hostBpm = (FAUSTFLOAT) transport.bpm;
            if (hostBeat) *hostBeat = (FAUSTFLOAT) transport.beat;
            if (hostPlaying) *hostPlaying = transport.playing ? 1 : 0;
            float* in[2] = { scratch.getWritePointer (0) + off, scratch.getWritePointer (1) + off };
            float* out[2] = { buffer.getWritePointer (0) + off, buffer.getWritePointer (1) + off };
            fx->compute (len, in, out);
            transport.advance (len);
        }
    }
    using juce::AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 10.0; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    // State: one attribute per parameter, by id, so adding controls later keeps old projects loading.
    void getStateInformation (juce::MemoryBlock& dest) override
    {
        juce::XmlElement xml ("FaustFx");
        for (auto* q : getParameters())
            if (auto* p = dynamic_cast<juce::RangedAudioParameter*> (q))
                xml.setAttribute (p->paramID, (double) plain (p));
        copyXmlToBinary (xml, dest);
    }

    void setStateInformation (const void* data, int size) override
    {
        if (auto xml = getXmlFromBinary (data, size))
            for (auto* q : getParameters())
                if (auto* p = dynamic_cast<juce::RangedAudioParameter*> (q))
                    if (xml->hasAttribute (p->paramID))
                        p->setValueNotifyingHost (p->convertTo0to1 ((float) xml->getDoubleAttribute (p->paramID)));
    }

private:
    static float plain (juce::RangedAudioParameter* p) { return p->convertFrom0to1 (p->getValue()); }

    void pushParams()
    {
        for (size_t i = 0; i < params.size(); ++i)
            *paramZones[i] = plain (params[i]);
    }


    std::unique_ptr<FAUST_CLASS> fx; // heap: the delay lines make it large
    Collector ui;
    std::vector<juce::RangedAudioParameter*> params;
    std::vector<FAUSTFLOAT*> paramZones;
    FAUSTFLOAT* hostBpm = nullptr;
    FAUSTFLOAT* hostBeat = nullptr;
    FAUSTFLOAT* hostPlaying = nullptr;
    static constexpr int chunk = 32;
    mplus::Transport transport;
    mplus::Lfos lfos;
    juce::AudioBuffer<float> scratch;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (FaustFxProcessor)
};

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new FaustFxProcessor(); }
