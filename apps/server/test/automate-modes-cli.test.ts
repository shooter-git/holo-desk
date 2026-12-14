/**
 * `holo automate` with lane modes, thinning and a stretch written over, on a real server: what the
 * agent's `automate` does, from a terminal.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const REPO = resolve(import.meta.dirname, '../../..');

describe('holo automate', () => {
  const work = mkdtempSync(join(tmpdir(), 'holo-automate-modes-'));
  let close: () => Promise<void> = async () => undefined;
  let base = '';
  let song = '';
  let read: () => Promise<Project> = async () => {
    throw new Error('not yet');
  };

  const holo = (words: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(
        process.execPath,
        [join(REPO, 'packages/cli/src/main.ts'), ...words, '--song', song],
        { env: { ...process.env, HOLO_URL: base, HOLO_AUTHOR: 'Terminal' }, timeout: 60_000 },
        (err, stdout, stderr) =>
          done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}`.trim() }),
      );
    });
  const lanes = async () => (await read()).tracks[0]?.channel.automation ?? [];

  beforeAll(async () => {
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: null,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: REPO,
      networkMidi: null,
    });
    close = () => app.close();
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const p = newProject('Rides');
    p.tracks = [newTrack('Vocal', { type: 'synth', preset: 'Soft Keys' })];
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
    song = (res.json() as { id: string }).id;
    read = async () => (await app.inject({ method: 'GET', url: `/api/projects/${song}` })).json() as Project;
  }, 60_000);

  afterAll(async () => {
    await close();
    rmSync(work, { recursive: true, force: true });
  });

  it('writes a lane in a mode, sets one lane’s mode or every lane’s, and refuses a mode it doesn’t know', async () => {
    expect((await holo(['automate', '--track', 'Vocal', 'volume', '1=-20', '9=0', '--mode', 'touch'])).code).toBe(0);
    expect((await lanes())[0]).toMatchObject({ param: 'volume', mode: 'touch' });
    expect((await holo(['automate', '--track', 'Vocal', 'pan', '1=0', '5=1'])).code).toBe(0);
    expect((await lanes()).find((l) => l.param === 'pan')?.mode).toBe('read');
    expect((await holo(['automate', '--track', 'Vocal', 'pan', '--mode', 'latch'])).code).toBe(0);
    expect((await lanes()).find((l) => l.param === 'pan')?.mode).toBe('latch');
    expect((await holo(['automate', '--track', 'Vocal', '--mode', 'write'])).code).toBe(0);
    expect((await lanes()).map((l) => l.mode)).toEqual(['write', 'write']);
    // (written again without one, a lane keeps its mode, as before)
    expect((await holo(['automate', '--track', 'Vocal', 'volume', '1=-6', '9=-3'])).code).toBe(0);
    expect((await lanes()).find((l) => l.param === 'volume')?.mode).toBe('write');
    const wrong = await holo(['automate', '--track', 'Vocal', '--mode', 'trim']);
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toContain('--mode is off, read, touch, latch, write');
  }, 60_000);

  it('thins the points and writes over their stretch only', async () => {
    expect((await holo(['automate', '--track', 'Vocal', 'volume', '1=-20', '9=0', '17=-20'])).code).toBe(0);
    const ramp = Array.from({ length: 41 }, (_, i) => `t:${PPQ * 16 + i * 192}=${-10 + i * 0.25}`);
    const r = await holo(['automate', '--track', 'Vocal', 'volume', ...ramp, '--thin', '--replace']);
    expect(r.code).toBe(0);
    expect((await lanes()).find((l) => l.param === 'volume')?.points).toEqual([
      [0, -20],
      [PPQ * 16, -10],
      [PPQ * 24, 0],
      [PPQ * 24, -5],
      [PPQ * 32, 0],
      [PPQ * 64, -20],
    ]);
  }, 60_000);
});
