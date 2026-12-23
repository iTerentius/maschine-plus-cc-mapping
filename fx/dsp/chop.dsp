// Chop: a 16-step rhythmic gate (trance gate) locked to Maschine's beat.
// Each step is On or Off; an On step opens the gate for Length of the step. Attack and Release
// shape the edges (short = hard chops, long = pumping swells), Depth sets how far an Off step
// closes. Swing delays every second step; Shift rotates the pattern; Stereo plays the right
// channel's pattern a few steps later for ping-pong chopping.
// Rate 'Free' runs at Free Rate (steps per second) instead of following the beat.
// Mode Low-pass / High-pass: an Off step closes a filter down (or up) to Cutoff instead of
// turning the volume down; Depth, Attack and Release shape the sweep the same way.
//   page 1: Rate Steps Length Depth Attack Release Swing Shift
//   page 2: Step 1-8   page 3: Step 9-16
//   page 4: Stereo, Free Rate, Mix, Mode, Cutoff, Resonance
declare name "Chop";
import("stdfaust.lib");

rate    = nentry("[00]Rate[style:menu{'1/4':0;'1/8':1;'1/16':2;'1/32':3;'1/8T':4;'1/16T':5;'Free':6}]", 2, 0, 6, 1);
steps   = nentry("[01]Steps", 16, 1, 16, 1);
length  = hslider("[02]Length", 0.75, 0.05, 1, 0.01);
depth   = hslider("[03]Depth", 1, 0, 1, 0.01);
attack  = hslider("[04]Attack[unit:ms][scale:log]", 1, 0.1, 100, 0.1);
release = hslider("[05]Release[unit:ms][scale:log]", 10, 0.1, 500, 0.1);
swing   = hslider("[06]Swing", 0, 0, 0.75, 0.01);
shift   = nentry("[07]Shift", 0, 0, 15, 1);

// default pattern: x.xx.xx. x.xx.x.x
s1  = nentry("[10]Step 1[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s2  = nentry("[11]Step 2[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s3  = nentry("[12]Step 3[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s4  = nentry("[13]Step 4[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s5  = nentry("[14]Step 5[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s6  = nentry("[15]Step 6[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s7  = nentry("[16]Step 7[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s8  = nentry("[17]Step 8[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s9  = nentry("[20]Step 9[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s10 = nentry("[21]Step 10[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s11 = nentry("[22]Step 11[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s12 = nentry("[23]Step 12[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s13 = nentry("[24]Step 13[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s14 = nentry("[25]Step 14[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);
s15 = nentry("[26]Step 15[style:menu{'Off':0;'On':1}]", 0, 0, 1, 1);
s16 = nentry("[27]Step 16[style:menu{'Off':0;'On':1}]", 1, 0, 1, 1);

stereo   = nentry("[30]Stereo", 0, 0, 15, 1);   // right channel runs this many steps behind
freeRate = hslider("[31]Free Rate[unit:Hz][scale:log]", 8, 0.25, 64, 0.01);
mix      = hslider("[32]Mix", 1, 0, 1, 0.01) : si.smoo;
mode     = nentry("[33]Mode[style:menu{'Volume':0;'Low-pass':1;'High-pass':2}]", 0, 0, 2, 1);
cutoff   = hslider("[34]Cutoff[unit:Hz][scale:log]", 400, 20, 20000, 1) : si.smoo;
reso     = hslider("[35]Resonance[scale:log]", 0.7, 0.5, 10, 0.01) : si.smoo;

// filled by the plug-in wrapper from Maschine's transport, not knobs
bpm  = hslider("bpm[host:bpm]", 120, 20, 999, 0);
beat = hslider("beat[host:beat]", 0, -1e9, 1e9, 0);   // beat at the block's first sample

since(t) = (+(1) ~ *(1 - t)) - 1;   // samples since t was last 1

// ---- where we are, in steps
free = int(rate) == 6;
stepBeats = (1, 0.5, 0.25, 0.125, 1/3, 1/6, 1) : ba.selectn(7, int(rate));
beatNow = beat + since(beat != beat') * bpm / (60 * ma.SR);
freePos = (+(freeRate / ma.SR) : wrap32) ~ _ with { wrap32(x) = x - 32 * floor(x / 32); };
pos = ba.if(free, freePos, beatNow / stepBeats);

// Swing: in each pair of steps the second starts late by swing (of a step).
pair = floor(pos / 2);
p2 = pos - 2 * pair;                               // 0 .. 2
second = p2 >= 1 + swing;
phase = ba.if(second, (p2 - 1 - swing) / (1 - swing), p2 / (1 + swing));   // 0 .. 1 in the step
stepNo = 2 * pair + second;                        // counts up for ever

pattern = (s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16);
stepOn(offset) = pattern : ba.selectn(16, idx)
with {
    n = max(1, int(steps));
    k = stepNo + shift - offset;
    idx = int(k - n * floor(k / n));               // 0 .. n-1, also for negative k
};
open(offset) = float((stepOn(offset) > 0.5) & (phase < length));   // Faust: & binds tighter than < >

// Attack/release follower: separate rise and fall times
env(x) = x : (ar ~ _)
with {
    a = 1 - exp(-1 / (max(attack, 0.1) * 0.001 * ma.SR));
    r = 1 - exp(-1 / (max(release, 0.1) * 0.001 * ma.SR));
    ar(y, target) = y + (target - y) * ba.if(target > y, a, r);
};
gain(offset) = 1 - depth * (1 - env(open(offset)));

// The gate as volume, or as a cutoff sweep between Cutoff (closed) and fully open.
// The sweep is exponential, so it moves evenly in pitch.
shaped(offset, x) = (x * g, (x : fi.svf.lp(fLP, reso)), (x : fi.svf.hp(fHP, reso))) : ba.selectn(3, int(mode))
with {
    g = gain(offset);
    nyq = 0.45 * ma.SR;
    fLP = min(nyq, cutoff * pow(18000 / cutoff, g));
    fHP = min(nyq, cutoff * pow(20 / cutoff, g));
};

chopL(x) = x * (1 - mix) + shaped(0, x) * mix;
chopR(x) = x * (1 - mix) + shaped(stereo, x) * mix;

process = chopL, chopR;
