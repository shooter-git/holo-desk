import { newProject, newRegion, newTrack, PPQ, playMap, quantize } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { buildRecordedRegions, collectQuantizeChanges } from '../src/app/actions.ts';

describe('recording & quantization performance / crash-safety', () => {
  it('handles 100,000+ CC events in buildRecordedRegions without stack overflow and computes exact bounds', () => {
    const p = newProject('HugeCC');
    const ccCount = 100_000;
    const modWheel: [number, number][] = new Array(ccCount);
    for (let i = 0; i < ccCount; i++) {
      modWheel[i] = [PPQ * 4 + i, i % 128];
    }
    const notes = [
      { t: PPQ * 4 + 10, d: PPQ, p: 60, v: 100 },
      { t: PPQ * 4 + 50_000, d: PPQ / 2, p: 64, v: 90 },
    ];
    const cc = new Map<string, [number, number][]>([
      ['1', modWheel],
      ['pb', [[PPQ * 4 + ccCount - 1, 2048]]],
    ]);

    const { regions, noteCount } = buildRecordedRegions({ notes, cc }, p.meter, null);

    expect(noteCount).toBe(2);
    expect(regions).toHaveLength(1);
    const region = regions[0];
    expect(region).toBeDefined();
    // Bar 2 starts at PPQ * 4 = 3840
    expect(region?.start).toBe(PPQ * 4);
    const bar = PPQ * 4;
    const expectedStop = Math.ceil((PPQ * 4 + ccCount - 1) / bar) * bar;
    expect(region?.length).toBe(expectedStop - PPQ * 4);
    expect(region?.notes).toEqual([
      { t: 10, d: PPQ, p: 60, v: 100 },
      { t: 50_000, d: PPQ / 2, p: 64, v: 90 },
    ]);
    expect(region?.cc['1']).toHaveLength(ccCount);
    expect(region?.cc['1']?.[0]).toEqual([0, 0]);
    expect(region?.cc['1']?.[ccCount - 1]).toEqual([ccCount - 1, (ccCount - 1) % 128]);
    expect(region?.cc.pb).toEqual([[ccCount - 1, 2048]]);
  });

  it('splits repeated passes into takes and mutes earlier overlapping passes', () => {
    const p = newProject('Repeats');
    const bar = PPQ * 4;
    p.form = [{ tick: bar * 2, k: 'end' }];
    const map = playMap(p);
    const notes = [
      { t: 100, d: 240, p: 60, v: 100 }, // pass 1, bar 1
      { t: bar * 2 + 100, d: 240, p: 64, v: 110 }, // pass 2, bar 1
    ];
    const { regions, noteCount } = buildRecordedRegions({ notes, cc: new Map() }, p.meter, map);

    expect(noteCount).toBe(2);
    expect(regions).toHaveLength(2);
    expect(regions[0]?.name).toBe('Recording');
    expect(regions[0]?.muted).toBe(true);
    expect(regions[1]?.name).toBe('Recording (time 2)');
    expect(regions[1]?.muted).toBe(false);
    expect(regions[0]?.start).toBe(0);
    expect(regions[1]?.start).toBe(0);
    expect(regions[1]?.notes).toEqual([{ t: 100, d: 240, p: 64, v: 110 }]);
  });

  it('quantizes 10,000+ selected notes in O(N) time with exact region-relative ticks', () => {
    const p = newProject('QuantizeScale');
    const t = newTrack('Piano', { type: 'synth', preset: 'Soft Keys' });
    const r1 = newRegion(PPQ * 4, PPQ * 400, 'Part 1');
    const r2 = newRegion(PPQ * 404, PPQ * 400, 'Part 2');
    for (let i = 0; i < 6000; i++) {
      r1.notes.push({ t: i * 17 + 13, d: 120, p: 60 + (i % 12), v: 90 });
    }
    for (let i = 0; i < 6000; i++) {
      r2.notes.push({ t: i * 17 + 29, d: 120, p: 48 + (i % 12), v: 90 });
    }
    t.regions = [r1, r2];
    p.tracks = [t];

    const grid = PPQ / 4; // 240 ticks (1/16)
    const selectedNotes = [...r1.notes, ...r2.notes];
    const t0 = performance.now();
    const changes = collectQuantizeChanges(p, selectedNotes, [], t.id, grid);
    const elapsed = performance.now() - t0;

    expect(changes.size).toBe(12_000);
    // Sanity check O(N) speed (should be a few milliseconds even on slow CI)
    expect(elapsed).toBeLessThan(500);
    // Spot-check exact region-relative quantized positions
    for (const r of [r1, r2]) {
      for (const idx of [0, 1, 2500, 5999]) {
        const orig = r.notes[idx];
        const next = orig ? changes.get(orig) : undefined;
        expect(orig).toBeDefined();
        expect(next?.t).toBe(quantize(r.start + (orig?.t ?? 0), grid) - r.start);
      }
    }

    // Also verify region-selection and track-selection modes
    const byRegion = collectQuantizeChanges(p, [], [r2.id], t.id, grid);
    expect(byRegion.size).toBe(6000);
    expect(byRegion.has(r1.notes[0] as (typeof r1.notes)[number])).toBe(false);
    expect(byRegion.has(r2.notes[0] as (typeof r2.notes)[number])).toBe(true);

    const byTrack = collectQuantizeChanges(p, [], [], t.id, grid);
    expect(byTrack.size).toBe(12_000);
  });
});
