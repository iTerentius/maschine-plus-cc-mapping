// Shimmer: the pitch-shifted layer from ~fxg[\shimmer] in ilfx_cores.scd, rebuilt like SC's
// PitchShift UGen: 4 overlapping grains read from a delay line, each grain picking a random pitch
// deviation (Spread, SC pitchDispersion) and a random start offset (Scatter, SC timeDispersion)
// when it starts. Left and right draw different random values, so the result is wide.
// Additions to the SC version, off by default: Feedback (shifted sound back into the shifter, the
// classic climbing shimmer) and Grain (SC fixes the window at 0.2 s).
//   page 1: Shift Scatter Spread Mix Level Feedback Grain
declare name "Shimmer";
import("stdfaust.lib");

shift    = hslider("[00]Shift[unit:st]", 12, -24, 24, 0.01);
scatter  = hslider("[01]Scatter[unit:s]", 0.1, 0, 0.5, 0.001);   // SC: time
spread   = hslider("[02]Spread", 0.01, 0, 0.5, 0.001);            // SC: pitchDispersion (ratio)
mix      = hslider("[03]Mix", 0.4, 0, 1, 0.001) : si.smoo;
level    = hslider("[04]Level", 1, 0, 2, 0.001) : si.smoo;        // SC: amp
feedback = hslider("[05]Feedback", 0, 0, 0.95, 0.001);
grain    = hslider("[06]Grain[unit:s][scale:log]", 0.2, 0.02, 0.5, 0.001);

phasor(f) = (+(f / ma.SR) : ma.frac) ~ _;

// One channel of SC's PitchShift. seed picks the channel's random streams.
pitchShift(seed, x) = sum(i, 4, tap(i)) * 0.5   // 4 triangles a quarter apart sum to 2
with {
    w = grain * ma.SR;
    ratio = ba.semi2ratio(shift);
    ramp = phasor(1 / grain);
    g(i) = ma.frac(ramp + i / 4);
    start(i) = g(i) < g(i)';
    rnd(i, k) = ba.sAndH(start(i), no.noises(16, seed * 8 + i * 2 + k));   // -1..1, held per grain
    r(i) = max(0.01, ratio + spread * rnd(i, 0));
    offset(i) = min(scatter, grain) * (rnd(i, 1) + 1) * 0.5 * ma.SR;
    // ratio > 1 reads towards the present, < 1 away from it; never ahead of the write head
    d(i) = offset(i) + max(0, r(i) - 1) * w + g(i) * w * (1 - r(i));
    window(i) = 1 - abs(2 * g(i) - 1);
    tap(i) = de.fdelay(1 << 18, max(0, d(i)), x) * window(i);
};

// Feedback goes through tanh so high settings saturate instead of running away.
shimmer(seed) = (+ : pitchShift(seed)) ~ (*(feedback) : ma.tanh);

// Equal-power crossfade, like SC's XFade2.
dry = cos(mix * ma.PI / 2);
wet = sin(mix * ma.PI / 2);

process = _, _ <: (*(dry), *(dry)), (shimmer(0) * wet, shimmer(1) * wet) :> *(level), *(level);
