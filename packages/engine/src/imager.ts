/**
 * Imager: width by frequency. The sound split at three points into four bands (the Multiband
 * Compressor's crossovers, so they add back up flat), and in each band the side (what differs between
 * left and right) narrowed or widened against the middle (what they share): lows to mono, the top
 * opened up, the middle as it is. Only the side moves, so what's heard in mono stays as it was, but
 * for the crossovers' phase. With every band at 100 % what goes in comes out untouched (it still
 * splits a copy, for its readings).
 *
 * Its window's readings (scope): each band's correlation (−1…1), then each band's side against its
 * middle (dB), as it comes out, over about the last 300 ms.
 */
import { paramValue } from '@holo/session';
import { Split } from './crossover.ts';
import type { Effect, Host } from './fx.ts';

export const IMAGER_BANDS = 4;
const BLOCK = 1024;
const FLOOR = 1e-12;

export class Imager implements Effect {
  gr = 0;
  readonly scope = new Float32Array(IMAGER_BANDS * 2);
  private readonly mid = new Split();
  private readonly low = new Split();
  private readonly high = new Split();
  private readonly bl = [0, 1, 2, 3].map(() => new Float32Array(BLOCK));
  private readonly br = [0, 1, 2, 3].map(() => new Float32Array(BLOCK));
  private readonly width = new Float64Array(IMAGER_BANDS).fill(1);
  /** Every band at 100 %: nothing to do. */
  private idle = true;
  /** Each band's running mean square of left, of right, and of left times right, for the readings. */
  private readonly ll = new Float64Array(IMAGER_BANDS);
  private readonly rr = new Float64Array(IMAGER_BANDS);
  private readonly lr = new Float64Array(IMAGER_BANDS);
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('imager', p, id);
    const sr = this.host.sr;
    // (the points kept in order, a third of an octave apart at least, as the Multiband Compressor's)
    const xLow = v('xLow');
    const xMid = Math.max(v('xMid'), xLow * 1.26);
    const xHigh = Math.max(v('xHigh'), xMid * 1.26);
    this.low.set(xLow, sr);
    this.mid.set(xMid, sr);
    this.high.set(xHigh, sr);
    for (let b = 0; b < IMAGER_BANDS; b++) this.width[b] = v(`w${b + 1}`) / 100;
    this.idle = this.width.every((w) => w === 1);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let at = 0; at < n; at += BLOCK) {
      const k = Math.min(BLOCK, n - at);
      this.run(l.subarray(at, at + k), r.subarray(at, at + k), k);
    }
  }
  /** A block: split into its bands (for the readings, at least), each band's side scaled, added back up. */
  private run(l: Float32Array, r: Float32Array, n: number): void {
    const { bl, br } = this;
    const l0 = bl[0] as Float32Array;
    const r0 = br[0] as Float32Array;
    const l1 = bl[1] as Float32Array;
    const r1 = br[1] as Float32Array;
    const l2 = bl[2] as Float32Array;
    const r2 = br[2] as Float32Array;
    const l3 = bl[3] as Float32Array;
    const r3 = br[3] as Float32Array;
    l0.set(l.subarray(0, n));
    r0.set(r.subarray(0, n));
    // as the Multiband Compressor splits: all four bands in step, so they add back up flat
    this.mid.run(l0, r0, l2, r2, n);
    this.high.ap.process(l0, r0, n);
    this.low.ap.process(l2, r2, n);
    this.low.run(l0, r0, l1, r1, n);
    this.high.run(l2, r2, l3, r3, n);
    if (!this.idle) {
      for (let b = 0; b < IMAGER_BANDS; b++) {
        const xl = bl[b] as Float32Array;
        const xr = br[b] as Float32Array;
        const w = this.width[b] as number;
        for (let i = 0; i < n; i++) {
          const m = ((xl[i] as number) + (xr[i] as number)) * 0.5;
          const s = ((xl[i] as number) - (xr[i] as number)) * 0.5 * w;
          xl[i] = m + s;
          xr[i] = m - s;
        }
      }
      for (let i = 0; i < n; i++) {
        l[i] = (l0[i] as number) + (l1[i] as number) + (l2[i] as number) + (l3[i] as number);
        r[i] = (r0[i] as number) + (r1[i] as number) + (r2[i] as number) + (r3[i] as number);
      }
    }
    this.read(n);
  }
  /** The readings: each band's correlation, and its side against its middle, as it comes out. */
  private read(n: number): void {
    const k = 1 - Math.exp(-n / (0.3 * this.host.sr));
    for (let b = 0; b < IMAGER_BANDS; b++) {
      const xl = this.bl[b] as Float32Array;
      const xr = this.br[b] as Float32Array;
      let ll = 0;
      let rr = 0;
      let lr = 0;
      for (let i = 0; i < n; i++) {
        const a = xl[i] as number;
        const c = xr[i] as number;
        ll += a * a;
        rr += c * c;
        lr += a * c;
      }
      const d = Math.max(1, n);
      const L = (this.ll[b] as number) + (ll / d - (this.ll[b] as number)) * k;
      const R = (this.rr[b] as number) + (rr / d - (this.rr[b] as number)) * k;
      const C = (this.lr[b] as number) + (lr / d - (this.lr[b] as number)) * k;
      this.ll[b] = L;
      this.rr[b] = R;
      this.lr[b] = C;
      const mid = (L + R + 2 * C) / 4;
      const side = (L + R - 2 * C) / 4;
      this.scope[b] = L > FLOOR && R > FLOOR ? Math.max(-1, Math.min(1, C / Math.sqrt(L * R))) : 0;
      this.scope[IMAGER_BANDS + b] = mid > FLOOR ? 10 * Math.log10(Math.max(side, FLOOR) / mid) : -120;
    }
  }
  reset(): void {
    for (const s of [this.low, this.mid, this.high]) s.reset();
    for (const a of [this.ll, this.rr, this.lr]) a.fill(0);
    this.scope.fill(0);
  }
}
