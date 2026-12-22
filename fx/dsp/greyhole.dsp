// Greyhole: Julian Parker's reverb, the same Faust code SuperCollider's Greyhole UGen
// (sc3-plugins) is generated from, so it sounds the same.
// Defaults follow ~fxDefs[\greyhole] in the SuperCollider startup (0_startup/_synthdefs/fx_defs.scd).
// The delay line holds 65533 samples: about 1.36 s at 48 kHz. Longer settings are cut to that,
// in SC too, so SC's default delayTime of 2.0 sounds the same as the maximum here.
declare name "Greyhole";
import("stdfaust.lib");

dt       = hslider("[0]Delay[unit:s][scale:log]", 1.36, 0.01, 1.36, 0.001);
damp     = hslider("[1]Damp", 0, 0, 1, 0.001);
size     = hslider("[2]Size", 3, 0.5, 5, 0.001);
diff     = hslider("[3]Diffusion", 0.707, 0, 0.99, 0.001);
feedback = hslider("[4]Feedback", 0.1, 0, 1, 0.001);
depth    = hslider("[5]Mod Depth", 0.1, 0, 1, 0.001);
freq     = hslider("[6]Mod Freq[unit:Hz]", 2, 0, 10, 0.001);
mix      = hslider("[7]Mix", 0.5, 0, 1, 0.001) : si.smoo;

// Equal-power crossfade, like SC's XFade2.
dry = cos(mix * ma.PI / 2);
wet = sin(mix * ma.PI / 2);

process = _, _ <: (*(dry), *(dry)),
                  (re.greyhole(dt, damp, size, diff, feedback, depth, freq) : *(wet), *(wet))
                :> _, _;
