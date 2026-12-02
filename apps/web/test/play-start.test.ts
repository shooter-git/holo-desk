import { describe, expect, it } from 'vitest';
import { playStart, stopAgain } from '../src/app/play-start.ts';

const BAR = 3840;
// the cycle over bars 5–8 (ticks), on
const cycle = { on: true, start: 4 * BAR, end: 8 * BAR };
const off = { ...cycle, on: false };

describe('where Play starts', () => {
  it('plays from the playhead with the cycle off, whichever way it is set', () => {
    for (const from of ['playhead', 'top'] as const) {
      expect(playStart(off, 6 * BAR, false, from)).toBe(6 * BAR);
      expect(playStart(off, 6 * BAR, true, from)).toBe(6 * BAR);
    }
  });

  it('from the playhead: inside the cycle it plays from there, outside from its start', () => {
    expect(playStart(cycle, 6 * BAR, false, 'playhead')).toBe(6 * BAR);
    expect(playStart(cycle, 4 * BAR, false, 'playhead')).toBe(4 * BAR);
    expect(playStart(cycle, BAR, false, 'playhead')).toBe(4 * BAR);
    // its end is past it
    expect(playStart(cycle, 8 * BAR, false, 'playhead')).toBe(4 * BAR);
    // Record keeps the playhead, inside or not
    expect(playStart(cycle, BAR, true, 'playhead')).toBe(BAR);
  });

  it('from the top: Play and Record start at the cycle’s start every time', () => {
    // stopped part way through the loop: Play again goes back to its top
    expect(playStart(cycle, 6 * BAR + 960, false, 'top')).toBe(4 * BAR);
    expect(playStart(cycle, BAR, false, 'top')).toBe(4 * BAR);
    expect(playStart(cycle, 6 * BAR, true, 'top')).toBe(4 * BAR);
    expect(playStart(cycle, BAR, true, 'top')).toBe(4 * BAR);
  });

  it('keeps a place asked for (the agent’s, the terminal’s) when it is inside the cycle', () => {
    expect(playStart(cycle, 6 * BAR, false, 'top', true)).toBe(6 * BAR);
    expect(playStart(cycle, 6 * BAR, false, 'playhead', true)).toBe(6 * BAR);
    // outside it, the cycle's start, as from the playhead
    expect(playStart(cycle, 10 * BAR, false, 'top', true)).toBe(4 * BAR);
  });

  it('plays straight through a cycle that ends where it starts', () => {
    const empty = { on: true, start: 4 * BAR, end: 4 * BAR };
    expect(playStart(empty, 6 * BAR, false, 'top')).toBe(6 * BAR);
    expect(playStart(empty, BAR, false, 'playhead')).toBe(BAR);
  });
});

describe('Stop pressed while stopped', () => {
  it('goes to the beginning, or to the cycle’s start where Play starts there', () => {
    expect(stopAgain(cycle, 'playhead')).toBe(0);
    expect(stopAgain(cycle, 'top')).toBe(4 * BAR);
    expect(stopAgain(off, 'top')).toBe(0);
  });
});
