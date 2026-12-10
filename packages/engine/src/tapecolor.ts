/**
 * Tape Color: the character a sound takes from going to tape and back, without the hiss, the wobble or
 * the dropouts. What it adds depends on how hard the sound hits the tape: a quiet part comes back almost
 * as it went, a loud one thicker, its peaks rounded, its highs held back first.
 *
 * The sound is lifted to the tape's level (Drive, and each character's own), its highs raised as a
 * recorder's record stage raises them, then through the tape's curve at twice the rate (mostly odd
 * harmonics, the third first, more and higher ones as the level rises; a little even, as a machine's
 * electronics add, in some characters), the highs lowered again as playback does, the low end's bump
 * and the top's roll-off, the Tone tilt, and back down to where it came in. So pushing it changes the
 * color, not the level. Amount blends that with the sound that didn't go through (both the same whole
 * number of frames late, so the blend stays flat): at 0 % what comes out is what went in, sample for
 * sample.
 *
 * 0 VU, the tape's operating level, is a sine at −18 dBFS RMS; the tape's curve reaches about 3 %
 * distortion 12 dB over it on the cleanest character (a sine peaking at −3 dBFS), sooner on the others.
 */
import { paramValue } from '@holo/session';
import { Biquad, type BiquadKind, dbToGain } from './dsp.ts';
import { fft } from './fft.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** The level, in dBFS RMS, a sine reads 0 VU at (Drive at 0 dB). */
export const TAPE_ZERO_VU = -18;
/** The tape's level for full scale: a sine peaking at −3 dBFS reaches about 3 % distortion on Clear. */
const TAPE_SCALE = 0.85;
/** Frames Tape Color holds the sound back (none in Low Latency Mode). */
export const TAPE_COLOR_LATENCY = LINEAR_TWICE_LATENCY;

/** What one character does: all of it in the colored sound, so Amount scales the whole. */
export interface TapeCharacter {
  /** How much hotter than Drive alone it hits the tape (dB). */
  level: number;
  /** The tape's curve: 0 a smooth one (low harmonics), 1 a firmer knee (more of the higher ones). */
  curve: number;
  /** The lean of the curve to one side (even harmonics, the second first). */
  bias: number;
  /** The record stage's lift of the highs before the tape (and its exact undoing after). */
  emphasisHz: number;
  emphasisDb: number;
  /** The low end's bump on playback. */
  bumpHz: number;
  bumpDb: number;
  /** The top's roll-off on playback (a shelf). */
  topHz: number;
  topDb: number;
}

/** A character at an Amount (0–1): Bloom's grows with it, the others stay as they are. */
export function tapeCharacter(character: number, amount: number): TapeCharacter {
  switch (character) {
    case 0: // Clear: the least added, low harmonics, flat
      return {
        level: 0,
        curve: 0,
        bias: 0,
        emphasisHz: 8000,
        emphasisDb: 2,
        bumpHz: 60,
        bumpDb: 0,
        topHz: 16000,
        topDb: 0,
      };
    case 2: // Firm: a firmer knee, hit harder: more compression, higher harmonics, the mids held
      return {
        level: 5,
        curve: 1,
        bias: 0.02,
        emphasisHz: 2500,
        emphasisDb: 3,
        bumpHz: 90,
        bumpDb: 0.8,
        topHz: 12000,
        topDb: -0.5,
      };
    case 3: // Dark: the highs lifted far into the tape, so they're the first held back (sibilance, cymbals)
      return {
        level: 6,
        curve: 0,
        bias: 0.03,
        emphasisHz: 3500,
        emphasisDb: 8,
        bumpHz: 55,
        bumpDb: 1.2,
        topHz: 9000,
        topDb: -2,
      };
    case 4: {
      // Bloom: the gentlest at a little Amount, as driven as Dark at all of it
      const a = Math.min(1, Math.max(0, amount));
      return {
        level: -6 + 12 * a,
        curve: 0,
        bias: 0.05 * a,
        emphasisHz: 7000,
        emphasisDb: 1 + 5 * a,
        bumpHz: 65,
        bumpDb: 1.5 * a,
        topHz: 11000,
        topDb: -1.5 * a,
      };
    }
    default: // Full: a fuller low end and low middle, a touch of even harmonics
      return {
        level: 3,
        curve: 0,
        bias: 0.05,
        emphasisHz: 6000,
        emphasisDb: 3,
        bumpHz: 70,
        bumpDb: 1.5,
        topHz: 14000,
        topDb: -0.8,
      };
  }
}

/** The Tone tilt on the colored sound: Warm lowers the top, Bright lifts it. */
function toneShelf(tone: number): { hz: number; db: number } {
  if (tone === 0) return { hz: 5000, db: -2.5 };
  if (tone === 2) return { hz: 8000, db: 2.5 };
  return { hz: 8000, db: 0 };
}

/** The tape's curve, before its lean: odd, 1 for 1 at the middle, never past ±1. */
function core(u: number, curve: number): number {
  if (curve === 0) return Math.tanh(u);
  // a firmer knee: u / ∛(1 + |u|³), straighter longer and then turning more sharply
  const a = Math.abs(u);
  return u / Math.cbrt(1 + a * a * a);
}

/** The curve's slope at `u` (so a lean doesn't change the level of what's quiet). */
function slope(u: number, curve: number): number {
  if (curve === 0) {
    const t = Math.tanh(u);
    return 1 - t * t;
  }
  const a = Math.abs(u);
  return (1 + a * a * a) ** (-4 / 3);
}

/** One sample through the tape (at the tape's level): the curve, leaned by `bias`, 1 for 1 when quiet. */
export function tapeCurve(u: number, curve: number, bias: number): number {
  if (bias === 0) return core(u, curve);
  return (core(u + bias, curve) - core(bias, curve)) / slope(bias, curve);
}

/** The filters of the colored sound, in order. */
interface Section {
  kind: BiquadKind;
  hz: number;
  q: number;
  db: number;
}

/** What Tape Color's settings come to: the tape's level and curve, and its filters. */
function plan(p: Record<string, number>) {
  const v = (id: string) => paramValue('tapecolor', p, id);
  const amount = v('amount') / 100;
  const c = tapeCharacter(Math.round(v('character')), amount);
  const tone = toneShelf(Math.round(v('tone')));
  const playback: Section[] = [
    { kind: 'peak', hz: c.bumpHz, q: 0.9, db: c.bumpDb },
    { kind: 'highshelf', hz: c.topHz, q: 0.7, db: c.topDb },
    { kind: 'highshelf', hz: tone.hz, q: 0.6, db: tone.db },
  ];
  return {
    amount,
    drive: dbToGain(v('drive')),
    tape: TAPE_SCALE * dbToGain(v('drive') + c.level),
    curve: c.curve,
    bias: c.bias,
    output: dbToGain(v('output')),
    emphasis: { hz: c.emphasisHz, db: c.emphasisDb },
    playback,
  };
}

/** A biquad's response at `w` (radians a sample), as a complex number. */
function biquadAt(f: Biquad, w: number): [number, number] {
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = f.b0 + f.b1 * c1 + f.b2 * c2;
  const ni = -(f.b1 * s1 + f.b2 * s2);
  const dr = 1 + f.a1 * c1 + f.a2 * c2;
  const di = -(f.a1 * s1 + f.a2 * s2);
  const d = dr * dr + di * di;
  return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
}

/**
 * What Tape Color does to a quiet sound (dB at each of `freqs`): the colored sound's filters, blended
 * with the dry by Amount, and the output. (Louder, the tape's curve adds to it: tapeHarmonics.)
 */
export function tapeColorResponse(params: Record<string, number>, freqs: ArrayLike<number>, sr: number): Float64Array {
  const { amount, output, playback } = plan(params);
  const filters = playback
    .filter((s) => Math.abs(s.db) > 1e-4)
    .map((s) => {
      const f = new Biquad();
      f.set(s.kind, s.hz, s.q, s.db, sr);
      return f;
    });
  // the colored sound's centering: (1 − z⁻¹) / (1 − R z⁻¹), R for 5 Hz
  const R = 1 - (2 * Math.PI * 5) / sr;
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const w = (2 * Math.PI * (freqs[i] as number)) / sr;
    const nr = 1 - Math.cos(w);
    const ni = Math.sin(w);
    const dr = 1 - R * Math.cos(w);
    const di = R * Math.sin(w);
    const dd = dr * dr + di * di;
    let re = (nr * dr + ni * di) / dd;
    let im = (ni * dr - nr * di) / dd;
    for (const f of filters) {
      const [br, bi] = biquadAt(f, w);
      const r = re * br - im * bi;
      im = re * bi + im * br;
      re = r;
    }
    // the blend: (1 − amount) of the dry, amount of the colored
    const mr = 1 - amount + amount * re;
    const mi = amount * im;
    out[i] = 20 * Math.log10(Math.hypot(mr, mi) * output + 1e-12);
  }
  return out;
}

/**
 * The harmonics Tape Color adds to a sine of about 1 kHz at `vu` (its level against 0 VU, before Drive):
 * the 2nd to the 9th, each in dB below the tone. Worked out by sending the tone through it.
 */
export function tapeHarmonics(params: Record<string, number>, vu: number, sr: number): number[] {
  const N = 8192;
  const bin = Math.max(1, Math.round((1000 * N) / sr));
  const f = (bin * sr) / N;
  const fx = new TapeColor({
    sr,
    lowLatency: false,
    impulse: () => undefined,
    beatSeconds: () => 0.5,
    songFrame: () => 0,
    clip: () => undefined,
  });
  fx.setParams(params);
  const amp = Math.SQRT2 * dbToGain(TAPE_ZERO_VU + vu);
  // a settling stretch first (the filters, the lean's centering), then the window looked at
  const settle = 4096;
  const total = settle + N;
  const l = new Float32Array(total);
  for (let i = 0; i < total; i++) l[i] = amp * Math.sin((2 * Math.PI * f * i) / sr);
  const r = l.slice();
  for (let at = 0; at < total; at += 128) fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    // Blackman-Harris: the leakage far below what the harmonics are
    const t = (2 * Math.PI * i) / N;
    const w = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
    re[i] = (l[settle + i] as number) * w;
  }
  fft(re, im);
  const power = (k: number) => {
    let p = 0;
    for (let j = k - 3; j <= k + 3; j++) if (j > 0 && j < N / 2) p += (re[j] as number) ** 2 + (im[j] as number) ** 2;
    return p;
  };
  const tone = power(bin);
  const out: number[] = [];
  for (let h = 2; h <= 9; h++) {
    // (a harmonic past the top of the band isn't there)
    out.push(h * f < sr / 2 - 4 * (sr / N) ? 10 * Math.log10(power(h * bin) / tone + 1e-30) : -200);
  }
  return out;
}

/** How fast the VU reading follows (seconds): near a VU meter's 300 ms to 99 %. */
const VU_TIME = 0.065;

export class TapeColor implements Effect {
  gr = 0;
  /** Readings for its window: the level hitting the tape (VU), the peak (dB over 0 VU), and how far the tape holds the loudest peak down (dB ≤ 0). */
  scope = new Float32Array(3);
  private amount = 0.5;
  private tape = 1;
  private curve = 0;
  private bias = 0;
  /** The curve's value and slope at the lean (worked out once): what tapeCurve() takes off and divides by. */
  private center = 0;
  private unslope = 1;
  private drive = 1;
  private output = 1;
  /** Where the smoothed settings are now (a moved knob glides over a block). */
  private amountNow = Number.NaN;
  private tapeNow = Number.NaN;
  private outputNow = Number.NaN;
  private readonly pre = new Biquad();
  private readonly post = new Biquad();
  private readonly playback = [new Biquad(), new Biquad(), new Biquad()];
  private readonly use = [false, false, false];
  private useEmphasis = false;
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  /**
   * In Low Latency Mode: the all-pass oversampler (about two samples late, not made up), and the dry
   * sound through the same filters, so the two still line up.
   */
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  /** The dry sound, held back as long as the colored one is. */
  private readonly dryL = new Float32Array(TAPE_COLOR_LATENCY);
  private readonly dryR = new Float32Array(TAPE_COLOR_LATENCY);
  /** The tape's level a frame used, held back as long as the sound is (to take it back off the same). */
  private readonly tapeAt = new Float64Array(TAPE_COLOR_LATENCY);
  private at = 0;
  private wetL = new Float32Array(128);
  private wetR = new Float32Array(128);
  /** The colored sound's centering (the lean puts a little offset in it). */
  private dcR = 0.9995;
  private xl = 0;
  private yl = 0;
  private xr = 0;
  private yr = 0;
  private vuPower = 0;
  private vuCoef = 0.05;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    this.dcR = 1 - (2 * Math.PI * 5) / host.sr;
  }
  /** One sample through the tape: tapeCurve() with its lean's numbers worked out ahead. */
  private shape(u: number): number {
    return (core(u + this.bias, this.curve) - this.center) * this.unslope;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : TAPE_COLOR_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const sr = this.host.sr;
    const s = plan(p);
    this.amount = s.amount;
    this.tape = s.tape;
    this.curve = s.curve;
    this.bias = s.bias;
    this.drive = s.drive;
    this.output = s.output;
    this.useEmphasis = Math.abs(s.emphasis.db) > 1e-4;
    this.pre.set('highshelf', s.emphasis.hz, 0.7, s.emphasis.db, sr);
    // the playback stage's exact undoing of the record stage's lift: the same shelf, inverted
    const pre = this.pre;
    const post = this.post;
    post.b0 = 1 / pre.b0;
    post.b1 = pre.a1 / pre.b0;
    post.b2 = pre.a2 / pre.b0;
    post.a1 = pre.b1 / pre.b0;
    post.a2 = pre.b2 / pre.b0;
    s.playback.forEach((sec, i) => {
      this.use[i] = Math.abs(sec.db) > 1e-4;
      (this.playback[i] as Biquad).set(sec.kind, sec.hz, sec.q, sec.db, sr);
    });
    this.vuCoef = 1 - Math.exp(-128 / (VU_TIME * sr));
    this.center = core(this.bias, this.curve);
    this.unslope = 1 / slope(this.bias, this.curve);
    if (Number.isNaN(this.amountNow)) {
      this.amountNow = this.amount;
      this.tapeNow = this.tape;
      this.outputNow = this.output;
      this.tapeAt.fill(this.tape);
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.wetL.length < n) {
      this.wetL = new Float32Array(n);
      this.wetR = new Float32Array(n);
    }
    const wl = this.wetL;
    const wr = this.wetR;
    const live = this.host.lowLatency;
    const drive = this.drive;
    // the knobs glide across the block
    const a0 = this.amountNow;
    const t0 = this.tapeNow;
    const o0 = this.outputNow;
    const da = (this.amount - a0) / n;
    const dt = (this.tape - t0) / n;
    const dout = (this.output - o0) / n;
    // the level hitting the tape, for the meter (Drive's, without the character's own)
    let power = 0;
    let peak = 0;
    let tapePeak = 0;
    for (let i = 0; i < n; i++) {
      const xl = l[i] as number;
      const xr = r[i] as number;
      const g = t0 + dt * (i + 1);
      wl[i] = xl * g;
      wr[i] = xr * g;
      power += xl * xl + xr * xr;
      const m = Math.max(Math.abs(xl), Math.abs(xr));
      if (m > peak) peak = m;
    }
    if (this.useEmphasis) this.pre.process(wl, wr, n);
    // through the tape at twice the rate (in Low Latency Mode by the all-pass oversampler)
    const [tl, tr] = (live ? this.quick : this.twice) as [LinearTwice | Twice, LinearTwice | Twice];
    for (let i = 0; i < n; i++) {
      const ul = wl[i] as number;
      const ur = wr[i] as number;
      const m = Math.max(Math.abs(ul), Math.abs(ur));
      if (m > tapePeak) tapePeak = m;
      tl.up(ul);
      wl[i] = tl.down(this.shape(tl.a), this.shape(tl.b));
      tr.up(ur);
      wr[i] = tr.down(this.shape(tr.a), this.shape(tr.b));
    }
    if (this.useEmphasis) this.post.process(wl, wr, n);
    for (let k = 0; k < 3; k++) if (this.use[k]) (this.playback[k] as Biquad).process(wl, wr, n);
    // back down from the tape's level, centered, and blended with the dry
    const dcR = this.dcR;
    let { xl, yl, xr, yr, at } = this;
    const { dryL, dryR, tapeAt } = this;
    const L = TAPE_COLOR_LATENCY;
    for (let i = 0; i < n; i++) {
      const g = t0 + dt * (i + 1);
      let dl = l[i] as number;
      let dr = r[i] as number;
      let back = g;
      if (live) {
        // (the dry through the same oversampler, nothing done to it at twice the rate)
        const ql = this.quickDry[0] as Twice;
        const qr = this.quickDry[1] as Twice;
        ql.up(dl);
        dl = ql.down(ql.a, ql.b);
        qr.up(dr);
        dr = qr.down(qr.a, qr.b);
      } else {
        // the dry sound and the tape level from L frames ago, this frame's put in their place
        const hl = dryL[at] as number;
        const hr = dryR[at] as number;
        back = tapeAt[at] as number;
        dryL[at] = dl;
        dryR[at] = dr;
        tapeAt[at] = g;
        dl = hl;
        dr = hr;
        at = at + 1 === L ? 0 : at + 1;
      }
      const inv = back > 0 ? 1 / back : 0;
      const sl = (wl[i] as number) * inv;
      const sr = (wr[i] as number) * inv;
      yl = sl - xl + dcR * yl;
      xl = sl;
      yr = sr - xr + dcR * yr;
      xr = sr;
      const amt = a0 + da * (i + 1);
      const out = o0 + dout * (i + 1);
      l[i] = (dl + amt * (yl - dl)) * out;
      r[i] = (dr + amt * (yr - dr)) * out;
    }
    this.xl = xl;
    this.yl = Math.abs(yl) < 1e-20 ? 0 : yl;
    this.xr = xr;
    this.yr = Math.abs(yr) < 1e-20 ? 0 : yr;
    this.at = at;
    this.amountNow = this.amount;
    this.tapeNow = this.tape;
    this.outputNow = this.output;
    // how far the tape holds its loudest peak down, at the blend: what the meters and `measure` read
    const kept = tapePeak > 1e-9 ? Math.abs(this.shape(tapePeak)) / tapePeak : 1;
    const blended = 1 - this.amount * (1 - Math.min(1, kept));
    this.gr = blended < 1 ? 20 * Math.log10(blended) : 0;
    const ms = (power / (2 * n)) * drive * drive;
    this.vuPower += (ms - this.vuPower) * this.vuCoef * (n / 128);
    if (this.vuPower < 1e-20) this.vuPower = 0;
    const scope = this.scope;
    scope[0] = 10 * Math.log10(this.vuPower + 1e-20) - TAPE_ZERO_VU;
    scope[1] = 20 * Math.log10(peak * drive + 1e-10) - TAPE_ZERO_VU;
    scope[2] = this.gr;
  }
  reset(): void {
    for (const t of this.twice) t.reset();
    for (const t of [...this.quick, ...this.quickDry]) t.reset();
    this.pre.reset();
    this.post.reset();
    for (const f of this.playback) f.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.tapeAt.fill(this.tape);
    this.xl = this.yl = this.xr = this.yr = 0;
    this.vuPower = 0;
    this.gr = 0;
    this.scope.fill(0);
    this.amountNow = this.amount;
    this.tapeNow = this.tape;
    this.outputNow = this.output;
  }
}
