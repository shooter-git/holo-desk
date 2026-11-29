/**
 * Match EQ: the Parametric EQ settings that move a sound's tonal balance toward a reference's. The
 * difference (third-octave bands, at the same loudness: reference.ts) is smoothed, its overall level
 * taken out (that's a fader's job), and fitted with a few broad bands: shelves and wide bells, at most
 * ±6 dB each, chosen one at a time where each takes out the most of what's left, then refined
 * together. Their curve is the engine's own (`bandsResponse`), so what's fitted is what plays.
 * Measuring only: it lives with the host's measurements, out of HO[LO] Engine's code.
 */
import { bandsResponse, type EqBand } from '@holo/engine';
import { THIRD_BANDS } from '@holo/engine/analysis';

/** PEQ_TYPES' numbers for the kinds a match uses. */
const TYPE = { lowshelf: 2, peak: 3, highshelf: 6 } as const;
type Kind = keyof typeof TYPE;

export interface MatchBand {
  kind: Kind;
  freq: number;
  q: number;
  gain: number;
}

export interface MatchFit {
  bands: MatchBand[];
  /** How far the sound is from the reference before and after, over 40 Hz–12.5 kHz (RMS of the bands' differences, dB). */
  before: number;
  after: number;
}

const SR = 48000;
const MAX_GAIN = 6;
const MAX_BANDS = 6;
/** The bands a match looks at, and how much each counts (the very bottom and top count half). */
const GRID = THIRD_BANDS.map((hz, i) => ({ hz, i })).filter(({ hz }) => hz >= 31.5 && hz <= 16000);
const weightOf = (hz: number) => (hz < 50 || hz > 10000 ? 0.5 : 1);
const FREQS = GRID.map((g) => g.hz);

/** The candidates: shelves at the usual corners, bells at each band from 50 Hz to 12.5 kHz, broad to medium. */
const CANDIDATES: Omit<MatchBand, 'gain'>[] = [
  ...[80, 120, 180, 250].map((freq) => ({ kind: 'lowshelf' as const, freq, q: 0.7 })),
  ...[3000, 5000, 8000, 11000].map((freq) => ({ kind: 'highshelf' as const, freq, q: 0.7 })),
  ...THIRD_BANDS.filter((hz) => hz >= 50 && hz <= 12500).flatMap((freq) =>
    [0.7, 1.2, 2].map((q) => ({ kind: 'peak' as const, freq, q })),
  ),
];

const response = (bands: readonly MatchBand[]): ArrayLike<number> => bandsResponse(bands as EqBand[], FREQS, SR);

/** Weighted squared error of what's wanted against a curve (only where something is wanted). */
function sse(want: readonly (number | null)[], curve: ArrayLike<number>): number {
  let e = 0;
  GRID.forEach(({ hz }, k) => {
    const w = want[k];
    if (w === null || w === undefined) return;
    e += weightOf(hz) * (w - (curve[k] as number)) ** 2;
  });
  return e;
}

/** The gain (±6 dB) that best fits one band of this shape to what's left (golden-section search). */
function bestGain(shape: Omit<MatchBand, 'gain'>, left: readonly (number | null)[]): { gain: number; error: number } {
  const err = (g: number) => sse(left, response([{ ...shape, gain: g }]));
  let a = -MAX_GAIN;
  let b = MAX_GAIN;
  const r = (Math.sqrt(5) - 1) / 2;
  let c = b - r * (b - a);
  let d = a + r * (b - a);
  let fc = err(c);
  let fd = err(d);
  for (let k = 0; k < 28; k++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - r * (b - a);
      fc = err(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + r * (b - a);
      fd = err(d);
    }
  }
  const gain = (a + b) / 2;
  return { gain, error: err(gain) };
}

/** Each band's difference with its neighbours' (1-2-1), nulls left out; then its overall level taken out. */
function prepared(want: readonly (number | null)[]): (number | null)[] {
  const raw = GRID.map(({ i }) => want[i] ?? null);
  const smooth = raw.map((v, k) => {
    if (v === null) return null;
    let s = 2 * v;
    let n = 2;
    for (const j of [k - 1, k + 1]) {
      const x = raw[j];
      if (x !== null && x !== undefined) {
        s += x;
        n += 1;
      }
    }
    return s / n;
  });
  let sum = 0;
  let weight = 0;
  GRID.forEach(({ hz }, k) => {
    const v = smooth[k];
    if (v === null || v === undefined) return;
    sum += weightOf(hz) * v;
    weight += weightOf(hz);
  });
  const mean = weight ? sum / weight : 0;
  return smooth.map((v) => (v === null ? null : v - mean));
}

const rms = (want: readonly (number | null)[], curve: ArrayLike<number>): number => {
  let e = 0;
  let w = 0;
  GRID.forEach(({ hz }, k) => {
    const v = want[k];
    if (v === null || v === undefined || hz < 40 || hz > 12500) return;
    e += (v - (curve[k] as number)) ** 2;
    w += 1;
  });
  return w ? Math.round(Math.sqrt(e / w) * 10) / 10 : 0;
};

/**
 * The bands that move a sound toward its reference. `want` is each third-octave band's (THIRD_BANDS)
 * reference minus the sound, both at the same loudness (dB, null where silent).
 */
export function fitMatch(want: readonly (number | null)[]): MatchFit {
  const target = prepared(want);
  const zero: ArrayLike<number> = new Float64Array(GRID.length);
  const start = sse(target, zero);
  const bands: MatchBand[] = [];
  let total = zero;
  for (let n = 0; n < MAX_BANDS; n++) {
    const left = target.map((v, k) => (v === null ? null : v - (total[k] as number)));
    const now = sse(left, zero);
    let best: MatchBand | null = null;
    let bestErr = now;
    for (const shape of CANDIDATES) {
      // a band where one already is would only fight it
      if (bands.some((b) => b.kind === shape.kind && Math.abs(Math.log2(b.freq / shape.freq)) < 0.5)) continue;
      const { gain, error } = bestGain(shape, left);
      if (error < bestErr) {
        bestErr = error;
        best = { ...shape, gain };
      }
    }
    // stop when a band would take out little (under 3 % of where it started, or under 1 dB), or none helps
    if (!best || now - bestErr < 0.03 * start || Math.abs(best.gain) < 1) break;
    bands.push(best);
    total = response(bands);
  }
  // refine each band's gain with the others in place
  for (let pass = 0; pass < 3; pass++)
    for (let k = 0; k < bands.length; k++) {
      const others = response(bands.filter((_, j) => j !== k));
      const left = target.map((v, i) => (v === null ? null : v - (others[i] as number)));
      (bands[k] as MatchBand).gain = bestGain(bands[k] as MatchBand, left).gain;
    }
  const kept = bands
    .filter((b) => Math.abs(b.gain) >= 0.5)
    .map((b) => ({ ...b, gain: Math.round(b.gain * 10) / 10 }))
    .sort((a, b) => a.freq - b.freq);
  return { bands: kept, before: rms(target, zero), after: rms(target, response(kept)) };
}

/**
 * A fit as the Parametric EQ's parameters, at `amount` (1 all of it, 0.5 half): its bands first, the
 * rest off, every band on both sides (a match is of the whole sound, not its middle or its side).
 */
export function matchParams(fit: MatchFit, amount = 1): Record<string, number> {
  const out: Record<string, number> = {};
  for (let b = 1; b <= 8; b++) {
    const band = fit.bands[b - 1];
    out[`t${b}`] = band ? TYPE[band.kind] : 0;
    out[`w${b}`] = 0;
    if (band) {
      out[`f${b}`] = band.freq;
      out[`g${b}`] = Math.round(band.gain * amount * 10) / 10;
      out[`q${b}`] = band.q;
    }
  }
  return out;
}
