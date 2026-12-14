/**
 * The Piano Roll's Shape tools (MIDI_NOTE_EDITS): each pure and seeded, each one undo step named for
 * it when the agent runs it, and what each says it does: strums keep a chord's order, Remove overlaps
 * and Join are each other's partners, a swell rises and a fade falls.
 */
import { type Note, newProject, newRegion, newTrack, PPQ, type Project, parseProject, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fakeJobApi } from '../src/api.ts';
import { MIDI_NOTE_EDITS, noteShape, type ShapeContext, shapeArgs } from '../src/edits/index.ts';
import { BAR, call } from './helpers.ts';

const ctx: ShapeContext = {
  tempo: [{ tick: 0, bpm: 120 }],
  meter: [{ tick: 0, num: 4, den: 4 }],
  grid: PPQ / 4,
  legatoGap: 0.06,
};

/** A chord, a run with gaps, a repeated note that overlaps itself, and one that touches itself. */
const NOTES: Note[] = [
  { t: 0, d: PPQ, p: 60, v: 90 },
  { t: 0, d: PPQ, p: 64, v: 80 },
  { t: 0, d: PPQ, p: 67, v: 70 },
  { t: PPQ + 30, d: 300, p: 69, v: 100 },
  { t: 2 * PPQ, d: 700, p: 71, v: 100 },
  { t: 2 * PPQ + 480, d: 400, p: 71, v: 90 },
  { t: 3 * PPQ, d: 480, p: 72, v: 60 },
  { t: 3 * PPQ + 480, d: 480, p: 72, v: 60 },
];

const run = (id: string, given: Record<string, number> = {}, notes = NOTES) => {
  const shape = noteShape(id);
  if (!shape) throw new Error(id);
  return shape.run(notes, shapeArgs(shape, given), ctx);
};
const out = (id: string, given?: Record<string, number>, notes?: Note[]) => run(id, given, notes).map((s) => s.note);

describe('the Shape tools', () => {
  it('are each pure: the same notes and the same command give the same result, and the notes given are left as they were', () => {
    const before = structuredClone(NOTES);
    for (const shape of MIDI_NOTE_EDITS) {
      const a = shape.run(NOTES, shapeArgs(shape), ctx);
      expect(shape.run(NOTES, shapeArgs(shape), ctx), shape.id).toEqual(a);
      for (const s of a) expect(s.from, shape.id).toBeGreaterThanOrEqual(0);
    }
    expect(NOTES).toEqual(before);
  });

  it('humanize by a seed: the same seed the same, another seed another', () => {
    for (const id of ['humanize-timing', 'humanize-velocity']) {
      expect(out(id, { seed: 7 })).toEqual(out(id, { seed: 7 }));
      expect(out(id, { seed: 7 })).not.toEqual(out(id, { seed: 8 }));
    }
    // timing moves starts no further than asked (at 120 bpm, 10 ms is 19.2 ticks), and keeps lengths
    const moved = out('humanize-timing');
    moved.forEach((n, i) => {
      expect(Math.abs(n.t - (NOTES[i] as Note).t)).toBeLessThanOrEqual(20);
      expect(n.d).toBe((NOTES[i] as Note).d);
    });
    for (const n of out('humanize-velocity', { by: 8 })) expect(n.v).toBeGreaterThanOrEqual(52);
  });

  it('strums a chord from the lowest up or the highest down, each note still ending where it did', () => {
    const up = out('strum-up', { ms: 15 }).slice(0, 3);
    expect(up.map((n) => n.t)).toEqual([0, 29, 58]);
    expect(up.map((n) => n.t + n.d)).toEqual([PPQ, PPQ, PPQ]);
    const down = out('strum-down', { ms: 15 }).slice(0, 3);
    expect(down.map((n) => n.t)).toEqual([58, 29, 0]);
    // (a lone note isn't strummed)
    expect(out('strum-up')[3]).toEqual(NOTES[3]);
  });

  it('Legato (length to next), Staccato and Set length set lengths', () => {
    expect(out('length-to-next').map((n) => n.d)).toEqual([PPQ + 30, PPQ + 30, PPQ + 30, PPQ - 30, 480, 480, 480, 480]);
    expect(out('staccato').map((n) => n.d)).toEqual([480, 480, 480, 150, 350, 200, 240, 240]);
    expect(new Set(out('set-length').map((n) => n.d))).toEqual(new Set([PPQ / 4]));
    expect(new Set(out('set-length', { ticks: 720 }).map((n) => n.d))).toEqual(new Set([720]));
  });

  it('Remove overlaps and Join are partners: one ends a note where its repeat starts, the other makes them one', () => {
    const trimmed = out('remove-overlaps');
    expect(trimmed[4]?.d).toBe(480);
    expect(trimmed.filter((n, i) => n.d !== (NOTES[i] as Note).d)).toHaveLength(1);
    const joined = out('join');
    expect(joined).toHaveLength(6);
    expect(joined.filter((n) => n.p === 71)).toEqual([{ t: 2 * PPQ, d: 880, p: 71, v: 100 }]);
    expect(joined.filter((n) => n.p === 72)).toEqual([{ t: 3 * PPQ, d: 960, p: 72, v: 60 }]);
    // joined, the overlaps are gone too: removing them changes nothing more
    expect(out('remove-overlaps', {}, joined)).toEqual(joined);
  });

  it('a flam is a soft hit just before each note; a swell rises and a fade falls', () => {
    const flams = run('flam', { ms: 30 });
    expect(flams).toHaveLength(NOTES.length * 2 - 3);
    const grace = flams[3]?.note;
    expect(grace?.t).toBe(PPQ + 30 - 58);
    expect(grace?.v).toBeLessThan(100);
    const line = NOTES.slice(3);
    const swell = out('swell', { depth: 50 }, line).map((n) => n.v);
    expect(swell[0]).toBe(50);
    expect(swell.at(-1)).toBe(60);
    const fade = out('fade', { depth: 50 }, line).map((n) => n.v);
    expect(fade[0]).toBe(100);
    expect(fade.at(-1)).toBe(30);
  });

  it('nudge moves the notes by a number of ticks, never before the song starts', () => {
    expect(out('nudge', { ticks: 240 }).map((n) => n.t)).toEqual(NOTES.map((n) => n.t + 240));
    expect(out('nudge', { ticks: -240 })[0]?.t).toBe(0);
  });
});

function song(): Project {
  const p = newProject('Shapes');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const t: Track = { ...newTrack('Guitar', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_g' };
  t.regions = [{ ...newRegion(0, BAR * 2, 'Strums'), id: 'rgn_s', notes: structuredClone(NOTES) }];
  p.tracks = [t];
  return parseProject(p);
}

describe('the Shape tools from the agent', () => {
  it('runs each as one undo step named for it', async () => {
    for (const shape of MIDI_NOTE_EDITS) {
      const api = fakeJobApi(song());
      await call(api, 'regions', {
        action: 'shape',
        track: 'Guitar',
        shape: shape.id,
        ...(shape.args.length ? { amount: shape.args[0]?.default || 240 } : {}),
      });
      expect(api.batches, shape.id).toHaveLength(1);
      expect(api.batches[0]?.label.startsWith(shape.name), shape.id).toBe(true);
    }
  });

  it('takes an amount and a seed', async () => {
    const a = fakeJobApi(song());
    const b = fakeJobApi(song());
    await call(a, 'regions', { action: 'shape', track: 'Guitar', shape: 'humanize-velocity', amount: 20, seed: 3 });
    await call(b, 'regions', { action: 'shape', track: 'Guitar', shape: 'humanize-velocity', amount: 20, seed: 3 });
    expect(a.project.tracks[0]?.regions[0]?.notes).toEqual(b.project.tracks[0]?.regions[0]?.notes);
    await call(a, 'regions', { action: 'shape', track: 'Guitar', start: '1.2', shape: 'nudge', amount: 480 });
    expect(a.project.tracks[0]?.regions[0]?.notes.filter((n) => n.t === 0)).toHaveLength(3);
  });
});
