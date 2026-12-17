# 1. Set up your Maschine+

CC Bridge lets MIDI CC messages from any device (a Deluge, a MIDI controller, SuperCollider, …)
turn knobs on your Maschine+ live: a filter, a phaser's feedback, a send level. It's a small
plug-in that runs on the Maschine+, plus an app on your computer to set it up and choose what each
CC controls.

Do this once, on the Maschine+ itself.

## You need

- **Maschine+ firmware 2.4.0 or newer.** Update it through Native Access or the Maschine+'s own
  update screen if it's older.
- **An SD card** in the Maschine+. The plug-in and your mapping files live on it.
- **A computer** (Mac, or Linux) on the same Wi-Fi as the Maschine+, or connected to it by its
  USB cable.

## Turn on the advanced features

On the Maschine+: **SETTINGS › SYSTEM**, then press **Button 2 (ADVANCED)**.

1. **UNLOCK** the advanced features.
   Unlocking can't be undone. It doesn't change how the Maschine+ works day to day; it allows the
   switches below.
2. Switch on **MCP Server**. This lets the app (and the plug-in) talk to Maschine.
3. Switch on **SSH Access**. The Maschine+ now shows a **root password, once**.

   **Write the password down now** and keep it somewhere safe, for example in your password
   manager as "Maschine+ root". The app needs it one time, during setup. You'll need it again only
   if the Maschine+ is ever factory reset or reflashed.

You don't need to switch on Custom VSTs or Custom Resources: the app switches on what it needs.
CC Bridge doesn't use scripting (Custom Resources).

## Good to know

- **MCP Server has no password.** Anything on the same network can control Maschine while it's on.
  On your home network that's fine. On a network you don't trust, switch MCP Server off when you're
  done; CC Bridge needs it on to work.
- **Every knob change from CC Bridge is an undo step** on the Maschine+, like turning the knob by
  hand. Save your project before you play; don't count on undo afterwards.

Next: [2. Install the CC Bridge app](2-install-the-cc-bridge-app.md).
