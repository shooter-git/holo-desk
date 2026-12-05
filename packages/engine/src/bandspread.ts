/**
 * Band Spread: width made from a sound's middle.
 *
 * What the two sides share (left plus right) is split into bands, spaced evenly in octaves upward from
 * Low Freq toward High Freq, each band as wide as the step to the next. Every other band is added to
 * the left side and taken from the right, the rest the other way round, each by an amount that runs
 * evenly from Low Amount at the lowest band to High Amount at the highest (a negative amount sends a
 * band to the other side). So a mono sound comes out wide, its colors set apart in the space, and
 * summed back to mono it is exactly what went in.
 *
 * Each band is a two-pole resonator, g (1 - z⁻²) / (1 + a1 z⁻¹ + a2 z⁻²), its pole radius set by its
 * width and its gain by its share: `spreadBands` works them out, for the engine and the window alike.
 */
import { paramValue } from '@holo/session';
import type { Effect, Host } from './fx.ts';

export const SPREAD_MAX_BANDS = 12;

/** One band: its center (Hz), its signed gain (positive: to the left) and its feedback. */
export interface SpreadBand {
  freq: number;
  gain: number;
  a1: number;
  a2: number;
}

/** The bands a Band Spread's settings make, lowest first. */
export function spreadBands(params: Record<string, number>, sr: number): SpreadBand[] {
  const v = (id: string) => paramValue('bandspread', params, id);
  let lo = v('low');
  let hi = v('high');
  const n = Math.min(SPREAD_MAX_BANDS, Math.max(2, Math.round(v('bands'))));
  // (the same frequency twice still makes a narrow spread; reversed, they swap)
  if (lo === hi) lo *= 0.95;
  if (lo > hi) [lo, hi] = [hi, lo];
  const step = (hi / lo) ** (1 / n);
  const from = v('lowAmount') / 100;
  const slope = (v('highAmount') / 100 - from) / (n - 1);
  const out: SpreadBand[] = [];
  for (let i = 0; i < n; i++) {
    const freq = lo * step ** i;
    // a pole radius r with 1 - r ≈ π · bandwidth / rate; r² is the second feedback
    // (kept inside the unit circle at any rate: a band wider than the rate can hold stays stable)
    const t = Math.max(-0.999, 1 - (Math.PI * (step - 1) * freq) / sr);
    const a2 = t * t;
    const a1 = -(1 + a2) * Math.cos((2 * Math.PI * freq) / sr);
    const share = from + i * slope;
    const gain = (i % 2 ? -1 : 1) * 0.5 * (1 - a2) * share;
    out.push({ freq, gain, a1, a2 });
  }
  return out;
}

export class BandSpread implements Effect {
  gr = 0;
  private readonly host: Host;
  private n = 0;
  private readonly g = new Float64Array(SPREAD_MAX_BANDS);
  private readonly a1 = new Float64Array(SPREAD_MAX_BANDS);
  private readonly a2 = new Float64Array(SPREAD_MAX_BANDS);
  /** Each band's last two outputs. */
  private readonly s1 = new Float64Array(SPREAD_MAX_BANDS);
  private readonly s2 = new Float64Array(SPREAD_MAX_BANDS);
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const bands = spreadBands(p, this.host.sr);
    // a band that's gone stops ringing
    for (let k = bands.length; k < this.n; k++) this.s1[k] = this.s2[k] = 0;
    this.n = bands.length;
    bands.forEach((b, k) => {
      this.g[k] = b.gain;
      this.a1[k] = b.a1;
      this.a2[k] = b.a2;
    });
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { g, a1, a2, s1, s2 } = this;
    const bands = this.n;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const m = a + b;
      let d = 0;
      for (let k = 0; k < bands; k++) {
        const y1 = s1[k] as number;
        const y2 = s2[k] as number;
        const y = (g[k] as number) * m - (a1[k] as number) * y1 - (a2[k] as number) * y2;
        d += y - y2;
        s2[k] = y1;
        s1[k] = y;
      }
      l[i] = a + d;
      r[i] = b - d;
    }
    for (let k = 0; k < bands; k++) {
      if (Math.abs(s1[k] as number) < 1e-20 && Math.abs(s2[k] as number) < 1e-20) s1[k] = s2[k] = 0;
    }
  }
  reset(): void {
    this.s1.fill(0);
    this.s2.fill(0);
  }
}
