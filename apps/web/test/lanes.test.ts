/** The Arrangement and Chords lanes' arithmetic: what's under a point, where a section or a marker's line may land. */
import { type Section, sections } from '@holo/agent/edits';
import { type ChordMark, newProject, newRegion, newTrack, PPQ, type Project, type TempoPoint } from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  barStart,
  beatStart,
  chordAt,
  chordsShown,
  chordWidth,
  dropPlace,
  edgeAt,
  edgePlace,
  HANDLE_DX,
  LANE,
  type LaneRows,
  laneAt,
  lanesHeight,
  laneTop,
  nearestBar,
  rampWords,
  sectionAt,
  sectionColor,
  tempoGrip,
  tempoScale,
  tempoSpans,
  tempoY,
} from '../src/ui/lanes.ts';

const BAR = PPQ * 4;

/** Intro 1–4, Theme 5–12, Bridge 13–16, Theme 2 17–24, Outro 25–28. */
function song(): Project {
  const p = newProject('Lanes');
  const t = newTrack('Piano', { type: 'synth', preset: 'Soft Keys' });
  t.regions = [newRegion(0, 28 * BAR)];
  p.tracks = [t];
  p.markers = [
    { id: 'm1', tick: 0, name: 'Intro' },
    { id: 'm2', tick: 4 * BAR, name: 'Theme' },
    { id: 'm3', tick: 12 * BAR, name: 'Bridge' },
    { id: 'm4', tick: 16 * BAR, name: 'Theme 2' },
    { id: 'm5', tick: 24 * BAR, name: 'Outro' },
  ];
  return p;
}
const named = (list: Section[], name: string) => list.find((s) => s.name === name) as Section;

describe('the lanes’ rows', () => {
  it('are as tall as what View has on, the Arrangement lane first', () => {
    const both: LaneRows = { arrangement: true, chords: true, tempo: false, row: LANE };
    expect(lanesHeight(both)).toBe(2 * LANE);
    expect([laneAt(both, 0), laneAt(both, LANE - 1), laneAt(both, LANE), laneAt(both, 2 * LANE)]).toEqual([
      'arrangement',
      'arrangement',
      'chords',
      null,
    ]);
    const chords: LaneRows = { arrangement: false, chords: true, tempo: false, row: LANE };
    expect([lanesHeight(chords), laneAt(chords, 3)]).toEqual([LANE, 'chords']);
    expect(lanesHeight({ arrangement: false, chords: false, tempo: false, row: LANE })).toBe(0);
    expect(laneAt(both, -1)).toBeNull();
    // the Tempo lane last, under whichever others are on
    const tempo: LaneRows = { arrangement: true, chords: false, tempo: true, row: LANE };
    expect([laneAt(tempo, LANE - 1), laneAt(tempo, LANE), laneTop(tempo, 'tempo')]).toEqual([
      'arrangement',
      'tempo',
      LANE,
    ]);
  });
});

describe('the Tempo lane', () => {
  const song120 = (): TempoPoint[] => [
    { tick: 0, bpm: 120 },
    { tick: 4 * BAR, bpm: 120, ramp: 6 * BAR, to: 80 },
    { tick: 8 * BAR, bpm: 96, gen: true },
    { tick: 10 * BAR, bpm: 100 },
  ];

  it('draws a stretch from each written change, a ramp sloped, never the steps made for it', () => {
    expect(tempoSpans(song120(), 20 * BAR).map((s) => [s.from, s.to, s.bpm, s.ramp])).toEqual([
      [0, 4 * BAR, 120, null],
      [4 * BAR, 10 * BAR, 120, { end: 6 * BAR, to: 80 }],
      [10 * BAR, 20 * BAR, 100, null],
    ]);
  });

  it('spans the song’s tempos with room, at least 20 bpm, slower lower', () => {
    const scale = tempoScale(song120());
    expect(scale.lo).toBeLessThan(80);
    expect(scale.hi).toBeGreaterThan(120);
    const flat = tempoScale([{ tick: 0, bpm: 96 }]);
    expect(flat.hi - flat.lo).toBeCloseTo(20);
    expect(tempoY(80, scale, 0, 12)).toBeGreaterThan(tempoY(120, scale, 0, 12));
  });

  it('takes hold of a change’s point, or the handle at its right end', () => {
    const spans = tempoSpans(song120(), 20 * BAR);
    const x = (t: number) => t / 100;
    expect(tempoGrip(spans, x(4 * BAR) + 1, x, 6)).toEqual({ kind: 'point', index: 1 });
    expect(tempoGrip(spans, x(6 * BAR), x, 6)).toEqual({ kind: 'handle', index: 1 });
    // a step's handle just right of its point
    expect(tempoGrip(spans, x(10 * BAR) + HANDLE_DX, x, 6)).toEqual({ kind: 'handle', index: 2 });
    expect(tempoGrip(spans, x(2 * BAR), x, 6)).toBeNull();
  });

  it('says which way a gradual change goes', () => {
    expect(rampWords(120, 80)).toBe('rit.');
    expect(rampWords(80, 120)).toBe('accel.');
    expect(rampWords(120, 80, 'rall.')).toBe('rall.');
  });
});

describe('sections under the pointer', () => {
  it('finds the section a tick is in, and the marker line near it', () => {
    const list = sections(song());
    expect(sectionAt(list, 5 * BAR)?.name).toBe('Theme');
    expect(sectionAt(list, 12 * BAR)?.name).toBe('Bridge');
    expect(sectionAt(list, 40 * BAR)).toBeNull();
    expect(edgeAt(list, 12 * BAR + 30, 60)?.name).toBe('Bridge');
    expect(edgeAt(list, 12 * BAR + 90, 60)).toBeNull();
    // the song's own start isn't a line to drag
    expect(edgeAt(list, 10, 60)).toBeNull();
  });

  it('gives sections that share a name’s start one colour', () => {
    const list = sections(song());
    expect(sectionColor(list, named(list, 'Theme'))).toBe(sectionColor(list, named(list, 'Theme 2')));
    expect(sectionColor(list, named(list, 'Theme'))).not.toBe(sectionColor(list, named(list, 'Bridge')));
  });
});

describe('where a dragged section lands', () => {
  it('is the boundary nearest the pointer that isn’t inside it, and nowhere when that’s where it is', () => {
    const list = sections(song());
    const bridge = named(list, 'Bridge');
    expect(dropPlace(list, bridge, 4 * BAR + 100)).toBe(4 * BAR);
    expect(dropPlace(list, bridge, 0)).toBe(0);
    expect(dropPlace(list, bridge, 27 * BAR)).toBe(28 * BAR);
    expect(dropPlace(list, bridge, 23 * BAR)).toBe(24 * BAR);
    // over itself, or nearest its own start or end: it stays
    expect(dropPlace(list, bridge, 13 * BAR)).toBeNull();
    expect(dropPlace(list, bridge, 16 * BAR + 50)).toBeNull();
  });
});

describe('where a marker’s line may go', () => {
  it('is the bar line nearest the pointer, a bar at least from the markers either side', () => {
    const p = song();
    const list = sections(p);
    const bridge = named(list, 'Bridge');
    expect(edgePlace(list, bridge, p.meter, 10 * BAR + 100)).toBe(10 * BAR);
    expect(edgePlace(list, bridge, p.meter, 2 * BAR)).toBe(5 * BAR);
    expect(edgePlace(list, bridge, p.meter, 30 * BAR)).toBe(15 * BAR);
  });

  it('counts bars in the meter', () => {
    const p = song();
    p.meter = [{ tick: 0, num: 3, den: 4 }];
    expect(nearestBar(p.meter, 3 * PPQ + 100)).toBe(3 * PPQ);
    expect(barStart(p.meter, 5 * PPQ)).toBe(3 * PPQ);
    expect(beatStart(p.meter, 5 * PPQ + 300)).toBe(5 * PPQ);
  });
});

describe('chords under the pointer', () => {
  const chords: ChordMark[] = [
    { tick: 0, symbol: 'Dm' },
    { tick: BAR, symbol: 'Gm7' },
    { tick: BAR + 2 * PPQ, symbol: 'C7' },
  ];

  it('is the chord whose symbol reaches that far', () => {
    const px = 0.1; // a bar is 384 px
    expect(chordAt(chords, 50, px)?.symbol).toBe('Dm');
    expect(chordAt(chords, (chordWidth('Dm') + 5) / px, px)).toBeNull();
    expect(chordAt(chords, BAR + 100, px)?.symbol).toBe('Gm7');
    expect(chordAt(chords, BAR + 2 * PPQ + 10, px)?.symbol).toBe('C7');
  });

  it('leaves out the ones with no room at the zoom, earlier ones first in line', () => {
    // a bar 384 px wide: all three; narrower, each needs its own width before the next one drawn
    expect(chordsShown(chords, 0.1).map((c) => c.symbol)).toEqual(['Dm', 'Gm7', 'C7']);
    expect(chordsShown(chords, 20 / BAR).map((c) => c.symbol)).toEqual(['Dm', 'C7']);
    expect(chordsShown(chords, 40 / BAR).map((c) => c.symbol)).toEqual(['Dm', 'Gm7']);
  });
});
