# CC Bridge app

Electron app that sets up the CC Bridge plug-in on a Maschine+ and edits its per-project mappings.
User guides: [../docs](../docs).

- `electron/`: main process. `device.ts` does the device work: SSH through the system's own
  OpenSSH client (no native modules), the install, mapping files. `mcp.ts` is the MCP client.
  `preload.ts` is the fixed API the window gets (`window.ccbridge`).
- `src/`: the window (React). `Setup.tsx` (checklist + install), `Mappings.tsx` (per project),
  `Picker.tsx` and `mapping.ts` shared with `../mapper`.
- `resources/`: shipped inside the app: `CC Bridge Inst.vst3` (copied from `../vst/dist` by
  `npm run resources`, git-ignored) and `CC Control.mxgrp` (the group file saved on a Maschine+).

The app keeps its own SSH key and known_hosts in its user-data folder; the device's root password
is used once, to install that key.

## Develop

```
npm install
npm run dev          # Vite + Electron with hot reload
```

## Build

The plug-in is built on Linux with Docker: `../vst/build.sh`. Then:

```
npm run dist:linux   # on Linux: release/CC Bridge-<version>.AppImage
npm run dist:mac     # on a Mac: release/CC Bridge-<version>-arm64.dmg and .zip
```

The Mac build is ad-hoc signed (`mac.identity: "-"`), without hardened runtime: a valid signature
without an Apple Developer account, so macOS offers **Open Anyway** for it instead of calling it
damaged. Notarizing would need an account ($99/year) and removes that step.

To build on the Mac from this machine, copy the tree without build output, then build there:

```
rsync -a --exclude node_modules --exclude 'app/release' --exclude 'app/dist' --exclude 'app/dist-electron' \
  --exclude 'vst/build*' --exclude reference --exclude .git ./ mac:code/maschine-plus/
ssh mac 'cd ~/code/maschine-plus/app && npm ci && npm run dist:mac'
```

## Test mode

`CCBRIDGE_SHOTS=steps.json` runs the app with a hidden window, runs the steps and quits:

```json
[{ "wait": 5000 }, { "js": "document.body.innerText" }, { "shot": "/tmp/start.png" }]
```

## Notes

- One Maschine+ on a USB cable answers on 192.168.99.1, 192.168.199.1 and maschine-plus.local;
  the app tries them in that order and takes the first.
- Test sweeps go through Web MIDI where it lists the Maschine+ (macOS); Chromium's Web MIDI on
  Linux doesn't list USB devices, so there the main process writes to `/dev/snd/midiC<card>D0`.
- Mapping file names follow JUCE's `createLegalFileName` (trimmed), exactly as the plug-in does.
