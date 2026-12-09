/**
 * Comments on a track and on the song, kept by the `holo` program as a terminal runs it against a
 * real server, and by the route a studio uses for a song it doesn't have open (Songs › Comments).
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const REPO = resolve(import.meta.dirname, '../../..');

describe('comments', () => {
  const work = mkdtempSync(join(tmpdir(), 'holo-comments-'));
  let close: () => Promise<void> = async () => undefined;
  let base = '';
  let song = '';

  /** `holo …` on the song. */
  const holo = (words: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(
        process.execPath,
        [join(REPO, 'packages/cli/src/main.ts'), ...words, '--song', song],
        { env: { ...process.env, HOLO_URL: base, HOLO_AUTHOR: 'Terminal agent' }, timeout: 60_000 },
        (err, stdout, stderr) =>
          done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}`.trim() }),
      );
    });
  const read = async (): Promise<Project> => (await fetch(`${base}/api/projects/${song}`)).json() as Promise<Project>;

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
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: newProject('Comments') } });
    song = (res.json() as { id: string }).id;
  });

  afterAll(async () => {
    await close();
    rmSync(work, { recursive: true, force: true });
  });

  it("are a track's, set and cleared with holo track set, and shown by holo show", async () => {
    const said = await holo(['track', 'set', 'Keys', '--comment', 'Recorded with an SM-57\nRoom had high ceilings']);
    expect(said.code, said.out).toBe(0);
    expect((await read()).tracks[0]?.comment).toBe('Recorded with an SM-57\nRoom had high ceilings');
    expect((await holo(['show'])).out).toContain('comments: "Recorded with an SM-57\\nRoom had high ceilings"');
    const cleared = await holo(['track', 'set', 'Keys', '--comment', '']);
    expect(cleared.code, cleared.out).toBe(0);
    expect((await read()).tracks[0]).not.toHaveProperty('comment');
  }, 120_000);

  it("are the song's, set and cleared with holo details, which lists them", async () => {
    const said = await holo(['details', '--comment', 'Tracked live, March 2026.\nStill to do: the bridge.']);
    expect(said.code, said.out).toBe(0);
    expect((await read()).notes).toBe('Tracked live, March 2026.\nStill to do: the bridge.');
    const listed = await holo(['details']);
    expect(listed.out).toContain('  Comments:\n    Tracked live, March 2026.\n    Still to do: the bridge.');
    expect((await holo(['details', '--comment', ''])).code).toBe(0);
    expect((await read()).notes).toBe('');
    expect((await holo(['details'])).out).not.toContain('Comments:');
  }, 120_000);

  it("are kept for a song no studio has open, through the song's changes route", async () => {
    const res = await fetch(`${base}/api/projects/${song}/ops`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ops: [{ op: 'setProject', patch: { notes: 'Mixed on headphones' } }],
        label: 'Comments',
        author: 'studio',
      }),
    });
    expect(res.status).toBe(200);
    expect((await read()).notes).toBe('Mixed on headphones');
  });
});
