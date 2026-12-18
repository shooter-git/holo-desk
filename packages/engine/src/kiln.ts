/**
 * Kiln: an analog saturator with five styles, each a model of a classic circuit's way of breaking up,
 * from a whisper of warmth to a full fuzz.
 *
 *   Tape     a 1950s tape machine's record/playback tube preamp: single-ended triode, the second
 *            harmonic first, the record stage's treble lift saturating before the rest, an output
 *            transformer that thickens the lows, a rounded top
 *   Console  a 1960s British studio console channel: transistor gain stages between transformers,
 *            firmer knee, odd harmonics with some even, the mids pushed first, low end that grits up
 *   Preamp   a 1970s class-A, transformer-coupled mic preamp: fat and smooth, second and third together,
 *            the input transformer's low-end saturation, a gentle presence
 *   Triode   a tube distortion unit's triode setting: strongly asymmetric, bias that sags as the sound
 *            pushes it (bloom), warm and even, the top softened
 *   Pentode  the same unit's pentode setting: a hard knee, the upper mids driven hardest, tight lows,
 *            bright and aggressive
 *
 * How it works (each piece from public circuit behavior): a low cut first (with Thump, a resonant
 * bump at its corner), then Drive, the Tone tilt before the curve, and the style's own pre-emphasis
 * (a frequency-dependent drive: what it lifts breaks up first). At eight times the rate (linear-phase
 * half-band filters, so a parallel blend stays flat): an asymmetric curve whose operating point is
 * biased off center and shifts further as the level rises (a tube's grid current charging its coupling
 * capacitor), then for the transformer styles a core that saturates on the low band only (the flux
 * a transformer carries grows as frequency falls). Back at the rate: the exact inverse of the
 * pre-emphasis, the style's voicing, the Tone's after-shelf, the high cut (6, 12 or 24 dB an octave),
 * DC taken off, Auto Gain (on by default: a level match worked out from the curve at a reference
 * level, so turning Drive changes the color, not the loudness), Mix with the dry held back to match,
 * and Output. Punish adds 20 dB of drive.
 */
import { paramValue } from '@holo/session';
import { Biquad, type BiquadKind, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** I₀, the zeroth-order modified Bessel function of the first kind (for a Kaiser window). */
function bessel0(x: number): number {
  const q = (x / 2) ** 2;
  let term = 1;
  let sum = 1;
  for (let k = 1; k < 60; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

/**
 * A short linear-phase half-band filter's odd taps h[2t − mid] for t = 0 … mid (h[0] = ½, the other
 * even taps 0): a Kaiser-windowed sinc, scaled so the band passes at exactly unity.
 */
function halfBand(pairs: number, beta: number): Float64Array {
  const mid = 2 * pairs - 1;
  const i0 = bessel0(beta);
  const taps = new Float64Array(mid + 1);
  let sum = 0;
  for (let t = 0; t <= mid; t++) {
    const n = 2 * t - mid;
    const x = (Math.PI * n) / 2;
    const w = bessel0(beta * Math.sqrt(Math.max(0, 1 - (n / (mid + 1)) ** 2))) / i0;
    taps[t] = (0.5 * Math.sin(x) * w) / x;
    sum += taps[t] as number;
  }
  for (let t = 0; t <= mid; t++) taps[t] = ((taps[t] as number) * 0.5) / sum;
  return taps;
}

/**
 * Twice to four times the rate: flat within 0.001 dB to 20 kHz, about 78 dB down where what it lets
 * by would fold under 24 kHz (11 frames late, at twice the rate).
 */
const INNER_TAPS = halfBand(6, 8);
/** Four to eight times: flat within 0.003 dB to 20 kHz, about 72 dB down where it matters (7 frames late, at four times the rate). */
const FINE_TAPS = halfBand(4, 8);

const [I0, I1, I2, I3, I4, I5] = Array.from(INNER_TAPS) as [number, number, number, number, number, number];
const [F0, F1, F2, F3] = Array.from(FINE_TAPS) as [number, number, number, number];

/** Twice to four times the rate and back, linear phase: INNER_TAPS, unrolled (11 frames late at twice the rate). */
class InnerTwice {
  a = 0;
  b = 0;
  private h0 = 0;
  private h1 = 0;
  private h2 = 0;
  private h3 = 0;
  private h4 = 0;
  private h5 = 0;
  private h6 = 0;
  private h7 = 0;
  private h8 = 0;
  private h9 = 0;
  private h10 = 0;
  private h11 = 0;
  private e0 = 0;
  private e1 = 0;
  private e2 = 0;
  private e3 = 0;
  private e4 = 0;
  private e5 = 0;
  private e6 = 0;
  private e7 = 0;
  private e8 = 0;
  private e9 = 0;
  private e10 = 0;
  private e11 = 0;
  private o0 = 0;
  private o1 = 0;
  private o2 = 0;
  private o3 = 0;
  private o4 = 0;
  private o5 = 0;
  private o6 = 0;
  up(x: number): void {
    this.h11 = this.h10;
    this.h10 = this.h9;
    this.h9 = this.h8;
    this.h8 = this.h7;
    this.h7 = this.h6;
    this.h6 = this.h5;
    this.h5 = this.h4;
    this.h4 = this.h3;
    this.h3 = this.h2;
    this.h2 = this.h1;
    this.h1 = this.h0;
    this.h0 = x;
    this.a =
      2 *
      (I0 * (this.h0 + this.h11) +
        I1 * (this.h1 + this.h10) +
        I2 * (this.h2 + this.h9) +
        I3 * (this.h3 + this.h8) +
        I4 * (this.h4 + this.h7) +
        I5 * (this.h5 + this.h6));
    this.b = this.h5;
  }
  down(first: number, second: number): number {
    this.e11 = this.e10;
    this.e10 = this.e9;
    this.e9 = this.e8;
    this.e8 = this.e7;
    this.e7 = this.e6;
    this.e6 = this.e5;
    this.e5 = this.e4;
    this.e4 = this.e3;
    this.e3 = this.e2;
    this.e2 = this.e1;
    this.e1 = this.e0;
    this.e0 = first;
    this.o6 = this.o5;
    this.o5 = this.o4;
    this.o4 = this.o3;
    this.o3 = this.o2;
    this.o2 = this.o1;
    this.o1 = this.o0;
    this.o0 = second;
    return (
      0.5 * this.o6 +
      I0 * (this.e0 + this.e11) +
      I1 * (this.e1 + this.e10) +
      I2 * (this.e2 + this.e9) +
      I3 * (this.e3 + this.e8) +
      I4 * (this.e4 + this.e7) +
      I5 * (this.e5 + this.e6)
    );
  }
  reset(): void {
    this.a =
      this.b =
      this.h0 =
      this.h1 =
      this.h2 =
      this.h3 =
      this.h4 =
      this.h5 =
      this.h6 =
      this.h7 =
      this.h8 =
      this.h9 =
      this.h10 =
      this.h11 =
      this.e0 =
      this.e1 =
      this.e2 =
      this.e3 =
      this.e4 =
      this.e5 =
      this.e6 =
      this.e7 =
      this.e8 =
      this.e9 =
      this.e10 =
      this.e11 =
      this.o0 =
      this.o1 =
      this.o2 =
      this.o3 =
      this.o4 =
      this.o5 =
      this.o6 =
        0;
  }
}

/** Four to eight times the rate and back, linear phase: FINE_TAPS, unrolled (7 frames late at four times the rate). */
class FineTwice {
  a = 0;
  b = 0;
  private h0 = 0;
  private h1 = 0;
  private h2 = 0;
  private h3 = 0;
  private h4 = 0;
  private h5 = 0;
  private h6 = 0;
  private h7 = 0;
  private e0 = 0;
  private e1 = 0;
  private e2 = 0;
  private e3 = 0;
  private e4 = 0;
  private e5 = 0;
  private e6 = 0;
  private e7 = 0;
  private o0 = 0;
  private o1 = 0;
  private o2 = 0;
  private o3 = 0;
  private o4 = 0;
  up(x: number): void {
    this.h7 = this.h6;
    this.h6 = this.h5;
    this.h5 = this.h4;
    this.h4 = this.h3;
    this.h3 = this.h2;
    this.h2 = this.h1;
    this.h1 = this.h0;
    this.h0 = x;
    this.a =
      2 * (F0 * (this.h0 + this.h7) + F1 * (this.h1 + this.h6) + F2 * (this.h2 + this.h5) + F3 * (this.h3 + this.h4));
    this.b = this.h3;
  }
  down(first: number, second: number): number {
    this.e7 = this.e6;
    this.e6 = this.e5;
    this.e5 = this.e4;
    this.e4 = this.e3;
    this.e3 = this.e2;
    this.e2 = this.e1;
    this.e1 = this.e0;
    this.e0 = first;
    this.o4 = this.o3;
    this.o3 = this.o2;
    this.o2 = this.o1;
    this.o1 = this.o0;
    this.o0 = second;
    return (
      0.5 * this.o4 +
      F0 * (this.e0 + this.e7) +
      F1 * (this.e1 + this.e6) +
      F2 * (this.e2 + this.e5) +
      F3 * (this.e3 + this.e4)
    );
  }
  reset(): void {
    this.a =
      this.b =
      this.h0 =
      this.h1 =
      this.h2 =
      this.h3 =
      this.h4 =
      this.h5 =
      this.h6 =
      this.h7 =
      this.e0 =
      this.e1 =
      this.e2 =
      this.e3 =
      this.e4 =
      this.e5 =
      this.e6 =
      this.e7 =
      this.o0 =
      this.o1 =
      this.o2 =
      this.o3 =
      this.o4 =
        0;
  }
}

/**
 * Frames Kiln holds the sound back (none in Low Latency Mode): the first half-band pair's 31, then
 * the later pairs': the third's 7 frames at four times the rate and one more make 8 (4 at twice the
 * rate); the second's 11 at twice the rate, those 4 and one more make 16, which is 8 at the base.
 */
export const KILN_LATENCY = LINEAR_TWICE_LATENCY + 8;

/** The style names, in the order the Style setting has them. */
export const KILN_STYLES = ['Tape', 'Console', 'Preamp', 'Triode', 'Pentode'] as const;

/** A filter of the chain. */
interface Section {
  kind: BiquadKind;
  hz: number;
  q: number;
  db: number;
}

/** What one style is. */
export interface KilnStyle {
  /** How hot the sound hits the curve: curve units for a sound at full scale. */
  scale: number;
  /** The curve's knee: 0 a soft one (x / √(1 + x²)), 1 tanh, 2 a hard one (x / ⁴√(1 + x⁴)). */
  knee: 0 | 1 | 2;
  /** How soon each half of the wave flattens (higher: sooner). Unequal halves make even harmonics. */
  pos: number;
  neg: number;
  /** The operating point, off center (curve units), and how far it slides as the level rises. */
  bias: number;
  sag: number;
  /** The transformer's low-band saturation (0 none) and where its low band ends. */
  core: number;
  coreHz: number;
  /** Before the curve, undone exactly after it: what it lifts breaks up first. */
  emphasis: Section[];
  /** After: the circuit's own tone. */
  voicing: Section[];
}

export const KILN_STYLE_DEFS: readonly KilnStyle[] = [
  // Tape: the record amp's treble lift into a soft, lopsided triode, a transformer's thick lows
  {
    scale: 0.45,
    knee: 0,
    pos: 1.3,
    neg: 0.9,
    bias: 0.1,
    sag: 0.1,
    core: 0.45,
    coreHz: 110,
    emphasis: [{ kind: 'highshelf', hz: 3200, q: 0.7, db: 4.5 }],
    voicing: [
      { kind: 'peak', hz: 85, q: 0.8, db: 1.4 },
      { kind: 'peak', hz: 450, q: 0.7, db: 0.6 },
      { kind: 'highshelf', hz: 10000, q: 0.7, db: -1.8 },
    ],
  },
  // Console: the mids hit first, a firmer transistor knee, transformers that grit the lows
  {
    scale: 0.75,
    knee: 2,
    pos: 1.1,
    neg: 1,
    bias: 0.05,
    sag: 0.05,
    core: 0.8,
    coreHz: 140,
    emphasis: [{ kind: 'peak', hz: 1600, q: 0.75, db: 4 }],
    voicing: [
      { kind: 'peak', hz: 65, q: 0.9, db: 1 },
      { kind: 'peak', hz: 2800, q: 0.9, db: 0.8 },
      { kind: 'highshelf', hz: 14000, q: 0.7, db: -2 },
    ],
  },
  // Preamp: the lows drive the transformer, a smooth class-A curve, a little presence
  {
    scale: 0.55,
    knee: 1,
    pos: 1.2,
    neg: 1,
    bias: 0.08,
    sag: 0.08,
    core: 0.7,
    coreHz: 95,
    emphasis: [{ kind: 'lowshelf', hz: 160, q: 0.7, db: 3.5 }],
    voicing: [
      { kind: 'peak', hz: 100, q: 0.7, db: 1.6 },
      { kind: 'peak', hz: 3300, q: 0.8, db: 1 },
      { kind: 'highshelf', hz: 16000, q: 0.7, db: -1.2 },
    ],
  },
  // Triode: strongly lopsided, the bias sags as it's pushed (bloom), warm, the top softened
  {
    scale: 0.4,
    knee: 0,
    pos: 1.4,
    neg: 0.8,
    bias: 0.15,
    sag: 0.3,
    core: 0,
    coreHz: 100,
    emphasis: [{ kind: 'highshelf', hz: 4000, q: 0.7, db: -2 }],
    voicing: [
      { kind: 'peak', hz: 140, q: 0.7, db: 1.2 },
      { kind: 'highshelf', hz: 6500, q: 0.7, db: -3.5 },
    ],
  },
  // Pentode: the upper mids driven hardest into a hard knee, lows kept tight, bright
  {
    scale: 0.7,
    knee: 2,
    pos: 1.3,
    neg: 1,
    bias: 0.12,
    sag: 0.15,
    core: 0,
    coreHz: 100,
    emphasis: [
      { kind: 'peak', hz: 2300, q: 0.7, db: 6 },
      { kind: 'lowshelf', hz: 180, q: 0.7, db: -4 },
    ],
    voicing: [
      { kind: 'lowshelf', hz: 110, q: 0.7, db: -1.5 },
      { kind: 'highshelf', hz: 5500, q: 0.7, db: 1.5 },
    ],
  },
];

/** The knee's slope at `u`. */
function kneeSlope(u: number, k: number): number {
  if (k === 1) {
    const t = Math.tanh(u);
    return 1 - t * t;
  }
  if (k === 2) {
    const u4 = u * u * u * u;
    return (1 + u4) ** -1.25;
  }
  return (1 + u * u) ** -1.5;
}

/** The style's curve, before its bias: each half flattening at its own pace. */
function halves(u: number, s: KilnStyle): number {
  return hv(u, s.pos, s.neg, s.knee);
}

/** halves(), its numbers passed as they are (the hot path's: nothing looked up per sample). */
function hv(u: number, pos: number, neg: number, k: number): number {
  const g = u >= 0 ? pos : neg;
  const x = u * g;
  if (k === 0) return x / (g * Math.sqrt(1 + x * x));
  if (k === 2) {
    const x2 = x * x;
    return x / (g * Math.sqrt(Math.sqrt(1 + x2 * x2)));
  }
  return Math.tanh(x) / g;
}

function halvesSlope(u: number, s: KilnStyle): number {
  return u >= 0 ? kneeSlope(u * s.pos, s.knee) : kneeSlope(u * s.neg, s.knee);
}

/** One sample through a style's curve at a bias, centered and 1 for 1 when quiet (as at the bias at rest). */
export function kilnCurve(u: number, s: KilnStyle, bias = s.bias): number {
  return (halves(u + bias, s) - halves(bias, s)) / halvesSlope(s.bias, s);
}

/** The transformer's core on its low band (curve units in and out): soft, never past ±1. */
function coreSat(t: number): number {
  return t / Math.sqrt(1 + t * t);
}

/** The level Auto Gain matches at: a sine at −16 dBFS RMS. */
const AUTO_REF = Math.SQRT2 * dbToGain(-16);

/** Settings that change the chain's shape: moved, the wet fades out, changes, and fades back in. */
interface Shape {
  style: number;
  slope: number;
  hasHighCut: boolean;
}

/** What Kiln's settings come to. */
function plan(p: Record<string, number>) {
  const v = (id: string) => paramValue('kiln', p, id);
  const style = Math.max(0, Math.min(KILN_STYLES.length - 1, Math.round(v('style'))));
  const s = KILN_STYLE_DEFS[style] as KilnStyle;
  const punish = v('punish') >= 0.5;
  const drive = dbToGain(v('drive') + (punish ? 20 : 0));
  const tone = Math.max(-1, Math.min(1, v('tone') / 100));
  const highCut = v('highCut');
  return {
    style,
    s,
    drive,
    tone,
    mix: v('mix') / 100,
    auto: v('autoGain') >= 0.5,
    output: dbToGain(v('output')),
    lowCut: v('lowCut'),
    thump: v('thump') / 100,
    highCut,
    hasHighCut: highCut < 19990,
    slope: Math.max(0, Math.min(2, Math.round(v('slope')))),
  };
}

/** What a run of sections does to a sine at `hz` (linear gain). */
function sectionsGain(sections: Section[], hz: number, sr: number): number {
  const w = (2 * Math.PI * hz) / sr;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  let g = 1;
  const f = new Biquad();
  for (const sec of sections) {
    f.set(sec.kind, sec.hz, sec.q, sec.db, sr);
    const nr = f.b0 + f.b1 * c1 + f.b2 * c2;
    const ni = f.b1 * s1 + f.b2 * s2;
    const dr = 1 + f.a1 * c1 + f.a2 * c2;
    const di = f.a1 * s1 + f.a2 * s2;
    g *= Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  return g;
}

/**
 * Auto Gain's level match for a style at a drive: what a sine at the reference level loses or gains
 * through the curve, taken back off (a heavily driven sound, loud for its level, a touch more).
 */
export function kilnAutoGain(s: KilnStyle, drive: number): number {
  const N = 64;
  // (at 1 kHz, where the pre-emphasis drives it this much harder, undone after)
  const lift = sectionsGain(s.emphasis, 1000, 48000);
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const x = AUTO_REF * Math.sin((2 * Math.PI * (i + 0.5)) / N);
    const y = kilnCurve(x * drive * lift * s.scale, s) / (s.scale * lift);
    sum += y * y;
  }
  const rms = Math.sqrt(sum / N);
  const ref = AUTO_REF / Math.SQRT2;
  if (rms < 1e-12) return 1;
  // (how far the curve holds the reference down: a sound that's squashed sounds louder than its RMS)
  const held = Math.min(1, rms / (ref * drive));
  const extra = dbToGain(-1 * (1 - held));
  return (ref / rms) * extra;
}

/**
 * A wave through Kiln's curve as its settings stand (for its display): `n` points of a test wave
 * (a fundamental with a little of its second and third) at the reference level, driven, in curve units,
 * and what the curve makes of them.
 */
export function kilnWave(params: Record<string, number>, n: number): { input: Float32Array; output: Float32Array } {
  const { s, drive } = plan(params);
  const input = new Float32Array(n);
  const output = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const x = AUTO_REF * 1.4 * (Math.sin(t) + 0.22 * Math.sin(2 * t + 0.6) + 0.12 * Math.sin(3 * t));
    const u = x * drive * s.scale;
    input[i] = u;
    output[i] = kilnCurve(u, s);
  }
  return { input, output };
}

/** Points in each of the scope's two captured waves. */
export const KILN_WAVE = 120;
/** Base-rate samples between captured points. */
const WAVE_STEP = 4;
/**
 * The scope's layout: [0] the input's peak (dBFS), [1] the output's peak (dBFS), [2] the hottest the
 * curve was hit (curve units), [3] a count that goes up with each new capture, [4] the style, then
 * KILN_WAVE points of the wave going into the curve and KILN_WAVE of what came out (curve units).
 */
export const KILN_SCOPE_WAVE = 5;

/** How fast the bias slides as the level rises and falls back (seconds). */
const SAG_ATTACK = 0.003;
const SAG_RELEASE = 0.09;
/** How long a change of style or slope fades the wet out (and back in) over (seconds). */
const SWAP_TIME = 0.004;

/** One channel's state through the curve. */
class Lane {
  readonly outer: LinearTwice | Twice;
  readonly inner: InnerTwice | Twice;
  readonly fine: FineTwice | Twice;
  /** The twice-rate frame held back, and the four-times-rate one (so each pair's delay comes to whole frames). */
  held = 0;
  held4 = 0;
  env = 0;
  coreLow = 0;
  dcX = 0;
  dcY = 0;
  constructor(linear: boolean) {
    this.outer = linear ? new LinearTwice() : new Twice();
    this.inner = linear ? new InnerTwice() : new Twice();
    this.fine = linear ? new FineTwice() : new Twice();
  }
  reset(): void {
    this.outer.reset();
    this.inner.reset();
    this.fine.reset();
    this.held = 0;
    this.held4 = 0;
    this.env = 0;
    this.coreLow = 0;
    this.dcX = 0;
    this.dcY = 0;
  }
}

/** A run of biquads in order, stereo, the ones at 0 dB passed by. */
class Chain {
  readonly filters: Biquad[] = [];
  readonly on: boolean[] = [];
  set(sections: Section[], sr: number, invert = false): void {
    while (this.filters.length < sections.length) {
      this.filters.push(new Biquad());
      this.on.push(false);
    }
    for (let i = 0; i < this.filters.length; i++) {
      const sec = sections[i];
      const f = this.filters[i] as Biquad;
      this.on[i] = Boolean(sec && Math.abs(sec.db) > 1e-4);
      if (!sec) continue;
      f.set(sec.kind, sec.hz, sec.q, sec.db, sr);
      if (invert) {
        // the exact undoing: numerator and denominator swapped (a shelf or a bell is minimum phase)
        const { b0, b1, b2, a1, a2 } = f;
        f.b0 = 1 / b0;
        f.b1 = a1 / b0;
        f.b2 = a2 / b0;
        f.a1 = b1 / b0;
        f.a2 = b2 / b0;
      }
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < this.filters.length; i++) if (this.on[i]) (this.filters[i] as Biquad).process(l, r, n);
  }
  reset(): void {
    for (const f of this.filters) f.reset();
  }
}

export class Kiln implements Effect {
  gr = 0;
  scope = new Float32Array(KILN_SCOPE_WAVE + 2 * KILN_WAVE);
  private readonly host: Host;
  private s: KilnStyle = KILN_STYLE_DEFS[0] as KilnStyle;
  private shape: Shape = { style: 0, slope: 0, hasHighCut: false };
  /** A change of shape waiting for the wet to fade out. */
  private pending: ReturnType<typeof plan> | null = null;
  private swap = 1;
  private swapDir = 0;
  private swapStep = 1;
  private drive = 1;
  private post = 1;
  private mix = 1;
  private output = 1;
  private driveNow = Number.NaN;
  private postNow = 1;
  private mixNow = 1;
  private outputNow = 1;
  private readonly lowCut = new Biquad();
  private readonly tonePre = new Chain();
  private readonly tonePost = new Chain();
  private readonly emphasis = new Chain();
  private readonly deemphasis = new Chain();
  private readonly voicing = new Chain();
  private readonly highCut = [new Biquad(), new Biquad()];
  private onePole = 0;
  private opL = 0;
  private opR = 0;
  private readonly lanes = [new Lane(true), new Lane(true)];
  /** Low Latency Mode's lanes (all-pass half-bands), and the dry through the same outer pair. */
  private readonly quick = [new Lane(false), new Lane(false)];
  private readonly quickDry = [new Twice(), new Twice()];
  private readonly dryL = new Float32Array(KILN_LATENCY);
  private readonly dryR = new Float32Array(KILN_LATENCY);
  private at = 0;
  private wetL = new Float32Array(128);
  private wetR = new Float32Array(128);
  private sagAtk = 0;
  private sagRel = 0;
  private coreC = 0;
  /** 1 over the curve's slope at its resting bias (so a quiet sound comes through 1 for 1). */
  private unslope = 1;
  private dcR = 0.9995;
  /** The capture of the wave for the display. */
  private capturing = false;
  private capAt = 0;
  private capWait = 0;
  private capStep = 0;
  private lastU = 0;
  private readonly capIn = new Float32Array(KILN_WAVE);
  private readonly capOut = new Float32Array(KILN_WAVE);
  private captures = 0;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    this.sagAtk = 1 - Math.exp(-1 / (SAG_ATTACK * sr));
    this.sagRel = 1 - Math.exp(-1 / (SAG_RELEASE * sr));
    this.dcR = 1 - (2 * Math.PI * 5) / host.sr;
    this.swapStep = 1 / Math.max(1, SWAP_TIME * host.sr);
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : KILN_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const pl = plan(p);
    const first = Number.isNaN(this.driveNow);
    const reshaped =
      pl.style !== this.shape.style || pl.slope !== this.shape.slope || pl.hasHighCut !== this.shape.hasHighCut;
    if (first || !reshaped) {
      this.configure(pl, first);
      if (!this.pending) this.shape = { style: pl.style, slope: pl.slope, hasHighCut: pl.hasHighCut };
      else this.pending = pl;
    } else {
      // the chain's shape changes: fade the wet out, then change it (configure() at the bottom)
      this.pending = pl;
      this.swapDir = -1;
      this.configure(
        { ...pl, style: this.shape.style, s: this.s, slope: this.shape.slope, hasHighCut: this.shape.hasHighCut },
        false,
      );
    }
  }
  private configure(pl: ReturnType<typeof plan>, first: boolean): void {
    const sr = this.host.sr;
    const s = pl.s;
    const styleChanged = s !== this.s;
    this.s = s;
    this.drive = pl.drive;
    this.post = pl.auto ? kilnAutoGain(s, pl.drive) : 1;
    this.mix = pl.mix;
    this.output = pl.output;
    // Thump: the low cut's corner made resonant (a bump just above where it cuts)
    this.lowCut.set('highpass', Math.max(10, pl.lowCut), Math.SQRT1_2 + pl.thump * 2.1, 0, sr);
    const t = pl.tone;
    this.tonePre.set(
      [
        { kind: 'lowshelf', hz: 250, q: 0.6, db: -3 * t },
        { kind: 'highshelf', hz: 2500, q: 0.6, db: 4 * t },
      ],
      sr,
    );
    this.tonePost.set([{ kind: 'highshelf', hz: 5000, q: 0.6, db: 2.5 * t }], sr);
    this.emphasis.set(s.emphasis, sr);
    this.deemphasis.set(s.emphasis, sr, true);
    this.voicing.set(s.voicing, sr);
    const hc = Math.min(pl.highCut, sr * 0.45);
    if (pl.slope === 2) {
      // (a fourth-order Butterworth: two sections)
      (this.highCut[0] as Biquad).set('lowpass', hc, 0.5412, 0, sr);
      (this.highCut[1] as Biquad).set('lowpass', hc, 1.3066, 0, sr);
    } else (this.highCut[0] as Biquad).set('lowpass', hc, Math.SQRT1_2, 0, sr);
    this.onePole = 1 - Math.exp((-2 * Math.PI * hc) / sr);
    this.coreC = 1 - Math.exp((-2 * Math.PI * s.coreHz) / sr);
    this.unslope = 1 / halvesSlope(s.bias, s);
    if (first) {
      this.driveNow = this.drive;
      this.postNow = this.post;
      this.mixNow = this.mix;
      this.outputNow = this.output;
      this.shape = { style: pl.style, slope: pl.slope, hasHighCut: pl.hasHighCut };
    }
    if (styleChanged && !first) {
      this.emphasis.reset();
      this.deemphasis.reset();
      this.voicing.reset();
    }
  }
  /** The swap's bottom: the wet is silent, the new shape goes in. */
  private reshape(): void {
    const pl = this.pending;
    this.pending = null;
    if (!pl) return;
    this.configure(pl, false);
    this.shape = { style: pl.style, slope: pl.slope, hasHighCut: pl.hasHighCut };
    this.emphasis.reset();
    this.deemphasis.reset();
    this.voicing.reset();
    for (const f of this.highCut) f.reset();
    this.opL = this.opR = 0;
    for (const lane of [...this.lanes, ...this.quick]) {
      lane.env = 0;
      lane.coreLow = 0;
    }
    // (the gains go straight to where they're set: nothing's heard of the wet to glide)
    this.driveNow = this.drive;
    this.postNow = this.post;
  }
  /**
   * One base-rate sample of the lane through the curve at eight times the rate, then the transformer:
   * the driven sound in, the shaped sound out (curve units in, curve units out).
   */
  private curve(lane: Lane, u: number, live: boolean, capture: boolean): number {
    const s = this.s;
    // the operating point slides as the level rises (the coupling capacitor charging), and back
    const au = u < 0 ? -u : u;
    let env = lane.env;
    env += (au > env ? this.sagAtk : this.sagRel) * (au - env);
    lane.env = env < 1e-12 ? 0 : env;
    const bias = s.bias + s.sag * env;
    const center = halves(bias, s);
    const unslope = this.unslope;
    const { pos, neg, knee: k } = s;
    const { outer, inner, fine } = lane;
    outer.up(u);
    const a = outer.a;
    const b = outer.b;
    // four samples at four times the rate, each through the eight-times stage (one frame late there,
    // so its delay comes to whole frames)
    inner.up(a);
    const p0 = inner.a;
    const q0 = inner.b;
    fine.up(p0);
    let y = fine.down(
      (hv(fine.a + bias, pos, neg, k) - center) * unslope,
      (hv(fine.b + bias, pos, neg, k) - center) * unslope,
    );
    let y0 = live ? y : lane.held4;
    if (!live) lane.held4 = y;
    if (capture) this.capOut[this.capAt] = y0;
    fine.up(q0);
    y = fine.down(
      (hv(fine.a + bias, pos, neg, k) - center) * unslope,
      (hv(fine.b + bias, pos, neg, k) - center) * unslope,
    );
    let y1 = live ? y : lane.held4;
    if (!live) lane.held4 = y;
    const first = inner.down(y0, y1);
    inner.up(b);
    const p1 = inner.a;
    const q1 = inner.b;
    fine.up(p1);
    y = fine.down(
      (hv(fine.a + bias, pos, neg, k) - center) * unslope,
      (hv(fine.b + bias, pos, neg, k) - center) * unslope,
    );
    y0 = live ? y : lane.held4;
    if (!live) lane.held4 = y;
    fine.up(q1);
    y = fine.down(
      (hv(fine.a + bias, pos, neg, k) - center) * unslope,
      (hv(fine.b + bias, pos, neg, k) - center) * unslope,
    );
    y1 = live ? y : lane.held4;
    if (!live) lane.held4 = y;
    const second = inner.down(y0, y1);
    let out: number;
    if (live) out = outer.down(first, second);
    else {
      // (the twice-rate stream one frame late: the pairs' delays a whole number of base frames)
      out = outer.down(lane.held, first);
      lane.held = second;
    }
    const core = s.core;
    if (core > 0) {
      // the transformer: its core saturates on the low band alone (smooth enough to need no more rate)
      const low = lane.coreLow + this.coreC * (out - lane.coreLow);
      lane.coreLow = Math.abs(low) < 1e-20 ? 0 : low;
      out += (coreSat(low * core) / core - low) * 0.9;
    }
    return out;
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
    let inPeak = 0;
    for (let i = 0; i < n; i++) {
      const xl = l[i] as number;
      const xr = r[i] as number;
      wl[i] = xl;
      wr[i] = xr;
      const m = Math.max(Math.abs(xl), Math.abs(xr));
      if (m > inPeak) inPeak = m;
    }
    this.lowCut.process(wl, wr, n);
    // Drive (gliding across the block), into curve units
    const scale = this.s.scale;
    const d0 = this.driveNow;
    const dd = (this.drive - d0) / n;
    for (let i = 0; i < n; i++) {
      const g = (d0 + dd * (i + 1)) * scale;
      wl[i] = (wl[i] as number) * g;
      wr[i] = (wr[i] as number) * g;
    }
    this.tonePre.process(wl, wr, n);
    this.emphasis.process(wl, wr, n);
    const [ll, lr] = (live ? this.quick : this.lanes) as [Lane, Lane];
    let hot = 0;
    for (let i = 0; i < n; i++) {
      const ul = wl[i] as number;
      const ur = wr[i] as number;
      const au = Math.abs(ul) > Math.abs(ur) ? Math.abs(ul) : Math.abs(ur);
      if (au > hot) hot = au;
      const capture = this.track(ul);
      wl[i] = this.curve(ll, ul, live, capture);
      wr[i] = this.curve(lr, ur, live, false);
      if (capture) this.advance();
    }
    this.deemphasis.process(wl, wr, n);
    this.voicing.process(wl, wr, n);
    this.tonePost.process(wl, wr, n);
    if (this.shape.hasHighCut) {
      if (this.shape.slope === 0) {
        const c = this.onePole;
        let { opL, opR } = this;
        for (let i = 0; i < n; i++) {
          opL += c * ((wl[i] as number) - opL);
          opR += c * ((wr[i] as number) - opR);
          wl[i] = opL;
          wr[i] = opR;
        }
        this.opL = Math.abs(opL) < 1e-20 ? 0 : opL;
        this.opR = Math.abs(opR) < 1e-20 ? 0 : opR;
      } else {
        (this.highCut[0] as Biquad).process(wl, wr, n);
        if (this.shape.slope === 2) (this.highCut[1] as Biquad).process(wl, wr, n);
      }
    }
    // back from curve units, DC off, level matched, blended with the dry, out
    const dcR = this.dcR;
    const L = KILN_LATENCY;
    const { dryL, dryR } = this;
    let at = this.at;
    const p0 = this.postNow;
    const dp = (this.post - p0) / n;
    const m0 = this.mixNow;
    const dm = (this.mix - m0) / n;
    const o0 = this.outputNow;
    const dout = (this.output - o0) / n;
    const inv = 1 / scale;
    let outPeak = 0;
    let { swap } = this;
    const lane0 = ll;
    const lane1 = lr;
    let x0 = lane0.dcX;
    let y0 = lane0.dcY;
    let x1 = lane1.dcX;
    let y1 = lane1.dcY;
    for (let i = 0; i < n; i++) {
      let dl = l[i] as number;
      let dr = r[i] as number;
      if (live) {
        const ql = this.quickDry[0] as Twice;
        const qr = this.quickDry[1] as Twice;
        ql.up(dl);
        dl = ql.down(ql.a, ql.b);
        qr.up(dr);
        dr = qr.down(qr.a, qr.b);
      } else {
        const hl = dryL[at] as number;
        const hr = dryR[at] as number;
        dryL[at] = dl;
        dryR[at] = dr;
        dl = hl;
        dr = hr;
        at = at + 1 === L ? 0 : at + 1;
      }
      const sl = (wl[i] as number) * inv;
      const sr = (wr[i] as number) * inv;
      y0 = sl - x0 + dcR * y0;
      x0 = sl;
      y1 = sr - x1 + dcR * y1;
      x1 = sr;
      // a change of shape: the wet fades out, the shape changes at the bottom, and fades back in
      if (this.swapDir !== 0) {
        swap += this.swapDir * this.swapStep;
        if (swap <= 0) {
          swap = 0;
          this.swapDir = 1;
          this.reshape();
        } else if (swap >= 1) {
          swap = 1;
          this.swapDir = 0;
        }
      }
      const g = (p0 + dp * (i + 1)) * swap;
      const mx = m0 + dm * (i + 1);
      const out = o0 + dout * (i + 1);
      const ol = (dl + mx * (y0 * g - dl)) * out;
      const or = (dr + mx * (y1 * g - dr)) * out;
      l[i] = ol;
      r[i] = or;
      const m = Math.abs(ol) > Math.abs(or) ? Math.abs(ol) : Math.abs(or);
      if (m > outPeak) outPeak = m;
    }
    lane0.dcX = x0;
    lane0.dcY = Math.abs(y0) < 1e-20 ? 0 : y0;
    lane1.dcX = x1;
    lane1.dcY = Math.abs(y1) < 1e-20 ? 0 : y1;
    this.swap = swap;
    this.at = at;
    this.driveNow = this.drive;
    this.postNow = this.post;
    this.mixNow = this.mix;
    this.outputNow = this.output;
    // how far the curve holds its hottest peak down, at the blend: what the meters and `measure` read
    const kept = hot > 1e-9 ? Math.abs(kilnCurve(hot, this.s)) / hot : 1;
    const blended = 1 - this.mix * (1 - Math.min(1, kept));
    this.gr = blended < 1 ? 20 * Math.log10(blended) : 0;
    const sc = this.scope;
    sc[0] = 20 * Math.log10(inPeak + 1e-10);
    sc[1] = 20 * Math.log10(outPeak + 1e-10);
    sc[2] = hot;
    sc[4] = this.shape.style;
  }
  /** Whether this sample's point goes into the capture (armed at a rising zero crossing). */
  private track(u: number): boolean {
    const prev = this.lastU;
    this.lastU = u;
    if (!this.capturing) {
      // (a wave that doesn't cross zero for a while is captured where it is)
      if ((prev < 0 && u >= 0) || ++this.capWait > 9600) {
        this.capturing = true;
        this.capAt = 0;
        this.capStep = 0;
        this.capWait = 0;
      } else return false;
    }
    const take = this.capStep === 0;
    this.capStep = (this.capStep + 1) % WAVE_STEP;
    if (take) this.capIn[this.capAt] = u;
    return take;
  }
  /** After a captured point: on to the next, and the whole wave out to the scope when it's full. */
  private advance(): void {
    this.capAt++;
    if (this.capAt < KILN_WAVE) return;
    this.capturing = false;
    this.captures = (this.captures + 1) % 1e6;
    const sc = this.scope;
    sc.set(this.capIn, KILN_SCOPE_WAVE);
    sc.set(this.capOut, KILN_SCOPE_WAVE + KILN_WAVE);
    sc[3] = this.captures;
  }
  reset(): void {
    for (const lane of [...this.lanes, ...this.quick]) lane.reset();
    for (const t of this.quickDry) t.reset();
    this.lowCut.reset();
    this.tonePre.reset();
    this.tonePost.reset();
    this.emphasis.reset();
    this.deemphasis.reset();
    this.voicing.reset();
    for (const f of this.highCut) f.reset();
    this.opL = this.opR = 0;
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.at = 0;
    this.gr = 0;
    this.scope.fill(0);
    this.capturing = false;
    if (this.pending) this.reshape();
    this.swap = 1;
    this.swapDir = 0;
    this.driveNow = this.drive;
    this.postNow = this.post;
    this.mixNow = this.mix;
    this.outputNow = this.output;
  }
}
