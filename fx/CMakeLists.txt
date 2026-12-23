cmake_minimum_required(VERSION 3.22)
project(MPlusFX VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# JUCE checkout (build.sh mounts ~/code/JUCE at /juce).
set(JUCE_DIR "/juce" CACHE PATH "Path to JUCE")
add_subdirectory(${JUCE_DIR} juce)

find_program(FAUST faust REQUIRED)

# One stereo effect plug-in from dsp/<dsp>: Faust turns it into a C++ class, Source/FaustFx.cpp
# wraps the class. code: a 4-character plug-in code, unique among MPlus Tools plug-ins.
function(add_faust_fx target name code dsp)
    set(gen "${CMAKE_CURRENT_BINARY_DIR}/gen/${target}Dsp.h")
    add_custom_command(OUTPUT "${gen}"
        COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_CURRENT_BINARY_DIR}/gen"
        COMMAND ${FAUST} -i -a "${CMAKE_CURRENT_SOURCE_DIR}/faust/arch.cpp" -cn ${target}Dsp
                -o "${gen}" "${CMAKE_CURRENT_SOURCE_DIR}/dsp/${dsp}"
        DEPENDS "dsp/${dsp}" faust/arch.cpp
        COMMENT "Faust: ${dsp}")

    juce_add_plugin(${target}
        PRODUCT_NAME "${name}"
        COMPANY_NAME "MPlus Tools"
        BUNDLE_ID "local.mplustools.${target}"
        PLUGIN_MANUFACTURER_CODE Mplt
        PLUGIN_CODE ${code}
        IS_SYNTH FALSE
        NEEDS_MIDI_INPUT FALSE
        NEEDS_MIDI_OUTPUT FALSE
        COPY_PLUGIN_AFTER_BUILD FALSE
        FORMATS VST3
        VST3_CATEGORIES Fx ${ARGN})

    target_sources(${target} PRIVATE Source/FaustFx.cpp "${gen}")
    target_include_directories(${target} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/gen")
    target_compile_definitions(${target} PUBLIC
        FAUST_HEADER="${target}Dsp.h"
        FAUST_CLASS=${target}Dsp
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0)
    target_link_libraries(${target} PRIVATE juce::juce_audio_processors
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
    # The device has GCC 11's libstdc++ (6.0.29); link ours in so newer symbols can't stop loading.
    target_link_options(${target}_VST3 PRIVATE -static-libstdc++ -static-libgcc)
endfunction()

add_faust_fx(Greyhole "Greyhole" Grhl greyhole.dsp Reverb)
add_faust_fx(Crumb "Crumb" Crmb crumb.dsp Distortion)
add_faust_fx(Shimmer "Shimmer" Shmr shimmer.dsp "Pitch Shift")
add_faust_fx(PitchGate "PitchGate" Ptgt pitchgate.dsp "Pitch Shift")
add_faust_fx(Chop "Chop" Chop chop.dsp Modulation)

# Slicer: sample-folder slicer instrument (C++, not Faust; see Source/Slicer.cpp).
juce_add_plugin(Slicer
    PRODUCT_NAME "Slicer"
    COMPANY_NAME "MPlus Tools"
    BUNDLE_ID "local.mplustools.Slicer"
    PLUGIN_MANUFACTURER_CODE Mplt
    PLUGIN_CODE Slcr
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    COPY_PLUGIN_AFTER_BUILD FALSE
    FORMATS VST3
    VST3_CATEGORIES Instrument Sampler)
target_sources(Slicer PRIVATE Source/Slicer.cpp)
target_compile_definitions(Slicer PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
target_link_libraries(Slicer PRIVATE juce::juce_audio_processors juce::juce_audio_formats
    PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_link_options(Slicer_VST3 PRIVATE -static-libstdc++ -static-libgcc)

# Spectral: FFT freeze/smear effect (C++, needs an FFT; see Source/Spectral.cpp).
juce_add_plugin(Spectral
    PRODUCT_NAME "Spectral"
    COMPANY_NAME "MPlus Tools"
    BUNDLE_ID "local.mplustools.Spectral"
    PLUGIN_MANUFACTURER_CODE Mplt
    PLUGIN_CODE Spct
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    COPY_PLUGIN_AFTER_BUILD FALSE
    FORMATS VST3
    VST3_CATEGORIES Fx Spatial)
target_sources(Spectral PRIVATE Source/Spectral.cpp)
target_compile_definitions(Spectral PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
target_link_libraries(Spectral PRIVATE juce::juce_audio_processors juce::juce_dsp
    PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_link_options(Spectral_VST3 PRIVATE -static-libstdc++ -static-libgcc)

# Test host: loads a built VST3, checks parameters and state, renders and times it
# (cmake -DMPLUSFX_HOST=ON; see tests/host.cpp).
option(MPLUSFX_HOST "Build fx_host" OFF)
if(MPLUSFX_HOST)
    juce_add_console_app(fx_host PRODUCT_NAME "fx_host")
    target_sources(fx_host PRIVATE tests/host.cpp)
    target_compile_definitions(fx_host PRIVATE JUCE_PLUGINHOST_VST3=1 JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0)
    target_link_libraries(fx_host PRIVATE juce::juce_audio_processors juce::juce_audio_formats
        PUBLIC juce::juce_recommended_config_flags)
    target_link_options(fx_host PRIVATE -static-libstdc++ -static-libgcc)   # so it also runs on the Maschine+
endif()
