/** The bars of the timeline, each in its own time signature: the editors' grid, ruler and snap. */
import { type MeterPoint, PPQ, quantize, ticksPerBar, ticksPerBeat } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { barAt, barsIn, evenBars, gridLines, snapMove, snapSpan, snapTick, zoomSnap } from '../src/ui/bars.ts';
import { gridStep } from '../src/ui/view.ts';

const BAR = PPQ * 4;
/** 4/4, a 2/4 bar at bar 3, then 4/4 again from bar 4. */
const TWO: MeterPoint[] = [
  { tick: 0, num: 4, den: 4 },
  { tick: BAR * 2, num: 2, den: 4 },
  { tick: BAR * 2 + PPQ * 2, num: 4, den: 4 },
];

/** The grid as it was drawn before bars could differ: a plain step from the song's start. */
function plainGrid(m: MeterPoint, from: number, to: number, px: number, minPx: number, least = 0) {
  const beat = ticksPerBeat(m);
  const bar = ticksPerBar(m);
  const step = Math.max(least, gridStep(px, minPx, beat, bar));
  const out: [number, string][] = [];
  for (let t = Math.floor(from / step) * step; t < to; t += step)
    out.push([t, t % bar === 0 ? 'bar' : t % beat === 0 ? 'beat' : 'sub']);
  return out;
}

describe('a song in one time signature', () => {
  it('has the grid it always had, at every zoom', () => {
    for (const m of [
      { tick: 0, num: 4, den: 4 },
      { tick: 0, num: 7, den: 8, groups: [2, 2, 3] },
      { tick: 0, num: 3, den: 4, pickup: PPQ },
    ] as MeterPoint[]) {
      expect(evenBars([m])).toBe(true);
      for (const px of [0.002, 0.01, 0.05, 0.2, 1])
        for (const least of [0, (PPQ * 3) / 4])
          expect(gridLines([m], 1234, 98765, px, 9, least).map((l) => [l.tick, l.kind])).toEqual(
            plainGrid(m, 1234, 98765, px, 9, least),
          );
    }
  });

  it('snaps as it always did', () => {
    const m: MeterPoint[] = [{ tick: 0, num: 4, den: 4 }];
    expect(snapTick(m, 5000, 'bar')).toBe(quantize(5000, BAR));
    expect(snapTick(m, 5000, 'beat')).toBe(quantize(5000, PPQ));
    expect(snapMove(m, 100, 2500, 'bar')).toBe(quantize(2500, BAR));
    expect(snapSpan(m, 100, 300, 'bar')).toBe(BAR);
    expect(zoomSnap(m, 0, 0.05, 14)).toBe(gridStep(0.05, 14, PPQ, BAR));
  });
});

describe('a song with a 2/4 bar', () => {
  it('knows its bars, each in its own time signature', () => {
    expect(evenBars(TWO)).toBe(false);
    expect(barsIn(TWO, 0, BAR * 5).map((b) => [b.tick, b.length, b.index])).toEqual([
      [0, BAR, 0],
      [BAR, BAR, 1],
      [BAR * 2, PPQ * 2, 2],
      [BAR * 2 + PPQ * 2, BAR, 3],
      [BAR * 3 + PPQ * 2, BAR, 4],
      [BAR * 4 + PPQ * 2, BAR, 5],
    ]);
    expect(barAt(TWO, BAR * 2 + PPQ)).toMatchObject({ tick: BAR * 2, length: PPQ * 2, beat: PPQ });
  });

  it('draws two beats in it, and a bar line where the next bar starts', () => {
    const lines = gridLines(TWO, BAR * 2, BAR * 3 + PPQ * 2, 0.02, 14);
    expect(lines.map((l) => [l.tick - BAR * 2, l.kind])).toEqual([
      [0, 'bar'],
      [PPQ, 'beat'],
      [PPQ * 2, 'bar'],
      [PPQ * 3, 'beat'],
      [PPQ * 4, 'beat'],
      [PPQ * 5, 'beat'],
    ]);
  });

  it('snaps to its own beats and bar lines', () => {
    // just past its middle: its second beat; past its end's middle: the next bar line
    expect(snapTick(TWO, BAR * 2 + PPQ + 100, 'beat')).toBe(BAR * 2 + PPQ);
    expect(snapTick(TWO, BAR * 2 + PPQ + 100, 'bar')).toBe(BAR * 2 + PPQ * 2);
    expect(snapTick(TWO, BAR * 2 + 100, 'bar')).toBe(BAR * 2);
    // a move lands as far from a bar line as it started
    expect(BAR + 100 + snapMove(TWO, BAR + 100, BAR * 1.4, 'bar')).toBe(BAR * 2 + PPQ * 2 + 100);
    // a region's end lands on a bar line
    expect(snapSpan(TWO, BAR, BAR + PPQ * 3, 'bar')).toBe(BAR + PPQ * 2);
  });

  it('zoomed out, draws every other bar line, counted from the song’s start', () => {
    const bars = gridLines(TWO, 0, BAR * 12, 0.003, 14);
    expect(bars.every((l) => l.kind === 'bar' && l.index % 2 === 0)).toBe(true);
    expect(bars.map((l) => l.index)).toEqual([0, 4, 6, 8, 10, 12]);
  });
});
