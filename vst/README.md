# CC Bridge (test plug-in)

A VST3 that gives the Maschine+ live external CC control of any Maschine parameter. Maschine
routes MIDI to the plug-in like to any other; the plug-in maps CCs with the CC Mapper's text format
and sets the parameters through Maschine's own MCP server on `localhost:3019`.

It makes no sound of its own. Two variants, to find out which kind Maschine sends MIDI to:

- **CC Bridge**: an effect; audio passes through untouched.
- **CC Bridge Inst**: an instrument; silent.

## How it works

- The audio thread only copies MIDI into a lock-free queue: no locks, no allocation, no I/O.
- A background thread logs the MIDI, matches CCs against `mappings.txt` and calls
  `set_parameter`. It sends only the newest value per mapping, only when it changed, at most
  `rate` times a second (each call is an undo step on the device).
- Before a mapping's first use it checks the target with `get_parameters`: with `page`/`knob`,
  the name has to match what's on that knob, or the mapping is turned off.
- If the MCP server isn't reachable, it retries every 2 seconds and does nothing else.
- Stats (MIDI and CC counts, call times, CPU load and overloads from `get_performance`) go to the
  log every 10 seconds while MIDI arrives.

## Files on the device

`Native Instruments/CC Bridge/` on the SD card (`/run/media/mmcblk0p1/...`):

- `projects/<project name>.txt`: that project's mappings, used whenever that project is open
  (the bridge checks the open project every 2 seconds). Written by the CC Bridge app.
- `mappings.txt`: settings for all projects, and the mappings for projects without a file of
  their own. Written as a template on first load. Files are reread when they change. Same lines as
  the mapper, plus settings:
  ```
  rate 20          # most updates per second, per mapping
  log all          # all | cc | none
  ch 16 cc 74 -> group 1 / sound 1 / slot 1 / page 4 / knob 6 / "Cutoff"
  ```
  `sound *` isn't supported by the bridge yet.
- `bridge.log`: everything the bridge does. Rotated to `bridge.log.1` at 5 MB.

Off the device the files are in `~/.cc-bridge`; `CCBRIDGE_DIR` overrides both.

## Build

```
./build.sh
```

Builds in an Ubuntu 22.04 container (glibc 2.35, like the device) from `~/code/JUCE`
(`JUCE_DIR` overrides), with libstdc++ linked in, and prints what the `.so` files need from the
device. The bundles land in `dist/`.

`bridge_harness` runs the bridge without a plug-in host, against any MCP server
(`host` in mappings.txt):

```
cmake -S . -B build-harness -DCCBRIDGE_HARNESS=ON && cmake --build build-harness --target bridge_harness
CCBRIDGE_DIR=/some/dir build-harness/bridge_harness_artefacts/Release/bridge_harness <seconds> 16:74:64 ...
```

## Install on the Maschine+

1. Copy the bundles to `Native Instruments/VST` on the SD card:
   `tar -C dist -cf - . | ssh root@192.168.99.1 'tar -C "/run/media/mmcblk0p1/Native Instruments/VST" -xf -'`
2. Settings > ADVANCED: Custom VSTs on, then RESCAN (or `set_custom_vsts`, `rescan_custom_vsts`).
   LIST (`list_custom_vsts`) shows what loaded and why anything didn't.
3. Save the project. Load **CC Bridge Inst** on sound 1 of its own group ("CC Control"): Maschine
   sends MIDI only to a sound's instrument, never to effects. Set that sound's MIDI input to the
   control channel, and watch `bridge.log`. A saved group file makes this one drag into any
   project: `Maschine 3/Groups/CC Control.mxgrp`.

MIDI arrives at the plug-in as channel 1 whatever it was sent on, so mapping lines don't need a
channel; the control sound's MIDI input picks it.

### Updating the plug-in

Don't overwrite the `.so` Maschine has loaded: copy the new bundle next to it and move it into
place (the old file stays mapped until it's released). Maschine keeps the old library loaded even
across project loads: the new build runs after Maschine restarts. `/proc/<pid>/maps` shows
`(deleted)` while the old one is still in use.
