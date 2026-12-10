/**
 * Passive EQ: a mastering EQ in the manner of a passive tube equalizer. On each side (left and
 * right, or the middle and the side), four bands, each set to boost or cut (or out), as a shelf or a
 * bell, a gain, a bandwidth and one of eleven frequencies half an octave apart; a high-pass and a
 * low-pass of their own (18 dB an octave); and a trim in half-dB steps. Link has the right (or the
 * side) follow the left (or the middle).
 *
 * How it bends, as a passive network does:
 * - A bell's bandwidth sets both its width and how far it can go: wide, about 6 dB at most; narrow,
 *   all 11. It narrows a little as it's turned up.
 * - A shelf's frequency is where it's half way. Wide, it's gentle (a first-order slope); turned
 *   narrower it steepens, and a bell of the other sign appears just inside its corner (a dip under a
 *   boost, a bump over a cut): the shelf that boosts the bottom while it clears the low middle, or
 *   lifts the air while it calms the presence.
 * - The bands share one network, so boosts that overlap don't add up: two at one place give about the
 *   larger, not their sum (and likewise cuts). Each band's gain is set so the chain meets that at
 *   every band's own frequency.
 * The bands are analog shapes made digital to the top of the band (precision-filters.ts). No colour
 * is added: what makes it sound as it does is its curves.
 */
import { paramValue } from '@holo/session';
import { dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { type Biquad5, matchSection } from './precision-filters.ts';
import type { Section } from './precision-shapes.ts';

/** Each band's eleven frequencies (Hz), half an octave apart. */
export const PASSIVE_FREQS: number[][] = [
  [20, 30, 45, 68, 100, 150, 220, 330, 470, 680, 1000],
  [80, 120, 180, 270, 390, 560, 820, 1200, 1800, 2700, 3900],
  [220, 330, 470, 680, 1000, 1500, 2200, 3300, 4700, 6800, 10000],
  [560, 820, 1200, 1800, 2700, 3900, 5600, 8200, 12000, 16000, 27000],
];
/** The high-pass and low-pass steps (Hz; 0: out). */
export const PASSIVE_HIGHPASS = [0, 12, 16, 22, 30, 40];
export const PASSIVE_LOWPASS = [0, 52000, 40000, 27000, 20000, 15000];

/** One band's settings. */
export interface PassiveBand {
  /** −1 cut, 0 out, 1 boost. */
  sign: number;
  shelf: boolean;
  /** The knob (0–11). */
  gain: number;
  /** 0 wide … 1 narrow. */
  narrow: number;
  freq: number;
  /** Which band (0–3): the lowest and highest shelve outward, the middle two toward their sides. */
  index: number;
}

/** A side's settings, as the parameters have them (`l` or `r`). */
export function passiveSide(
  p: Record<string, number>,
  side: 'l' | 'r',
): {
  bands: PassiveBand[];
  hp: number;
  lp: number;
  trim: number;
} {
  const v = (id: string) => paramValue('passiveeq', p, `${side}${id}`);
  const bands: PassiveBand[] = [];
  for (let k = 1; k <= 4; k++) {
    const mode = Math.round(v(`${k}mode`));
    bands.push({
      sign: mode === 0 ? -1 : mode === 2 ? 1 : 0,
      shelf: Math.round(v(`${k}shape`)) === 0,
      gain: v(`${k}gain`),
      narrow: v(`${k}width`) / 10,
      freq: PASSIVE_FREQS[k - 1]?.[Math.round(v(`${k}freq`))] ?? 1000,
      index: k - 1,
    });
  }
  return {
    bands,
    hp: PASSIVE_HIGHPASS[Math.round(v('hp'))] ?? 0,
    lp: PASSIVE_LOWPASS[Math.round(v('lp'))] ?? 0,
    trim: v('trim'),
  };
}

/** Which way a band shelves: the lowest band and a middle band below 1 kHz shelve low, the others high. */
function lowShelf(b: PassiveBand): boolean {
  return b.index === 0 || (b.index !== 3 && b.freq < 1000);
}

const sec = (b2: number, b1: number, b0: number, a2: number, a1: number, a0: number, at = 1): Section => ({
  b0,
  b1,
  b2,
  a0,
  a1,
  a2,
  at,
});

/** A bell (dB) at Q, at `at` times the band's frequency. */
function bell(db: number, q: number, at = 1): Section {
  const A = 10 ** (db / 40);
  return sec(1, A / q, 1, 1, 1 / (A * q), 1, at);
}

/** A band's sections at a gain (dB, signed): its shape at its bandwidth. */
export function passiveSections(b: PassiveBand, db: number): Section[] {
  if (b.sign === 0 || db === 0) return [];
  if (!b.shelf) {
    // narrower as it's narrowed, and a little narrower as it's turned up
    const q = (0.9 + 1.9 * b.narrow) * (1 + Math.abs(db) / 40);
    return [bell(db, q)];
  }
  // a shelf, half way at its frequency: gentle (first order) wide, steeper and resonant narrow, with a
  // bell of the other sign just inside its corner
  const low = lowShelf(b);
  const out: Section[] = [];
  const g = 10 ** (db / 20);
  const r = Math.sqrt(g);
  if (b.narrow < 0.34) {
    out.push(low ? sec(0, 1, r, 0, 1, 1 / r) : sec(0, r, 1, 0, 1 / r, 1));
  } else {
    const A = 10 ** (db / 40);
    const rA = Math.sqrt(A);
    const q = 0.55 + 0.5 * (b.narrow - 0.34);
    out.push(low ? sec(A, (rA / q) * A, A * A, A, rA / q, 1) : sec(A * A, (rA / q) * A, A, 1, rA / q, A));
  }
  const counter = -db * 0.45 * Math.max(0, (b.narrow - 0.2) / 0.8);
  if (Math.abs(counter) > 0.05) out.push(bell(counter, 1.4, low ? 2.2 : 0.5));
  return out;
}

/** A chain's gain (dB) at a frequency, the sections each at `freq` × their own `at`. */
function chainDb(chain: { s: Section; freq: number }[], f: number): number {
  let db = 0;
  for (const { s, freq } of chain) {
    const x = f / (freq * s.at);
    const nr = s.b0 - s.b2 * x * x;
    const ni = s.b1 * x;
    const dr = s.a0 - s.a2 * x * x;
    const di = s.a1 * x;
    db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-300);
  }
  return db;
}

/** How far a band reaches at the knob (dB): a bell's most falls as it widens. */
function reach(b: PassiveBand): number {
  if (b.sign === 0) return 0;
  const most = b.shelf ? 1 : 0.55 + 0.45 * b.narrow;
  return b.sign * b.gain * most;
}

/**
 * A side's bands as sections, their gains set so boosts (and cuts) that overlap share as a passive
 * network does: at every band's own frequency the chain comes to about the larger, not the sum.
 */
export function passiveChain(bands: PassiveBand[]): { s: Section; freq: number }[] {
  const on = bands.filter((b) => b.sign !== 0 && b.gain > 0);
  const want = on.map((b) => reach(b));
  const gains = want.slice();
  // what each band alone does at every band's frequency, and what they come to together (a smooth
  // maximum of the boosts, and of the cuts, then the two)
  const alone = (b: PassiveBand, db: number, f: number) =>
    chainDb(
      passiveSections(b, db).map((s) => ({ s, freq: b.freq })),
      f,
    );
  const target = on.map((b) => {
    let boost = 0;
    let cut = 0;
    const p = 6;
    for (let j = 0; j < on.length; j++) {
      const d = alone(on[j] as PassiveBand, want[j] as number, b.freq);
      if (d > 0) boost += 10 ** ((p * d) / 20) - 1;
      else if (d < 0) cut += 10 ** ((-p * d) / 20) - 1;
    }
    return (20 / p) * (Math.log10(1 + boost) - Math.log10(1 + cut));
  });
  // a few rounds of setting each band so the chain meets the target at its frequency
  for (let round = 0; round < 6; round++) {
    on.forEach((b, k) => {
      const chain = on.flatMap((c, j) => passiveSections(c, gains[j] as number).map((s) => ({ s, freq: c.freq })));
      const err = (target[k] as number) - chainDb(chain, b.freq);
      gains[k] = (gains[k] as number) + err;
    });
  }
  return on.flatMap((b, k) => passiveSections(b, gains[k] as number).map((s) => ({ s, freq: b.freq })));
}

/** A side's whole curve (dB) at each of `freqs`: the bands, the filters, the trim. */
export function passiveCurve(params: Record<string, number>, side: 'l' | 'r', freqs: ArrayLike<number>): Float64Array {
  const set = passiveSide(params, side === 'r' && paramValue('passiveeq', params, 'link') >= 0.5 ? 'l' : side);
  const chain = [...passiveChain(set.bands), ...filterSections(set.hp, set.lp)];
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) out[i] = chainDb(chain, freqs[i] as number) + set.trim;
  return out;
}

/** The high-pass and low-pass, third-order Butterworth each (18 dB an octave). */
function filterSections(hp: number, lp: number): { s: Section; freq: number }[] {
  const out: { s: Section; freq: number }[] = [];
  if (hp > 0) {
    out.push({ s: sec(0, 1, 0, 0, 1, 1), freq: hp });
    out.push({ s: sec(1, 0, 0, 1, 1, 1), freq: hp });
  }
  if (lp > 0) {
    out.push({ s: sec(0, 0, 1, 0, 1, 1), freq: lp });
    out.push({ s: sec(0, 0, 1, 1, 1, 1), freq: lp });
  }
  return out;
}

interface Side {
  secs: { c: Biquad5; z: Float64Array }[];
  trim: number;
}

export class PassiveEq implements Effect {
  gr = 0;
  private readonly host: Host;
  private sides: [Side, Side] = [
    { secs: [], trim: 1 },
    { secs: [], trim: 1 },
  ];
  private midSide = false;
  private key = ['', ''];
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    this.midSide = Math.round(paramValue('passiveeq', p, 'stereo')) === 1;
    const link = paramValue('passiveeq', p, 'link') >= 0.5;
    (['l', 'r'] as const).forEach((side, i) => {
      const set = passiveSide(p, side === 'r' && link ? 'l' : side);
      const key = JSON.stringify(set);
      const s = this.sides[i] as Side;
      s.trim = dbToGain(set.trim);
      if (key === this.key[i]) return;
      this.key[i] = key;
      const chain = [...passiveChain(set.bands), ...filterSections(set.hp, set.lp)];
      const coeffs = chain.map(({ s: sec, freq }) => matchSection(sec, freq, this.host.sr));
      // (the same number of sections: their state kept, so a turned knob doesn't click)
      if (coeffs.length === s.secs.length)
        for (let j = 0; j < coeffs.length; j++) (s.secs[j] as { c: Biquad5 }).c = coeffs[j] as Biquad5;
      else s.secs = coeffs.map((c) => ({ c, z: new Float64Array(2) }));
    });
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const ms = this.midSide;
    if (ms)
      for (let i = 0; i < n; i++) {
        const a = l[i] as number;
        const b = r[i] as number;
        l[i] = (a + b) * 0.5;
        r[i] = (a - b) * 0.5;
      }
    [l, r].forEach((x, i) => {
      const side = this.sides[i] as Side;
      for (const { c, z } of side.secs) {
        let z1 = z[0] as number;
        let z2 = z[1] as number;
        for (let k = 0; k < n; k++) {
          const v = x[k] as number;
          const y = c.b0 * v + z1;
          z1 = c.b1 * v - c.a1 * y + z2;
          z2 = c.b2 * v - c.a2 * y;
          x[k] = y;
        }
        z[0] = Math.abs(z1) < 1e-20 ? 0 : z1;
        z[1] = Math.abs(z2) < 1e-20 ? 0 : z2;
      }
      if (side.trim !== 1) for (let k = 0; k < n; k++) x[k] = (x[k] as number) * side.trim;
    });
    if (ms)
      for (let i = 0; i < n; i++) {
        const m = l[i] as number;
        const s = r[i] as number;
        l[i] = m + s;
        r[i] = m - s;
      }
  }
  reset(): void {
    for (const side of this.sides) for (const s of side.secs) s.z.fill(0);
  }
}
