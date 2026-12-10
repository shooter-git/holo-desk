/**
 * Punch Compressor: a character compressor with no threshold: Input drives the sound into it (the
 * more, the more it's held down), Output brings the level back.
 *
 * - Ratio: 1:1 holds nothing down (only Saturation colors it); 1.5 to 3 bend gently over a wide,
 *   rounded corner; 4 to 8 grab more firmly the harder they're pushed; 10 and 20 hold the level
 *   nearly still; Brick lets almost nothing over.
 * - Attack and Release, or an optical cell (two of them): a cell grabs on its own time and lets go
 *   the slower the longer and deeper it has been held down, as a light-dependent resistor does.
 * - Snap lets the first moment of a hit through before the grab (up to about 3 ms), so a drum keeps
 *   its crack under heavy compression; turned all the way it also caps how far it ever holds down.
 * - Saturation, after the compressor: mostly the second harmonic when light, odd ones when pushed,
 *   at twice the rate. Its readings tell how hard it's working: under 0.5 %, about 3, 8 and 14 % THD.
 * - What it hears: a low cut (6 dB an octave) and one band to boost or cut (so a voice's esses, or a
 *   bass's low end, drive it more or less); Listen plays what it hears. Both sides as one (the louder
 *   leads), summed, or each on its own.
 * - Blend mixes in the sound as it came (late as the saturation is, so they line up).
 */
import { paramValue } from '@holo/session';
import { settle } from './charcomp.ts';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** PUNCH_RATIOS' values (Brick: as near a wall as it gets). */
export const PUNCH_RATIO_VALUES = [1, 1.5, 2, 3, 4, 6, 8, 10, 20, 100];
/** The level Input drives against (dBFS): what's over it is held down. */
export const PUNCH_THRESHOLD = -18;
/** The optical cells' own times (ms): grab, and let go. */
const CELLS = [
  { attack: 8, release: 500 },
  { attack: 2.5, release: 400 },
];

/** The knee's width (dB) at a ratio: wide and round at the low ratios, tight at the high. */
export function punchKnee(ratio: number): number {
  return ratio <= 1 ? 0 : ratio <= 3 ? 15 : ratio <= 8 ? 8 : 3;
}

/** How far (dB, ≥ 0) a level `over` the threshold is held down, at a ratio (4 to 8 firming as it's pushed). */
export function punchReduction(over: number, ratio: number): number {
  if (ratio <= 1) return 0;
  const w = punchKnee(ratio);
  // (4 to 8: the ratio rises with how far over, toward twice itself 20 dB over)
  const r = ratio >= 4 && ratio <= 8 ? ratio * (1 + Math.max(0, Math.min(1, over / 20))) : ratio;
  const slope = 1 - 1 / r;
  if (over <= -w / 2) return 0;
  if (w <= 0 || over >= w / 2) return slope * over;
  return (slope * (over + w / 2) ** 2) / (2 * w);
}

/** The saturation's curve at an amount (0–10): a biased soft clip, leaning even when light. */
export function punchSaturate(x: number, amount: number): number {
  if (amount <= 0) return x;
  const drive = 0.15 + amount * 0.17;
  const bias = 0.12 * (1 - amount / 14);
  const c = Math.tanh(bias);
  const slope = 1 - c * c;
  return (Math.tanh(drive * x + bias) - c) / (slope * drive);
}

export class PunchCompressor implements Effect {
  gr = 0;
  /** Readings: how hard the saturation works (0 under 0.5 % THD … 4 over 14 %), and the reduction now. */
  scope = new Float32Array(2);
  private readonly host: Host;
  private input = 1;
  private output = 1;
  private ratio = 4;
  private attack = 0.1;
  private release = 0.001;
  private cell = -1;
  private snap = 0;
  private cap = 100;
  private sat = 0;
  private blend = 1;
  private link = 0;
  private listen0 = false;
  private readonly hp = new Biquad();
  private readonly band = new Biquad();
  private useHp = false;
  private useBand = false;
  // the gain computer's state per side: the reduction (dB), the cell's memory, the snap's window
  private readonly red = [0, 0];
  private readonly memory = [0, 0];
  private readonly since = [1e9, 1e9];
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  private readonly dryL = new Float32Array(LINEAR_TWICE_LATENCY);
  private readonly dryR = new Float32Array(LINEAR_TWICE_LATENCY);
  private at = 0;
  private hearL = new Float32Array(128);
  private hearR = new Float32Array(128);
  /** A side chain: what the detector hears in place of its own sound (null: its own). */
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private hottest = 0;
  constructor(host: Host) {
    this.host = host;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : LINEAR_TWICE_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('punchcomp', p, id);
    const sr = this.host.sr;
    this.input = dbToGain(v('input'));
    this.output = dbToGain(v('output'));
    this.ratio = PUNCH_RATIO_VALUES[Math.round(v('ratio'))] ?? 4;
    const opto = Math.round(v('opto'));
    this.cell = opto - 1;
    const cell = CELLS[this.cell];
    this.attack = settle(cell ? cell.attack : v('attack'), sr);
    this.release = settle(cell ? cell.release : v('release'), sr);
    const snap = v('snap') / 10;
    this.snap = Math.round(snap * 0.003 * sr);
    // turned all the way, Snap caps the reduction too (to 12 dB at 10)
    this.cap = snap > 0.7 ? 40 - ((snap - 0.7) / 0.3) * 28 : 100;
    this.sat = v('saturation');
    this.blend = v('blend') / 100;
    this.link = Math.round(v('link'));
    this.listen0 = v('listen') >= 0.5;
    const hpf = v('detHp');
    this.useHp = hpf > 12.5;
    if (this.useHp) this.hp.set('highpass', hpf, 0.5, 0, sr);
    const bandDb = v('detGain');
    this.useBand = Math.abs(bandDb) > 0.05;
    if (this.useBand) {
      const oct = v('detWidth');
      const q = Math.sqrt(2 ** oct) / (2 ** oct - 1);
      this.band.set('peak', v('detFreq'), q, bandDb, sr);
    }
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l && r ? l : null;
    this.kr = l && r ? r : null;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.hearL.length < n) {
      this.hearL = new Float32Array(n);
      this.hearR = new Float32Array(n);
    }
    const hl = this.hearL;
    const hr = this.hearR;
    const g = this.input;
    // what the detector hears, driven by Input as the sound is: its own, or a side chain's
    const kl = this.kl ?? l;
    const kr = this.kr ?? r;
    for (let i = 0; i < n; i++) {
      hl[i] = (kl[i] as number) * g;
      hr[i] = (kr[i] as number) * g;
    }
    // what the detector hears: its low cut and its band
    if (this.useHp) this.hp.process(hl, hr, n);
    if (this.useBand) this.band.process(hl, hr, n);
    if (this.listen0) {
      for (let i = 0; i < n; i++) {
        l[i] = hl[i] as number;
        r[i] = hr[i] as number;
      }
      this.gr = 0;
      return;
    }
    const live = this.host.lowLatency;
    const L = LINEAR_TWICE_LATENCY;
    const [q0, q1] = this.quick as [Twice, Twice];
    const [d0, d1] = this.quickDry as [Twice, Twice];
    const [t0, t1] = this.twice as [LinearTwice, LinearTwice];
    let deepest = 0;
    this.hottest = 0;
    for (let i = 0; i < n; i++) {
      const a = (l[i] as number) * g;
      const b = (r[i] as number) * g;
      const ha = Math.abs(hl[i] as number);
      const hb = Math.abs(hr[i] as number);
      let la: number;
      let lb: number;
      if (this.link === 0) la = lb = Math.max(ha, hb);
      else if (this.link === 1) la = lb = 0.5 * (ha + hb);
      else {
        la = ha;
        lb = hb;
      }
      const ra = this.reduce(0, la);
      const rb = this.link === 2 ? this.reduce(1, lb) : ra;
      if (this.link !== 2) this.red[1] = this.red[0] as number;
      const deeper = Math.max(ra, rb);
      if (deeper > deepest) deepest = deeper;
      const wa = a * dbToGain(-ra);
      const wb = b * dbToGain(-rb);
      // the saturation, at twice the rate; the dry alongside, late by as much
      let da: number;
      let db: number;
      let sa: number;
      let sb: number;
      if (live) {
        sa = this.twiceSat(q0, wa);
        sb = this.twiceSat(q1, wb);
        d0.up(l[i] as number);
        da = d0.down(d0.a, d0.b);
        d1.up(r[i] as number);
        db = d1.down(d1.a, d1.b);
      } else {
        sa = this.twiceSat(t0, wa);
        sb = this.twiceSat(t1, wb);
        da = this.dryL[this.at] as number;
        db = this.dryR[this.at] as number;
        this.dryL[this.at] = l[i] as number;
        this.dryR[this.at] = r[i] as number;
        this.at = this.at + 1 === L ? 0 : this.at + 1;
      }
      // out: the compressed and colored sound brought back by Output, blended with the sound as it came
      l[i] = da + this.blend * (sa * this.output - da);
      r[i] = db + this.blend * (sb * this.output - db);
    }
    this.gr = -deepest;
    // how hard the saturation works: the loudest level into it against the THD steps
    const amount = this.sat;
    const peak = this.hottest;
    const thd = amount <= 0 ? 0 : (peak * (0.15 + amount * 0.17)) ** 2 / 12;
    this.scope[0] = thd < 0.005 ? 0 : thd < 0.03 ? 1 : thd < 0.08 ? 2 : thd < 0.14 ? 3 : 4;
    this.scope[1] = -deepest;
  }
  /** One side's reduction (dB) for a level heard: the curve, the attack (Snap's window), the release (a cell's memory). */
  private reduce(c: number, level: number): number {
    const over = 20 * Math.log10(level + 1e-12) - PUNCH_THRESHOLD;
    const want = Math.min(this.cap, punchReduction(over, this.ratio));
    let red = this.red[c] as number;
    if (want > red) {
      // a new hit: Snap's window first, the grab easing in over it
      if (want - red > 1 && (this.since[c] as number) > this.snap) this.since[c] = 0;
      const s = this.since[c] as number;
      const ease = this.snap > 0 && s < this.snap ? (s / this.snap) ** 2 : 1;
      this.since[c] = s + 1;
      red += (want - red) * this.attack * ease;
    } else {
      this.since[c] = 1e9;
      // a cell lets go the slower the more it has been held down lately
      let rel = this.release;
      if (this.cell >= 0) {
        const m = this.memory[c] as number;
        rel /= 1 + 3 * m;
      }
      red += (want - red) * rel;
    }
    if (this.cell >= 0) {
      const m = this.memory[c] as number;
      this.memory[c] = m + (Math.min(1, red / 12) - m) * (red > m * 12 ? 2e-5 : 4e-6);
    }
    if (red < 1e-6) red = 0;
    this.red[c] = red;
    return red;
  }
  /** A sample through the saturation at twice the rate (the twice in `t`). */
  private twiceSat(t: LinearTwice | Twice, x: number): number {
    const ax = Math.abs(x);
    if (ax > this.hottest) this.hottest = ax;
    if (this.sat <= 0) {
      t.up(x);
      return t.down(t.a, t.b);
    }
    t.up(x);
    return t.down(punchSaturate(t.a, this.sat), punchSaturate(t.b, this.sat));
  }
  reset(): void {
    this.red[0] = this.red[1] = 0;
    this.memory[0] = this.memory[1] = 0;
    for (const t of [...this.twice, ...this.quick, ...this.quickDry]) t.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.hp.reset();
    this.band.reset();
    this.gr = 0;
  }
}
