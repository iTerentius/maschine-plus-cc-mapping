# maschine-plus

Tools for driving a Maschine+ (firmware 2.4.0+, Maschine 3.7.3) through its MCP server, as the
sound engine and stem renderer of a Deluge-centred standalone rig.

- `app/`: **CC Bridge app** (Mac, Linux): sets up the bridge on a Maschine+, edits per-project
  CC mappings and **macros** (one knob, several parameters, each over its own part of the knob),
  and **Grab** turns the last N bars played on any MIDI input into exact-length
  Maschine patterns. For players: [docs/1-set-up-your-maschine-plus.md](docs/1-set-up-your-maschine-plus.md),
  [docs/2-install-the-cc-bridge-app.md](docs/2-install-the-cc-bridge-app.md).
- `mapper/`: **CC Mapper**, a small React app that maps MIDI CC lanes onto Maschine parameters and
  writes them into a pattern as Maschine modulation.
- `vst/`: **CC Bridge Inst**, the VST3 on the Maschine+ that turns incoming CCs into parameter
  changes through the device's own MCP server. See `vst/README.md`.
- `fx/`: **MPlus FX**, effect plug-ins ported from SuperCollider (Greyhole, Crumb, Shimmer,
  PitchGate), written in Faust and built as Maschine+ VST3s. See `fx/README.md`.
- `sc/cc-bridge-test.scd`: SuperCollider snippet that drives the bridge (CC 21 -> Phasis Feedback).
- `tools/mcpcall.sh`: call one MCP tool from the shell.
- `NOTES.md`: what has been found out about the device so far.
- `reference/builtin-3.7.3/`: the built-in Lua scripts and skin, exported from the device. Git-ignored.

## The CC Mapper

Standalone Maschine has no MIDI learn, and nothing on the device maps CC to parameters. So the
mapper works offline: compose on the Deluge with CC automation, export the song to MIDI with
[`deluge_to_midi.py`](../deluge-xml-midi-transform/deluge_to_midi.py), and the mapper turns each
mapped CC lane into Maschine modulation, which reaches any automatable parameter, internal modules
and effects included. Stems rendered with `export_audio` then carry the automation.

```
cd mapper && npm install && npm run dev
```

Open the address Vite prints, connect (the **USB address** button fills in `192.168.99.1`, for a
Maschine+ on a USB cable; **Network address** uses `maschine-plus.local`), then:

1. **Mappings**: browse the open project and click a parameter, or write them as text.
2. **Write**: load a `tracks/*.mid` from `deluge_to_midi.py`, pick the pattern each group gets,
   **Preview**, then **Write to Maschine**.

Mappings are kept in the browser and can be downloaded and opened as a text file, one per line:

```
# channel, CC → group / sound / chain slot / parameter page / knob / name [value at CC 0..value at CC 127]
ch 1 cc 74 -> group 2 / sound * / slot 1 / page 6 / knob 3 / "Cutoff" [0.2..0.8]
cc 1 -> group 1 / slot 2 / "Mix"
```

- Numbers start at 1, as on the device. `sound *` means every sound of the group that has the
  parameter. No `sound` part means the group's own chain.
- Parameter names repeat (a Sampler has four "Cutoff"s, two on one page), so the picker always
  fills in page and knob. The name is then a check: if that knob is now something else, the mapping
  is skipped and the preview says so.
- Parameter pages change with the module's settings. A Sampler with its filter off has no filter
  cutoff to map.

How CC becomes modulation: Maschine modulation is one value per Pattern Editor step (the step grid
in the device's note settings, 1/16 by default), an offset from -1 to 1 added to the knob. The
mapper holds each CC value for its step from the lane's first event to the end of the pattern, as
`offset = (min + cc/127 * (max - min)) - knob value now`. So the result is right for the knob
position at the time of writing; move the knob later and the curve moves with it. A finer step grid
gives smoother curves.

Writing focuses the chosen pattern of each group and adds one undo step per parameter.

The device's MCP server has no authentication: anything on the same network can drive it. Turn
MCP Server off when you're done.
