/**
 * Running a sound at twice the sample rate and back, for what distorts (so the overtones it makes
 * above the top of hearing are taken off before they can fold back down) and for reading a peak
 * between the samples. Two in a row are four times the rate.
 */

/**
 * The two all-pass chains of a half-band filter (an elliptic one, 69 dB down from just past a
 * quarter of the rate it runs at): together they pass the lower half of the band and stop the upper.
 */
export const HALF_A = [0.0771150798324, 0.4820706250610472, 0.7968204713315797, 0.9412514277740471];
export const HALF_B = [0.2659685265210946, 0.6651041532634957, 0.8841015085506159, 0.9820054141886075];

/** One all-pass chain: four first-order sections, y = a (x − y′) + x′. */
class Chain {
  private readonly a: readonly number[];
  private readonly x = new Float64Array(4);
  private readonly y = new Float64Array(4);
  constructor(a: readonly number[]) {
    this.a = a;
  }
  run(v: number): number {
    const { a, x, y } = this;
    for (let s = 0; s < 4; s++) {
      const out = (a[s] as number) * (v - (y[s] as number)) + (x[s] as number);
      x[s] = v;
      y[s] = Math.abs(out) < 1e-25 ? 0 : out;
      v = out;
    }
    return v;
  }
  reset(): void {
    this.x.fill(0);
    this.y.fill(0);
  }
}

/** Twice the rate and back: each sample becomes two going up, each two become one coming down. */
export class Twice {
  private readonly upA = new Chain(HALF_A);
  private readonly upB = new Chain(HALF_B);
  private readonly downA = new Chain(HALF_A);
  private readonly downB = new Chain(HALF_B);
  /** The two samples up() made. */
  a = 0;
  b = 0;
  up(x: number): void {
    this.a = this.upA.run(x);
    this.b = this.upB.run(x);
  }
  down(first: number, second: number): number {
    return 0.5 * (this.downB.run(first) + this.downA.run(second));
  }
  reset(): void {
    this.upA.reset();
    this.upB.reset();
    this.downA.reset();
    this.downB.reset();
  }
}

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

/** Pairs of taps either side of the middle in the linear-phase half-band filter: 63 taps in all. */
const FIR_PAIRS = 16;
/** Its middle: the filter's delay, in samples of the doubled rate. */
const FIR_MID = 2 * FIR_PAIRS - 1;

/**
 * The linear-phase half-band filter's odd taps h[2t − FIR_MID] for t = 0 … FIR_MID (h[0] = ½, the
 * other even taps 0): a windowed sinc (Kaiser, β 9.6), flat within 0.0005 dB to 0.4 of the base rate
 * and about 95 dB down from 0.6 of it. Scaled so the band passes at exactly unity.
 */
const FIR_TAPS = (() => {
  const beta = 9.6;
  const i0 = bessel0(beta);
  const taps = new Float64Array(FIR_MID + 1);
  let sum = 0;
  for (let t = 0; t <= FIR_MID; t++) {
    const n = 2 * t - FIR_MID;
    const x = (Math.PI * n) / 2;
    const w = bessel0(beta * Math.sqrt(Math.max(0, 1 - (n / (FIR_MID + 1)) ** 2))) / i0;
    taps[t] = (0.5 * Math.sin(x) * w) / x;
    sum += taps[t] as number;
  }
  // the odd taps sum to ½ (with the middle's ½: unity at the bottom, nothing at the top)
  for (let t = 0; t <= FIR_MID; t++) taps[t] = ((taps[t] as number) * 0.5) / sum;
  return taps;
})();

/**
 * Twice the rate and back with a linear-phase filter: every frequency comes out the same whole
 * number of frames late (LINEAR_TWICE_LATENCY), so what went through it lines up, sample for
 * sample, with the sound that didn't (a blend of the two stays flat). More work than Twice's
 * all-pass chains (16 multiplies each way), and later.
 */
export class LinearTwice {
  /** The two samples up() made. */
  a = 0;
  b = 0;
  /** The last 32 samples in, twice over (so a window of them is always one run of the array). */
  private readonly ins = new Float64Array(2 * (FIR_MID + 1));
  private readonly evens = new Float64Array(2 * (FIR_MID + 1));
  private readonly odds = new Float64Array(2 * (FIR_MID + 1));
  private at = 0;
  private downAt = 0;
  up(x: number): void {
    const L = FIR_MID + 1;
    const at = this.at === 0 ? L - 1 : this.at - 1;
    this.at = at;
    const h = this.ins;
    h[at] = x;
    h[at + L] = x;
    // h[at + t] is the sample t back
    let even = 0;
    for (let t = 0; t < FIR_PAIRS; t++)
      even += (FIR_TAPS[t] as number) * ((h[at + t] as number) + (h[at + FIR_MID - t] as number));
    this.a = 2 * even;
    this.b = h[at + FIR_PAIRS - 1] as number;
  }
  down(first: number, second: number): number {
    const L = FIR_MID + 1;
    const at = this.downAt === 0 ? L - 1 : this.downAt - 1;
    this.downAt = at;
    const e = this.evens;
    const o = this.odds;
    e[at] = first;
    e[at + L] = first;
    o[at] = second;
    o[at + L] = second;
    // (the filtered stream taken at the first of each pair: so up and down together are a whole
    // number of frames late)
    let sum = 0.5 * (o[at + FIR_PAIRS] as number);
    for (let t = 0; t < FIR_PAIRS; t++)
      sum += (FIR_TAPS[t] as number) * ((e[at + t] as number) + (e[at + FIR_MID - t] as number));
    return sum;
  }
  reset(): void {
    this.ins.fill(0);
    this.evens.fill(0);
    this.odds.fill(0);
    this.a = this.b = 0;
  }
}

/** Frames LinearTwice holds a sound back, up and down. */
export const LINEAR_TWICE_LATENCY = FIR_MID;
