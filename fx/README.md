# MPlus FX: small effect plug-ins for the Maschine+

Effects ported from my SuperCollider setup, built as Linux VST3s the Maschine+ loads as custom VSTs.
Each effect is a Faust `.dsp` file; `Source/FaustFx.cpp` wraps any of them as a plug-in.

| Plug-in | From | What it is |
|---|---|---|
| Greyhole | sc3-plugins `Greyhole` (`~fxDefs[\greyhole]`) | Julian Parker's diffuse delay/reverb; the same Faust code the SC UGen is built from |
| Crumb | `0_startup/_synthdefs/biscuit.scd` | 8-bit crusher modelled on the OTO Biscuit: per-bit On/Off/Inv, 4 FX modes, LP/BP/HP morph filter |
| Shimmer | `~fxg[\shimmer]` (ilfx_cores.scd) | 4-grain pitch shifter like SC's `PitchShift`, plus optional feedback and grain size |
| PitchGate | `~fxg[\pitchGate]` (ilfx_cores.scd) | rhythmic record/replay gate with a pitch glide; Sync locks steps to Maschine's beat |
| Chop | new | 16-step trance gate on Maschine's beat: per-step On/Off, length, attack/release, depth, swing, shift, stereo offset; Mode Volume, Low-pass or High-pass (Off steps close a filter to Cutoff, with Resonance) |
| Spectral | `~fxg[\spectral]` (ilfx_cores.scd) | FFT freeze and smear (PV_Freeze, PV_MagSmear): Size 256-4096, Freeze On/Off (a square LFO on it gives rhythmic freezes), Smear 0-64 bins, Frz/Smear crossfade, Mix, Output. Latency one FFT size, reported to the host; dry is delayed to match. C++ (`Source/Spectral.cpp`) |
| Slicer (instrument) | Zynthian `slicer-patch.scd` | plays the sample library (`User Content`): Pack and Folder knobs pick a folder; each note plays the next file (Seq) or a random one (Rand), sliced, `(note - 60) mod Slices` picks the slice. C++ (`Source/Slicer.cpp`), not Faust |

Each `.dsp` header lists its knob pages and any differences from the SC version.

Every plug-in has two LFO pages after its own controls (`Source/Lfo.h`): Target (any of its
parameters by name; Slicer: all but Pack and Folder), Shape (Sine, Triangle, Saw Up/Down, Square,
S&H, Smooth), Rate (Free at Free Hz, or synced: 4 bars .. 1/32, triplets, dotted), Depth (+/- knob
travel around the knob's position), Phase, Polarity (+/- or +), Seed. Stepped targets step, so a
square on Reverse or a Bit switch flips it in time. The random shapes repeat every 16 cycles, so a
synced pattern is the same on every loop. Parameters update every 32 samples. Blank knobs pad the
plug-in's own page so the LFOs start on a page of their own.

Slicer's Play: One-shot (whole slice, note-offs ignored), Gate (until note-off or slice end), Loop
(repeats the slice while held, 5 ms crossfade at the loop point). Rate, Reverse, Amp, Pan and Spread
act on sounding notes too.

Slicer loads a folder in the background when Pack or Folder changes (only once Maschine starts it
for playback, never during the plug-in scan), up to 256 MB of audio per folder. Projects remember
pack and folder by name. Its log is `Native Instruments/CC Bridge/slicer.log`. To test it off the
device, point `MPLUS_SLICER_ROOT` at a folder of packs.

## Build

```
./build.sh          # Docker: Ubuntu 22.04 (glibc 2.35, like the device) + Faust; bundles land in dist/
```

The script prints what each `.so` needs from the device; it should be glibc ≤ 2.35, no GLIBCXX
(libstdc++ is linked in) and only libraries the device has (freetype, fontconfig, libc, libm).

## Install

```
tar -C dist -cf - *.vst3 | ssh root@192.168.99.1 'tar -C "/run/media/mmcblk0p1/Native Instruments/VST" -xf -'
tools/mcpcall.sh rescan_custom_vsts '{}'      # from the repo root
```

Restart the Maschine+ afterwards: its plug-in menu only refreshes on boot, and a plug-in already in
use keeps the old `.so` until then. They appear under VST3 › MPlus Tools as effects.

Maschine stores a plug-in's parameter names in the project. When an update renames a parameter or
fills a blank spacer slot, saved projects show garbage names in those slots. Fix: add the plug-in
again, copy the settings across and remove the old copy. Newly added copies are fine.

## Writing a new effect

Add `dsp/<name>.dsp` and a line `add_faust_fx(<Target> "<Name>" <4-char code> <name>.dsp <category>)`
to `CMakeLists.txt`. The wrapper turns the Faust UI into parameters:

- `[NN]` in a label orders the controls; Maschine pages them 8 at a time.
- `[unit:Hz]`, `[unit:s]`, `[unit:st]` show units; `[scale:log]` makes the knob logarithmic.
- `nentry` with `[style:menu{'A':0;'B':1}]` becomes a stepped control showing the names; any
  control with whole-number min, max and step is stepped, so Maschine's knobs click through it.
- Sliders tagged `[host:bpm]`, `[host:beat]` or `[host:playing]` are filled from Maschine's transport
  each block instead of becoming knobs (see `pitchgate.dsp`).

## Test

```
cmake -S . -B build-host -DMPLUSFX_HOST=ON && cmake --build build-host --target fx_host   # inside the build image
fx_host dist/Crumb.vst3 out.wav mode=1 delaytime=0.125     # param=value by name, in the knob's units
```

`fx_host` loads the bundle like a host does, lists parameters, checks state save/restore, renders a
test signal, reports NaN/silence and CPU. It is linked statically enough to run on the Maschine+ too
(`/lib/ld-linux-x86-64.so.2 /tmp/fx_host …`), which measures CPU on the device's Atom.
On the device (44.1 kHz, one core, one LFO running): Greyhole 7%, Crumb 4%, Shimmer 2.3%,
PitchGate 1.4%, Chop 1.4%, Slicer 0.3-1.8% depending on voices, Spectral about 2-2.5% (measured
with a project playing, as 1.5x Chop at the same time).
`FX_SIGNAL=dc` feeds a constant 0.5 instead of the test signal, so the output shows a gate's shape.
