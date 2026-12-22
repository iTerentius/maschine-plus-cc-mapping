// Crumb: an 8-bit crusher modelled on the OTO Machines Biscuit, ported from the SuperCollider
// emulation in 0_startup/_synthdefs/biscuit.scd (same stages, same ranges, same defaults):
//   drive -> sample-rate + bit-depth crush -> per-bit pass/mute/invert -> 1 of 4 FX modes
//   -> 2-pole output filter (LP/BP/HP morph) -> dry/wet -> limiter
//
// Differences from the SC version:
// - Pitch shifting uses Faust's two-tap delay shifter (ef.transpose) where SC uses its granular
//   PitchShift UGen: same 0.2 s window, a smoother, less grainy sound.
// - The limiter looks ahead 2 ms instead of SC Limiter's 10 ms (which delays the output by 20 ms),
//   so the plug-in adds 96 samples of delay at 48 kHz instead of about 1000.
// - Cutoff and delay time are smoothed over a few ms so knob moves don't click.
//
// Knob pages on the Maschine+ follow the [NN] order: 8 controls a page.
//   1: Drive Clock Bits Mode Shape Cutoff Reso Wet   2: Bit 1-8 (LSB first)
//   3: Delay Time, Delay FB, Pitch, Step Rate, Step 1-4   4: Filter Type, Dry
declare name "Crumb";
import("stdfaust.lib");

// ---- page 1
drive  = hslider("[00]Drive", 1, 1, 5.6, 0.01);
clock  = hslider("[01]Clock[unit:Hz][scale:log]", 30000, 250, 30000, 1);
bits   = hslider("[02]Bits", 8, 1, 8, 0.01);
mode   = nentry("[03]Mode[style:menu{'Shaper':0;'Delay':1;'Pitch':2;'Step Filter':3}]", 0, 0, 3, 1);
shape  = hslider("[04]Shape", 0, 0, 7, 0.01);
cutoff = hslider("[05]Cutoff[unit:Hz][scale:log]", 15000, 20, 20000, 1) : si.smoo;
reso   = hslider("[06]Reso", 0.1, 0, 1, 0.001);
wetLvl = hslider("[07]Wet", 1, 0, 1, 0.001) : si.smoo;   // SC: dressed

// ---- page 2: per bit, 1 = pass, 0 = mute, -1 = invert. Bit 1 is the least significant.
b1 = nentry("[10]Bit 1[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b2 = nentry("[11]Bit 2[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b3 = nentry("[12]Bit 3[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b4 = nentry("[13]Bit 4[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b5 = nentry("[14]Bit 5[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b6 = nentry("[15]Bit 6[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b7 = nentry("[16]Bit 7[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);
b8 = nentry("[17]Bit 8[style:menu{'Inv':-1;'Off':0;'On':1}]", 1, -1, 1, 1);

// ---- page 3
delTime  = hslider("[20]Delay Time[unit:s][scale:log]", 0.25, 0.001, 2, 0.001) : si.smoo;
delFB    = hslider("[21]Delay FB", 0.3, 0, 1, 0.001);
pitch    = nentry("[22]Pitch[style:menu{'-2 oct':0;'-19 st':1;'-1 oct':2;'-5th':3;'-4th':4;'0':5;'+5th':6;'+1 oct':7}]", 5, 0, 7, 1);
stepRate = hslider("[23]Step Rate[unit:Hz][scale:log]", 4, 0.1, 40, 0.01);
sf0      = hslider("[24]Step 1[unit:Hz][scale:log]", 200, 20, 20000, 1);
sf1      = hslider("[25]Step 2[unit:Hz][scale:log]", 400, 20, 20000, 1);
sf2      = hslider("[26]Step 3[unit:Hz][scale:log]", 800, 20, 20000, 1);
sf3      = hslider("[27]Step 4[unit:Hz][scale:log]", 1600, 20, 20000, 1);

// ---- page 4
filterType = hslider("[30]Filter Type", 0, 0, 2, 0.01);   // 0 LP, 1 BP, 2 HP; between = morph
dryLvl     = hslider("[31]Dry", 1, 0, 1, 0.001) : si.smoo; // SC: naked

// ---- helpers (SC equivalents)
softclip(x) = ba.if(abs(x) <= 0.5, x, (abs(x) - 0.25) / ba.if(x == 0, 1, x));
scround(x) = floor(x + 0.5);   // SC round (Faust rint rounds halves to even)
fold2(a, x) = ba.if(abs(x) <= a, x, folded)
with {
    r = 4 * a;
    y = x + a;
    m = y - r * floor(y / r);
    folded = ba.if(m < 2 * a, m, r - m) - a;
};
phasor(f) = (+(f / ma.SR) : ma.frac) ~ _;
// RLPF/Resonz/RHPF take rq (1/Q); SC's filterQ.linexp(0, 1, 1.0, 0.1) gives rq 1 .. 0.1
q = 1 / (0.1 ^ reso);
nyq(f) = min(f, 0.45 * ma.SR);
// SelectX: equal-power crossfade between the two inputs next to a fractional index
selectX(N, s) = si.bus(N) <: ba.selectn(N, i), ba.selectn(N, j) : xf
with {
    i = int(floor(s));
    j = min(i + 1, N - 1);
    f = s - floor(s);
    xf(a, b) = a * cos(f * ma.PI / 2) + b * sin(f * ma.PI / 2);
};
// ZeroCrossing: frequency from the time between upward zero crossings
zeroCrossing(x) = ba.sAndH(up, ma.SR / max(cnt', 1))
with {
    up = (x > 0) & (x' <= 0);
    cnt = +(1) ~ *(1 - up);
};
// SC PitchShift(windowSize 0.2) stand-in
shift(semis) = ef.transpose(int(0.2 * ma.SR), int(0.05 * ma.SR), semis);

// ---- signal path
crush(trig, x) = x : ba.sAndH(trig) : (*(n) : scround : /(n))
with { n = 2 ^ (min(max(bits, 1), 8) - 1); };

bitmangle(m) = sum(k, 8, p(k) * (1 << k)) / 127.5 - 1
with {
    scaled = scround((m + 1) * 127.5) : max(0) : min(255);
    bv(k) = (int(scaled) >> k) & 1;
    st(k) = ba.take(k + 1, (b1, b2, b3, b4, b5, b6, b7, b8));
    p(k) = bv(k) * (st(k) > 0) + (1 - bv(k)) * (st(k) < 0);
};

shaper(x) = (fold2(1, x), abs(x), max(0, x), -x, fold2(0.5, x) * 2,
             (x : shift(-7) : softclip),
             os.lf_saw(zc), os.lf_squarewavepos(zc)) : selectX(8, min(max(shape, 0), 7))
with { zc = zeroCrossing(x); };

delayMode(x) = x : (+ : de.fdelay(1 << 18, delTime * ma.SR)) ~ *(delFB);

pitchMode(x) = x : shift((-24, -19, -12, -7, -5, 0, 7, 12) : ba.selectn(8, int(pitch)));

stepFilter(x) = x : fi.resonlp(nyq(sf), q, 1)
with { sf = (sf0, sf1, sf2, sf3) : ba.selectn(4, int(phasor(stepRate / 4) * 4)); };

fxModes(x) = x <: shaper, delayMode, pitchMode, stepFilter : ba.selectn(4, int(mode));

outFilter(x) = x <: fi.resonlp(fc, q, 1), fi.resonbp(fc, q, 1), fi.resonhp(fc, q, 1)
                  : selectX(3, min(max(filterType, 0), 2))
with { fc = nyq(cutoff); };

wet(l, r) = (crush(trig, softclip(l * drive)) + crush(trig, softclip(r * drive))) * 0.5
          : bitmangle : fxModes
          <: _, de.delay(4096, int(0.007 * ma.SR))   // haas widening, as in SC
          : outFilter, outFilter
with { trig = phasor(min(max(clock, 250), 30000)) : (_ <: _ < _'); };

process = _, _ <: (*(dryLvl), *(dryLvl)), (wet : *(wetLvl), *(wetLvl)) :> _, _
        : co.limiter_lad_stereo(0.002, 0.95, 0.0005, 0.01, 0.1);
