// Shared by the MPlus plug-ins: stepped parameters, the host transport, and two LFOs that modulate
// the plug-in's own parameters.
//
// Each LFO is one knob page: Target (a parameter by name, or Off), Shape, Rate (synced to the beat,
// or Free at Free Hz), Depth (+/- around the knob's own position, in knob travel), Phase, Polarity
// (+/- or + only) and Seed. Modulation never moves the knob itself: it is added on top, so the
// display shows where the knob is and the sound follows knob + LFO. Stepped targets (switches,
// menus) step through their positions, so a square LFO on Reverse flips it rhythmically.
// The random shapes (S&H, Smooth) come from the cycle number and Seed, repeating every 16 cycles,
// so a synced pattern sounds the same on every loop.
#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
#include <cmath>
#include <vector>

namespace mplus
{
// An integer parameter the host sees as stepped (VST3 stepCount): JUCE only reports steps for
// parameters that say they're discrete, and AudioParameterInt doesn't.
struct SteppedParameter : juce::AudioParameterInt
{
    using juce::AudioParameterInt::AudioParameterInt;
    bool isDiscrete() const override { return true; }
};

// Tempo and beat position from the host; with the transport stopped (or no host transport) the
// beat keeps counting at the last tempo, so synced things keep running.
struct Transport
{
    double bpm = 120.0, beat = 0.0, rate = 48000.0;
    bool playing = false;

    void beginBlock (juce::AudioPlayHead* ph)
    {
        playing = false;
        if (ph != nullptr)
            if (auto pos = ph->getPosition())
            {
                if (auto b = pos->getBpm())
                    bpm = juce::jlimit (20.0, 999.0, *b);
                playing = pos->getIsPlaying();
                if (auto ppq = pos->getPpqPosition(); ppq && playing)
                    beat = *ppq;
            }
    }
    double beatsPerSample() const { return bpm / 60.0 / rate; }
    void advance (int n) { beat += n * beatsPerSample(); }
};

class Lfos
{
public:
    static constexpr int count = 2;

    // Adds the LFO pages to p. Call after the plug-in's own parameters; pads with blank knobs so
    // the LFOs start on a page of their own (Maschine pages parameters 8 at a time).
    void create (juce::AudioProcessor& p, std::vector<juce::RangedAudioParameter*> modulatable)
    {
        targets = std::move (modulatable);
        mod.assign (targets.size(), 0.0f);
        for (int i = (int) p.getParameters().size(); i % 8 != 0; ++i)
            p.addParameter (new SteppedParameter ({ "spacer" + juce::String (i), 1 }, " ", 0, 1, 0,
                                                  juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                      [] (int, int) { return juce::String(); })));

        juce::StringArray names { "Off" };
        for (auto* t : targets)
            names.add (t->getName (20));
        for (int k = 0; k < count; ++k)
        {
            auto& l = lfo[(size_t) k];
            const auto pre = "lfo" + juce::String (k + 1);
            const auto Pre = "LFO" + juce::String (k + 1) + " ";
            p.addParameter (l.target = new SteppedParameter ({ pre + "target", 1 }, Pre + "Target", 0, (int) targets.size(), 0,
                                                             juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                                 [names] (int v, int) { return names[v]; })));
            p.addParameter (l.shape = new SteppedParameter ({ pre + "shape", 1 }, Pre + "Shape", 0, (int) shapeNames().size() - 1, 0,
                                                            juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                                [] (int v, int) { return shapeNames()[v]; })));
            p.addParameter (l.rate = new SteppedParameter ({ pre + "rate", 1 }, Pre + "Rate", 0, (int) rates().size() - 1, 5,
                                                           juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                               [] (int v, int) { return juce::String (rates()[(size_t) v].name); })));
            juce::NormalisableRange<float> hzRange (0.01f, 20.0f);
            hzRange.setSkewForCentre (1.0f);
            p.addParameter (l.hz = new juce::AudioParameterFloat ({ pre + "hz", 1 }, Pre + "Free Hz", hzRange, 1.0f,
                                                                  juce::AudioParameterFloatAttributes().withStringFromValueFunction (
                                                                      [] (float v, int) { return juce::String (v, v < 1 ? 2 : 1) + " Hz"; })));
            p.addParameter (l.depth = new juce::AudioParameterFloat ({ pre + "depth", 1 }, Pre + "Depth", juce::NormalisableRange<float> (-1.0f, 1.0f), 0.5f,
                                                                     juce::AudioParameterFloatAttributes().withStringFromValueFunction (
                                                                         [] (float v, int) { return (v > 0 ? "+" : "") + juce::String (juce::roundToInt (v * 100)) + "%"; })));
            p.addParameter (l.phase = new juce::AudioParameterFloat ({ pre + "phase", 1 }, Pre + "Phase", juce::NormalisableRange<float> (0.0f, 1.0f), 0.0f,
                                                                     juce::AudioParameterFloatAttributes().withStringFromValueFunction (
                                                                         [] (float v, int) { return juce::String (juce::roundToInt (v * 360)) + juce::String (juce::CharPointer_UTF8 ("\xc2\xb0")); })));
            p.addParameter (l.polarity = new SteppedParameter ({ pre + "polarity", 1 }, Pre + "Polarity", 0, 1, 0,
                                                               juce::AudioParameterIntAttributes().withStringFromValueFunction (
                                                                   [] (int v, int) { return juce::String (v == 0 ? "+/-" : "+"); })));
            p.addParameter (l.seed = new SteppedParameter ({ pre + "seed", 1 }, Pre + "Seed", 0, 99, 0));
        }
    }

    void prepare (double sampleRate)
    {
        sr = sampleRate;
        for (auto& l : lfo)
            l.freeCycles = 0.0;
    }

    // Once per chunk of audio, with the beat at the chunk's first sample.
    void update (const Transport& tr, int numSamples)
    {
        std::fill (mod.begin(), mod.end(), 0.0f);
        anyOn = false;
        for (int k = 0; k < count; ++k)
        {
            auto& l = lfo[(size_t) k];
            const int t = l.target->get();
            const auto& r = rates()[(size_t) l.rate->get()];
            const double cycles = (r.beats > 0 ? tr.beat / r.beats : l.freeCycles) + l.phase->get();
            l.freeCycles += l.hz->get() * numSamples / sr;
            if (l.freeCycles > 1.0e6)
                l.freeCycles -= 1.0e6;   // keeps precision; 1e6 is a multiple of the 16-cycle pattern
            if (t <= 0 || t > (int) targets.size())
                continue;
            float v = shape (l.shape->get(), cycles, l.seed->get(), k);
            if (l.polarity->get() == 1)
                v = (v + 1.0f) * 0.5f;
            mod[(size_t) t - 1] += l.depth->get() * v;
            anyOn = true;
        }
    }

    // The value a modulatable parameter should have now (knob + LFOs), in its own units.
    float value (size_t i) const
    {
        auto* t = targets[i];
        if (! anyOn || std::abs (mod[i]) < 1.0e-9f)
            return t->convertFrom0to1 (t->getValue());
        const auto& range = t->getNormalisableRange();
        return range.snapToLegalValue (range.convertFrom0to1 (juce::jlimit (0.0f, 1.0f, t->getValue() + mod[i])));
    }

private:
    struct Rate { const char* name; double beats; };   // beats per cycle; 0 = free
    static const std::vector<Rate>& rates()
    {
        static const std::vector<Rate> r {
            { "Free", 0 }, { "4 bars", 16 }, { "2 bars", 8 }, { "1 bar", 4 }, { "1/2", 2 }, { "1/4", 1 },
            { "1/8", 0.5 }, { "1/16", 0.25 }, { "1/32", 0.125 }, { "1/2T", 4.0 / 3 }, { "1/4T", 2.0 / 3 },
            { "1/8T", 1.0 / 3 }, { "1/16T", 1.0 / 6 }, { "1/4.", 1.5 }, { "1/8.", 0.75 }, { "1/16.", 0.375 } };
        return r;
    }
    static const juce::StringArray& shapeNames()
    {
        static const juce::StringArray s { "Sine", "Triangle", "Saw Up", "Saw Down", "Square", "S&H", "Smooth" };
        return s;
    }

    // -1..1 from the cycle number and seed; repeats every 16 cycles
    static float noise (int64_t cycle, int seed, int lfoIndex)
    {
        auto x = (uint32_t) (((cycle % 16) + 16) % 16) * 2654435761u ^ (uint32_t) (seed + 1) * 40503u ^ (uint32_t) (lfoIndex + 1) * 97u;
        x ^= x >> 15; x *= 2246822519u; x ^= x >> 13; x *= 3266489917u; x ^= x >> 16;
        return (float) (x & 0xffffff) / (float) 0x7fffff - 1.0f;
    }

    static float shape (int s, double cycles, int seed, int k)
    {
        const double c = std::floor (cycles);
        const float p = (float) (cycles - c);   // 0..1 within the cycle
        switch (s)
        {
            case 0: return std::sin (p * juce::MathConstants<float>::twoPi);
            case 1: return p < 0.25f ? 4 * p : p < 0.75f ? 2 - 4 * p : 4 * p - 4;   // starts at 0, rising
            case 2: return 2.0f * p - 1.0f;
            case 3: return 1.0f - 2.0f * p;
            case 4: return p < 0.5f ? 1.0f : -1.0f;
            case 5: return noise ((int64_t) c, seed, k);
            default:
            {
                const float a = noise ((int64_t) c, seed, k), b = noise ((int64_t) c + 1, seed, k);
                const float w = 0.5f - 0.5f * std::cos (p * juce::MathConstants<float>::pi);
                return a + (b - a) * w;
            }
        }
    }

    struct One
    {
        SteppedParameter *target = nullptr, *shape = nullptr, *rate = nullptr, *polarity = nullptr, *seed = nullptr;
        juce::AudioParameterFloat *hz = nullptr, *depth = nullptr, *phase = nullptr;
        double freeCycles = 0.0;
    };
    std::array<One, count> lfo;
    std::vector<juce::RangedAudioParameter*> targets;
    std::vector<float> mod;
    bool anyOn = false;
    double sr = 48000.0;
};
} // namespace mplus
