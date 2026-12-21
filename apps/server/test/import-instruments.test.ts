/** MIDI and MusicXML brought in on instruments that fit their parts, chosen on the host as the agent's import chooses. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { notate, toMusicXml } from '@holo/score';
import { newProject, newRegion, newTrack, type Project, writeMidi } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-import-fit-'));
let built: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  built = await buildApp(
    {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: join(work, 'creations'),
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    },
    { computerName: '0f1e2d3c4b5a' },
  );
}, 30_000);
afterAll(async () => {
  await built.app.close();
  rmSync(work, { recursive: true, force: true });
});

function song(): Project {
  const p = newProject('Band');
  const parts = [
    newTrack('Cello', { type: 'synth', preset: 'Strings Ensemble' }),
    newTrack('Bass', { type: 'synth', preset: 'Solid Bass' }),
    newTrack('Drums', { type: 'synth', preset: 'Drum Synth' }),
  ];
  for (const t of parts) t.regions = [{ ...newRegion(0, 3840), notes: [{ t: 0, d: 480, p: 40, v: 90 }] }];
  p.tracks = parts;
  return p;
}

const presets = (p: Project) =>
  p.tracks.map((t) => (t.instrument.type === 'synth' ? t.instrument.preset : t.instrument.type));

describe('importing a file, its parts on instruments that fit', () => {
  it('chooses from the programs and names a MIDI file carries, and says what it chose', async () => {
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/import/midi?said=1&title=Band',
      headers: { 'content-type': 'audio/midi' },
      payload: Buffer.from(writeMidi(song())),
    });
    expect(res.statusCode).toBe(201);
    const got = res.json() as { project: Project; instruments: string[] };
    expect(presets(got.project)).toEqual(['Strings Ensemble', 'Solid Bass', 'Drum Synth']);
    expect(got.instruments).toEqual(['Cello → Strings Ensemble', 'Bass → Solid Bass', 'Drums → Drum Synth']);
    // the song alone, as before, without said=1; all on stand-ins on request
    const plain = await built.app.inject({
      method: 'POST',
      url: '/api/import/midi?instruments=stand-in',
      headers: { 'content-type': 'audio/midi' },
      payload: Buffer.from(writeMidi(song())),
    });
    expect(presets(plain.json() as Project)).toEqual(['Soft Keys', 'Soft Keys', 'Drum Synth']);
  });

  it('reads one to merge without keeping it as a song (keep=0), and does the same for MusicXML', async () => {
    const before = (await built.app.inject({ method: 'GET', url: '/api/projects' })).json() as unknown[];
    const xml = toMusicXml(notate(song()));
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/import/score?said=1&keep=0&title=Band',
      headers: { 'content-type': 'application/vnd.recordare.musicxml+xml' },
      payload: xml,
    });
    expect(res.statusCode).toBe(201);
    expect(presets((res.json() as { project: Project }).project)).toEqual([
      'Strings Ensemble',
      'Solid Bass',
      'Drum Synth',
    ]);
    const after = (await built.app.inject({ method: 'GET', url: '/api/projects' })).json() as unknown[];
    expect(after).toHaveLength(before.length);
  });
});
