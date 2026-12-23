# To do

- **App, Mappings: say why Test is off.** Over Wi-Fi there's no MIDI path to the Maschine+ (MIDI
  only goes over its USB port and 5-pin jacks), so Test is disabled with only a tooltip. Show a
  visible line instead: "Test needs the Maschine+ on a USB cable (Wi-Fi carries no MIDI)".
  Maybe: a Preview that moves the knob through MCP when there's no MIDI.
- **App: learn mode.** "Learn" button that fills in the CC number from the newest CC in bridge.log.
- **Bridge: master chain.** Mappings can only address group and sound chains.
- **Bridge: soft takeover**, so a knob doesn't jump a parameter another source is moving.
- **Bridge: per-channel mappings** (a channel setting per plug-in instance), if separate CC ranges
  per Deluge channel turn out to be too limiting.

## Ideas (2026-12-18, ranked by the user's interest)

- **App: Ableton Link switch.** One toggle (`set_system_settings` `link_enabled`), so there's no
  hunting for it on the device. Quick win.
- **Bridge: macros.** Built (2026-12-20, bridge 0.3.0 / app 0.4.0): mappings sharing a CC, each with
  a range and a zone of the knob's travel; one `set_parameters` per slot; named and tried in the
  Mappings tab; Grab applies zones. Tested against a fake MCP server, not yet on the device.
  Maybe later: curves per target.
- **Bridge: snapshot recall by CC** (`recall_parameter_snapshot`, morph via
  `set_perform_settings`), like Zynthian snapshots. Plus generated snapshot banks from the app.
- **Clips → Maschine patterns, standalone** (the user's main wish). **Capture is built: the Grab
  tab.** Working (user-confirmed 2026-12-18: Strudel → kit grab). Still to do: Deluge song import,
  Strudel export; untested: CC/pitch bend capture, synth (at-pitch) routes, Deluge clock. Make clips the Deluge way
  (Deluge, Strudel, SC, Norns) and end up with Maschine patterns of an exact length that are live
  playable in Idea Space scenes and arrangeable as sections, with no live recording. Write them
  directly (`create_pattern`, pattern length, `add_notes`, `add_midi_events`, `add_modulation`,
  `set_scene`, `create_section`) instead of recording. Possible sources:
  - capture: the app listens to MIDI from the source for N bars at the transport's tempo and writes
    the pattern, quantised to the bar, so the length is always right
  - Deluge song XML from its SD card (see ~/code/deluge-xml-midi-transform): every clip → a
    pattern, every Deluge section → a scene
  - Strudel: query a pattern's events for N cycles and send them
- **Record knob moves into patterns**: built into Grab (mapped CCs → modulation per step). Untested on
  the device beyond a dry run.
- **App: render stems** per scene and group (`export_audio`), copied back over SSH. It changes the
  focus on the device, so not while playing.
- **App: project setup script** (new project, kits, CC Control, tempo, scale, routing).
- **App: device screen** (`get_hardware_screenshot`) and CPU warning (`get_performance`).
- **Strudel in the browser → MCP directly** (CORS is open): for quick experiments, slow changes only.

## MPlus FX ideas (2026-12-22)

Chop (step gate), the user's take:
- ~~**Filter mode**~~: done 2026-12-23 (Mode Volume / Low-pass / High-pass, Cutoff, Resonance on page 4).
- Per-step level (accents): not wanted for now. Binary steps are easier, and Attack/Release/Depth
  already smooth them.
- Per-step probability: maybe later. The user usually avoids randomness until they want it, so
  it should default to off (100%).

Modulation:
- LFOs in CC Bridge that drive macros directly (no CC needed), so one LFO can move parameters of
  any plug-in, NI ones included. Limits: every MCP change is an undo step and the bridge rate-limits
  per slot, so slow or rhythmic shapes (synced square, S&H, 1/8 steps) rather than fast wobbles.
  Today the same works from Strudel: a CC pattern on a macro's CC.

Other effects, not started:
- ~~Spectral freeze/smear~~: done 2026-12-23 (`fx/Source/Spectral.cpp`). Possible extras from SuperDirt's
  spectral set: bin shift, brick-wall high/low, scramble, comb.
- Stutter (`~fxg[\stutter]`): shares PitchGate's buffer code.
- Untested on the device: whether older projects keep their settings now that stepped controls
  are stepped parameters (2026-12-22); Crumb's one crash when loaded from the hardware browser.
