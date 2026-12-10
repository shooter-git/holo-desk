/**
 * Dynamics by frequency: a compressor for each of four bands, a de-esser, and an equalizer whose
 * bands move with the level they hear. Each reads its settings from the shared plugin table and runs
 * a stereo block in place, allocating nothing while it plays.
 */
import { paramValue } from '@holo/session';
import { Split } from './crossover.ts';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

const DB = 20 / Math.LN10;
/** Quieter than this (linear) is read as silence: no logarithm of nothing. */
const FLOOR = 1e-7;
const FLOOR_DB = -140;

/** A one-pole's coefficient that gets about 63% of the way in `ms`. */
const toward = (ms: number, sr: number): number => 1 - Math.exp(-1 / Math.max(1, (ms / 1000) * sr));

/** dB taken off above a threshold at a ratio, through a knee `w` dB wide (≥ 0, as a positive number). */
function reduction(level: number, threshold: number, slope: number, w: number): number {
  const x = level - threshold;
  if (w > 0 && x > -w / 2 && x < w / 2) return (slope * (x + w / 2) ** 2) / (2 * w);
  return x >= w / 2 ? slope * x : 0;
}

export const MULTIBAND_BANDS = 4;

/**
 * Multiband Compressor: the sound split at three points into four bands, each with a compressor of
 * its own (threshold, ratio, attack, release, gain), then added back together. With every band at
 * 1:1 and no gain, what comes out is what went in but for the crossovers' phase.
 *
 * Its window's readings (scope): each band's reduction (dB, ≤ 0), then the level each band's detector
 * hears (dB): its own band's, or with a side chain that band of the other sound.
 */
export class MultibandCompressor implements Effect {
  gr = 0;
  readonly scope = new Float32Array(MULTIBAND_BANDS * 2);
  private readonly mid = new Split();
  private readonly low = new Split();
  private readonly high = new Split();
  /** The four bands' channels, low to high (the first is the block itself). */
  private readonly bl: Float32Array[];
  private readonly br: Float32Array[];
  private readonly dryL: Float32Array;
  private readonly dryR: Float32Array;
  private readonly threshold = new Float64Array(MULTIBAND_BANDS);
  private readonly slope = new Float64Array(MULTIBAND_BANDS);
  private readonly att = new Float64Array(MULTIBAND_BANDS);
  private readonly rel = new Float64Array(MULTIBAND_BANDS);
  private readonly makeup = new Float64Array(MULTIBAND_BANDS);
  private readonly on = new Uint8Array(MULTIBAND_BANDS);
  /** Each band's detector (dB) and the level it last read going in. */
  private readonly env = new Float64Array(MULTIBAND_BANDS).fill(FLOOR_DB);
  private knee = 6;
  private out = 1;
  private mix = 1;
  private readonly host: Host;
  /**
   * A side chain, split at the same three points: each band's detector hears that band of the other
   * sound (the bass's lows duck to the kick's lows, its top keeps its own), null for its own.
   */
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private readonly keyMid = new Split();
  private readonly keyLow = new Split();
  private readonly keyHigh = new Split();
  private readonly kbl: Float32Array[];
  private readonly kbr: Float32Array[];
  constructor(host: Host, block = 1024) {
    this.host = host;
    this.bl = [0, 1, 2, 3].map(() => new Float32Array(block));
    this.br = [0, 1, 2, 3].map(() => new Float32Array(block));
    this.kbl = [0, 1, 2, 3].map(() => new Float32Array(block));
    this.kbr = [0, 1, 2, 3].map(() => new Float32Array(block));
    this.dryL = new Float32Array(block);
    this.dryR = new Float32Array(block);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('multiband', p, id);
    const sr = this.host.sr;
    // (the points kept in order, an octave's third apart at least, whatever the knobs say)
    const xLow = v('xLow');
    const xMid = Math.max(v('xMid'), xLow * 1.26);
    const xHigh = Math.max(v('xHigh'), xMid * 1.26);
    this.low.set(xLow, sr);
    this.mid.set(xMid, sr);
    this.high.set(xHigh, sr);
    this.keyLow.set(xLow, sr);
    this.keyMid.set(xMid, sr);
    this.keyHigh.set(xHigh, sr);
    this.dryLow.set('allpass', xLow, Math.SQRT1_2, 0, sr);
    this.dryMid.set('allpass', xMid, Math.SQRT1_2, 0, sr);
    this.dryHigh.set('allpass', xHigh, Math.SQRT1_2, 0, sr);
    for (let b = 0; b < MULTIBAND_BANDS; b++) {
      const k = b + 1;
      this.threshold[b] = v(`t${k}`);
      this.slope[b] = 1 - 1 / Math.max(1, v(`r${k}`));
      this.att[b] = toward(v(`a${k}`), sr);
      this.rel[b] = toward(v(`l${k}`), sr);
      this.makeup[b] = dbToGain(v(`g${k}`));
      this.on[b] = v(`on${k}`) >= 0.5 ? 1 : 0;
    }
    this.knee = v('knee');
    this.out = dbToGain(v('output'));
    this.mix = v('mix') / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { bl, br, dryL, dryR, mix, out, knee } = this;
    const dry = mix < 1;
    if (dry)
      for (let i = 0; i < n; i++) {
        dryL[i] = l[i] as number;
        dryR[i] = r[i] as number;
      }
    const l0 = bl[0] as Float32Array;
    const r0 = br[0] as Float32Array;
    const l1 = bl[1] as Float32Array;
    const r1 = br[1] as Float32Array;
    const l2 = bl[2] as Float32Array;
    const r2 = br[2] as Float32Array;
    const l3 = bl[3] as Float32Array;
    const r3 = br[3] as Float32Array;
    for (let i = 0; i < n; i++) {
      l0[i] = l[i] as number;
      r0[i] = r[i] as number;
    }
    // the middle point first, then each half at its own point; before that each half takes the
    // other half's point as phase alone, so all four bands are in step and add back up flat
    this.mid.run(l0, r0, l2, r2, n);
    this.high.ap.process(l0, r0, n);
    this.low.ap.process(l2, r2, n);
    this.low.run(l0, r0, l1, r1, n);
    this.high.run(l2, r2, l3, r3, n);
    // a side chain split the same way, for the detectors alone
    const keyed = this.kl !== null && this.kr !== null;
    if (keyed) {
      const { kbl, kbr } = this;
      const k0 = kbl[0] as Float32Array;
      const j0 = kbr[0] as Float32Array;
      for (let i = 0; i < n; i++) {
        k0[i] = (this.kl as Float32Array)[i] as number;
        j0[i] = (this.kr as Float32Array)[i] as number;
      }
      this.keyMid.run(k0, j0, kbl[2] as Float32Array, kbr[2] as Float32Array, n);
      this.keyHigh.ap.process(k0, j0, n);
      this.keyLow.ap.process(kbl[2] as Float32Array, kbr[2] as Float32Array, n);
      this.keyLow.run(k0, j0, kbl[1] as Float32Array, kbr[1] as Float32Array, n);
      this.keyHigh.run(
        kbl[2] as Float32Array,
        kbr[2] as Float32Array,
        kbl[3] as Float32Array,
        kbr[3] as Float32Array,
        n,
      );
    }
    let most = 0;
    for (let b = 0; b < MULTIBAND_BANDS; b++) {
      const xl = bl[b] as Float32Array;
      const xr = br[b] as Float32Array;
      // (what this band's detector hears: its own band, or the side chain's same band)
      const hl = keyed ? (this.kbl[b] as Float32Array) : xl;
      const hr = keyed ? (this.kbr[b] as Float32Array) : xr;
      const t = this.threshold[b] as number;
      const slope = this.slope[b] as number;
      const att = this.att[b] as number;
      const rel = this.rel[b] as number;
      const mk = this.makeup[b] as number;
      let env = this.env[b] as number;
      let deep = 0;
      let top = 0;
      if (this.on[b]) {
        for (let i = 0; i < n; i++) {
          const a = xl[i] as number;
          const c = xr[i] as number;
          const ha = Math.abs(hl[i] as number);
          const hc = Math.abs(hr[i] as number);
          const peak = ha > hc ? ha : hc;
          if (peak > top) top = peak;
          const x = peak > FLOOR ? DB * Math.log(peak) : FLOOR_DB;
          env += (x - env) * (x > env ? att : rel);
          const g = reduction(env, t, slope, knee);
          if (g > deep) deep = g;
          const gain = (g === 0 ? 1 : Math.exp(-g / DB)) * mk;
          xl[i] = a * gain;
          xr[i] = c * gain;
        }
      } else {
        for (let i = 0; i < n; i++) {
          const a = Math.abs(hl[i] as number);
          const c = Math.abs(hr[i] as number);
          if (a > top) top = a;
          if (c > top) top = c;
        }
        env = FLOOR_DB;
      }
      this.env[b] = env;
      this.scope[b] = 0 - deep;
      // (the level shown falls back gently: a meter's needle, not every block's peak)
      const level = top > FLOOR ? DB * Math.log(top) : FLOOR_DB;
      const was = this.scope[MULTIBAND_BANDS + b] as number;
      this.scope[MULTIBAND_BANDS + b] = level > was ? level : Math.max(level, was - 0.35);
      if (deep > most) most = deep;
    }
    for (let i = 0; i < n; i++) {
      const wl = ((l0[i] as number) + (l1[i] as number) + (l2[i] as number) + (l3[i] as number)) * out;
      const wr = ((r0[i] as number) + (r1[i] as number) + (r2[i] as number) + (r3[i] as number)) * out;
      l[i] = wl;
      r[i] = wr;
    }
    if (dry) {
      // the untouched sound through the same crossovers' phase, so the two don't comb
      this.dryMid.process(dryL, dryR, n);
      this.dryLow.process(dryL, dryR, n);
      this.dryHigh.process(dryL, dryR, n);
      for (let i = 0; i < n; i++) {
        l[i] = (dryL[i] as number) + ((l[i] as number) - (dryL[i] as number)) * mix;
        r[i] = (dryR[i] as number) + ((r[i] as number) - (dryR[i] as number)) * mix;
      }
    }
    this.gr = 0 - most;
  }
  /** The dry sound's copies of the three points' phase. */
  private readonly dryMid = new Biquad();
  private readonly dryLow = new Biquad();
  private readonly dryHigh = new Biquad();
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l && r ? l : null;
    this.kr = l && r ? r : null;
  }
  reset(): void {
    this.mid.reset();
    this.low.reset();
    this.high.reset();
    for (const s of [this.keyMid, this.keyLow, this.keyHigh]) s.reset();
    for (const f of [this.dryMid, this.dryLow, this.dryHigh]) f.reset();
    this.env.fill(FLOOR_DB);
    this.scope.fill(0);
    this.scope.fill(FLOOR_DB, MULTIBAND_BANDS);
  }
}

/**
 * De-esser: listens to the band where a voice's "s" and "sh" live (a band-pass around its
 * frequency) and, while that is over the threshold, turns the top of the sound down (Split: only
 * what's above the frequency, through a crossover, so the body of the voice is left alone) or the
 * whole sound (Wide). Never by more than its range. Listen plays what it hears.
 *
 * Its window's readings (scope): the listened band's level (dB), then the reduction (dB, ≤ 0).
 */
export class DeEsser implements Effect {
  gr = 0;
  readonly scope = new Float32Array(2);
  private readonly detect = [new Biquad(), new Biquad()];
  private readonly split = new Split();
  private readonly hl: Float32Array;
  private readonly hr: Float32Array;
  private readonly sl: Float32Array;
  private readonly sr2: Float32Array;
  private threshold = -32;
  private range = 10;
  private att = 0;
  private rel = 0;
  private wide = false;
  private audition = false;
  private env = FLOOR_DB;
  private g = 0;
  private smooth = 0;
  private readonly host: Host;
  constructor(host: Host, block = 1024) {
    this.host = host;
    this.hl = new Float32Array(block);
    this.hr = new Float32Array(block);
    this.sl = new Float32Array(block);
    this.sr2 = new Float32Array(block);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('deesser', p, id);
    const sr = this.host.sr;
    const freq = v('freq');
    // two band-passes in a row: steep enough that a vowel's body doesn't set it off
    for (const f of this.detect) f.set('bandpass', freq, 1.4, 0, sr);
    // (the highs it turns down start a little under what it listens for)
    this.split.set(freq * 0.62, sr);
    this.threshold = v('threshold');
    this.range = v('range');
    this.att = toward(0.4, sr);
    this.rel = toward(v('release'), sr);
    this.smooth = toward(1.5, sr);
    this.wide = v('mode') >= 0.5;
    this.audition = v('listen') >= 0.5;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { hl, hr, sl, threshold, range, att, rel, smooth } = this;
    const sr2 = this.sr2;
    for (let i = 0; i < n; i++) {
      sl[i] = l[i] as number;
      sr2[i] = r[i] as number;
    }
    for (const f of this.detect) f.process(sl, sr2, n);
    if (!this.wide) this.split.run(l, r, hl, hr, n);
    let env = this.env;
    let g = this.g;
    let deep = 0;
    let top = FLOOR_DB;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(sl[i] as number);
      const b = Math.abs(sr2[i] as number);
      const peak = a > b ? a : b;
      const x = peak > FLOOR ? DB * Math.log(peak) : FLOOR_DB;
      env += (x - env) * (x > env ? att : rel);
      if (env > top) top = env;
      // everything over the threshold comes off (a 6 dB knee), up to the range
      let want = reduction(env, threshold, 1, 6);
      if (want > range) want = range;
      g += (want - g) * smooth;
      if (g > deep) deep = g;
      const gain = g < 1e-4 ? 1 : Math.exp(-g / DB);
      if (this.wide) {
        l[i] = (l[i] as number) * gain;
        r[i] = (r[i] as number) * gain;
      } else {
        l[i] = (l[i] as number) + (hl[i] as number) * gain;
        r[i] = (r[i] as number) + (hr[i] as number) * gain;
      }
    }
    this.env = env;
    this.g = g < 1e-6 ? 0 : g;
    this.gr = 0 - deep;
    this.scope[0] = top;
    this.scope[1] = 0 - deep;
    if (this.audition)
      for (let i = 0; i < n; i++) {
        l[i] = sl[i] as number;
        r[i] = sr2[i] as number;
      }
  }
  reset(): void {
    for (const f of this.detect) f.reset();
    this.split.reset();
    this.env = FLOOR_DB;
    this.g = 0;
    this.scope[0] = FLOOR_DB;
    this.scope[1] = 0;
  }
}

export const DYNEQ_BANDS = 4;
/** Frames between two looks at the levels (a band's filter is set again that often while it moves). */
const DYNEQ_STEP = 16;

/** One band's filter, whose gain moves: its sines worked out once, its coefficients from the gain as it goes. */
class MovingBand {
  private cos = 1;
  private alpha = 0;
  private kind = 0;
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private zl1 = 0;
  private zl2 = 0;
  private zr1 = 0;
  private zr2 = 0;
  /** The gain it's set for (dB). */
  gain = Number.NaN;
  /** `kind`: 0 a bell, 1 a low shelf, 2 a high shelf. */
  shape(kind: number, freq: number, q: number, sr: number): void {
    const w = (2 * Math.PI * Math.min(Math.max(freq, 10), sr * 0.49)) / sr;
    this.cos = Math.cos(w);
    this.alpha = Math.sin(w) / (2 * Math.max(q, 0.05));
    this.kind = kind;
    this.gain = Number.NaN;
  }
  /** The filter at `db` (the cookbook's bell and shelves, from the sines it already has). */
  set(db: number): void {
    if (db === this.gain) return;
    this.gain = db;
    const A = Math.exp(db / (2 * DB));
    const { cos, alpha } = this;
    let b0: number;
    let b1: number;
    let b2: number;
    let a0: number;
    let a1: number;
    let a2: number;
    if (this.kind === 0) {
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else {
      const s = 2 * Math.sqrt(A) * alpha;
      // (a low shelf and a high shelf are each other with the cosine's sign turned)
      const c = this.kind === 1 ? cos : -cos;
      const sign = this.kind === 1 ? 1 : -1;
      b0 = A * (A + 1 - (A - 1) * c + s);
      b1 = sign * 2 * A * (A - 1 - (A + 1) * c);
      b2 = A * (A + 1 - (A - 1) * c - s);
      a0 = A + 1 + (A - 1) * c + s;
      a1 = sign * -2 * (A - 1 + (A + 1) * c);
      a2 = A + 1 + (A - 1) * c - s;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }
  run(l: Float32Array, r: Float32Array, from: number, to: number): void {
    const { b0, b1, b2, a1, a2 } = this;
    let { zl1, zl2, zr1, zr2 } = this;
    for (let i = from; i < to; i++) {
      const xl = l[i] as number;
      const yl = b0 * xl + zl1;
      zl1 = b1 * xl - a1 * yl + zl2;
      zl2 = b2 * xl - a2 * yl;
      l[i] = yl;
      const xr = r[i] as number;
      const yr = b0 * xr + zr1;
      zr1 = b1 * xr - a1 * yr + zr2;
      zr2 = b2 * xr - a2 * yr;
      r[i] = yr;
    }
    this.zl1 = Math.abs(zl1) < 1e-20 ? 0 : zl1;
    this.zl2 = Math.abs(zl2) < 1e-20 ? 0 : zl2;
    this.zr1 = Math.abs(zr1) < 1e-20 ? 0 : zr1;
    this.zr2 = Math.abs(zr2) < 1e-20 ? 0 : zr2;
  }
  reset(): void {
    this.zl1 = this.zl2 = this.zr1 = this.zr2 = 0;
  }
}

/**
 * Dynamic EQ: four bands (a bell, or a shelf), each with a gain that is always there and a second
 * gain, its Dynamic, that comes in as the sound in that band goes over the band's threshold: all of
 * it by 12 dB over. A negative Dynamic turns a band down only while it's loud (a harsh note, a boomy
 * one); a positive one lifts it. With a side chain, the bands listen to that instead (a bass that
 * makes room for the kick only where the kick is).
 *
 * Its window's readings (scope): each band's gain now (dB), then each band's level (dB).
 */
export class DynamicEq implements Effect {
  gr = 0;
  readonly scope = new Float32Array(DYNEQ_BANDS * 2);
  private readonly bands = [new MovingBand(), new MovingBand(), new MovingBand(), new MovingBand()];
  private readonly hear = [new Biquad(), new Biquad(), new Biquad(), new Biquad()];
  private readonly on = new Uint8Array(DYNEQ_BANDS);
  private readonly fixed = new Float64Array(DYNEQ_BANDS);
  private readonly threshold = new Float64Array(DYNEQ_BANDS);
  private readonly range = new Float64Array(DYNEQ_BANDS);
  private readonly env = new Float64Array(DYNEQ_BANDS).fill(FLOOR_DB);
  private readonly moved = new Float64Array(DYNEQ_BANDS);
  private att = 0;
  private rel = 0;
  private out = 1;
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('dyneq', p, id);
    const sr = this.host.sr;
    for (let b = 0; b < DYNEQ_BANDS; b++) {
      const k = b + 1;
      const kind = Math.round(v(`t${k}`));
      const freq = v(`f${k}`);
      const q = kind === 0 ? v(`q${k}`) : Math.SQRT1_2;
      (this.bands[b] as MovingBand).shape(kind, freq, q, sr);
      // what the band hears: around its frequency (a shelf: from its corner out)
      const hear = this.hear[b] as Biquad;
      if (kind === 0) hear.set('bandpass', freq, Math.max(0.7, q), 0, sr);
      else hear.set(kind === 1 ? 'lowpass' : 'highpass', freq, Math.SQRT1_2, 0, sr);
      this.on[b] = v(`on${k}`) >= 0.5 ? 1 : 0;
      this.fixed[b] = v(`g${k}`);
      this.threshold[b] = v(`th${k}`);
      this.range[b] = v(`rg${k}`);
    }
    // (the levels are looked at every DYNEQ_STEP frames: the times are in those steps)
    this.att = 1 - Math.exp(-1 / Math.max(0.5, ((v('attack') / 1000) * sr) / DYNEQ_STEP));
    this.rel = 1 - Math.exp(-1 / Math.max(0.5, ((v('release') / 1000) * sr) / DYNEQ_STEP));
    this.out = dbToGain(v('output'));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const kl = this.kl ?? l;
    const kr = this.kr ?? r;
    const { att, rel } = this;
    let deepest = 0;
    for (let b = 0; b < DYNEQ_BANDS; b++) {
      const band = this.bands[b] as MovingBand;
      if (!this.on[b]) {
        this.scope[b] = 0;
        this.scope[DYNEQ_BANDS + b] = FLOOR_DB;
        continue;
      }
      const hear = this.hear[b] as Biquad;
      const fixed = this.fixed[b] as number;
      const range = this.range[b] as number;
      const threshold = this.threshold[b] as number;
      let env = this.env[b] as number;
      let moved = this.moved[b] as number;
      for (let from = 0; from < n; from += DYNEQ_STEP) {
        const to = Math.min(n, from + DYNEQ_STEP);
        if (range !== 0) {
          // the band's level over this step (its peak, the two sides together)
          let peak = 0;
          for (let i = from; i < to; i++) {
            hear.run(((kl[i] as number) + (kr[i] as number)) * 0.5);
            const a = Math.abs(hear.y);
            if (a > peak) peak = a;
          }
          const x = peak > FLOOR ? DB * Math.log(peak) : FLOOR_DB;
          env += (x - env) * (x > env ? att : rel);
          const over = (env - threshold) / 12;
          moved = range * (over <= 0 ? 0 : over >= 1 ? 1 : over * over * (3 - 2 * over));
        } else moved = 0;
        const gain = fixed + moved;
        // (to a hundredth of a dB: a filter set again for less is work for nothing)
        band.set(Math.round(gain * 100) / 100);
        // (a band that moves is always in the path: one that came and went would start from stale state)
        if (range !== 0 || fixed !== 0) band.run(l, r, from, to);
      }
      this.env[b] = env;
      this.moved[b] = moved;
      this.scope[b] = fixed + moved;
      this.scope[DYNEQ_BANDS + b] = env;
      if (moved < deepest) deepest = moved;
    }
    const out = this.out;
    if (out !== 1)
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) * out;
        r[i] = (r[i] as number) * out;
      }
    this.gr = deepest;
  }
  reset(): void {
    for (const b of this.bands) b.reset();
    for (const h of this.hear) h.reset();
    this.env.fill(FLOOR_DB);
    this.moved.fill(0);
  }
}

/** A Dynamic EQ band's response (dB) at each of `freqs`, at a gain: for its window's curve. */
export function dynEqBand(
  kind: number,
  freq: number,
  q: number,
  db: number,
  freqs: ArrayLike<number>,
  sr: number,
): Float64Array {
  const f = new Biquad();
  f.set(kind === 0 ? 'peak' : kind === 1 ? 'lowshelf' : 'highshelf', freq, kind === 0 ? q : Math.SQRT1_2, db, sr);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const w = (2 * Math.PI * (freqs[i] as number)) / sr;
    const c1 = Math.cos(w);
    const s1 = Math.sin(w);
    const c2 = Math.cos(2 * w);
    const s2 = Math.sin(2 * w);
    const nr = f.b0 + f.b1 * c1 + f.b2 * c2;
    const ni = -(f.b1 * s1 + f.b2 * s2);
    const dr = 1 + f.a1 * c1 + f.a2 * c2;
    const di = -(f.a1 * s1 + f.a2 * s2);
    out[i] = 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
  }
  return out;
}
