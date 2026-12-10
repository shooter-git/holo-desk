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

/** One all-pass chain: four unrolled first-order sections, y = a (x − y′) + x′. */
class Chain {
  private readonly a0: number;
  private readonly a1: number;
  private readonly a2: number;
  private readonly a3: number;
  private x0 = 0;
  private x1 = 0;
  private x2 = 0;
  private x3 = 0;
  private y0 = 0;
  private y1 = 0;
  private y2 = 0;
  private y3 = 0;
  constructor(a: readonly number[]) {
    this.a0 = a[0] as number;
    this.a1 = a[1] as number;
    this.a2 = a[2] as number;
    this.a3 = a[3] as number;
  }
  run(v: number): number {
    let o = this.a0 * (v - this.y0) + this.x0;
    this.x0 = v;
    this.y0 = o > -1e-25 && o < 1e-25 ? 0 : o;
    v = o;
    o = this.a1 * (v - this.y1) + this.x1;
    this.x1 = v;
    this.y1 = o > -1e-25 && o < 1e-25 ? 0 : o;
    v = o;
    o = this.a2 * (v - this.y2) + this.x2;
    this.x2 = v;
    this.y2 = o > -1e-25 && o < 1e-25 ? 0 : o;
    v = o;
    o = this.a3 * (v - this.y3) + this.x3;
    this.x3 = v;
    this.y3 = o > -1e-25 && o < 1e-25 ? 0 : o;
    return o;
  }
  reset(): void {
    this.x0 = this.x1 = this.x2 = this.x3 = 0;
    this.y0 = this.y1 = this.y2 = this.y3 = 0;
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
