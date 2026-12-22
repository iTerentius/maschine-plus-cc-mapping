# 2. Install the CC Bridge app

## Mac (Apple Silicon)

1. Open **CC Bridge-0.2.0-arm64.dmg** and drag **CC Bridge** into **Applications**.
2. Open **CC Bridge** from Applications. The first time, macOS stops it, because the app isn't
   from the App Store or a registered Apple developer:
   - Click **Done** (not "Move to Trash").
   - Open **System Settings › Privacy & Security**, scroll down to the message about
     "CC Bridge", and click **Open Anyway**. Confirm with your Mac password or Touch ID.
   - From now on it opens normally.
3. When macOS asks whether CC Bridge may **find devices on your local network**, click **Allow**.
   Without that, it can't see the Maschine+.

## Linux

Make **CC Bridge-0.2.0.AppImage** executable (in a file manager: Properties › Permissions › "Allow
executing", or `chmod +x`) and double-click it.

## First start: setup

Switch on the Maschine+ and connect it by USB cable, or make sure it's on the same Wi-Fi. Start
CC Bridge. It looks for the Maschine+ and opens **Setup**, a checklist:

1. **Maschine+ with MCP Server on**: ✓ once it's found.
2. **Advanced features unlocked**: ✓ if you did step 1 of the setup guide.
3. **SSH login**: type the **root password** you wrote down and click **Connect**. The app uses it
   once to set up its own login; it doesn't store the password.
4. **CC Bridge on the Maschine+**: click **Install**. The app copies the plug-in and the
   *CC Control* group to the SD card and has Maschine find the plug-in (about 15 seconds).

If the last step says **Restart the Maschine+**, switch it off and on again. That's needed after an
update, because Maschine keeps using the old plug-in until it restarts.

## Using it, per project

Mappings belong to a project: each project has its own list of which CC turns which knob.

1. On the Maschine+, open your project (and save it once, so it has a name).
2. In CC Bridge, open **Mappings**. It shows the project that's open on the Maschine+.
3. Click **Add CC Control group**. This adds a silent group with the CC Bridge plug-in to your
   project: that's what hears your CCs. Choose the **MIDI channel** your CCs will come on, for
   example channel 16. A channel of its own keeps your other MIDI from reaching it.
4. Under **Add a mapping**, click **Browse project**, then the group, the chain (a sound, or the
   group's own chain for effects on the whole group), the slot, and finally the **parameter**.
5. Check the **CC** number the app suggests (or type another), click **Add**.
6. Click **Save to Maschine+**. The plug-in picks the change up within a few seconds.
7. With the Maschine+ on a USB cable, **Test** sweeps the CC up and down and puts the knob back,
   so you can hear it work.
8. **Save the project on the Maschine+**, so the CC Control group stays in it.

Now send those CCs on that channel from your Deluge, controller or software, to the Maschine+.

**Your edits are kept on this computer** as you make them, per project. Switching tabs or
projects, or closing the app, loses nothing: when you come back to a project with edits that
aren't on the Maschine+ yet, the app brings them back and says so. Next to **Save to Maschine+**:

- **Pull from Maschine+** replaces what's on screen with what's saved on the Maschine+.
- **Export…** and **Import…** save and open mapping files anywhere, to keep sets or share them.
- **Copy from another project…** brings in another project's mappings, for example after you
  saved a project under a new name. The app checks every mapping against the project and marks any
  whose knob is now something else.

**Range** lets a CC cover only part of a knob: 0 – 0.8 means CC 127 turns it to 80 %, handy for
feedback or resonance that gets harsh at the top. **⇅** swaps the two ends, so the parameter goes
down as the CC goes up.

### Macros: one knob, several parameters

Give a second parameter a CC that's already used (or click **+ Target** on a mapping, then pick
it) and that CC becomes a **macro**: the mappings show together under one header where you can
name it. Each target has its own **range**, and a **zone**: the part of the knob's travel (CC
values) it moves over. Below its zone a target stays at the first value of its range, above it at
the second. For example, on one knob:

| Target | Range | Zone | What the knob does |
|---|---|---|---|
| Cutoff | 0.2 – 0.9 | 0 – 63 | first half: opens the filter |
| Drive | 0 – 0.6 | 64 – 127 | second half: adds drive, the filter stays open |
| Volume | 0.8 – 0.5 | 0 – 127 | all the way: comes down a little to make up for the drive |

**Try** on the macro's header sends the CC like a knob would (Maschine+ on USB, mappings saved),
so you can feel the zones. The parameters really move. **Test** sweeps it and puts every target
back. Targets in the same plug-in slot move together, in one update.

Grab records a macro too: each target gets its own modulation, with its zone and range.

## Grab: turn what you play into Maschine patterns

The **Grab** tab records nothing in Maschine. It listens on this computer to what you play (a
Deluge, Norns, SuperCollider, Strudel) and, when you press **Grab**, writes the last few bars into
the open project as new patterns of exactly that length. They can then be played from scenes or
arranged, with nothing else connected.

1. **Inputs:** tick **listen** for the port your instrument comes in on. If the instrument is
   plugged into this computer rather than into the Maschine+, also tick **pass to Maschine+** so
   you hear it while you play.
2. **Where each channel goes:** add a row per MIDI channel. **Automatic** (the default) does
   what the Maschine+ does with that channel live, read from the project's MIDI routing: a sound
   with its own MIDI input on that channel gets the notes at their pitch; a group on its default
   input gets them as pad hits, each pad at its own pitch, with pad 1 on the group's **Start
   Note**; in keyboard mode they go at their pitch to the focused sound. The plan under the rows
   shows what each channel will do. The app can't read a group's Start Note: if you changed it on
   the Maschine+ from 36 (C1), type the same number next to that group. **Choose…** picks a group
   and either pads or one sound by hand.
3. Play. The channel buttons light up for the channels arriving.
4. Pick the number of bars and press **Grab**. **Check first** shows what would be written
   without writing it.

Where the bar lines come from (shown under the options):

- **MIDI clock** with a Start, on any input you listen to: the Deluge as clock master, for
  example, or the Maschine+ sending clock. Bar 1 is where Start was pressed.
- **The Maschine+ playhead** while it plays (when it's the master, or synced by Link or clock).
- Otherwise **free**: the Maschine+ tempo, and bar 1 starts at the first note you played.

With clock or the playhead, Grab takes the last complete bars. Pressed after the first beat of a
bar, it waits for that bar to end, so press it as the loop comes round. Controller moves (CC,
pitch bend) come along for single-sound rows.

**Knob moves:** with *knob moves (mapped CCs) as modulation* ticked, CCs that are mapped in the
Mappings tab (and arrive on the CC Control group's channel) are written into the new pattern as
Maschine modulation of the mapped parameter, as if you had recorded the knob on the Maschine+
(AUTO). Maschine keeps one value per Pattern Editor step (1/16 by default), relative to where the
knob is when you grab. From Strudel, send the CC on its own line, sampled per step, for example
`$: ccn(21).ccv(sine.segment(16)).midi('CC Bridge')`: on the note line it only changes with each note.

**Put it in:** *a new scene* makes a scene with the new patterns (Maschine switches to the Idea
Space); *the current scene* swaps them in there; *no scene* only adds the patterns. Grab only ever
adds patterns and scenes, and each step can be undone on the Maschine+.

## What MIDI can and can't do

**One channel, up to 128 CCs, anywhere in the project.**

- All your CCs come in on **one control channel**: the one you chose for the CC Control group.
  Maschine hands every message to the plug-in as channel 1, so it can't tell channels apart; the
  CC Control group's channel setting is what decides which MIDI gets through.
- Each CC can point at **any group, the group's own chain or any of its sounds, any slot, any
  automatable parameter**. One channel can drive instruments and effects in every group at once:
  CC 21 → Phasis feedback on group 1, CC 22 → a filter cutoff on a sound in group 2, and so on.
- **One CC can move several knobs**: a macro (see above). Each target has its own range and
  zone.
- **Not the master chain**, yet: only groups and sounds.
- In practice about **110 CCs** are free. The app's suggestions skip numbers other gear reacts to:
  0 and 32 (bank select), 1, 2, 7, 10, 11, 64–67 (pedals) and 120–127 (channel mode). Don't use
  120–127 even by hand.
- **Only CC** is mapped. Notes, pitch bend and aftertouch show up in the Log and do nothing else.

**Speed.** Each mapping updates at most 20 times a second (the `rate` setting in `mappings.txt`),
sending only the newest value, so very fast sweeps can sound a little stepped. Updates go one after
another at about 9 ms each, roughly 100 a second in total: about **five CCs sweeping at the same
time** is the most before moves get coarser. Occasional moves on many CCs are no problem.

**Side effects.** Every update is an undo step, and the project shows unsaved changes after any CC
moves. Save before you play.

**Why the CC Control group.** Maschine sends MIDI only to the instrument in a sound's first slot,
never to effects, and its own modules don't respond to CC in standalone mode (no MIDI learn). The
group holds the plug-in as that instrument; the plug-in turns each CC into a parameter change.

## If something doesn't work

- **Log** shows the last lines the plug-in wrote: every CC that arrived and what it did. If no CCs
  appear there, check the CC Control group's channel and that your device sends to the Maschine+.
- **"Restart the Maschine+"**: needed after installing or updating; switch it off and on.
- **"The password was not accepted"**: use the root password from the SSH Access screen. Lost it?
  Switching SSH Access off and on again on the Maschine+ should show a new one.
- **After a factory reset or reflash**: click **Forget device key** under SSH login, then
  **Connect** with the new password, and **Install** again.
- **A mapping says its knob is something else now**: the project changed (an effect moved to
  another slot). Remove the mapping and pick the parameter again.
- **Renamed the project (Save As)?** Mappings are stored under the project's name, so the new name
  starts with none: use **Copy from another project…** and pick the old name, then save.
- **Test is greyed out**: it needs the Maschine+ on a USB cable. Over Wi-Fi there's no MIDI to the
  Maschine+; everything else works.
