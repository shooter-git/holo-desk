/** Match EQ's fitter (analysis/match.ts): broad differences fitted with a few Parametric EQ bands. */
import { bandsResponse, type EqBand, peqBands } from '@holo/engine';
import { THIRD_BANDS } from '@holo/engine/analysis';
import { describe, expect, it } from 'vitest';
import { fitMatch, matchParams } from '../src/agent/measure/analysis/match.ts';

/** What a set of bands does at each third-octave band, as the difference a match is asked to make. */
const curveOf = (bands: EqBand[]) => [...bandsResponse(bands, THIRD_BANDS, 48000)];

describe('match EQ', () => {
  it('finds a broad difference again: a low shelf and a bell, within a fraction of a dB', () => {
    const want = curveOf([
      { kind: 'lowshelf', freq: 120, q: 0.7, gain: -3 },
      { kind: 'peak', freq: 2500, q: 1.2, gain: 2.5 },
    ]);
    const fit = fitMatch(want);
    expect(fit.before).toBeGreaterThan(1);
    expect(fit.after).toBeLessThan(0.4);
    expect(fit.bands.length).toBeLessThanOrEqual(6);
    expect(fit.bands.some((b) => b.freq >= 1600 && b.freq <= 4000 && b.gain > 1)).toBe(true);
  });

  it('keeps each band within ±6 dB and leaves the overall level to the fader', () => {
    const want = THIRD_BANDS.map((hz) => (hz > 4000 ? 14 : 4));
    const fit = fitMatch(want);
    for (const b of fit.bands) expect(Math.abs(b.gain)).toBeLessThanOrEqual(6);
    // a constant difference is a level, not a tone: nothing to fit
    expect(fitMatch(THIRD_BANDS.map(() => 5)).bands).toEqual([]);
  });

  it('ignores a narrow wiggle and silent bands', () => {
    const want = THIRD_BANDS.map((hz, i) => (hz === 1000 ? 1.5 : i % 7 === 0 ? null : 0));
    expect(fitMatch(want).bands).toEqual([]);
  });

  it('writes the bands as the Parametric EQ’s parameters, all of it or half, the rest off', () => {
    const fit = fitMatch(curveOf([{ kind: 'highshelf', freq: 8000, q: 0.7, gain: 4 }]));
    const full = matchParams(fit);
    const half = matchParams(fit, 0.5);
    const bands = peqBands(full);
    expect(bands.length).toBe(fit.bands.length);
    expect(full.t8).toBe(0);
    // every band on both sides: a band left on the side would carry the match there
    for (let b = 1; b <= 8; b++) expect(full[`w${b}`]).toBe(0);
    // (rounded to a tenth of a dB)
    expect(Math.abs((half.g1 as number) - (full.g1 as number) / 2)).toBeLessThanOrEqual(0.051);
    expect(half.f1).toBe(full.f1);
  });
});
