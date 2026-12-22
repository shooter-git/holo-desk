import { describe, expect, it } from 'vitest';
import type { LevelRow } from '../src/app/api.ts';
import { aims, levelNote, middleOf, offMiddle, reading, shown, toMeasure } from '../src/app/levels.ts';

const row = (id: string, lufs: number | null, more: Partial<LevelRow> = {}): LevelRow => ({
  id,
  title: id,
  finish: { lufs: -16, ceiling: -1 },
  levels:
    lufs === null
      ? null
      : {
          measured: '2026-12-22T00:00:00Z',
          seconds: 200,
          played: { lufs, loudest: lufs + 4, range: 6, peak: -2 },
          bounced: { lufs: -16, loudest: -12, range: 6, peak: -1 },
          silent: [],
        },
  stale: false,
  state: null,
  ...more,
});

describe('Songs › Levels', () => {
  it('sets each song against the middle of them', () => {
    const rows = [row('a', -22), row('b', -18), row('c', -17), row('d', null)];
    expect(middleOf(rows, 'played')).toBe(-18);
    expect(middleOf(rows.slice(0, 2), 'played')).toBe(-20);
    expect(middleOf(rows, 'bounced')).toBe(-16);
    expect(middleOf([], 'played')).toBeNull();
    expect([offMiddle(-22, -18), offMiddle(-17, -18), offMiddle(-18.01, -18)]).toEqual(['−4.0', '+1.0', '0.0']);
    expect([shown(-18), shown(null)]).toEqual(['−18.0', '–']);
  });

  it('reads a song with no finish as it plays, and none for a finish set since', () => {
    const r = row('a', -20);
    const plain = { ...r, finish: null, levels: r.levels && { ...r.levels, bounced: null } };
    expect(reading(plain, 'bounced')?.lufs).toBe(-20);
    expect(reading({ ...plain, finish: r.finish }, 'bounced')).toBeNull();
  });

  it('says what is left, and what each song waits for', () => {
    const rows = [row('a', -20), row('b', -20, { stale: true }), row('c', null), row('d', null, { state: 'waiting' })];
    expect(toMeasure(rows).map((r) => r.id)).toEqual(['b', 'c']);
    expect(rows.map(levelNote)).toEqual(['', 'Changed since it was measured', 'Not measured', 'Waiting its turn']);
    expect(levelNote(row('e', null, { state: 'measuring', progress: 0.42, eta: 150 }))).toBe(
      'Measuring 42%, about 3 min left',
    );
    expect(aims([row('a', -20), row('b', -20, { finish: { lufs: -14, ceiling: -1 } })]).map((a) => a.lufs)).toEqual([
      -14, -16,
    ]);
  });
});
