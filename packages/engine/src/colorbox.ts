/**
 * Color Box: three stages in a row, each off at 0, to give a sound weight and character.
 *
 * - Saturation: a lopsided soft curve (the top rounds off, the bottom a little harder, so it adds even
 *   harmonics as well as odd), at twice the rate. Headroom sets how loud a sound gets before the curve
 *   bends hard: little headroom, early color; a lot, color only on the peaks. Its own Mix.
 * - Compression: Amount lowers the threshold; five characters each have their own ratio, knee, speed and
 *   detector (Bite fast on peaks, Round slow and soft, Glue with a release that follows the music, Pump
 *   letting go in a straight line so it breathes, Smash a wall). A low cut keeps the low end from driving
 *   it; both sides as one or each on its own; its own Mix for parallel compression.
 * - Density: brings the quiet parts of a range up (upward compression), up to 12 dB, so the sound is
 *   thicker without its peaks rising: the whole sound, the mids, or the top.
 * - Auto Gain keeps the level about where it was as Saturation and Compression change it; Output and a
 *   Mix of the whole box after.
 */
import { paramValue } from '@holo/session';
import { settle } from './charcomp.ts';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** The level (dBFS) a sound's body is taken to sit at: Headroom is measured from here. */
export const COLOR_REFERENCE = -18;

/** The compression characters: ratio, knee (dB), attack and release (ms; 0: follows the music), detector. */
export const COLOR_STYLES = [
  { name: 'Bite', ratio: 4, knee: 3, attack: 0.4, release: 70, rms: false, linear: false },
  { name: 'Round', ratio: 2.5, knee: 12, attack: 8, release: 250, rms: true, linear: false },
  { name: 'Glue', ratio: 2, knee: 10, attack: 25, release: 0, rms: true, linear: false },
  { name: 'Pump', ratio: 6, knee: 4, attack: 2, release: 350, rms: false, linear: true },
  { name: 'Smash', ratio: 20, knee: 2, attack: 0.1, release: 45, rms: false, linear: false },
] as const;

/** Compression's threshold (dBFS) at an Amount (0–10). */
export function colorThreshold(amount: number): number {
  return -4 - amount * 2.8;
}

/** How far (dB, ≥ 0) a level `over` the threshold is held down, at a ratio and knee. */
export function colorReduction(over: number, ratio: number, knee: number): number {
  const slope = 1 - 1 / ratio;
  if (over <= -knee / 2) return 0;
  if (knee <= 0 || over >= knee / 2) return slope * over;
  return (slope * (over + knee / 2) ** 2) / (2 * knee);
}

/** The saturation's curve, with a slope of 1 at the middle: the top a rounded tanh, the bottom harder. */
export function colorCurve(v: number): number {
  if (v >= 0) return Math.tanh(v);
  const a = -v;
  return -a / (1 + a ** 2.5) ** 0.4;
}

/** Where on the curve silence sits: a little up its rounded side, so even light color has a second harmonic. */
const COLOR_BIAS = 0.25;
const BIAS_AT = Math.tanh(COLOR_BIAS);
const BIAS_SLOPE = 1 - BIAS_AT * BIAS_AT;

/** How hard the saturation drives the curve at an amount (0–10). */
export function colorDrive(amount: number): number {
  return 0.6 + amount * 0.34;
}

/** Saturation at an amount (0–10) on a sample already scaled by its headroom (1: where it bends hard). */
export function colorSaturate(u: number, amount: number): number {
  if (amount <= 0) return u;
  const g = colorDrive(amount);
  return (colorCurve(g * u + COLOR_BIAS) - BIAS_AT) / (BIAS_SLOPE * g);
}

/** How much quieter (a gain, ≤ 1 about) a sine at the reference level comes out of the saturation. */
export function colorSatLevel(amount: number, headroom: number): number {
  if (amount <= 0) return 1;
  const peak = dbToGain(-headroom);
  let inp = 0;
  let out = 0;
  for (let i = 0; i < 64; i++) {
    const x = peak * Math.sin(((i + 0.5) / 64) * 2 * Math.PI);
    const y = colorSaturate(x, amount);
    inp += x * x;
    out += y * y;
  }
  return Math.sqrt(out / inp);
}

/** Density's lift (dB) for a level (dBFS): quiet parts up by as much as `most`, nothing over the line. */
export function colorLift(level: number, most: number): number {
  if (most <= 0) return 0;
  // (under −28 dBFS a range comes up 1 dB for every 2 it's under, to at most `most`)
  const under = -28 - level;
  if (under <= 0) return 0;
  return Math.min(most, under * 0.5);
}

/** Where a level is heard from: a sound's body (−14 dBFS) as Compression's Auto Gain makes up. */
const MAKEUP_LEVEL = -14;
const RMS_MS = 5;
const GLUE_SHORT = 100;
const GLUE_LONG = 2000;
const GLUE_LOAD = 600;

export class ColorBox implements Effect {
  gr = 0;
  /** Readings: how hard the saturation's driven (dB to where it bends hard), the reduction (dB), Density's lift (dB). */
  scope = new Float32Array(3);
  private readonly host: Host;
  // saturation
  private sat = 0;
  private toCurve = 1;
  private fromCurve = 1;
  private satMix = 1;
  private satMake = 1;
  // compression
  private squash = 0;
  private threshold = 0;
  private ratio = 2;
  private knee = 6;
  private att = 0.1;
  private rel = 0.001;
  private relDb = 0;
  private rms = false;
  private glue = false;
  private glueShort = 0.01;
  private glueLong = 0.0001;
  private glueLoad = 0.001;
  private rmsAt = 0.01;
  private compMix = 1;
  private compMake = 1;
  private dual = false;
  private useHp = false;
  private readonly hp = new Biquad();
  private readonly red = [0, 0];
  private readonly slow = [0, 0];
  private readonly ms = [0, 0];
  // density
  private density = 0;
  private focus = 0;
  private readonly band = new Biquad();
  private topA = 0;
  private readonly topX = [0, 0];
  private readonly topY = [0, 0];
  private readonly env = [0, 0];
  private readonly lift = [0, 0];
  private msAt = 0.01;
  private liftDown = 0.1;
  private liftUp = 0.001;
  // the box
  private out = 1;
  private mix = 1;
  private auto = true;
  // twice the rate for the saturation; the dry alongside, late by as much
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  private readonly dryL = new Float32Array(LINEAR_TWICE_LATENCY);
  private readonly dryR = new Float32Array(LINEAR_TWICE_LATENCY);
  private at = 0;
  private bl = new Float32Array(128);
  private br = new Float32Array(128);
  private dl = new Float32Array(128);
  private dr = new Float32Array(128);
  private hottest = 0;
  // (the lopsided curve leaves a little DC: taken out of what it adds, under 5 Hz)
  private dcR = 0.999;
  private readonly dcX = [0, 0];
  private readonly dcY = [0, 0];
  constructor(host: Host) {
    this.host = host;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : LINEAR_TWICE_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('colorbox', p, id);
    const sr = this.host.sr;
    this.auto = v('autoGain') >= 0.5;
    // saturation: the curve bends hard `headroom` dB over the reference
    this.sat = v('saturation');
    const headroom = v('headroom');
    this.toCurve = 1 / dbToGain(COLOR_REFERENCE + headroom);
    this.fromCurve = 1 / this.toCurve;
    this.satMix = v('satMix') / 100;
    this.dcR = 1 - (2 * Math.PI * 5) / sr;
    const level = colorSatLevel(this.sat, headroom);
    this.satMake = this.auto ? 1 / (1 + this.satMix * (level - 1)) : 1;
    // compression
    this.squash = v('compression');
    const style = COLOR_STYLES[Math.round(v('style'))] ?? COLOR_STYLES[2];
    this.threshold = colorThreshold(this.squash);
    this.ratio = style.ratio;
    this.knee = style.knee;
    this.att = settle(style.attack, sr);
    this.glue = style.release === 0;
    this.rel = settle(style.release, sr);
    // (Pump lets go in a straight line: 20 dB over its release time)
    this.relDb = style.linear ? 20 / ((style.release / 1000) * sr) : 0;
    this.rms = style.rms;
    this.rmsAt = 1 - Math.exp(-1 / ((RMS_MS / 1000) * sr));
    this.glueShort = settle(GLUE_SHORT, sr);
    this.glueLong = settle(GLUE_LONG, sr);
    this.glueLoad = settle(GLUE_LOAD, sr);
    this.compMix = v('compMix') / 100;
    const made =
      this.auto && this.squash > 0
        ? 0.75 * colorReduction(MAKEUP_LEVEL - this.threshold, this.ratio, this.knee) * this.compMix
        : 0;
    this.compMake = dbToGain(made);
    this.dual = Math.round(v('link')) === 1;
    const cut = v('compHp');
    this.useHp = cut > 20.5;
    if (this.useHp) this.hp.set('highpass', cut, Math.SQRT1_2, 0, sr);
    // density
    this.density = v('density');
    this.focus = Math.round(v('focus'));
    if (this.focus === 1) this.band.set('bandpass', 1200, 0.5, 0, sr);
    this.topA = Math.exp((-2 * Math.PI * 3000) / sr);
    this.msAt = 1 - Math.exp(-1 / (0.01 * sr));
    // (a hit after a quiet part takes the lift away at once, so it isn't lifted too; it comes back slowly)
    this.liftDown = settle(1, sr);
    this.liftUp = settle(80, sr);
    this.out = dbToGain(v('output'));
    this.mix = v('mix') / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.bl.length < n) {
      this.bl = new Float32Array(n);
      this.br = new Float32Array(n);
      this.dl = new Float32Array(n);
      this.dr = new Float32Array(n);
    }
    const dl = this.dl;
    const dr = this.dr;
    this.saturate(l, r, dl, dr, n);
    this.compress(l, r, n);
    this.thicken(l, r, n);
    // the box's Output, and its Mix with the sound as it came (late as the saturation is)
    const { out, mix } = this;
    for (let i = 0; i < n; i++) {
      const a = dl[i] as number;
      const b = dr[i] as number;
      l[i] = a + mix * ((l[i] as number) * out - a);
      r[i] = b + mix * ((r[i] as number) * out - b);
    }
  }
  /** Saturation, in place; the sound as it came, as late, into `dl`/`dr`. */
  private saturate(l: Float32Array, r: Float32Array, dl: Float32Array, dr: Float32Array, n: number): void {
    const live = this.host.lowLatency;
    const L = LINEAR_TWICE_LATENCY;
    const [q0, q1] = this.quick as [Twice, Twice];
    const [d0, d1] = this.quickDry as [Twice, Twice];
    const [t0, t1] = this.twice as [LinearTwice, LinearTwice];
    const { satMix, satMake } = this;
    this.hottest = 0;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      let da: number;
      let db: number;
      let sa: number;
      let sb: number;
      if (live) {
        sa = this.twiceSat(q0, a);
        sb = this.twiceSat(q1, b);
        d0.up(a);
        da = d0.down(d0.a, d0.b);
        d1.up(b);
        db = d1.down(d1.a, d1.b);
      } else {
        sa = this.twiceSat(t0, a);
        sb = this.twiceSat(t1, b);
        da = this.dryL[this.at] as number;
        db = this.dryR[this.at] as number;
        this.dryL[this.at] = a;
        this.dryR[this.at] = b;
        this.at = this.at + 1 === L ? 0 : this.at + 1;
      }
      if (this.sat > 0) {
        sa = this.dcBlock(0, sa);
        sb = this.dcBlock(1, sb);
      }
      dl[i] = da;
      dr[i] = db;
      l[i] = (da + satMix * (sa - da)) * satMake;
      r[i] = (db + satMix * (sb - db)) * satMake;
    }
    const drive = colorDrive(this.sat);
    this.scope[0] = this.sat > 0 ? 20 * Math.log10(this.hottest * this.toCurve * drive + 1e-9) : -60;
  }
  private dcBlock(c: number, x: number): number {
    const y = x - (this.dcX[c] as number) + this.dcR * (this.dcY[c] as number);
    this.dcX[c] = x;
    this.dcY[c] = Math.abs(y) < 1e-20 ? 0 : y;
    return y;
  }
  /** A sample through the saturation at twice the rate (the twice in `t`). */
  private twiceSat(t: LinearTwice | Twice, x: number): number {
    const ax = Math.abs(x);
    if (ax > this.hottest) this.hottest = ax;
    t.up(x);
    if (this.sat <= 0) return t.down(t.a, t.b);
    const k = this.toCurve;
    const f = this.fromCurve;
    return t.down(colorSaturate(t.a * k, this.sat) * f, colorSaturate(t.b * k, this.sat) * f);
  }
  private compress(l: Float32Array, r: Float32Array, n: number): void {
    if (this.squash <= 0) {
      this.red[0] = this.red[1] = this.slow[0] = this.slow[1] = 0;
      this.gr = 0;
      this.scope[1] = 0;
      return;
    }
    const hl = this.bl;
    const hr = this.br;
    hl.set(l.subarray(0, n));
    hr.set(r.subarray(0, n));
    if (this.useHp) this.hp.process(hl, hr, n);
    const { compMix, compMake } = this;
    let deepest = 0;
    for (let i = 0; i < n; i++) {
      const ha = hl[i] as number;
      const hb = hr[i] as number;
      let ra: number;
      let rb: number;
      if (this.dual) {
        ra = this.reduce(0, ha * ha);
        rb = this.reduce(1, hb * hb);
      } else {
        ra = rb = this.reduce(0, Math.max(ha * ha, hb * hb));
      }
      const deeper = ra > rb ? ra : rb;
      if (deeper > deepest) deepest = deeper;
      const a = l[i] as number;
      const b = r[i] as number;
      l[i] = a + compMix * (a * dbToGain(-ra) * compMake - a);
      r[i] = b + compMix * (b * dbToGain(-rb) * compMake - b);
    }
    this.gr = -deepest;
    this.scope[1] = -deepest;
  }
  /** One side's reduction (dB) for a squared level: the detector, the curve, the attack and release. */
  private reduce(c: number, sq: number): number {
    let heard = sq;
    if (this.rms) {
      const m = (this.ms[c] as number) + (sq - (this.ms[c] as number)) * this.rmsAt;
      this.ms[c] = m;
      // (a sine's mean square is half its peak's: heard as the peak, so the threshold means the same)
      heard = 2 * m;
    }
    const want = colorReduction(10 * Math.log10(heard + 1e-24) - this.threshold, this.ratio, this.knee);
    let red = this.red[c] as number;
    if (want > red) red += (want - red) * this.att;
    else if (this.glue) {
      // two times at once: a peak let go quickly, steady squeezing let go slowly
      red += (want - red) * this.glueShort;
      const s = this.slow[c] as number;
      const slow = s + (red - s) * (red > s ? this.glueLoad : this.glueLong);
      this.slow[c] = slow;
      if (red < slow) red = slow;
    } else if (this.relDb > 0) red = Math.max(want, red - this.relDb);
    else red += (want - red) * this.rel;
    if (red < 1e-6) red = 0;
    this.red[c] = red;
    return red;
  }
  /** Density: a range's quiet parts brought up, in place. */
  private thicken(l: Float32Array, r: Float32Array, n: number): void {
    if (this.density <= 0) {
      this.lift[0] = this.lift[1] = 0;
      this.scope[2] = 0;
      return;
    }
    // the range: the whole sound, the mids (a band, flat on top), or the top (a first-order high-pass)
    const bl = this.bl;
    const br = this.br;
    bl.set(l.subarray(0, n));
    br.set(r.subarray(0, n));
    if (this.focus === 1) this.band.process(bl, br, n);
    else if (this.focus === 2) {
      this.top(bl, 0, n);
      this.top(br, 1, n);
    }
    const most = this.density * 1.2;
    const { msAt, liftDown, liftUp } = this;
    let e = Math.max(this.env[0] as number, this.env[1] as number);
    let lift = this.lift[0] as number;
    let highest = 0;
    for (let i = 0; i < n; i++) {
      const a = bl[i] as number;
      const b = br[i] as number;
      const sq = Math.max(a * a, b * b);
      e += (sq - e) * msAt;
      const want = colorLift(10 * Math.log10(e + 1e-24), most);
      lift += (want - lift) * (want < lift ? liftDown : liftUp);
      const g = dbToGain(lift) - 1;
      // the range added back, by as much more as it's lifted
      l[i] = (l[i] as number) + g * a;
      r[i] = (r[i] as number) + g * b;
      if (lift > highest) highest = lift;
    }
    this.env[0] = this.env[1] = e < 1e-24 ? 0 : e;
    this.lift[0] = this.lift[1] = lift;
    this.scope[2] = highest;
  }
  /** A first-order high-pass (3 kHz) on one side, in place. */
  private top(x: Float32Array, c: number, n: number): void {
    const a = this.topA;
    let px = this.topX[c] as number;
    let py = this.topY[c] as number;
    for (let i = 0; i < n; i++) {
      const v = x[i] as number;
      py = a * (py + v - px);
      px = v;
      x[i] = py;
    }
    this.topX[c] = px;
    this.topY[c] = Math.abs(py) < 1e-20 ? 0 : py;
  }
  reset(): void {
    this.dcX.fill(0);
    this.dcY.fill(0);
    this.red.fill(0);
    this.slow.fill(0);
    this.ms.fill(0);
    this.env.fill(0);
    this.lift.fill(0);
    this.topX.fill(0);
    this.topY.fill(0);
    for (const t of [...this.twice, ...this.quick, ...this.quickDry]) t.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.hp.reset();
    this.band.reset();
    this.gr = 0;
  }
}
