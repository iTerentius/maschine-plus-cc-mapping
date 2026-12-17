#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "Bridge.h"

// No sound of its own: the effect passes audio through untouched, the instrument outputs silence.
// processBlock only copies MIDI into the bridge's queue.
class CCBridgeProcessor : public juce::AudioProcessor
{
public:
    CCBridgeProcessor();

    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout&) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using juce::AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 0.0; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}

private:
    static BusesProperties buses();
    Bridge bridge;
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (CCBridgeProcessor)
};
