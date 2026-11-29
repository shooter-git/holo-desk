/**
 * A mix against a reference (a released song the person likes): their tonal balance compared at the
 * same loudness. Each spectrum (third-octave bands, mean power) is set against its own power from
 * 50 Hz to 10 kHz, so a quiet intro or a louder master doesn't tilt the comparison, and bands above
 * 16 kHz are left out (a lossy file's top end says nothing about the mix). Measuring only: it lives
 * with the host's measurements, out of HO[LO] Engine's code.
 */
import { THIRD_BANDS } from '@holo/engine/analysis';

/** The bands the comparison reads (Hz): 25 Hz to 16 kHz. */
export const MATCH_TOP = 16000;
const NORM_LO = 50;
const NORM_HI = 10000;

/** A spectrum (dB per third-octave band) against its own power from 50 Hz to 10 kHz; null bands stay null. */
export function normalised(thirds: readonly (number | null)[]): (number | null)[] {
  let sum = 0;
  THIRD_BANDS.forEach((c, i) => {
    const v = thirds[i];
    if (c >= NORM_LO && c <= NORM_HI && v !== null && v !== undefined) sum += 10 ** (v / 10);
  });
  if (sum <= 0) return thirds.map(() => null);
  const ref = 10 * Math.log10(sum);
  return THIRD_BANDS.map((c, i) => {
    const v = thirds[i];
    return c <= MATCH_TOP && v !== null && v !== undefined ? v - ref : null;
  });
}

/** Each band's difference, the mix against the reference, both normalised (dB; null where either is silent). */
export function balanceDiff(mix: readonly (number | null)[], reference: readonly (number | null)[]): (number | null)[] {
  const a = normalised(mix);
  const b = normalised(reference);
  return THIRD_BANDS.map((_, i) => {
    const x = a[i];
    const y = b[i];
    // a band far under the rest in both says nothing
    return x !== null && x !== undefined && y !== null && y !== undefined && Math.max(x, y) > -60
      ? Math.round((x - y) * 10) / 10
      : null;
  });
}

/** The ranges an engineer talks in, from the third-octave bands they span (Hz, low and high edges of centres). */
export const RANGES: readonly { name: string; lo: number; hi: number }[] = [
  { name: 'sub (25–50 Hz)', lo: 25, hi: 50 },
  { name: 'bass (63–200 Hz)', lo: 63, hi: 200 },
  { name: 'low mids (250–500 Hz)', lo: 250, hi: 500 },
  { name: 'mids (630 Hz–1.6 kHz)', lo: 630, hi: 1600 },
  { name: 'upper mids (2–5 kHz)', lo: 2000, hi: 5000 },
  { name: 'highs (6.3–10 kHz)', lo: 6300, hi: 10000 },
  { name: 'air (12.5–16 kHz)', lo: 12500, hi: 16000 },
];

/** Each range's difference (dB): the mean of its bands' differences. */
export function rangeDiffs(diff: readonly (number | null)[]): { name: string; db: number | null }[] {
  return RANGES.map((r) => {
    const vals = THIRD_BANDS.map((c, i) => [c, diff[i]] as const)
      .filter(([c, v]) => c >= r.lo && c <= r.hi && v !== null && v !== undefined)
      .map(([, v]) => v as number);
    return {
      name: r.name,
      db: vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null,
    };
  });
}
