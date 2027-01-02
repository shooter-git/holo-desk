/** The mix check (measure/mixcheck.ts) on a small song: what it finds, and that it stays quiet where nothing is wrong. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { newAudioTrack, newPlugin, newRegion, newTrack, type Project, type Track } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import type { CheckResult } from '../src/agent/measure/mixcheck.ts';
import { measureSource } from '../src/agent/measure/source.ts';
import { runTask } from '../src/agent/measure/tasks.ts';
import { BAR, SR, takeWorld } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Eight bars: a quiet half and a fuller one, chords and a bass under the take. */
function world() {
  const w = takeWorld();
  made.push(join(w.dataDir, '..'));
  const keys = w.song.tracks[0] as Track;
  const bass = { ...newTrack('Bass', { type: 'synth', preset: 'Fat Mono' }), id: 'trk_bass' };
  w.song.tracks.push(bass);
  const chords = newRegion(0, BAR * 8, 'Chords');
  const low = newRegion(BAR * 4, BAR * 4, 'Low');
  for (let b = 0; b < 8; b++) for (const p of [50, 53, 57]) chords.notes.push({ t: b * BAR, d: BAR, p, v: 90 });
  for (let b = 0; b < 4; b++) low.notes.push({ t: b * BAR, d: BAR, p: 38, v: 100 });
  keys.regions.push(chords);
  bass.regions.push(low);
  w.song.markers = [
    { id: 'mrk_a', tick: 0, name: 'Verse' },
    { id: 'mrk_b', tick: BAR * 4, name: 'Chorus' },
  ] as Project['markers'];
  return { ...w, keys, bass };
}

const check = async (w: { dataDir: string; song: Project }, more: object = {}) => {
  const stages: number[] = [];
  const r = await runTask({ kind: 'check', dataDir: w.dataDir, project: w.song, ...more }, (f) => void stages.push(f));
  expect(stages.length).toBeGreaterThan(3);
  return r as CheckResult;
};
const worst = (r: CheckResult) => Math.max(...r.distortion.worst.map((x) => x.db));

describe('the mix check', () => {
  it('finds the loudest section, who is in it, and no distortion where there is none', async () => {
    const w = world();
    w.song.master.inserts = [];
    const r = await check(w, { lead: w.vocals.id });
    expect(r).toMatchObject({ kind: 'check', whole: true, errors: [], reference: null, like: null, moves: [] });
    expect(r.loud).toMatchObject({ name: 'Chorus', from: BAR * 4, to: BAR * 8 });
    expect(r.sections.map((s) => s.name)).toEqual(['Verse', 'Chorus']);
    expect(r.shares.map((s) => s.name)).toEqual(expect.arrayContaining(['Keys', 'Bass']));
    // what's read apart adds up to the mix
    expect(r.sum).toBeLessThan(-40);
    expect(worst(r)).toBeLessThan(-40);
  }, 60_000);

  it('hears a master pushed into distortion, and where', async () => {
    const w = world();
    w.song.master.inserts = [newPlugin('clipper', { drive: 24 })];
    const r = await check(w, { from: BAR * 4, to: BAR * 8 });
    expect(worst(r)).toBeGreaterThan(-25);
    expect(r.distortion.worst[0]?.playing.length).toBeGreaterThan(0);
  }, 60_000);

  it('reads some bars alone, and says how far it got', async () => {
    const w = world();
    const r = await check(w, { from: BAR * 2, to: BAR * 6 });
    expect(r).toMatchObject({ whole: false, from: BAR * 2, to: BAR * 6 });
    // a minute at most: the answer ends where the reading did
    for (const t of w.song.tracks) for (const g of t.regions) g.start = Math.min(g.start, BAR);
    const far = newRegion(BAR * 50, BAR, 'Far');
    far.notes.push({ t: 0, d: BAR, p: 50, v: 90 });
    w.keys.regions.push(far);
    const long = await check(w, { from: 0, to: BAR * 50 });
    expect(long.to).toBe(BAR * 30);
  }, 60_000);

  it('sets it against a reference on a track, loud part against loud part, the reference out of the mix', async () => {
    const w = world();
    // the song's own sound as its reference: as loud, and no further off than a render is from another
    const own = await renderSession(w.song, measureSource(w.dataDir, w.song.id), {
      sampleRate: SR,
      from: 0,
      to: BAR * 8,
      tail: 0,
      onProgress: () => {},
    });
    mkdirSync(join(w.dataDir, 'audio', w.song.id), { recursive: true });
    writeFileSync(join(w.dataDir, 'audio', w.song.id, 'aud_ref1.wav'), encodeWav(own.channels, SR, 'pcm24'));
    const ref = { ...newAudioTrack('Reference'), id: 'trk_ref' };
    const g = newRegion(0, BAR * 8, 'Ref');
    g.audio = { file: 'aud_ref1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    ref.regions.push(g);
    w.song.tracks.push(ref);
    w.song.files = [...(w.song.files ?? []), { id: 'aud_ref1', name: 'ref.wav', seconds: 16, rate: SR, channels: 2 }];
    const r = await check(w, { reference: { kind: 'track', track: 'trk_ref' } });
    expect(r.reference?.name).toBe('Reference');
    expect(r.shares.some((s) => s.name === 'Reference')).toBe(false);
    for (const b of r.reference?.bands.slice(1, 8) ?? []) expect(Math.abs(b)).toBeLessThan(6);
    expect(r.like?.every.length).toBeGreaterThan(0);
  }, 90_000);

  it('follows the song’s own bars in another meter', async () => {
    const w = world();
    w.song.meter = [{ tick: 0, num: 3, den: 4 }];
    w.song.markers = [];
    const r = await check(w);
    expect(r.loud.from % (BAR * 0.75)).toBe(0);
    expect(r.errors).toEqual([]);
  }, 60_000);
});
