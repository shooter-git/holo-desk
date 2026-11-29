/**
 * Parametric EQ: eight free bands, each one RBJ-cookbook biquad (a cut, shelf, bell, notch or band
 * pass at any frequency and Q). The same filters as Hallowed Lanterns' `bq`, so a voice's EQ written
 * there as bands sounds the same here. The studio draws its curve from `bandsResponse`, the
 * coefficients the engine runs.
 *
 * A band works on both sides as they are (Stereo, as every band always has), or on the middle (what
 * the two sides share, (L+R)/2) or the side (what differs, (L−R)/2) alone: a mastering engineer's low
 * cut on the side only, a lift of the middle's presence. With no band on the middle or the side, the
 * bands run on left and right exactly as they always have.
 */
import { PEQ_BANDS, paramValue } from '@holo/session';
import { Biquad, type BiquadKind, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

/** PEQ_TYPES' order: Off, Low Cut, Low Shelf, Bell, Notch, Band Pass, High Shelf, High Cut. */
const KINDS: (BiquadKind | null)[] = [
  null,
  'highpass',
  'lowshelf',
  'peak',
  'notch',
  'bandpass',
  'highshelf',
  'lowpass',
];

/** PEQ_PATHS' order: Stereo, Mid, Side. */
const PATHS = [undefined, 'mid', 'side'] as const;

export interface EqBand {
  kind: BiquadKind;
  freq: number;
  q: number;
  gain: number;
  /** The middle or the side alone (both sides as they are when left out). */
  path?: 'mid' | 'side';
}

/** The bands a Parametric EQ's parameters turn on, in order. */
export function peqBands(params: Record<string, number>): EqBand[] {
  const out: EqBand[] = [];
  for (let b = 1; b <= PEQ_BANDS; b++) {
    const v = (id: string) => paramValue('peq', params, `${id}${b}`);
    const kind = KINDS[Math.round(v('t'))];
    if (!kind) continue;
    const path = PATHS[Math.round(v('w'))];
    out.push({ kind, freq: v('f'), q: v('q'), gain: v('g'), ...(path ? { path } : {}) });
  }
  return out;
}

/**
 * The bands' response in dB at each frequency, from the coefficients the engine runs at `sr`: what the
 * middle hears (`path` "mid", the default: the bands on both sides and on the middle) or the side.
 */
export function bandsResponse(
  bands: EqBand[],
  freqs: ArrayLike<number>,
  sr: number,
  path: 'mid' | 'side' = 'mid',
): Float64Array {
  const out = new Float64Array(freqs.length);
  const f = new Biquad();
  for (const b of bands) {
    if (b.path && b.path !== path) continue;
    f.set(b.kind, b.freq, b.q, b.gain, sr);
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
      out[i] = (out[i] as number) + 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
    }
  }
  return out;
}

export class ParametricEq implements Effect {
  gr = 0;
  /** A filter for each band, by its number (a band keeps its own while the others change). */
  private readonly filters = Array.from({ length: PEQ_BANDS }, () => new Biquad());
  /** Each band: off, or where it works. */
  private readonly where: ('stereo' | 'mid' | 'side' | null)[] = new Array(PEQ_BANDS).fill(null);
  /** Some band works on the middle or the side alone. */
  private ms = false;
  private out = 1;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  /** One band from the parameters: its filter set, or reset when it's off. */
  private band(b: number, p: Record<string, number>): void {
    const v = (x: string) => paramValue('peq', p, `${x}${b}`);
    const kind = KINDS[Math.round(v('t'))];
    const f = this.filters[b - 1] as Biquad;
    if (!kind) {
      if (this.where[b - 1]) f.reset();
      this.where[b - 1] = null;
      return;
    }
    f.set(kind, v('f'), v('q'), v('g'), this.host.sr);
    this.where[b - 1] = PATHS[Math.round(v('w'))] ?? 'stereo';
  }
  setParams(p: Record<string, number>): void {
    for (let b = 1; b <= PEQ_BANDS; b++) this.band(b, p);
    this.ms = this.where.some((w) => w === 'mid' || w === 'side');
    this.out = dbToGain(paramValue('peq', p, 'output'));
  }
  /** One setting moved: its band alone, from the same values setParams would give it. */
  setParam(id: string, p: Record<string, number>): void {
    if (id === 'output') {
      this.out = dbToGain(paramValue('peq', p, 'output'));
      return;
    }
    const b = Number(id.slice(1));
    if (!(b >= 1 && b <= PEQ_BANDS) || !'tfgqw'.includes(id[0] ?? '')) {
      this.setParams(p);
      return;
    }
    this.band(b, p);
    this.ms = this.where.some((w) => w === 'mid' || w === 'side');
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (!this.ms) {
      for (let b = 0; b < PEQ_BANDS; b++) if (this.where[b]) this.filters[b]?.process(l, r, n);
    } else {
      // into the middle and the side, each band on its own, then back (a band on both sides is the
      // same filter on the middle and the side: the filters are linear)
      for (let i = 0; i < n; i++) {
        const a = l[i] as number;
        const c = r[i] as number;
        l[i] = (a + c) * 0.5;
        r[i] = (a - c) * 0.5;
      }
      for (let b = 0; b < PEQ_BANDS; b++) {
        const w = this.where[b];
        const f = this.filters[b] as Biquad;
        if (w === 'stereo') f.process(l, r, n);
        else if (w === 'mid') f.processOne(l, n);
        else if (w === 'side') f.processOne(r, n);
      }
      for (let i = 0; i < n; i++) {
        const m = l[i] as number;
        const s = r[i] as number;
        l[i] = m + s;
        r[i] = m - s;
      }
    }
    if (this.out !== 1) {
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) * this.out;
        r[i] = (r[i] as number) * this.out;
      }
    }
  }
  reset(): void {
    for (const f of this.filters) f.reset();
  }
}
