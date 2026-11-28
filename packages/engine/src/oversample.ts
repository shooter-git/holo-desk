/**
 * Running a sound at twice the sample rate and back, for what distorts (so the overtones it makes
 * above the top of hearing are taken off before they can fold back down) and for reading a peak
 * between the samples. Two in a row are four times the rate.
 */

/**
 * The two all-pass chains of a half-band filter (an elliptic one, 69 dB down from just past a
 * quarter of the rate it runs at): together they pass the lower half of the band and stop the upper.
 */
const HALF_A = [0.0771150798324, 0.4820706250610472, 0.7968204713315797, 0.9412514277740471];
const HALF_B = [0.2659685265210946, 0.6651041532634957, 0.8841015085506159, 0.9820054141886075];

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
