// CC Bridge test from SuperCollider: CC 21 -> Grain Kit Phasis Feedback
// Mapping on the device (Native Instruments/CC Bridge/mappings.txt):
//   cc 21 -> group 1 / slot 6 / page 1 / knob 7 / "Feedback"
// The control sound (group 3 "CC Control") listens to all channels for now, so any channel works.
// Run each block with Ctrl+Enter, top to bottom.

// 1. Connect to the Maschine+ (USB MIDI port "MASCHINE Plus MIDI 1")
(
MIDIClient.init;
~dest = MIDIClient.destinations.detect { |e| e.device.containsi("MASCHINE Plus") };
~dest.isNil.if { "Maschine+ MIDI port not found: is it plugged in by USB?".warn };
~mplus = MIDIOut(0);
~mplus.connect(MIDIClient.destinations.indexOf(~dest)); // Linux: connect the out port to the device
~mplus.latency = 0;
~ch = 15;   // MIDI channel 16 (SC counts from 0)
~cc = 21;
~set = { |v| ~mplus.control(~ch, ~cc, v.clip(0, 127).round.asInteger) };
"connected to %".format(~dest.device).postln;
)

// 2. One value: you should hear Phasis feedback jump
~set.(100);
~set.(35);   // back to about where it was (26 %)

// 3. A slow sweep up and down over 8 s, ending at 35
(
Routine {
    (0..127).do { |v| ~set.(v); (4 / 128).wait };
    (127..0).do { |v| ~set.(v); (4 / 128).wait };
    ~set.(35);
    "sweep done".postln;
}.play;
)

// 4. An LFO: 4 s cycle, 20 updates a second (the bridge's rate limit)
(
Tdef(\fb, {
    loop {
        ~set.((sin(thisThread.beats * 2pi / 4) * 0.5 + 0.5) * 127);
        0.05.wait;
    }
}).play;
)
Tdef(\fb).stop; ~set.(35);   // stop and set it back

// Watch what the bridge does, in a terminal:
//   ssh root@192.168.99.1 'tail -f "/run/media/mmcblk0p1/Native Instruments/CC Bridge/bridge.log"'
