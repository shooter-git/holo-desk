/**
 * Vinyl Color: what a record does to a sound, without the crackle. A record is cut with its highs
 * raised (the recording curve: about 14 dB more at 10 kHz than at 1 kHz, the lows lowered) and played
 * back through the exact opposite, so it comes back flat, but the groove can only take so much: loud
 * highs reach its limit first, so they're held back and then, pushed further, distort, while the lows
 * and the middle pass. The groove leans a little too: a second harmonic, thickening, more on the low
 * middle as the color deepens. And the stylus never quite follows the groove it plays: it reads it a
 * hair early or late as the groove swings (tracing), which moves the sound by its own slope, a second
 * harmonic that rises steeply with frequency and softens the edge of a hit.
 *
 * Harmonics is how much of the cut (the highs held back, the lean, the low-middle body); Motion how far
 * the stylus strays (with a most it ever does: more isn't always more). Color sets where the groove gives
 * (Light takes the most before it does, Heavy the least) and how much low-middle body there is, and how
 * low it reaches. What's added is worked out at twice the rate, and only what's added: at Harmonics and
 * Motion 0 the sound comes out as it went in, sample for sample (late by the latency).
 */
import { paramValue } from '@holo/session';
import { Biquad, dbToGain, hermite } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** Samples (at twice the rate) the stylus's reading is held back by, so it can read a little early too. */
const TRACE_BACK = 4;
/** Frames Vinyl Color holds the sound back (none in Low Latency Mode). */
export const VINYL_COLOR_LATENCY = LINEAR_TWICE_LATENCY + TRACE_BACK / 2;
/** The furthest the stylus strays from the groove, in samples at twice the rate. */
const TRACE_MOST = 1.9;

/** What each color does. */
export interface VinylCharacter {
  /** Where a 1 kHz tone starts to be held back (dBFS); everything higher, sooner by the recording curve. */
  limit: number;
  /** The groove's lean (the second harmonic in the cut). */
  bias: number;
  /** The low-middle body: how much, and the band it's made from. */
  body: number;
  bodyLow: number;
  bodyHigh: number;
}

export function vinylCharacter(color: number): VinylCharacter {
  const c = Math.min(4, Math.max(0, Math.round(color)));
  return {
    limit: [-3, -6, -8, -10, -12][c] as number,
    bias: [0.06, 0.1, 0.14, 0.18, 0.22][c] as number,
    body: [0.15, 0.5, 1, 1.5, 2][c] as number,
    bodyLow: [400, 300, 220, 150, 100][c] as number,
    bodyHigh: 1600,
  };
}

// the recording curve's time constants (seconds), with the cutter's own top
const T1 = 3180e-6;
const T2 = 318e-6;
const T3 = 75e-6;
const T4 = 3.18e-6;

/** The recording curve as a biquad at `sr` (bilinear), 0 dB at 1 kHz: b0 b1 b2 a1 a2. */
export function recordingCurve(sr: number): [number, number, number, number, number] {
  const K = 2 * sr;
  const f = (t: number) => [1 + t * K, 1 - t * K] as const;
  const [a1, b1] = f(T1);
  const [a2, b2] = f(T2);
  const [a3, b3] = f(T3);
  const [a4, b4] = f(T4);
  // (a1 + b1 z⁻¹)(a3 + b3 z⁻¹) over (a2 + b2 z⁻¹)(a4 + b4 z⁻¹)
  const d0 = a2 * a4;
  let n0 = (a1 * a3) / d0;
  let n1 = (a1 * b3 + b1 * a3) / d0;
  let n2 = (b1 * b3) / d0;
  const m1 = (a2 * b4 + b2 * a4) / d0;
  const m2 = (b2 * b4) / d0;
  const at = Math.abs(response(n0, n1, n2, m1, m2, (2 * Math.PI * 1000) / sr));
  n0 /= at;
  n1 /= at;
  n2 /= at;
  return [n0, n1, n2, m1, m2];
}

/** A biquad's gain at `w` radians a sample. */
function response(b0: number, b1: number, b2: number, a1: number, a2: number, w: number): number {
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2;
  const ni = -(b1 * s1 + b2 * s2);
  const dr = 1 + a1 * c1 + a2 * c2;
  const di = -(a1 * s1 + a2 * s2);
  return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
}

/**
 * Where the groove starts to give, at each of `freqs` (dBFS): a tone that loud or louder is held back.
 * The color's limit at 1 kHz, less the recording curve's lift there.
 */
export function vinylHeadroom(params: Record<string, number>, freqs: ArrayLike<number>, sr: number): Float64Array {
  const { limit } = vinylCharacter(paramValue('vinylcolor', params, 'color'));
  const [b0, b1, b2, a1, a2] = recordingCurve(sr);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const w = (2 * Math.PI * Math.min(freqs[i] as number, sr * 0.49)) / sr;
    out[i] = limit - 20 * Math.log10(response(b0, b1, b2, a1, a2, w));
  }
  return out;
}

export class VinylColor implements Effect {
  gr = 0;
  private harmonics = 0.5;
  private motion = 0;
  private output = 1;
  /** Where the knobs are now (a moved knob glides over a block). */
  private harmonicsNow = Number.NaN;
  private motionNow = 0;
  private outputNow = 1;
  /** The groove's level for full scale (the color's limit). */
  private level = 2;
  private bias = 0.1;
  private center = 0;
  private unslope = 1;
  private body = 0;
  private readonly pre = new Biquad();
  private readonly post = new Biquad();
  private readonly bodyLow = new Biquad();
  private readonly bodyHigh = new Biquad();
  /** The body's square without what falls under its band (the difference tones of its partials). */
  private readonly bodyFloor = new Biquad();
  /** A lathe's rumble filter on all that's added (playback lifts what's low in it by up to 20 dB). */
  private readonly rumble = new Biquad();
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  /**
   * In Low Latency Mode: the all-pass oversampler (about four samples late with the stylus's look,
   * not made up), and the dry sound through the same filters and held back as long.
   */
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  private readonly quickBack = [new Float64Array(TRACE_BACK / 2), new Float64Array(TRACE_BACK / 2)];
  private quickAt = 0;
  /** The cut and what was sent to it, at twice the rate, the last 16 samples (the stylus reads around them). */
  private readonly cut = [new Float64Array(16), new Float64Array(16)];
  private readonly sent = [new Float64Array(16), new Float64Array(16)];
  private readonly pos = [0, 0];
  /** How far a slope sends the stylus (samples at twice the rate). */
  private reach = 0;
  /** A slope at twice the rate, as one at 96 kHz (so the stylus strays as far in time at any rate). */
  private slopeScale = 1;
  /** The dry sound, held back as long as what's added. */
  private readonly dryL = new Float32Array(VINYL_COLOR_LATENCY);
  private readonly dryR = new Float32Array(VINYL_COLOR_LATENCY);
  private at = 0;
  private addL = new Float32Array(128);
  private addR = new Float32Array(128);
  private dryNowL = new Float32Array(128);
  private dryNowR = new Float32Array(128);
  private bodyBufL = new Float32Array(128);
  private bodyBufR = new Float32Array(128);
  /** The ramps of the knobs within a block (per frame). */
  private hAt = new Float32Array(128);
  private mAt = new Float32Array(128);
  /** What's added is centered (the lean, and the body's square, put an offset in it). */
  private dcR = 0.9995;
  private readonly dc = new Float64Array(8);
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    this.dcR = 1 - (2 * Math.PI * 5) / host.sr;
    this.slopeScale = (2 * host.sr) / 96000;
    // at full Motion a full-groove 10 kHz tone is read about a third of a sample (at 96 kHz) off either way
    this.reach = 0.46 * this.slopeScale;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : VINYL_COLOR_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const sr = this.host.sr;
    const v = (id: string) => paramValue('vinylcolor', p, id);
    const c = vinylCharacter(v('color'));
    this.harmonics = v('harmonics') / 100;
    this.motion = v('motion') / 100;
    this.output = dbToGain(v('output'));
    this.level = 1 / dbToGain(c.limit);
    this.bias = c.bias;
    this.center = Math.tanh(c.bias);
    this.unslope = 1 / (1 - this.center * this.center);
    this.body = c.body;
    const [b0, b1, b2, a1, a2] = recordingCurve(sr);
    Object.assign(this.pre, { b0, b1, b2, a1, a2 });
    // playback: the recording curve's exact opposite
    Object.assign(this.post, { b0: 1 / b0, b1: a1 / b0, b2: a2 / b0, a1: b1 / b0, a2: b2 / b0 });
    this.bodyLow.set('highpass', c.bodyLow, 0.7, 0, sr);
    this.bodyHigh.set('lowpass', c.bodyHigh, 0.7, 0, sr);
    this.bodyFloor.set('highpass', c.bodyLow, 0.7, 0, sr);
    this.rumble.set('highpass', 30, 0.7, 0, sr);
    if (Number.isNaN(this.harmonicsNow)) {
      this.harmonicsNow = this.harmonics;
      this.motionNow = this.motion;
      this.outputNow = this.output;
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.addL.length < n) {
      for (const k of ['addL', 'addR', 'dryNowL', 'dryNowR', 'bodyBufL', 'bodyBufR', 'hAt', 'mAt'] as const)
        this[k] = new Float32Array(n);
    }
    const { level } = this;
    const live = this.host.lowLatency;
    const al = this.addL;
    const ar = this.addR;
    const dl = this.dryNowL;
    const dr = this.dryNowR;
    const hAt = this.hAt;
    const mAt = this.mAt;
    const h0 = this.harmonicsNow;
    const m0 = this.motionNow;
    const o0 = this.outputNow;
    const dh = (this.harmonics - h0) / n;
    const dm = (this.motion - m0) / n;
    const dout = (this.output - o0) / n;
    // the dry sound, held back (or not, in Low Latency Mode): what everything else is added to
    const L = VINYL_COLOR_LATENCY;
    let at = this.at;
    for (let i = 0; i < n; i++) {
      const xl = l[i] as number;
      const xr = r[i] as number;
      if (live) {
        // through the same oversampler, then held back as long as the stylus looks
        const ql = this.quickDry[0] as Twice;
        const qr = this.quickDry[1] as Twice;
        const bl = this.quickBack[0] as Float64Array;
        const br = this.quickBack[1] as Float64Array;
        ql.up(xl);
        qr.up(xr);
        const q = this.quickAt;
        dl[i] = bl[q] as number;
        dr[i] = br[q] as number;
        bl[q] = ql.down(ql.a, ql.b);
        br[q] = qr.down(qr.a, qr.b);
        this.quickAt = q + 1 === TRACE_BACK / 2 ? 0 : q + 1;
      } else {
        dl[i] = this.dryL[at] as number;
        dr[i] = this.dryR[at] as number;
        this.dryL[at] = xl;
        this.dryR[at] = xr;
        at = at + 1 === L ? 0 : at + 1;
      }
      al[i] = xl * level;
      ar[i] = xr * level;
      hAt[i] = h0 + dh * (i + 1);
      mAt[i] = m0 + dm * (i + 1);
    }
    this.at = at;
    // the cut: the recording curve, the groove (and the stylus) at twice the rate, what they add only
    this.pre.process(al, ar, n);
    for (let i = 0; i < n; i++) {
      const h = hAt[i] as number;
      const m = mAt[i] as number;
      al[i] = this.twiceOver(al[i] as number, 0, h, m, live);
      ar[i] = this.twiceOver(ar[i] as number, 1, h, m, live);
    }
    // centered, played back, back down from the groove's level
    this.center2(al, ar, n);
    this.post.process(al, ar, n);
    // the low-middle body, from the dry: its band squared (its second harmonic, louder as it's louder)
    const ul = this.bodyBufL;
    const ur = this.bodyBufR;
    ul.set(dl.subarray(0, n));
    ur.set(dr.subarray(0, n));
    this.bodyLow.process(ul, ur, n);
    this.bodyHigh.process(ul, ur, n);
    this.square(ul, ur, n);
    this.bodyFloor.process(ul, ur, n);
    // all that's added, the rumble under it filtered off, then onto the dry
    const back = 1 / level;
    const body = this.body * 0.2;
    for (let i = 0; i < n; i++) {
      const amount = body * ((hAt[i] as number) + 0.5 * (mAt[i] as number));
      al[i] = (al[i] as number) * back + amount * (ul[i] as number);
      ar[i] = (ar[i] as number) * back + amount * (ur[i] as number);
    }
    this.rumble.process(al, ar, n);
    for (let i = 0; i < n; i++) {
      const out = o0 + dout * (i + 1);
      l[i] = ((dl[i] as number) + (al[i] as number)) * out;
      r[i] = ((dr[i] as number) + (ar[i] as number)) * out;
    }
    this.harmonicsNow = this.harmonics;
    this.motionNow = this.motion;
    this.outputNow = this.output;
  }
  /** The groove's curve, leaned. */
  private groove(u: number): number {
    return (Math.tanh(u + this.bias) - this.center) * this.unslope;
  }
  /** Squared and centered, in place. */
  private square(ul: Float32Array, ur: Float32Array, n: number): void {
    const dcR = this.dcR;
    const s = this.dc;
    for (let i = 0; i < n; i++) {
      const a = (ul[i] as number) * (ul[i] as number);
      const b = (ur[i] as number) * (ur[i] as number);
      s[4] = a - (s[5] as number) + dcR * (s[4] as number);
      s[5] = a;
      s[6] = b - (s[7] as number) + dcR * (s[6] as number);
      s[7] = b;
      ul[i] = s[4] as number;
      ur[i] = s[6] as number;
    }
    for (const k of [4, 6]) if (Math.abs(s[k] as number) < 1e-20) s[k] = 0;
  }
  /** What's added, centered (the lean's offset would be lifted 20 dB by playback's low end). */
  private center2(al: Float32Array, ar: Float32Array, n: number): void {
    const dcR = this.dcR;
    const s = this.dc;
    for (let i = 0; i < n; i++) {
      const a = al[i] as number;
      const b = ar[i] as number;
      s[0] = a - (s[1] as number) + dcR * (s[0] as number);
      s[1] = a;
      s[2] = b - (s[3] as number) + dcR * (s[2] as number);
      s[3] = b;
      al[i] = s[0] as number;
      ar[i] = s[2] as number;
    }
    for (const k of [0, 2]) if (Math.abs(s[k] as number) < 1e-20) s[k] = 0;
  }
  /** One sample of the groove's level, up to twice the rate, through the cut and the stylus, and down: what they add. */
  private twiceOver(u: number, c: number, h: number, m: number, live: boolean): number {
    const t = (live ? this.quick[c] : this.twice[c]) as LinearTwice | Twice;
    t.up(u);
    const a = this.step(t.a, c, h, m);
    const b = this.step(t.b, c, h, m);
    return t.down(a, b);
  }
  /** One sample at twice the rate: what the cut and the stylus add, TRACE_BACK samples ago. */
  private step(u: number, c: number, h: number, m: number): number {
    const cut = this.cut[c] as Float64Array;
    const sent = this.sent[c] as Float64Array;
    const pos = ((this.pos[c] as number) + 1) & 15;
    this.pos[c] = pos;
    cut[pos] = this.groove(u);
    sent[pos] = u;
    const back = (pos - TRACE_BACK) & 15;
    const here = cut[back] as number;
    let add = h * (here - (sent[back] as number));
    if (m > 0) {
      // the groove's slope where the stylus is, and how far that sends it (never past TRACE_MOST):
      // ahead on the way up, behind on the way down
      const slope = ((cut[(back + 1) & 15] as number) - (cut[(back - 1) & 15] as number)) * 0.5;
      const stray = TRACE_MOST * Math.tanh((m * this.reach * slope * this.slopeScale) / TRACE_MOST);
      const where = TRACE_BACK - stray;
      const whole = Math.floor(where);
      const frac = where - whole;
      const i0 = (pos - whole) & 15;
      // between `whole` samples back and one more, read from the newer side
      const read = hermite(
        cut[(i0 + 1) & 15] as number,
        cut[i0] as number,
        cut[(i0 - 1) & 15] as number,
        cut[(i0 - 2) & 15] as number,
        frac,
      );
      add += read - here;
    }
    return add;
  }
  reset(): void {
    for (const t of [...this.twice, ...this.quick, ...this.quickDry]) t.reset();
    for (const b of [...this.cut, ...this.sent, ...this.quickBack]) b.fill(0);
    this.quickAt = 0;
    this.pos[0] = this.pos[1] = 0;
    this.pre.reset();
    this.post.reset();
    this.bodyLow.reset();
    this.bodyHigh.reset();
    this.bodyFloor.reset();
    this.rumble.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.dc.fill(0);
    this.at = 0;
    this.harmonicsNow = this.harmonics;
    this.motionNow = this.motion;
    this.outputNow = this.output;
  }
}
