/**
 * Precision EQ's bands as analog filters: each shape and slope as a chain of first- and second-order
 * sections in s, normalized to the band's frequency. The window draws these exactly, Linear Phase
 * builds its filter from their magnitude, and the other modes run digital sections matched to them.
 */
import { PRECISION_BANDS, paramValue } from '@holo/session';

/** PRECISION_SHAPES' order. */
export const SHAPE_OFF = 0;
export const SHAPE_BELL = 1;
export const SHAPE_LOW_SHELF = 2;
export const SHAPE_LOW_CUT = 3;
export const SHAPE_HIGH_SHELF = 4;
export const SHAPE_HIGH_CUT = 5;
export const SHAPE_NOTCH = 6;
export const SHAPE_BAND_PASS = 7;
export const SHAPE_TILT = 8;
export const SHAPE_FLAT_TILT = 9;

/** PRECISION_SLOPES' dB an octave; the last (Brickwall) as steep as a cut goes here. */
const SLOPES = [6, 12, 18, 24, 30, 36, 48, 72, 96, 144];

/** The shapes a gain means something for (and that can move with the sound). */
export const GAINED = new Set([SHAPE_BELL, SHAPE_LOW_SHELF, SHAPE_HIGH_SHELF, SHAPE_TILT, SHAPE_FLAT_TILT]);
export const DYNAMIC_SHAPES = new Set([SHAPE_BELL, SHAPE_LOW_SHELF, SHAPE_HIGH_SHELF, SHAPE_TILT]);

/** Where a band works: PRECISION_PLACES' order. */
export const PLACE_STEREO = 0;
export const PLACE_LEFT = 1;
export const PLACE_RIGHT = 2;
export const PLACE_MID = 3;
export const PLACE_SIDE = 4;

export interface PrecisionBand {
  /** Its number, 1–24 (they keep their numbers when others go). */
  n: number;
  shape: number;
  freq: number;
  gain: number;
  q: number;
  /** dB an octave. */
  slope: number;
  place: number;
  /** How far the sound moves its gain (dB; 0: it doesn't). */
  range: number;
  /** The level that moves it (dBFS), or null: its own (Auto). */
  threshold: number | null;
  /** It hears the side chain, not its own band. */
  keyed: boolean;
  bypass: boolean;
}

/** The bands the parameters turn on, in number order (bypassed ones too, marked). */
export function precisionBands(params: Record<string, number>): PrecisionBand[] {
  const out: PrecisionBand[] = [];
  const v = (id: string) => paramValue('precisioneq', params, id);
  const scale = v('gainScale') / 100;
  for (let n = 1; n <= PRECISION_BANDS; n++) {
    const shape = Math.round(v(`t${n}`));
    if (shape === SHAPE_OFF) continue;
    const h = v(`h${n}`);
    const range = DYNAMIC_SHAPES.has(shape) ? v(`d${n}`) : 0;
    out.push({
      n,
      shape,
      freq: v(`f${n}`),
      // (Gain Scale: a bell's or a shelf's gain, and how far it moves, scaled together)
      gain: GAINED.has(shape) ? v(`g${n}`) * scale : 0,
      q: v(`q${n}`),
      slope: SLOPES[Math.round(v(`s${n}`))] ?? 12,
      place: Math.round(v(`w${n}`)),
      range: range * scale,
      threshold: h <= -80 ? null : h,
      keyed: v(`e${n}`) >= 0.5,
      bypass: v(`x${n}`) >= 0.5,
    });
  }
  return out;
}

/**
 * One section of a band, normalized to its frequency (s = jω/ω₀): (b2 s² + b1 s + b0) / (a2 s² + a1 s + a0),
 * a first-order one with b2 = a2 = 0.
 */
export interface Section {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
  /** Its own frequency, as a multiple of the band's (a Flat Tilt's spread sections). */
  at: number;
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

/** Butterworth's section Qs for an order (the odd one's first-order section left out). */
function butterworthQs(order: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < Math.floor(order / 2); k++) out.push(1 / (2 * Math.sin(((2 * k + 1) * Math.PI) / (2 * order))));
  return out;
}

/**
 * A band's sections at a gain (dB; a dynamic band's gain as it moves). A cut's order is its slope /
 * 6: Butterworth sections, the sharpest one's Q set by the band's (Q 0.707 gives the plain
 * Butterworth). A shelf's slope splits its gain over that many orders. A bell, notch or band pass
 * steeper than 12 dB an octave is the same shape again, cascaded, its gain shared.
 */
export function bandSections(b: PrecisionBand, gain = b.gain): Section[] {
  const order = Math.max(1, Math.round(b.slope / 6));
  const q = Math.max(0.025, b.q);
  switch (b.shape) {
    case SHAPE_BELL: {
      const stages = Math.max(1, Math.round(order / 2));
      const A = 10 ** (gain / stages / 40);
      const qs = q * Math.sqrt(stages);
      return Array.from({ length: stages }, () => sec(1, A / qs, 1, 1, 1 / (A * qs), 1));
    }
    case SHAPE_NOTCH:
    case SHAPE_BAND_PASS: {
      const stages = Math.max(1, Math.round(order / 2));
      return Array.from({ length: stages }, () =>
        b.shape === SHAPE_NOTCH ? sec(1, 0, 1, 1, 1 / q, 1) : sec(0, 1 / q, 0, 1, 1 / q, 1),
      );
    }
    case SHAPE_LOW_CUT:
    case SHAPE_HIGH_CUT: {
      const high = b.shape === SHAPE_LOW_CUT;
      const out: Section[] = [];
      if (order % 2 === 1) out.push(high ? sec(0, 1, 0, 0, 1, 1) : sec(0, 0, 1, 0, 1, 1));
      const qs = butterworthQs(order);
      // the band's Q on its sharpest section: resonance at the corner
      const sharpest = qs.length ? Math.max(...qs) : 0;
      qs.forEach((sq) => {
        const qq = sq === sharpest ? sq * (q / Math.SQRT1_2) : sq;
        out.push(high ? sec(1, 0, 0, 1, 1 / qq, 1) : sec(0, 0, 1, 1, 1 / qq, 1));
      });
      return out;
    }
    case SHAPE_LOW_SHELF:
    case SHAPE_HIGH_SHELF:
    case SHAPE_TILT: {
      const low = b.shape === SHAPE_LOW_SHELF;
      // a tilt is a high shelf that leans from −gain/2 to +gain/2 around its frequency
      const lift = b.shape === SHAPE_TILT ? 10 ** (-gain / 40) : 1;
      const out: Section[] = [];
      const per = gain / order;
      if (order === 1) {
        const g = 10 ** (gain / 20);
        const r = Math.sqrt(g);
        out.push(low ? sec(0, 1, r, 0, 1, 1 / r) : sec(0, r * lift, lift, 0, 1 / r, 1));
        return out;
      }
      if (order % 2 === 1) {
        const r = Math.sqrt(10 ** (per / 20));
        out.push(low ? sec(0, 1, r, 0, 1, 1 / r) : sec(0, r, 1, 0, 1 / r, 1));
      }
      const qs = butterworthQs(order);
      const sharpest = Math.max(...qs);
      for (const sq of qs) {
        const qq = sq === sharpest ? sq * (q / Math.SQRT1_2) : sq;
        const A = 10 ** ((2 * per) / 40);
        const rA = Math.sqrt(A);
        // RBJ's analog shelves, A² the section's gain
        out.push(low ? sec(A, (rA / qq) * A, A * A, A, rA / qq, 1) : sec(A * A, (rA / qq) * A, A, 1, rA / qq, A));
      }
      if (b.shape === SHAPE_TILT && out.length) {
        const first = out[0] as Section;
        first.b0 *= lift;
        first.b1 *= lift;
        first.b2 *= lift;
      }
      return out;
    }
    case SHAPE_FLAT_TILT: {
      // a straight lean over the whole band, 20 Hz to 20 kHz: gain is the lean from end to end,
      // pivoting at the band's frequency; first-order shelves an octave apart, each a tenth of it
      const out: Section[] = [];
      const per = gain / 10;
      const r = Math.sqrt(10 ** (per / 20));
      for (let k = 0; k < 10; k++) {
        const at = (20 * 2 ** (k + 0.5)) / Math.max(10, b.freq);
        out.push(sec(0, r, 1, 0, 1 / r, 1, at));
      }
      // centered on the band's frequency
      const centre = sectionsDb(out, 1);
      const c = 10 ** (-centre / 20);
      (out[0] as Section).b0 *= c;
      (out[0] as Section).b1 *= c;
      return out;
    }
    default:
      return [];
  }
}

/** A chain's gain (dB) at `w` (as a multiple of the band's frequency). */
export function sectionsDb(sections: Section[], w: number): number {
  let db = 0;
  for (const s of sections) {
    const x = w / s.at;
    const nr = s.b0 - s.b2 * x * x;
    const ni = s.b1 * x;
    const dr = s.a0 - s.a2 * x * x;
    const di = s.a1 * x;
    db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-300);
  }
  return db;
}

/** A band's curve (dB) at each of `freqs` (its analog shape), at `gain` if given. */
export function bandCurve(b: PrecisionBand, freqs: ArrayLike<number>, gain = b.gain): Float64Array {
  const s = bandSections(b, gain);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) out[i] = sectionsDb(s, (freqs[i] as number) / b.freq);
  return out;
}

/** Which of the five places a curve is drawn for: which bands it hears. */
export function heardOn(place: number, curve: number): boolean {
  if (place === PLACE_STEREO) return true;
  return place === curve;
}

/**
 * The EQ's curve at each of `freqs` (dB) for one place (Stereo: the bands on both sides): the bands
 * there, not bypassed, at their gains (or, for dynamic bands, at `moved` dB from their own, by band
 * number), with the output.
 */
export function precisionCurve(
  params: Record<string, number>,
  freqs: ArrayLike<number>,
  place = PLACE_STEREO,
  moved?: ArrayLike<number>,
): Float64Array {
  const out = new Float64Array(freqs.length).fill(paramValue('precisioneq', params, 'output'));
  for (const b of precisionBands(params)) {
    if (b.bypass) continue;
    if (place === PLACE_STEREO ? b.place !== PLACE_STEREO : !heardOn(b.place, place)) continue;
    const extra = moved ? ((moved[b.n - 1] as number) ?? 0) : 0;
    const c = bandCurve(b, freqs, b.gain + extra);
    for (let i = 0; i < freqs.length; i++) out[i] = (out[i] as number) + (c[i] as number);
  }
  return out;
}
