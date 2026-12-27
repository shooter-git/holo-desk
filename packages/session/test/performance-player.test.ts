/**
 * The Performance player on a track: where it starts, the switch and what it keeps, and its dynamics as
 * a lane like any other, whose one home is the instrument's `play.dyn`.
 */
import { describe, expect, it } from 'vitest';
import {
  applyOps,
  automationTargets,
  canPerform,
  chosenInstrument,
  DYNAMICS,
  describeChanges,
  describeInstrument,
  describeProject,
  dynamicsLane,
  freezeKey,
  hasDynamics,
  type Instrument,
  mergeOps,
  newProject,
  newRegion,
  newTrack,
  type Op,
  PPQ,
  type Project,
  parseProject,
  performanceSwitch,
  performed,
  phrases,
  playedDynamics,
  playsDynamics,
  startsOnPerformance,
  type Track,
  trackLane,
  trackLanes,
  unrollOps,
} from '../src/index.ts';

const BAR = PPQ * 4;
const PACKS = [
  {
    id: 'orch',
    instruments: [
      { name: 'violins', category: 'Strings', performance: 'sus' },
      { name: 'violins_pizz', category: 'Strings', performance: 'short' },
      { name: 'violins_trem', category: 'Strings', performance: 'sus' },
      { name: 'violins_marc', category: 'Strings' },
      { name: 'cellos', category: 'Strings', performance: 'sus' },
      { name: 'harp', category: 'Strings', performance: 'oneshot' },
      { name: 'horns', category: 'Brass', performance: 'sus' },
      { name: 'piano', category: 'Keys' },
    ],
  },
];
const sampler = (name: string): Instrument => ({ type: 'sampler', pack: 'orch', name });
const perf = (name: string, play = {}): Instrument => ({ type: 'performance', pack: 'orch', name, play });

function song(instrument: Instrument): { p: Project; t: Track } {
  const p = newProject('Phrases');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const t: Track = { ...newTrack('Violins', instrument), id: 'trk_v' };
  t.regions = [
    {
      ...newRegion(0, BAR * 4),
      id: 'rgn_v',
      notes: [0, 1, 2, 3].map((i) => ({ t: i * BAR, d: BAR, p: 67 + i, v: 76 })),
    },
  ];
  p.tracks = [t];
  return { p: parseProject(p), t };
}
const only = (p: Project): Track => p.tracks[0] as Track;
const lane = (p: Project) => trackLane(only(p), DYNAMICS);
const draw = (points: [number, number][], more: Partial<Extract<Op, { op: 'setAutomation' }>> = {}): Op => ({
  op: 'setAutomation',
  target: 'trk_v',
  param: DYNAMICS,
  points,
  ...more,
});

describe('where a track starts', () => {
  it('is on the player for bowed strings that sustain, and off it for the rest', () => {
    for (const [name, on] of [
      ['violins', true],
      ['cellos', true],
      ['violins_trem', false],
      ['violins_pizz', false],
      ['harp', false],
      ['horns', false],
      ['piano', false],
    ] as const) {
      expect(startsOnPerformance(sampler(name), PACKS), name).toBe(on);
      expect(chosenInstrument(sampler(name), null, PACKS).type, name).toBe(on ? 'performance' : 'sampler');
    }
    expect(chosenInstrument({ type: 'synth', preset: 'Warm Pad' }, null, PACKS)).toEqual({
      type: 'synth',
      preset: 'Warm Pad',
    });
    // (a pack that isn't installed here, or says nothing of it)
    expect(chosenInstrument(sampler('violins'), null, []).type).toBe('sampler');
  });

  it('stays as the track had it when its instrument changes, where the new one can be', () => {
    expect(chosenInstrument(sampler('horns'), perf('violins'), PACKS).type).toBe('performance');
    expect(chosenInstrument(sampler('cellos'), sampler('violins'), PACKS).type).toBe('sampler');
    expect(chosenInstrument(sampler('piano'), perf('violins'), PACKS).type).toBe('sampler');
    // (from an instrument that had no such choice, as a new track's)
    expect(chosenInstrument(sampler('cellos'), { type: 'synth', preset: 'Soft Keys' }, PACKS).type).toBe('performance');
    // and said outright, that
    expect(chosenInstrument(sampler('horns'), null, PACKS, true).type).toBe('performance');
    expect(chosenInstrument(sampler('violins'), null, PACKS, false).type).toBe('sampler');
    expect(canPerform(sampler('piano'), PACKS)).toBe(false);
    // (a harp has the data and nothing to join: it can be put on, and isn't a phrase)
    expect(canPerform(sampler('harp'), PACKS)).toBe(true);
    expect(phrases(sampler('harp'), PACKS)).toBe(false);
    expect(playsDynamics({ instrument: perf('harp') }, PACKS)).toBe(false);
    expect(playsDynamics({ instrument: perf('violins') }, PACKS)).toBe(true);
    // (its pack not here: the song's word for it)
    expect(playsDynamics({ instrument: perf('violins') }, [])).toBe(true);
  });
});

describe('the switch', () => {
  it('keeps the notes, the articulations, the settings of both players and the frozen render’s key', () => {
    const { p } = song({ type: 'sampler', pack: 'orch', name: 'violins', params: { decay: 60 } });
    const t = only(p);
    t.articulations = [{ id: 'pizz', name: 'Pizzicato', instrument: sampler('violins_pizz') }];
    (t.regions[0] as Track['regions'][number]).notes[1] = { t: BAR, d: BAR, p: 68, v: 76, art: 'pizz' };
    const on = performanceSwitch(t, true, PACKS);
    if ('reason' in on) throw new Error(on.reason);
    expect(on.patch.instrument).toEqual({ type: 'performance', pack: 'orch', name: 'violins', params: { decay: 60 } });
    expect(on.patch.articulations[0]?.instrument.type).toBe('performance');
    let q = applyOps(p, [{ op: 'updateTrack', track: t.id, patch: on.patch }]);
    q = parseProject(JSON.parse(JSON.stringify(applyOps(q, [draw([[0, 0.3]])]))));
    const key = freezeKey(q, t.id);
    expect(only(q).regions).toEqual(t.regions);

    const off = performanceSwitch(only(q), false, PACKS);
    if ('reason' in off) throw new Error(off.reason);
    // (off it, saved and read again: its dynamics are kept, and not a lane)
    const r = parseProject(
      JSON.parse(JSON.stringify(applyOps(q, [{ op: 'updateTrack', track: t.id, patch: off.patch }]))),
    );
    expect(only(r).instrument).toEqual({
      type: 'sampler',
      pack: 'orch',
      name: 'violins',
      params: { decay: 60 },
      play: { dyn: [[0, 0.3]] },
    });
    expect(only(r).articulations[0]?.instrument.type).toBe('sampler');
    expect(lane(r)).toBeUndefined();

    const back = performanceSwitch(only(r), true, PACKS);
    if ('reason' in back) throw new Error(back.reason);
    const s = applyOps(r, [{ op: 'updateTrack', track: t.id, patch: back.patch }]);
    expect(lane(s)?.points).toEqual([[0, 0.3]]);
    expect(freezeKey(s, t.id)).toBe(key);
  });

  it('is refused where the pack has no data, for the instrument or an articulation notes are on', () => {
    expect(performanceSwitch(only(song(sampler('piano')).p), true, PACKS)).toEqual({
      reason: 'orch/piano has no Performance data in its pack',
    });
    expect(performanceSwitch(only(song({ type: 'synth', preset: 'Warm Pad' }).p), true, PACKS)).toHaveProperty(
      'reason',
    );
    const t = only(song(sampler('violins')).p);
    t.articulations = [{ id: 'marc', name: 'Marcato', instrument: sampler('violins_marc') }];
    // (listed and unused, it's no matter)
    expect(performanceSwitch(t, true, PACKS)).toHaveProperty('patch');
    (t.regions[0] as Track['regions'][number]).notes[0] = { t: 0, d: BAR, p: 67, v: 76, art: 'marc' };
    expect((performanceSwitch(t, true, PACKS) as { reason: string }).reason).toContain('Marcato');
  });
});

describe('the Dynamics lane', () => {
  it('is the curve a song already has, as it was: reading it changes nothing', () => {
    const dyn: [number, number][] = [
      [0, 0.2],
      [BAR * 2, 0.8],
    ];
    const { p } = song(perf('violins', { seed: 3, dyn }));
    expect(dynamicsLane(only(p))).toEqual({ param: DYNAMICS, points: dyn, mode: 'read', curve: 'smooth' });
    // (the same object while they're the same: the screen goes by it)
    expect(dynamicsLane(only(p))).toBe(dynamicsLane(only(p)));
    expect(only(p).instrument).toEqual(perf('violins', { seed: 3, dyn }));
    expect(trackLanes(only(p)).map((l) => l.param)).toEqual([DYNAMICS]);
    expect(only(p).channel.automation ?? []).toEqual([]);
  });

  it('is offered on the player only, on what sustains, and starts from how hard the part is played', () => {
    const { p } = song(perf('violins'));
    const target = automationTargets(p, only(p).channel).find((t) => t.param === DYNAMICS);
    expect(target).toMatchObject({ name: 'Dynamics', min: 0, max: 1, percent: true });
    // (a mean velocity of 76: the level at which a curve plays it as it was, whatever each note's own)
    expect(target?.value).toBeCloseTo((76 / 127) * 0.7 + 0.18, 3);
    expect(playedDynamics({ regions: [] })).toBeCloseTo(0.6, 3);
    expect(hasDynamics({ instrument: sampler('violins') })).toBe(false);
    expect(hasDynamics({ instrument: perf('violins_pizz') })).toBe(false);
    expect(hasDynamics({ instrument: perf('violins_trem') })).toBe(true);
    const off = song(sampler('violins')).p;
    expect(automationTargets(off, only(off).channel).some((t) => t.param === DYNAMICS)).toBe(false);
    expect(() => applyOps(off, [draw([[0, 1]])])).toThrow(/isn't on the Performance player/);
  });

  it('is drawn, kept in order and in range, given a mode, and cleared', () => {
    let { p } = song(perf('violins', { seed: 3 }));
    p = applyOps(p, [
      draw([
        [BAR, 1.4],
        [0, -1],
      ]),
    ]);
    expect(only(p).instrument).toEqual(
      perf('violins', {
        seed: 3,
        dyn: [
          [0, 0],
          [BAR, 1],
        ],
      }),
    );
    p = applyOps(p, [draw(lane(p)?.points ?? [], { mode: 'touch' })]);
    expect(lane(p)?.mode).toBe('touch');
    // (points moved keep the mode, and a song read back has it)
    p = parseProject(JSON.parse(JSON.stringify(applyOps(p, [draw([[0, 0.5]])]))));
    expect(lane(p)).toMatchObject({ mode: 'touch', points: [[0, 0.5]] });
    p = applyOps(p, [draw(lane(p)?.points ?? [], { mode: 'read' })]);
    expect(only(p).instrument).toEqual(perf('violins', { seed: 3, dyn: [[0, 0.5]] }));
    p = applyOps(p, [draw([])]);
    expect(only(p).instrument).toEqual(perf('violins', { seed: 3 }));
  });

  it('takes a frozen render out of date when it’s drawn or turned off, and not when it’s only set to record', () => {
    const { p } = song(perf('violins', { dyn: [[0, 0.4]] }));
    const key = freezeKey(p, 'trk_v');
    expect(freezeKey(applyOps(p, [draw([[0, 0.4]], { mode: 'latch' })]), 'trk_v')).toBe(key);
    expect(freezeKey(applyOps(p, [draw([[0, 0.5]])]), 'trk_v')).not.toBe(key);
    expect(freezeKey(applyOps(p, [draw([[0, 0.4]], { mode: 'off' })]), 'trk_v')).not.toBe(key);
  });

  it('goes with its bars, through repeats as they’re played and written out, and into another song', () => {
    const { p } = song(
      perf('violins', {
        dyn: [
          [0, 0.2],
          [BAR, 0.6],
          [BAR * 3, 0.9],
        ],
      }),
    );
    // four bars put in at bar 2: what was there is four bars on
    const moved = applyOps(p, [{ op: 'arrange', edit: 'insert', from: BAR, to: BAR * 5 }]);
    expect(lane(moved)?.points.at(-1)).toEqual([BAR * 7, 0.9]);

    // bars 1 and 2 twice: the second time they have their own dynamics again, not bars 3 and 4's
    const repeated: Project = {
      ...p,
      form: [
        { tick: 0, k: 'start' },
        { tick: BAR * 2, k: 'end' },
      ],
    };
    const heard = trackLane(only(performed(repeated)), DYNAMICS)?.points ?? [];
    expect(heard).toContainEqual([0, 0.2]);
    expect(heard).toContainEqual([BAR * 2, 0.2]);
    expect(heard).toContainEqual([BAR * 3, 0.6]);
    expect(heard).toContainEqual([BAR * 5, 0.9]);
    expect(lane(applyOps(repeated, unrollOps(repeated)))?.points).toEqual(heard);
    // (a song with no repeats is played as it is)
    expect(only(performed(p)).instrument).toBe(only(p).instrument);

    const other = newProject('Other');
    other.tracks = [];
    const merged = mergeOps(other, p, { at: BAR * 8 });
    const into = applyOps(other, merged.ops);
    expect(trackLane(into.tracks[0] as Track, DYNAMICS)?.points[0]).toEqual([BAR * 8, 0.2]);
  });
});

describe('in words', () => {
  it('names a Performance instrument, and never as none', () => {
    expect(describeInstrument(perf('violins'))).toBe('orch/violins (on the Performance player)');
    expect(describeInstrument({ type: 'glass', line: true })).toBe('Glass Line');
    expect(describeInstrument({ type: 'none' })).toBe('no instrument');
    const { p } = song(perf('violins', { dyn: [[0, 0.4]] }));
    const text = describeProject(p);
    expect(text).toContain('orch/violins (on the Performance player)');
    expect(text).not.toContain('no instrument');
    expect(text).toContain('automation: Dynamics (1 points, smooth)');
  });

  it('says what a switch and a drawn lane changed', () => {
    const { p } = song(sampler('violins'));
    const on = performanceSwitch(only(p), true, PACKS);
    if ('reason' in on) throw new Error(on.reason);
    const q = applyOps(p, [{ op: 'updateTrack', track: 'trk_v', patch: on.patch }]);
    expect(describeChanges(p, q)).toEqual(['Violins: put on the Performance player']);
    expect(describeChanges(q, p)).toEqual(['Violins: taken off the Performance player']);
    const r = applyOps(q, [
      draw([
        [0, 0.2],
        [BAR * 2, 0.8],
      ]),
    ]);
    expect(describeChanges(q, r)).toEqual(['Violins automation: Dynamics added (2 points)']);
    expect(describeChanges(r, applyOps(r, [draw([[0, 0.2]])]))[0]).toContain('Dynamics changed in bar 3');
  });
});
