/**
 * The Piano Roll's Legato and Shape tools: each is in one of the studio's menus (by its group), and
 * the Legato ones do to a Performance part what they say: Slur these hands each note over legato,
 * Separate bows starts each afresh, and a part they never touched plays as it did.
 */
import { MIDI_NOTE_EDITS, noteShape, shapeOps } from '@holo/agent/edits';
import { compileTempo, type PerformanceManifest, planTrack } from '@holo/engine';
import { type Note, newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';

const SR = 48000;

describe('the note tools in the studio', () => {
  it('has each in the Legato or the Shape menu, or on the keys', () => {
    for (const s of MIDI_NOTE_EDITS) expect(['legato', 'shape', 'keys'], s.id).toContain(s.group);
    // (the keys' own is the Piano Roll's ← and →)
    expect(MIDI_NOTE_EDITS.filter((s) => s.group === 'keys').map((s) => s.id)).toEqual(['nudge']);
    expect(MIDI_NOTE_EDITS.filter((s) => s.group === 'legato').map((s) => s.name)).toEqual([
      'Slur these',
      'Separate bows',
    ]);
  });
});

/** A sustained Performance instrument made up for the test: two recorded notes, a loop in each. */
const perf: PerformanceManifest = {
  kind: 'sus',
  release: 0.4,
  lag: 0,
  maxLead: 0.04,
  legatoSkip: 0.12,
  xfade: 0.14,
  pan: 0,
  width: 0.8,
  maxAttack: 0,
  rows: [60, 67].map((midi, sample) => ({
    sample,
    midi,
    layer: 1,
    start: 0,
    attack: 200,
    frames: SR * 2,
    tune: 0,
    gainDb: 0,
    loopStart: SR / 2,
    loopEnd: SR * 1.5,
    loopRho: 0.95,
  })),
  files: ['60.wav', '67.wav'],
};

/** A phrase with rests between its notes (a tenth of a second: more than the legato gap). */
function song(notes?: Note[]): Project {
  const p = newProject('Phrase');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const t: Track = { ...newTrack('Violins', { type: 'performance', pack: 'test', name: 'violins' }), id: 'trk_v' };
  t.regions = [
    {
      ...newRegion(0, PPQ * 8),
      id: 'rgn_a',
      notes: notes ?? [60, 62, 64, 65].map((p, i): Note => ({ t: i * PPQ, d: PPQ - 200, p, v: 90 })),
    },
  ];
  p.tracks = [t];
  return p;
}

const handedOver = (p: Project) => {
  const plans = planTrack(p.tracks[0] as Track, p, compileTempo(p, SR), SR, perf);
  if (plans?.kind !== 'performance') throw new Error('not planned');
  return plans.notes.map((n) => (n.sus?.legatoK ?? 0) > 0);
};

const run = (p: Project, id: string): Project => {
  const shape = noteShape(id);
  if (!shape) throw new Error(id);
  const t = p.tracks[0] as Track;
  const { ops } = shapeOps(
    t,
    () => true,
    shape,
    {},
    { tempo: p.tempo, meter: p.meter, grid: PPQ / 4, legatoGap: 0.06 },
  );
  const notes = ops.flatMap((o) => (o.op === 'setNotes' ? o.notes : []));
  return song(notes);
};

describe('the Legato tools on a Performance part', () => {
  it('leaves a phrase as it plays until they are used: rests start each note afresh', () => {
    expect(handedOver(song())).toEqual([false, false, false, false]);
  });

  it('Slur these hands each note over to the next', () => {
    expect(handedOver(run(song(), 'slur'))).toEqual([false, true, true, true]);
  });

  it('Separate bows starts each note afresh, even where they touch', () => {
    const touching = song([60, 62, 64].map((p, i): Note => ({ t: i * PPQ, d: PPQ, p, v: 90 })));
    expect(handedOver(touching)).toEqual([false, true, true]);
    expect(handedOver(run(touching, 'separate'))).toEqual([false, false, false]);
  });
});
