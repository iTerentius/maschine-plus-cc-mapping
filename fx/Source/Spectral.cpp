// Spectral: FFT freeze and smear, a port of ~fxg[\spectral] in ilfx_cores.scd
// (FFT -> PV_Freeze / PV_MagSmear -> IFFT, crossfaded, then mixed with the dry signal).
//
//   Size      FFT size 256-4096 (SC: chunk, 2048). Bigger = smoother, smeary freezes; smaller = grittier.
//   Freeze    Off/On: On holds the spectrum of the moment it was switched on, phases running on
//             (as PV_Freeze), so it sustains as a drone. A square LFO on Freeze gives rhythmic freezes.
//   Smear     0-64 bins: each bin's level is averaged with its neighbours (PV_MagSmear).
//   Frz/Smear Crossfade between the freeze result and the smear result (SC: freezeSmear).
//   Mix, Output (dB; SC's amp was 0.4, about -8 dB).
// Analysis and synthesis use sine windows at 50% overlap, as SC's FFT/IFFT do. The wet signal is
// one FFT size late; the dry signal is delayed to match, and the latency is reported to the host.
#include "Lfo.h"
#include <juce_dsp/juce_dsp.h>
#include <cmath>

namespace
{
constexpr int minOrder = 8, maxOrder = 12, maxN = 1 << maxOrder, numSizes = maxOrder - minOrder + 1;
constexpr float pi = juce::MathConstants<float>::pi;

struct Channel
{
    std::vector<float> in, inNew, acc, outQ, fft, dry;
    std::vector<float> mag, prevRe, prevIm, prev2Re, prev2Im, heldRe, heldIm, heldMag, rotRe, rotIm;
    std::vector<double> prefix;
    int count = 0, dryPos = 0, spins = 0, seen = 0;   // seen: spectra so far (Freeze needs two)
    bool holding = false;

    void allocate()
    {
        for (auto* v : { &in, &inNew, &acc, &outQ, &dry, &mag, &prevRe, &prevIm, &prev2Re, &prev2Im, &heldRe, &heldIm, &heldMag, &rotRe, &rotIm })
            v->assign (maxN + 2, 0.0f);
        fft.assign (2 * maxN, 0.0f);
        prefix.assign (maxN + 2, 0.0);
    }
    void reset()
    {
        for (auto* v : { &in, &inNew, &acc, &outQ, &dry, &prevRe, &prevIm, &prev2Re, &prev2Im })
            std::fill (v->begin(), v->end(), 0.0f);
        count = dryPos = spins = seen = 0;
        holding = false;
    }
};
} // namespace

class SpectralProcessor : public juce::AudioProcessor
{
public:
    SpectralProcessor()
        : AudioProcessor (BusesProperties()
                              .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                              .withOutput ("Output", juce::AudioChannelSet::stereo(), true))
    {
        using SP = mplus::SteppedParameter;
        using IA = juce::AudioParameterIntAttributes;
        using FA = juce::AudioParameterFloatAttributes;
        auto pct = FA().withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v * 100)) + "%"; });

        addParameter (size = new SP ({ "size", 1 }, "Size", 0, numSizes - 1, 3,
                                     IA().withStringFromValueFunction ([] (int v, int) { return juce::String (1 << (v + minOrder)); })));
        addParameter (freeze = new SP ({ "freeze", 1 }, "Freeze", 0, 1, 0,
                                       IA().withStringFromValueFunction ([] (int v, int) { return juce::String (v ? "On" : "Off"); })));
        addParameter (smear = new SP ({ "smear", 1 }, "Smear", 0, 64, 0,
                                      IA().withStringFromValueFunction ([] (int v, int) { return v == 0 ? juce::String ("Off") : juce::String (v) + " bins"; })));
        addParameter (blend = new juce::AudioParameterFloat ({ "blend", 1 }, "Frz/Smear", juce::NormalisableRange<float> (0, 1), 0.0f,
                                                             FA().withStringFromValueFunction ([] (float v, int) {
                                                                 const int s = juce::roundToInt (v * 100);
                                                                 return s == 0 ? juce::String ("Freeze") : s == 100 ? juce::String ("Smear") : juce::String (100 - s) + "/" + juce::String (s);
                                                             })));
        addParameter (mix = new juce::AudioParameterFloat ({ "mix", 1 }, "Mix", juce::NormalisableRange<float> (0, 1), 1.0f, pct));
        addParameter (output = new juce::AudioParameterFloat ({ "output", 1 }, "Output", juce::NormalisableRange<float> (-24, 12), 0.0f,
                                                              FA().withStringFromValueFunction ([] (float v, int) { return juce::String (v, 1) + " dB"; })));
        params = { size, freeze, smear, blend, mix, output };
        lfos.create (*this, params);

        for (int o = minOrder; o <= maxOrder; ++o)
        {
            const int n = 1 << o;
            ffts.push_back (std::make_unique<juce::dsp::FFT> (o));
            std::vector<float> w ((size_t) n);
            for (int i = 0; i < n; ++i)
                w[(size_t) i] = std::sin (pi * ((float) i + 0.5f) / (float) n);
            windows.push_back (std::move (w));
        }
        for (auto& c : chans)
            c.allocate();
        setLatencySamples (1 << (size->get() + minOrder));
    }

    void prepareToPlay (double sampleRate, int) override
    {
        transport.rate = sampleRate;
        lfos.prepare (sampleRate);
        setOrder (size->get() + minOrder);
        smoothedOut = juce::Decibels::decibelsToGain (output->get());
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
            return;
        transport.beginBlock (getPlayHead());
        for (int off = 0; off < n; off += chunk)
        {
            const int len = juce::jmin (chunk, n - off);
            lfos.update (transport, len);
            const int order = (int) lfos.value (0) + minOrder;
            if (order != curOrder)
                setOrder (order);
            frz = lfos.value (1) > 0.5f;
            bins = (int) lfos.value (2);
            const float b = lfos.value (3), m = lfos.value (4);
            gFreeze = std::cos (b * pi * 0.5f);
            gSmear = std::sin (b * pi * 0.5f);
            const float gDry = std::cos (m * pi * 0.5f), gWet = std::sin (m * pi * 0.5f);   // equal power, as XFade2
            const float target = juce::Decibels::decibelsToGain (lfos.value (5));
            const int N = 1 << curOrder, hop = N / 2;

            for (int ch = 0; ch < 2; ++ch)
            {
                auto& c = chans[(size_t) ch];
                float* io = buffer.getWritePointer (ch) + off;
                float g = smoothedOut;
                for (int i = 0; i < len; ++i)
                {
                    const float x = io[i];
                    const float wet = c.outQ[(size_t) c.count];
                    c.inNew[(size_t) c.count] = x;
                    // dry delayed by N, to line up with the wet signal
                    const float d = c.dry[(size_t) c.dryPos];
                    c.dry[(size_t) c.dryPos] = x;
                    if (++c.dryPos >= N)
                        c.dryPos = 0;
                    g += (target - g) * 0.002f;
                    io[i] = (d * gDry + wet * gWet) * g;
                    if (++c.count == hop)
                    {
                        c.count = 0;
                        frame (c, N);
                    }
                }
                if (ch == 1)
                    smoothedOut = g;
            }
            transport.advance (len);
        }
    }
    using juce::AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0.2; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock& dest) override
    {
        juce::XmlElement xml ("Spectral");
        for (auto* q : getParameters())
            if (auto* p = dynamic_cast<juce::RangedAudioParameter*> (q))
                xml.setAttribute (p->paramID, (double) p->convertFrom0to1 (p->getValue()));
        copyXmlToBinary (xml, dest);
    }
    void setStateInformation (const void* data, int sz) override
    {
        if (auto xml = getXmlFromBinary (data, sz))
            for (auto* q : getParameters())
                if (auto* p = dynamic_cast<juce::RangedAudioParameter*> (q))
                    if (xml->hasAttribute (p->paramID))
                        p->setValueNotifyingHost (p->convertTo0to1 ((float) xml->getDoubleAttribute (p->paramID)));
    }

private:
    // A new FFT size: start the analysis over, and tell the host the new latency (JUCE passes
    // that on from the message thread).
    void setOrder (int order)
    {
        curOrder = juce::jlimit (minOrder, maxOrder, order);
        for (auto& c : chans)
            c.reset();
        setLatencySamples (1 << curOrder);
    }

    // One analysis frame of N samples, hop N/2: the spectrum goes through freeze and smear and is
    // added back into the output with the synthesis window.
    void frame (Channel& c, int N)
    {
        const int hop = N / 2, nb = N / 2 + 1;
        const auto& w = windows[(size_t) (curOrder - minOrder)];
        auto& f = *ffts[(size_t) (curOrder - minOrder)];
        std::memmove (c.in.data(), c.in.data() + hop, sizeof (float) * (size_t) (N - hop));
        std::memcpy (c.in.data() + N - hop, c.inNew.data(), sizeof (float) * (size_t) hop);
        float* s = c.fft.data();
        for (int i = 0; i < N; ++i)
            s[i] = c.in[(size_t) i] * w[(size_t) i];
        std::fill (s + N, s + 2 * N, 0.0f);
        f.performRealOnlyForwardTransform (s, true);

        // PV_Freeze: while off, remember the last two spectra; when it turns on, each bin keeps
        // the last one and spins by its last phase step every frame (a complex multiply, so no
        // trig per bin), which sustains it the way SC's PV_Freeze does.
        const bool hold = frz && c.seen >= 2;
        if (hold && ! c.holding)
        {
            for (int k = 0; k < nb; ++k)
            {
                const auto kk = (size_t) k;
                const float ar = c.prevRe[kk], ai = c.prevIm[kk], br = c.prev2Re[kk], bi = c.prev2Im[kk];
                float rr = ar * br + ai * bi, ri = ai * br - ar * bi;   // a * conj(b): phase step
                const float rm = std::sqrt (rr * rr + ri * ri);
                if (rm > 1.0e-20f) { rr /= rm; ri /= rm; } else { rr = 1.0f; ri = 0.0f; }
                c.rotRe[kk] = rr; c.rotIm[kk] = ri;
                c.heldRe[kk] = ar; c.heldIm[kk] = ai;
                c.heldMag[kk] = std::sqrt (ar * ar + ai * ai);
            }
            c.spins = 0;
        }
        c.holding = hold;
        if (hold)
        {
            const bool renorm = (++c.spins & 63) == 0;   // keep rounding from drifting the level
            for (int k = 0; k < nb; ++k)
            {
                const auto kk = (size_t) k;
                const float hr = c.heldRe[kk], hi = c.heldIm[kk], rr = c.rotRe[kk], ri = c.rotIm[kk];
                float nr = hr * rr - hi * ri, ni = hr * ri + hi * rr;
                if (renorm)
                {
                    const float m = std::sqrt (nr * nr + ni * ni);
                    if (m > 1.0e-20f) { nr *= c.heldMag[kk] / m; ni *= c.heldMag[kk] / m; }
                }
                c.heldRe[kk] = nr; c.heldIm[kk] = ni;
            }
        }
        else
        {
            std::swap (c.prevRe, c.prev2Re);
            std::swap (c.prevIm, c.prev2Im);
            for (int k = 0; k < nb; ++k)
            {
                c.prevRe[(size_t) k] = s[2 * k];
                c.prevIm[(size_t) k] = s[2 * k + 1];
            }
            if (c.seen < 2)
                ++c.seen;
        }

        // PV_MagSmear: each bin's magnitude becomes the average within +/- bins, its phase kept
        const int b = bins;
        if (b > 0)
        {
            c.prefix[0] = 0.0;
            for (int k = 0; k < nb; ++k)
            {
                const float re = s[2 * k], im = s[2 * k + 1];
                c.mag[(size_t) k] = std::sqrt (re * re + im * im);
                c.prefix[(size_t) k + 1] = c.prefix[(size_t) k] + c.mag[(size_t) k];
            }
        }

        for (int k = 0; k < nb; ++k)
        {
            const auto kk = (size_t) k;
            const float re = s[2 * k], im = s[2 * k + 1];
            const float fre = hold ? c.heldRe[kk] : re, fim = hold ? c.heldIm[kk] : im;
            float sre = re, sim = im;
            if (b > 0)
            {
                const int lo = juce::jmax (0, k - b), hi = juce::jmin (nb - 1, k + b);
                const float m = (float) ((c.prefix[(size_t) hi + 1] - c.prefix[(size_t) lo]) / (hi - lo + 1));
                const float g = c.mag[kk] > 1.0e-20f ? m / c.mag[kk] : 0.0f;
                sre = re * g;
                sim = im * g;
            }
            s[2 * k] = gFreeze * fre + gSmear * sre;
            s[2 * k + 1] = gFreeze * fim + gSmear * sim;
        }
        s[1] = 0.0f;                 // DC and Nyquist are real
        s[2 * (nb - 1) + 1] = 0.0f;
        for (int k = 1; k < nb - 1; ++k)   // negative frequencies: conjugates
        {
            s[2 * (N - k)] = s[2 * k];
            s[2 * (N - k) + 1] = -s[2 * k + 1];
        }
        f.performRealOnlyInverseTransform (s);

        for (int i = 0; i < N; ++i)
            c.acc[(size_t) i] += s[i] * w[(size_t) i];
        std::memcpy (c.outQ.data(), c.acc.data(), sizeof (float) * (size_t) hop);
        std::memmove (c.acc.data(), c.acc.data() + hop, sizeof (float) * (size_t) (N - hop));
        std::fill (c.acc.begin() + (N - hop), c.acc.begin() + N, 0.0f);
    }

    mplus::SteppedParameter *size = nullptr, *freeze = nullptr, *smear = nullptr;
    juce::AudioParameterFloat *blend = nullptr, *mix = nullptr, *output = nullptr;
    std::vector<juce::RangedAudioParameter*> params;
    std::vector<std::unique_ptr<juce::dsp::FFT>> ffts;
    std::vector<std::vector<float>> windows;
    std::array<Channel, 2> chans;
    int curOrder = 11, bins = 0;
    bool frz = false;
    float gFreeze = 1.0f, gSmear = 0.0f, smoothedOut = 1.0f;
    static constexpr int chunk = 32;
    mplus::Transport transport;
    mplus::Lfos lfos;
};

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new SpectralProcessor(); }
