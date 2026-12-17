#include "PluginProcessor.h"

juce::AudioProcessor::BusesProperties CCBridgeProcessor::buses()
{
   #if CCBRIDGE_INSTRUMENT
    return BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true);
   #else
    return BusesProperties()
        .withInput ("Input", juce::AudioChannelSet::stereo(), true)
        .withOutput ("Output", juce::AudioChannelSet::stereo(), true);
   #endif
}

CCBridgeProcessor::CCBridgeProcessor()
    : juce::AudioProcessor (buses()), bridge (CCBRIDGE_INSTRUMENT ? "instrument" : "effect")
{
}

bool CCBridgeProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto& out = layouts.getMainOutputChannelSet();
    if (out != juce::AudioChannelSet::stereo() && out != juce::AudioChannelSet::mono()) return false;
   #if ! CCBRIDGE_INSTRUMENT
    if (layouts.getMainInputChannelSet() != out) return false;
   #endif
    return true;
}

void CCBridgeProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    juce::ScopedNoDenormals noDenormals;

   #if CCBRIDGE_INSTRUMENT
    buffer.clear();
   #else
    // Effect: in-place processing, so the audio is already in the buffer; clear only extra outputs.
    for (int ch = getTotalNumInputChannels(); ch < getTotalNumOutputChannels(); ++ch)
        buffer.clear (ch, 0, buffer.getNumSamples());
   #endif

    for (const auto meta : midi)
    {
        const auto* d = meta.data;
        if (meta.numBytes >= 1 && (d[0] & 0xF0) != 0xF0) // channel messages only
            bridge.push (d[0], meta.numBytes > 1 ? d[1] : 0, meta.numBytes > 2 ? d[2] : 0);
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new CCBridgeProcessor();
}
