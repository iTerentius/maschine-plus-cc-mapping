cmake_minimum_required(VERSION 3.22)
project(CCBridge VERSION 0.3.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# JUCE checkout (build.sh mounts ~/code/JUCE at /juce).
set(JUCE_DIR "/juce" CACHE PATH "Path to JUCE")
add_subdirectory(${JUCE_DIR} juce)

# Maschine sends MIDI only to a sound's instrument (slot 1), never to effects, so the bridge ships
# as an instrument: CC Bridge Inst, silent. The effect variant (add_bridge ... FALSE Fx) built and
# loaded fine but never received MIDI.
function(add_bridge target name code is_synth category)
    juce_add_plugin(${target}
        PRODUCT_NAME "${name}"
        COMPANY_NAME "MPlus Tools"
        BUNDLE_ID "local.mplustools.${target}"
        PLUGIN_MANUFACTURER_CODE Mplt
        PLUGIN_CODE ${code}
        IS_SYNTH ${is_synth}
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS FALSE
        COPY_PLUGIN_AFTER_BUILD FALSE
        FORMATS VST3
        VST3_CATEGORIES ${category} Tools)

    target_sources(${target} PRIVATE Source/PluginProcessor.cpp Source/Bridge.cpp Source/Http.cpp)
    target_compile_definitions(${target} PUBLIC
        CCBRIDGE_INSTRUMENT=$<BOOL:${is_synth}>
        CCBRIDGE_VERSION="${PROJECT_VERSION}"
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0)
    target_link_libraries(${target} PRIVATE juce::juce_audio_processors
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
    # The device has GCC 11's libstdc++ (6.0.29); link ours in so newer symbols can't stop loading.
    target_link_options(${target}_VST3 PRIVATE -static-libstdc++ -static-libgcc)
endfunction()

add_bridge(CCBridgeInst "CC Bridge Inst" Ccbi TRUE  Instrument)

# Test program: the bridge without a plug-in host (cmake -DCCBRIDGE_HARNESS=ON).
option(CCBRIDGE_HARNESS "Build bridge_harness" OFF)
if(CCBRIDGE_HARNESS)
    juce_add_console_app(bridge_harness PRODUCT_NAME "bridge_harness")
    target_sources(bridge_harness PRIVATE tests/harness.cpp Source/Bridge.cpp Source/Http.cpp)
    target_compile_definitions(bridge_harness PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0 CCBRIDGE_VERSION="${PROJECT_VERSION}")
    target_link_libraries(bridge_harness PRIVATE juce::juce_core PUBLIC juce::juce_recommended_config_flags)
endif()
