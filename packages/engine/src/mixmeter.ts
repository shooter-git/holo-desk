/**
 * The mix's loudness as it plays (BS.1770): K-weighted, read off the master before Listen, for the
 * studio to set a reference's level to the mix's (A/B at the same loudness) and to play both as a
 * streaming service would. Its short-term loudness (the last 3 s), its integrated loudness since play
 * started (gated as the standard gates it, from a histogram of its 400 ms blocks: nothing is kept
 * per block, and nothing is allocated as it runs) and its sample peak since play started.
 */

/** The K-weighting's two sections at a rate (pyloudnorm's, as master.ts's `kWeight` works them out). */
export function kCoefficients(sr: number): [number[], number[]][] {
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const fc = 1681.974450955533;
  let K = Math.tan((Math.PI * fc) / sr);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf: [number[], number[]] = [
    [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  ];
  const fc2 = 38.13547087602444;
  const Q2 = 0.5003270373238773;
  K = Math.tan((Math.PI * fc2) / sr);
  a0 = 1 + K / Q2 + K * K;
  const high: [number[], number[]] = [
    [1, -2, 1],
    [1, (2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0],
  ];
  return [shelf, high];
}

/** The histogram's bins: 0.1 LU each from −70 LUFS up. */
const BIN = 0.1;
const LOW = -70;
const BINS = 800;
const lufs = (power: number) => -0.691 + 10 * Math.log10(Math.max(power, 1e-20));

export class MixMeter {
  private readonly b: Float64Array;
  private readonly a: Float64Array;
  /** Each channel's two sections' state. */
  private readonly z = new Float64Array(8);
  private readonly step: number;
  private acc = 0;
  private count = 0;
  /** The last 30 steps of 100 ms (3 s), as a ring, and how many are in it. */
  private readonly ring = new Float64Array(30);
  private at = 0;
  private filled = 0;
  /** The 400 ms blocks' powers by loudness, and their sums, since play started. */
  private readonly hist = new Float64Array(BINS);
  private readonly sums = new Float64Array(BINS);
  peak = 0;
  constructor(sr: number) {
    const [[b1, a1], [b2, a2]] = kCoefficients(sr) as [[number[], number[]], [number[], number[]]];
    this.b = Float64Array.from([...b1, ...b2]);
    this.a = Float64Array.from([...a1, ...a2]);
    this.step = Math.round(0.1 * sr);
  }
  /** Afresh: play started. */
  reset(): void {
    this.z.fill(0);
    this.acc = 0;
    this.count = 0;
    this.ring.fill(0);
    this.at = 0;
    this.filled = 0;
    this.hist.fill(0);
    this.sums.fill(0);
    this.peak = 0;
  }
  push(l: Float32Array, r: Float32Array, n: number): void {
    const { b, a, z } = this;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let c = 0; c < 2; c++) {
        const x = (c === 0 ? l[i] : r[i]) as number;
        const ax = x < 0 ? -x : x;
        if (ax > this.peak) this.peak = ax;
        const o = c * 4;
        const y1 = (b[0] as number) * x + (z[o] as number);
        z[o] = (b[1] as number) * x - (a[1] as number) * y1 + (z[o + 1] as number);
        z[o + 1] = (b[2] as number) * x - (a[2] as number) * y1;
        const y2 = (b[3] as number) * y1 + (z[o + 2] as number);
        z[o + 2] = (b[4] as number) * y1 - (a[4] as number) * y2 + (z[o + 3] as number);
        z[o + 3] = (b[5] as number) * y1 - (a[5] as number) * y2;
        p += y2 * y2;
      }
      this.acc += p;
      if (++this.count === this.step) this.stepDone();
    }
    // (denormals: a long silence leaves the states at nothing)
    for (let k = 0; k < 8; k++) if (Math.abs(z[k] as number) < 1e-25) z[k] = 0;
  }
  private stepDone(): void {
    this.ring[this.at] = this.acc / this.step;
    this.at = (this.at + 1) % this.ring.length;
    this.filled = Math.min(this.ring.length, this.filled + 1);
    this.acc = 0;
    this.count = 0;
    if (this.filled >= 4) {
      // the 400 ms block that ends here: the last four steps
      let s = 0;
      for (let k = 1; k <= 4; k++) s += this.ring[(this.at - k + this.ring.length) % this.ring.length] as number;
      const power = s / 4;
      const l = lufs(power);
      if (l > LOW) {
        const bin = Math.min(BINS - 1, Math.floor((l - LOW) / BIN));
        this.hist[bin] = (this.hist[bin] as number) + 1;
        this.sums[bin] = (this.sums[bin] as number) + power;
      }
    }
  }
  /** The last 3 s's loudness (LUFS); NaN before there's any. */
  shortTerm(): number {
    if (!this.filled) return Number.NaN;
    let s = 0;
    for (let k = 0; k < this.filled; k++) s += this.ring[k] as number;
    const v = lufs(s / this.filled);
    return v > LOW ? v : Number.NaN;
  }
  /** The loudness since play started, gated (LUFS); NaN before there's any. */
  integrated(): number {
    let n = 0;
    let s = 0;
    for (let k = 0; k < BINS; k++) {
      n += this.hist[k] as number;
      s += this.sums[k] as number;
    }
    if (!n) return Number.NaN;
    const gate = lufs(s / n) - 10;
    const from = Math.max(0, Math.floor((gate - LOW) / BIN));
    let m = 0;
    let t = 0;
    for (let k = from; k < BINS; k++) {
      m += this.hist[k] as number;
      t += this.sums[k] as number;
    }
    return m ? lufs(t / m) : lufs(s / n);
  }
}
