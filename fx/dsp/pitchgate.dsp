// PitchGate: the rhythmic pitch-gate from ~fxg[\pitchGate] in ilfx_cores.scd.
// Each step it restarts recording into a 2 s buffer and plays the buffer back from the start,
// looping over Length, with the pitch gliding from Pitch Start to Pitch End over one step and the
// output gated open for Width of the step. A crushed copy of the input is layered in.
//
// Changes from the SC version:
// - The crush layer is added as the comment there describes: wet + crushed * Crush. The SC line
//   `wet + (Decimator...) * crush` evaluates as (wet + crushed) * crush, so Crush scaled the whole
//   wet signal and Crush 0 silenced it.
// - Sync locks the steps to Maschine's beat (1 bar .. 1/16T). Off runs free at Speed, as in SC.
// - The pitch glide restarts every step, also with Width 1 (SC restarted it on the gate opening,
//   which never happens again at Width 1).
//   page 1: Speed Sync Length Pitch Start Pitch End Width Mix Level   page 2: Crush, Crush Rate, Crush Bits
declare name "PitchGate";
import("stdfaust.lib");

speed  = hslider("[00]Speed[unit:Hz][scale:log]", 2, 0.25, 32, 0.01);
sync   = nentry("[01]Sync[style:menu{'Off':0;'1 bar':1;'1/2':2;'1/4':3;'1/8':4;'1/16':5;'1/4T':6;'1/8T':7;'1/16T':8}]", 0, 0, 8, 1);
len    = hslider("[02]Length[unit:s][scale:log]", 0.5, 0.01, 1, 0.001);
pStart = hslider("[03]Pitch Start[unit:st]", 0, -24, 24, 0.01);
pEnd   = hslider("[04]Pitch End[unit:st]", -12, -24, 24, 0.01);
width  = hslider("[05]Width", 0.5, 0.01, 1, 0.001);
mix    = hslider("[06]Mix", 0.5, 0, 1, 0.001) : si.smoo;
level  = hslider("[07]Level", 1, 0, 2, 0.001) : si.smoo;   // SC: amp
crush  = hslider("[10]Crush", 0.5, 0, 1, 0.001) : si.smoo;
crRate = hslider("[11]Crush Rate[unit:Hz][scale:log]", 44100, 100, 48000, 1);
crBits = hslider("[12]Crush Bits", 8, 1, 24, 0.01);

// filled by the plug-in wrapper from Maschine's transport, not knobs
bpm  = hslider("bpm[host:bpm]", 120, 20, 999, 0);
beat = hslider("beat[host:beat]", 0, -1e9, 1e9, 0);   // beat at the block's first sample

phasor(f) = (+(f / ma.SR) : ma.frac) ~ _;
since(t) = (+(1) ~ *(1 - t)) - 1;   // samples since t was last 1

// ---- step clock
synced = sync >= 1;
division = (4, 2, 1, 0.5, 0.25, 2/3, 1/3, 1/6) : ba.selectn(8, max(0, int(sync) - 1));   // beats per step
beatNow = beat + since(beat != beat') * bpm / (60 * ma.SR);
phase = ba.if(synced, ma.frac(beatNow / division), phasor(speed));
stepHz = ba.if(synced, bpm / (60 * division), speed);
trig = phase < phase';                               // a new step: phase wrapped (or the beat jumped)
t = since(trig);

// SC: LFPulse(speed, 0, width).lag(0.01), Lag's time being the 60 dB time
gate = float(phase < width) : si.smooth(exp(log(0.001) / (0.01 * ma.SR)));

// SC: Env([pStart, pStart, pEnd], [0.001, 1/speed]) started each step
semis = ba.if(t < 0.001 * ma.SR, pStart,
              pStart + (pEnd - pStart) * min(1, (t - 0.001 * ma.SR) * stepHz / ma.SR));
ratio = ba.semi2ratio(semis);

// ---- record / play back. Recording restarts at 0 each step and stops at 2 s (SC loop: 0).
size = 1 << 17;
writeAt = int(min(t, min(2 * ma.SR, size - 1)));
loopLen = max(1, len * ma.SR);
readPos = (+(ratio) : *(1 - trig) : wrap) ~ _
with { wrap(x) = x - loopLen * floor(x / loopLen); };
loopRead(x) = rwtable(size, 0.0, writeAt, x, i) * (1 - f) + rwtable(size, 0.0, writeAt, x, i + 1) * f
with {
    i = int(readPos);
    f = readPos - floor(readPos);
};

// ---- crush layer (sc3-plugins Decimator: sample-and-hold at Crush Rate, Crush Bits of depth)
decimate(x) = x : ba.sAndH(phasor(min(crRate, ma.SR)) : (_ <: _ < _')) : q
with {
    steps = 2 ^ (max(1, crBits) - 1);
    q(v) = floor(v * steps + 0.5) / steps;
};

wet(x) = (loopRead(x) + decimate(x) * crush) * gate;

// Equal-power crossfade, like SC's XFade2.
dry = cos(mix * ma.PI / 2);
wetG = sin(mix * ma.PI / 2);
channel(x) = (x * dry + wet(x) * wetG) * level;

process = channel, channel;
