# Maschine+ findings

Device as tested 2026-12-16: firmware 2.4.0, Maschine 3.7.3 (R0), Yocto Linux 5.15 PREEMPT_RT, x86-64.

## Connecting

- Over USB the Maschine+ is a USB network device: `192.168.99.1` (host side `eth1`, also
  `maschine-plus.local`) and a second link at `192.168.199.1`. Both serve SSH and MCP, so no
  network is needed.
- MCP: Streamable HTTP at `http://<device>:3019/mcp`, no authentication. It answers CORS preflights
  (reflects the Origin, exposes `Mcp-Session-Id`), so a browser page can call it directly.
- Registered in Claude Code: `claude mcp add --scope user --transport http maschine http://192.168.99.1:3019/mcp`.
- SSH: `root@192.168.99.1`, OpenSSH 8.9. `ssh-copy-id` needs a TTY for the password; from a
  non-interactive shell, use `SSH_ASKPASS` with `SSH_ASKPASS_REQUIRE=force`.

## MCP server

117 tools (`tools/list`). Beyond the usual project, pattern, scene, notes and parameter tools:

- `export_hardware_resources`, `set_custom_resources`, `reload_hardware_scripts`: Custom Resources
  (Lua scripts and skin) EXPORT / switch / RELOAD.
- `list_custom_vsts`, `rescan_custom_vsts`, `set_custom_vsts`: Custom VSTs.
- `get_hardware_screenshot`, `get_open_dialog`, `press_dialog_button`.
- `get_performance`, `set_performance`, `store_performance_data`: CPU load, thread count, recorder.
- `install_product`, `uninstall_product`, `list_products`.

Nothing maps MIDI CC to parameters. `add_midi_events` writes CC into patterns, sent to the
sound's plug-in. `add_modulation` writes Maschine modulation: one value per step, an offset
-1..1, addressed by name or by `page_index` + `parameter_index`.

`get_parameters` lists only the parameters of the current module settings (a Sampler with its
filter off has no filter cutoff), and names repeat: Sampler has "Cutoff" at page 4 knob 6,
page 5 knob 6, page 6 knob 3 and page 6 knob 6. Each parameter has `automatable`.

## Lua hardware scripts (open question 1)

Export: 1213 files to `/run/media/mmcblk0p1/Native Instruments/Maschine Resources/Built-in/3.7.3`
(448 `.lua`). The Maschine+ controller is `Scripts/Maschine/MaschineMH1071/`.

- No MIDI input reaches scripts: no `onMidi`, `onCC` or similar. Entry points are hardware events
  (`onPadEvent`, `onScreenButton`, `onScreenEncoder`, `onWheel`, ...), timers (`onTimer`,
  `onControllerTimer`) and data callbacks (`onDB`, `onStateFlagsChanged`).
- MIDI in scripts is only settings pages and program change recall (`MidiRecallAccess`: Scene,
  Section, Lock). `LearnMaschinePage` is an OK dialog, not MIDI learn.
- Possible workaround, untested: pad LEDs use `App:getStateCache():isNoteOn(index, 0)` (sounds of
  the focused group) and `isNoteOn(note, 1)` (keyboard). If external MIDI notes show up there, a
  timer-polled page could turn notes into parameter changes. Notes only, no CC.
- Lua `io.open` exists (used in `Scripts/Maschine/Tests`).

## Live CC (CC Bridge, vst/)

- The MCP server answers on the device's own `127.0.0.1:3019` (checked with busybox wget over SSH).
- Read calls over USB: 10-42 ms, typically about 20 ms, the same for different tools, so likely
  handled on a regular tick (around 50 a second). The MCP initialize call itself took 3 ms.
- `set_parameter` / `set_parameters`: each parameter change is one undo step; no way to skip it.
- Release image libraries a JUCE VST3 needs are there: libfreetype.so.6, libfontconfig.so.1, glibc 2.35;
  libstdc++ is 6.0.29 (GCC 11), so the plug-in links libstdc++ statically.

### On-device test, 2026-12-16 (CC Bridge 0.1.0)

- Custom VSTs scan loads both variants fine. The scan runs each plug-in once in a short-lived process.
- Inside Maschine the plug-in reaches MCP on 127.0.0.1:3019 (connect 1.8-2.8 ms) without blocking anything.
- **Maschine sends MIDI only to the instrument in slot 1, not to effects.** The effect variant in slot 2
  got nothing, not even notes that played the sound. Use **CC Bridge Inst** on its own sound
  (a "CC Control" group).
- MIDI reaches the plug-in on **channel 1** whatever channel it was sent on; a 16-channel probe
  arrived as two ch-1 messages. Choose the control channel with the sound's MIDI input
  (`set_sound_routing` midi_input source/channel), not in mappings.txt.
- Sweep test: 255 CCs over 8 s from the PC (USB MIDI, `/dev/snd/midiC1D0`), all arrived, none dropped.
  125 `set_parameter` calls (rate cap 20/s), median 8.6 ms, p95 14 ms, max 30 ms, 0 failures,
  0 audio overloads, CPU 30% -> 32%. Every call is an undo step.
- `set_parameter` returns `{..., "parameter": {"display", "value", ...}}`.
- Updating a custom VST: rescan + project reload is not enough. Maschine keeps the old `.so`
  mapped (`/proc/778/maps` shows it `(deleted)`); the new build loads after Maschine restarts.
- Confirmed working from SuperCollider (2026-12-17): CC 21 -> Grain Kit Phasis Feedback.

### Bridge limits (summary, 2026-12-17)

- One control channel per project (the CC Control sound's MIDI input); the plug-in sees ch 1 only.
- Mappings reach any group chain or sound chain, any slot, any automatable parameter. Not the
  master chain (the bridge only builds group/sound addresses). One CC may drive several targets.
- Usable CCs: about 110. Avoid 120-127 (channel mode); the app skips 0, 1, 2, 7, 10, 11, 32, 64-67.
- Throughput: set_parameter calls are serial, ~9 ms each, so ~100/s total; at rate 20/s per
  mapping about five CCs can sweep at once at full rate.
- Only CC is mapped; notes, pitch bend and aftertouch are logged only.
