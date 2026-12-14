/** The song's tempo and meter changes, made in one place: ramps and fermatas get their steps, recordings keep their time. */
import {
  applyOps,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  type TempoPoint,
  tickToSeconds,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { keepRecordingsOps } from '../src/edits/refit.ts';
import {
  cleanTempo,
  rampAt,
  rampsOf,
  tempoOps,
  tempoPointAt,
  tempoUpToDate,
  withATempo,
  withMeterAt,
  withoutMeterAt,
  withoutTempoAt,
  withRampTo,
  withRampWords,
  withTempoAt,
  withTempoMoved,
  withTempoUpToDate,
} from '../src/edits/tempo.ts';

const BAR = PPQ * 4;

function song(): Project {
  const p = newProject('Tempo');
  const keys = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
  keys.id = 'trk_keys';
  keys.regions = [{ ...newRegion(0, BAR * 8), id: 'rgn_keys', notes: [{ t: BAR * 2, d: PPQ, p: 60, v: 80 }] }];
  const voice = newTrack('Voice', { type: 'none' });
  voice.id = 'trk_voice';
  voice.kind = 'audio';
  voice.regions = [
    {
      ...newRegion(BAR * 6, BAR * 2),
      id: 'rgn_voice',
      audio: { file: 'f1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    },
    {
      ...newRegion(BAR * 6, BAR),
      id: 'rgn_stretched',
      audio: { file: 'f1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 2 },
    },
  ];
  p.tracks = [keys, voice];
  return p;
}

const apply = (p: Project, ops: ReturnType<typeof tempoOps>) => parseProject(applyOps(p, ops));
/** Seconds at a tick, through the steps as written (the way the engine reads them). */
const secondsAt = (tempo: readonly TempoPoint[], tick: number) => tickToSeconds(tempo, tick);

describe('gradual changes', () => {
  it('play: a 4-bar rit. from 120 to 60 arrives where its steps say', () => {
    const p = song();
    const ramp = withTempoAt(p, BAR, { ramp: { end: BAR * 5, to: 60 }, text: 'rit.' });
    const next = apply(p, tempoOps(p, [...ramp, { tick: BAR * 5, bpm: 60 }]));
    const steps = next.tempo.filter((t) => t.gen);
    // a step every half beat, from 120 down towards 60
    expect(steps.length).toBe(31);
    expect(steps[0]).toEqual({ tick: BAR + PPQ / 2, bpm: 118.13, gen: true });
    // the ramp's four bars take as long as the steps add up to: longer than at 120, shorter than at 60
    let seconds = 0;
    for (let k = 0; k < 32; k++) seconds += 0.5 * (60 / (120 - (60 * k) / 32));
    expect(secondsAt(next.tempo, BAR * 5) - secondsAt(next.tempo, BAR)).toBeCloseTo(seconds, 2);
    expect(seconds).toBeGreaterThan(8);
    expect(seconds).toBeLessThan(16);
  });

  it('go with their ramp: a step again leaves no steps behind', () => {
    const p = song();
    const ramped = apply(p, tempoOps(p, withTempoAt(p, BAR, { ramp: { end: BAR * 3, to: 80 } })));
    expect(ramped.tempo.some((t) => t.gen)).toBe(true);
    const step = apply(ramped, tempoOps(ramped, withTempoAt(ramped, BAR, { ramp: null })));
    expect(step.tempo).toEqual([
      { tick: 0, bpm: 120 },
      { tick: BAR, bpm: 120 },
    ]);
    const gone = apply(ramped, tempoOps(ramped, withoutTempoAt(ramped, BAR)));
    expect(gone.tempo).toEqual([{ tick: 0, bpm: 120 }]);
  });

  it('are found at a tick, and listed', () => {
    const p = song();
    const next = apply(p, tempoOps(p, withTempoAt(p, BAR, { bpm: 96, ramp: { end: BAR * 3, to: 72 } })));
    expect(rampAt(next, BAR * 2)).toMatchObject({ end: BAR * 3, to: 72, slower: true });
    expect(rampAt(next, BAR * 3)).toBeNull();
    expect(rampAt(next, 0)).toBeNull();
    expect(rampsOf(next)).toEqual([{ from: BAR, end: BAR * 3, bpm: 96, to: 72 }]);
    // the point in force inside the ramp is the one it starts at
    expect(tempoPointAt(next, BAR * 2).point.tick).toBe(BAR);
  });

  it('end at the next written point at the latest', () => {
    const cut = cleanTempo([
      { tick: 0, bpm: 100, ramp: BAR * 4, to: 60 },
      { tick: BAR * 2, bpm: 90 },
    ]);
    expect(cut[0]).toEqual({ tick: 0, bpm: 100, ramp: BAR * 2, to: 80 });
  });
});

describe('fermatas', () => {
  it('get their steps when a note has one, and lose them when it goes', () => {
    const p = song();
    expect(tempoUpToDate(p)).toBeNull();
    const held = applyOps(p, [
      {
        op: 'setNotesIn',
        track: 'trk_keys',
        region: 'rgn_keys',
        from: 0,
        to: BAR * 8,
        notes: [{ t: BAR * 2, d: PPQ, p: 60, v: 80, n: { a: ['ferm'] } }],
      },
    ]);
    const baked = withTempoUpToDate(held);
    expect(baked.tempo).toEqual([
      { tick: 0, bpm: 120 },
      { tick: BAR * 2, bpm: 60, gen: true },
      { tick: BAR * 2 + PPQ, bpm: 120, gen: true },
    ]);
    const plain = applyOps(baked, [
      {
        op: 'setNotesIn',
        track: 'trk_keys',
        region: 'rgn_keys',
        from: 0,
        to: BAR * 8,
        notes: [{ t: BAR * 2, d: PPQ, p: 60, v: 80 }],
      },
    ]);
    expect(withTempoUpToDate(plain).tempo).toEqual([{ tick: 0, bpm: 120 }]);
  });
});

describe('songs as they were', () => {
  it('need nothing when they have no ramps or fermatas', () => {
    const p = song();
    p.tempo = [
      { tick: 0, bpm: 120, text: 'Allegro', mm: true },
      { tick: BAR * 4, bpm: 96, text: 'rit.' },
    ];
    expect(tempoUpToDate(p)).toBeNull();
    expect(withTempoUpToDate(p)).toBe(p);
  });

  it('are put in order', () => {
    const p = song();
    p.tempo = [
      { tick: BAR * 4, bpm: 96 },
      { tick: 0, bpm: 120 },
    ];
    p.meter = [
      { tick: BAR * 2, num: 3, den: 4 },
      { tick: 0, num: 4, den: 4 },
    ];
    expect(withTempoUpToDate(p).tempo.map((t) => t.tick)).toEqual([0, BAR * 4]);
    expect(withTempoUpToDate(p).meter.map((t) => t.tick)).toEqual([0, BAR * 2]);
  });

  it('with a ramp saved without its steps start playing it', () => {
    const p = song();
    p.tempo = [{ tick: 0, bpm: 120, ramp: BAR, to: 60 }];
    expect(withTempoUpToDate(p).tempo.filter((t) => t.gen).length).toBe(8);
  });
});

describe('editing points', () => {
  it('adds one at the tempo playing there, and changes one keeping what is not said', () => {
    const p = song();
    p.tempo = [{ tick: 0, bpm: 100, text: 'Andante', mm: true }];
    const added = withTempoAt(p, BAR * 2, {});
    expect(added).toEqual([
      { tick: 0, bpm: 100, text: 'Andante', mm: true },
      { tick: BAR * 2, bpm: 100 },
    ]);
    expect(withTempoAt(p, 0, { bpm: 110 })[0]).toEqual({ tick: 0, bpm: 110, text: 'Andante', mm: true });
    expect(withTempoAt(p, 0, { text: '', mm: false })[0]).toEqual({ tick: 0, bpm: 100 });
  });

  it('moves one with its ramp, never the first', () => {
    const p = song();
    p.tempo = [
      { tick: 0, bpm: 120 },
      { tick: BAR, bpm: 100, ramp: BAR * 2, to: 80 },
    ];
    expect(withTempoMoved(p, BAR, BAR * 3)).toEqual([
      { tick: 0, bpm: 120 },
      { tick: BAR * 3, bpm: 100, ramp: BAR * 4, to: 80 },
    ]);
    expect(withTempoMoved(p, 0, BAR)).toEqual(cleanTempo(p.tempo));
    expect(withoutTempoAt(p, 0)).toEqual(cleanTempo(p.tempo));
  });
});

describe('time signatures', () => {
  it('change on bar lines only, keeping the pickup and the grouping', () => {
    const p = song();
    p.meter = [{ tick: 0, num: 4, den: 4, pickup: PPQ }];
    const three = withMeterAt(p, 0, { num: 3, den: 4 });
    expect(three).toEqual([{ tick: 0, num: 3, den: 4, pickup: PPQ }]);
    // (bar 3 of the 3/4, the pickup's bar being bar 0)
    const seven = withMeterAt({ meter: three }, PPQ * 6, { num: 7, den: 8, groups: [2, 2, 3] });
    expect(seven).toEqual([
      { tick: 0, num: 3, den: 4, pickup: PPQ },
      { tick: PPQ * 6, num: 7, den: 8, groups: [2, 2, 3] },
    ]);
    expect(() => withMeterAt({ meter: three }, BAR, { num: 2, den: 4 })).toThrow(/bar line: bar 1 or 2/);
    expect(() => withMeterAt(p, BAR, { num: 7, den: 8, groups: [3, 3] })).toThrow(/add up to 7/);
    expect(withoutMeterAt({ meter: seven }, PPQ * 6)).toEqual(three);
    expect(withoutMeterAt({ meter: seven }, 0)).toEqual(seven);
  });

  it('drop a pickup that no longer fits its bar', () => {
    const p = song();
    p.meter = [{ tick: 0, num: 4, den: 4, pickup: PPQ * 3 }];
    expect(withMeterAt(p, 0, { num: 2, den: 4 })).toEqual([{ tick: 0, num: 2, den: 4 }]);
  });
});

describe('recordings', () => {
  it('keep their time in seconds when the tempo changes before them; MIDI keeps its bars', () => {
    const p = song();
    const voice = p.tracks[1]?.regions[0];
    const from = secondsAt(p.tempo, BAR * 6);
    const to = secondsAt(p.tempo, BAR * 8);
    const next = apply(p, tempoOps(p, withTempoAt(p, BAR * 2, { bpm: 60 }), { recordings: 'keep' }));
    const moved = next.tracks[1]?.regions[0];
    expect(moved?.start).not.toBe(voice?.start);
    expect(secondsAt(next.tempo, moved?.start ?? 0)).toBeCloseTo(from, 3);
    expect(secondsAt(next.tempo, (moved?.start ?? 0) + (moved?.length ?? 0))).toBeCloseTo(to, 3);
    // a stretched recording, and the notes, keep their ticks
    expect(next.tracks[1]?.regions[1]?.start).toBe(BAR * 6);
    expect(next.tracks[0]?.regions[0]).toEqual(p.tracks[0]?.regions[0]);
    // moving with the bars, as before
    const along = apply(p, tempoOps(p, withTempoAt(p, BAR * 2, { bpm: 60 })));
    expect(along.tracks[1]?.regions[0]?.start).toBe(BAR * 6);
  });

  it('need no change when the tempo after them is all that changed', () => {
    const p = song();
    expect(
      keepRecordingsOps(p, p.tempo, [
        { tick: 0, bpm: 120 },
        { tick: BAR * 9, bpm: 60 },
      ]),
    ).toEqual([]);
  });
});

describe('the handle at a change’s right end', () => {
  it('makes a step gradual from the tempo before it, and a step again back at its point', () => {
    const p = song();
    p.tempo = [
      { tick: 0, bpm: 96 },
      { tick: BAR * 4, bpm: 72 },
    ];
    const ramp = withRampTo(p, BAR * 4, BAR * 6);
    expect(ramp[1]).toEqual({ tick: BAR * 4, bpm: 96, ramp: BAR * 6, to: 72 });
    expect(withRampTo({ tempo: ramp }, BAR * 4, BAR * 4)[1]).toEqual({ tick: BAR * 4, bpm: 72 });
    // never past the next change
    const cut = withRampTo({ tempo: [...p.tempo, { tick: BAR * 5, bpm: 60 }] }, BAR * 4, BAR * 8);
    expect(cut[1]?.ramp).toBe(BAR * 5);
  });
});

describe('the Score’s tempo marks', () => {
  it('write a rit. to three quarters of the tempo over two bars, an accel. faster, and a tempo back', () => {
    const p = song();
    p.tempo = [{ tick: 0, bpm: 120 }];
    const rit = withRampWords(p, BAR * 2, 'rit.');
    expect(rit[1]).toEqual({ tick: BAR * 2, bpm: 120, text: 'rit.', ramp: BAR * 4, to: 90 });
    expect(withRampWords(p, BAR * 2, 'accel.')[1]).toMatchObject({ text: 'accel.', to: 150 });
    expect(withATempo({ tempo: rit }, BAR * 5)[2]).toEqual({ tick: BAR * 5, bpm: 120, text: 'a tempo' });
  });
});
