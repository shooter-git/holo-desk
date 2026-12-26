/**
 * Turn into notes: for each MIDI effect, the notes it's turned into, played with the effect bypassed,
 * render what the effect played live over the same span (the Session Drummer's choices by the song's
 * position, an arpeggio's random mode from the song's start), and Undo brings the effect back.
 */
import { type RenderSource, renderSession } from '@holo/engine';
import {
  applyOps,
  type Note,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  type Plugin,
  PPQ,
  type Project,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fakeJobApi } from '../src/api.ts';
import { effectNotes, TO_NOTES, toNotesOps, toNotesRefusal, toNotesSpan } from '../src/edits/index.ts';
import { call, refused } from './helpers.ts';

const SR = 48000;
const BAR = PPQ * 4;

const source = {
  instrument: async () => {
    throw new Error('no packs here');
  },
  sample: async () => {
    throw new Error('no samples here');
  },
} as unknown as RenderSource;

/** What each effect plays from, on what (a held chord, a line, or nothing for the drummer). */
const CASES: Record<string, { params?: Record<string, number>; notes: Note[]; drums?: boolean }> = {
  drummer: { notes: [], drums: true },
  arpeggiator: {
    params: { mode: 4, rate: 3 },
    notes: [60, 64, 67].map((p) => ({ t: 0, d: 3 * BAR, p, v: 96 })),
  },
  repeat: {
    notes: [
      { t: 0, d: 2 * BAR, p: 62, v: 100 },
      { t: 2 * BAR + PPQ, d: BAR, p: 65, v: 80 },
    ],
  },
  chord: { notes: [0, 1, 2, 3].map((i) => ({ t: i * BAR, d: BAR - 120, p: 57 + i * 2, v: 90 })) },
  harmonizer: { notes: [0, 1, 2, 3, 4, 5].map((i) => ({ t: i * PPQ * 2, d: PPQ * 2 - 60, p: 64 + i, v: 90 })) },
  scale: { notes: [0, 1, 2, 3, 4, 5].map((i) => ({ t: i * PPQ * 2, d: PPQ, p: 61 + i, v: 90 })) },
  velocity: { notes: [0, 1, 2, 3].map((i) => ({ t: i * PPQ * 3, d: PPQ, p: 60 + i, v: 40 + i * 20 })) },
};

function song(type: string): { project: Project; track: Track; plugin: Plugin } {
  const c = CASES[type] as (typeof CASES)[string];
  const p = newProject('To notes');
  // (at 125 bpm a tick is 24 frames at 48 kHz: the notes land on the frames the effect played on)
  p.tempo = [{ tick: 0, bpm: 125 }];
  p.buses = [];
  const track: Track = {
    ...newTrack('Part', c.drums ? { type: 'synth', preset: 'Drum Synth' } : { type: 'synth', preset: 'Soft Keys' }),
    id: 'trk_part',
  };
  track.channel.sends = [];
  const plugin = { ...newPlugin(type, c.params ?? {}), id: 'fx_it' };
  track.midiFx = [plugin];
  track.regions = [{ ...newRegion(0, 4 * BAR), id: 'rgn_a', notes: structuredClone(c.notes) }];
  p.tracks = [track];
  return { project: p, track, plugin };
}

const render = async (p: Project) => {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 0, finish: false });
  expect(out.errors).toEqual([]);
  return out.channels;
};

describe('a MIDI effect turned into notes', () => {
  it('covers every MIDI effect', () => {
    expect([...TO_NOTES].sort()).toEqual(Object.keys(CASES).sort());
  });

  for (const type of TO_NOTES) {
    it(`plays as ${type} played: the same render, the effect bypassed`, async () => {
      const { project, track, plugin } = song(type);
      const span = toNotesSpan(project, track);
      if (!span) throw new Error('no span');
      const { ops, notes } = toNotesOps(project, track, plugin, span);
      expect(notes, type).toBeGreaterThan(0);
      const baked = applyOps(project, ops);
      expect(baked.tracks[0]?.midiFx[0]?.bypass).toBe(true);
      const [l0, r0] = await render(project);
      const [l1, r1] = await render(baked);
      // the same sound, within the effect's own timing: a note lands on the tick the effect played it
      // on (at 125 bpm, within half a tick, 12 frames) at its velocity to the step: heard 10 ms at a
      // time, the two are the same sound
      const win = SR / 100;
      const rms = (a: Float32Array | undefined, b: Float32Array | undefined, at: number) => {
        let s = 0;
        for (let i = at; i < at + win; i++) s += ((a?.[i] ?? 0) ** 2 + (b?.[i] ?? 0) ** 2) / 2;
        return Math.sqrt(s / win);
      };
      let num = 0;
      let da = 0;
      let db = 0;
      let worst = 0;
      for (let at = 0; at + win <= (l0?.length ?? 0); at += win) {
        const a = rms(l0, r0, at);
        const b = rms(l1, r1, at);
        num += a * b;
        da += a * a;
        db += b * b;
        worst = Math.max(worst, Math.abs(a - b));
      }
      const correlation = num / Math.sqrt(da * db || 1);
      expect(correlation, type).toBeGreaterThan(0.9999);
      expect(worst, type).toBeLessThan(0.005);
    });
  }

  it('is the same each time, and the drummer writes its hits on the kit’s keys', () => {
    const { project, track, plugin } = song('drummer');
    const a = effectNotes(project, track, plugin, 0, 4 * BAR);
    expect(effectNotes(project, track, plugin, 0, 4 * BAR)).toEqual(a);
    expect(a.some((n) => n.p === 36)).toBe(true);
  });

  it('has what starts right on the span, and nothing of what comes after it, at every tempo', () => {
    for (let bpm = 60; bpm <= 180; bpm += 1) {
      for (const [type, params] of [
        ['arpeggiator', {}],
        ['chord', {}],
        ['repeat', { count: 0 }],
      ] as const) {
        const { project, track, plugin } = song(type);
        project.tempo = [{ tick: 0, bpm }];
        plugin.params = params;
        for (const r of track.regions) r.notes = [{ t: BAR, d: 2 * BAR, p: 60, v: 100 }];
        const notes = effectNotes(project, track, plugin, BAR, 2 * BAR);
        expect(notes[0]?.t, `${type} at ${bpm}`).toBe(BAR);
        expect(
          notes.filter((n) => n.t >= 2 * BAR - 2),
          `${type} at ${bpm}`,
        ).toEqual([]);
      }
    }
  });

  it('refuses an effect after another playing one, or a bypassed one', () => {
    const { track } = song('arpeggiator');
    const before = { ...newPlugin('scale'), id: 'fx_scale' };
    const it2 = track.midiFx[0] as Plugin;
    expect(toNotesRefusal({ ...track, midiFx: [before, it2] }, it2)).toMatch(/turn that into notes first/);
    expect(toNotesRefusal(track, { ...it2, bypass: true })).toMatch(/bypassed/);
    expect(toNotesRefusal(track, it2)).toBeNull();
  });
});

describe('Turn into notes from the agent and holo', () => {
  it('fx to_notes writes the notes and bypasses the effect, in one undo step', async () => {
    const { project } = song('arpeggiator');
    const api = fakeJobApi(project);
    await call(api, 'fx', { action: 'to_notes', target: 'Part', plugin: 'fx_it' });
    expect(api.batches).toHaveLength(1);
    expect(api.batches[0]?.label).toMatch(/^Arpeggiator into notes/);
    const t = api.project.tracks[0] as Track;
    expect(t.midiFx[0]?.bypass).toBe(true);
    expect(t.regions[0]?.notes.length).toBeGreaterThan(20);
    expect(await refused(api, 'fx', { action: 'to_notes', target: 'Part', plugin: 'fx_it' })).toMatch(/bypassed/);
  });
});
