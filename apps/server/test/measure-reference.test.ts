/** Comparing a mix's balance with a reference's at the same loudness (analysis/reference.ts). */
import { THIRD_BANDS } from '@holo/engine/analysis';
import { describe, expect, it } from 'vitest';
import { balanceDiff, normalised, rangeDiffs } from '../src/agent/measure/analysis/reference.ts';

/** A spectrum: pink (every band level) with some bands moved. */
const spectrum = (level: number, moved: Record<number, number> = {}) => THIRD_BANDS.map((c) => level + (moved[c] ?? 0));

describe('the balance against a reference', () => {
  it('sets each spectrum against its own power from 50 Hz to 10 kHz, and leaves out what’s above 16 kHz', () => {
    const n = normalised(spectrum(-20));
    // 24 bands from 50 Hz to 10 kHz, each the same: each 10·log10(24) under their sum
    expect(n[10]).toBeCloseTo(-10 * Math.log10(24), 5);
    expect(n[THIRD_BANDS.indexOf(20000)]).toBeNull();
    expect(normalised(THIRD_BANDS.map(() => null)).every((v) => v === null)).toBe(true);
  });

  it('compares at the same loudness: a louder reference with the same balance reads level everywhere', () => {
    const d = balanceDiff(spectrum(-30), spectrum(-18));
    expect(d.filter((v) => v !== null).every((v) => Math.abs(v as number) < 0.05)).toBe(true);
  });

  it('says where the mix has more or less, band by band and by range', () => {
    const mix = spectrum(-24, { 250: 4, 315: 4, 400: 4, 8000: -3, 10000: -3 });
    const d = balanceDiff(mix, spectrum(-24));
    const at = (hz: number) => d[THIRD_BANDS.indexOf(hz)] as number;
    expect(at(315) - at(1000)).toBeCloseTo(4, 1);
    expect(at(8000) - at(1000)).toBeCloseTo(-3, 1);
    const ranges = new Map(rangeDiffs(d).map((r) => [r.name, r.db]));
    expect(
      (ranges.get('low mids (250–500 Hz)') as number) - (ranges.get('mids (630 Hz–1.6 kHz)') as number),
    ).toBeGreaterThan(2.5);
    expect(ranges.get('highs (6.3–10 kHz)') as number).toBeLessThan(ranges.get('mids (630 Hz–1.6 kHz)') as number);
  });
});
