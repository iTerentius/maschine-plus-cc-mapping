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

**Range** lets a CC cover only part of a knob: 0 – 0.8 means CC 127 turns it to 80 %, handy for
feedback or resonance that gets harsh at the top.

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
  starts with none. Add them again, or ask whoever set this up to copy the file.
