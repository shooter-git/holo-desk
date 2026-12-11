/**
 * A Drum Replacer's hits found on the host (its Hits to MIDI for the agent and `holo`): read from the
 * track's recordings as the track plays them, at each region's place in the song, in ticks.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav } from '@holo/engine';
import { newAudioTrack, newPlugin, newProject, newRegion, PPQ, type Project } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-drum-hits-'));
  made.push(dir);
  return join(dir, 'data');
};
const config = (dataDir: string) => ({
  port: 0,
  host: '127.0.0.1',
  dataDir,
  creationsDir: null,
  webDir: join(dataDir, 'no-web'),
  install: 'checkout' as const,
  repoDir: resolve(import.meta.dirname, '../../..'),
  networkMidi: null,
});

/** Two seconds at 48 kHz: a drum-like hit (a falling thud) at 0.5, 1 and 1.5 s. */
function hits(): Float32Array {
  const take = new Float32Array(48000 * 2);
  for (const at of [0.5, 1, 1.5])
    for (let i = 0; i < 9000; i++)
      take[Math.round(at * 48000) + i] = 0.8 * Math.sin((2 * Math.PI * 120 * i) / 48000) * Math.exp(-i / 2000);
  return take;
}

describe('a Drum Replacer’s hits, found on the host', () => {
  it('are where its track plays them, in ticks, with the kit it plays', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    try {
      const p: Project = newProject('Drums');
      p.tempo = [{ tick: 0, bpm: 120 }];
      p.sampleRate = 48000;
      const drums = newAudioTrack('Drums');
      const replacer = newPlugin('replacer');
      replacer.settings = { kit: 'synth:Analog Machine' };
      drums.channel.inserts = [replacer];
      p.tracks = [drums];
      const song = (await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } })).json() as Project;
      const up = await app.inject({
        method: 'POST',
        url: `/api/projects/${song.id}/files?name=Kick.wav`,
        headers: { 'content-type': 'application/x-holo-audio' },
        payload: Buffer.from(encodeWav([hits()], 48000)),
      });
      const file = (up.json() as { id: string }).id;
      // the recording plays from bar 2, from a quarter of a second into it (its first hit is then at 0.25 s)
      const region = {
        ...newRegion(PPQ * 4, PPQ * 4, 'Take'),
        audio: { file, offset: 0.25, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
      };
      const track = song.tracks[0];
      if (!track) throw new Error('no track');
      const ops = [{ op: 'addRegion', track: track.id, region }];
      const saved = await app.inject({
        method: 'POST',
        url: `/api/projects/${song.id}/ops`,
        payload: { ops, author: 'test', label: 'Take', base: song.revision },
      });
      expect(saved.statusCode, saved.body).toBeLessThan(300);
      const plugin = track.channel.inserts[0]?.id;
      const got = await app.inject({
        method: 'GET',
        url: `/api/projects/${song.id}/drum-hits?track=${track.id}&plugin=${plugin}`,
      });
      expect(got.statusCode).toBe(200);
      const answer = got.json() as { hits: [number, number][]; kit: unknown };
      expect(answer.kit).toEqual({ kind: 'synth', preset: 'Analog Machine' });
      // at 120 bpm a quarter note is half a second: bar 2 plus 0.25, 0.75 and 1.25 s
      expect(answer.hits).toHaveLength(3);
      [0.25, 0.75, 1.25].forEach((s, i) => {
        const [tick, velocity] = answer.hits[i] as [number, number];
        expect(Math.abs(tick - (PPQ * 4 + s * 2 * PPQ))).toBeLessThan(PPQ / 40);
        expect(velocity).toBeGreaterThan(0);
        expect(velocity).toBeLessThanOrEqual(127);
      });
      // no such track, a track with no replacer
      expect(
        (await app.inject({ method: 'GET', url: `/api/projects/${song.id}/drum-hits?track=trk_x&plugin=${plugin}` }))
          .statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ method: 'GET', url: `/api/projects/${song.id}/drum-hits?track=${track.id}&plugin=fx_x` }))
          .statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  }, 60_000);
});
