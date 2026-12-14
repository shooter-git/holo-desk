import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatPinnedPacks, sha256, studioEngine } from '@holo/music';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runnerKey } from '../src/agent/keys.ts';
import { buildApp } from '../src/app.ts';
import { FakeSocket, type Msg } from './agent-fakes.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-private-exp-'));
const creations = join(work, 'creations');
const repo = resolve(import.meta.dirname, '../../..');
const studio = studioEngine(repo);
let built: Awaited<ReturnType<typeof buildApp>>;

/** A private experience as `holo init` leaves one: its manifest, engine and songs in .holo/. */
function privateExperience(
  name: string,
  id: string,
  engine: { source: string; date: string | null; commit: string | null },
) {
  const root = join(creations, name);
  mkdirSync(join(root, '.holo/sessions'), { recursive: true });
  mkdirSync(join(root, '.holo/engine'), { recursive: true });
  writeFileSync(join(root, '.holo/engine/packs.json'), formatPinnedPacks([]));
  writeFileSync(
    join(root, '.holo/holo.creation.json'),
    JSON.stringify({
      format: 'holo-creation',
      version: 1,
      id,
      layout: 'private',
      name,
      title: name.toUpperCase(),
      sessions: '.holo/sessions',
      engine: {
        version: '0.1.0',
        ...engine,
        node: '24.0.0',
        file: '.holo/engine/holo-music.mjs',
        sha256: '0'.repeat(64),
        packs: '.holo/engine/packs.json',
        packsSha256: sha256(Buffer.from(formatPinnedPacks([]))),
      },
    }),
  );
  return root;
}

beforeAll(async () => {
  privateExperience('harbour', 'exp_harbour', { source: studio.source, date: studio.date, commit: studio.commit });
  // pinned to an engine from after this studio's: a send from here would drop what it doesn't know
  privateExperience('future', 'exp_future', {
    source: 'f'.repeat(64),
    date: '2099-01-01T00:00:00.000Z',
    commit: 'b'.repeat(40),
  });
  built = await buildApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: join(work, 'data'),
    creationsDir: creations,
    webDir: join(work, 'no-web'),
    install: 'checkout' as const,
    repoDir: repo,
    networkMidi: null,
  });
}, 30_000);
afterAll(async () => {
  await built.app.close();
  rmSync(work, { recursive: true, force: true });
});

const json = async <T>(method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await built.app.inject({ method, url, ...(payload ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};

/** A keyed runner that writes private creations, as `holo runner` connects. */
function runner(): FakeSocket {
  const ws = new FakeSocket();
  built.services.live.attach(ws as unknown as Parameters<typeof built.services.live.attach>[0]);
  ws.say({
    type: 'hello',
    role: 'runner',
    name: 'runner',
    key: runnerKey(join(work, 'data')),
    caps: { render: true, music: true },
  });
  return ws;
}

/** Waits until the runner has been sent a job. */
async function jobFor(ws: FakeSocket, n: number): Promise<Msg> {
  for (let i = 0; i < 200; i++) {
    const jobs = ws.got('music-send');
    if (jobs.length >= n) return jobs[n - 1] as Msg;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('no job came');
}

describe('a private experience in the studio', () => {
  it('is found in .holo/, with its id and layout', async () => {
    const { body } = await json<{ name: string; id?: string; layout: string }[]>('GET', '/api/creations');
    expect(body.find((c) => c.name === 'harbour')).toMatchObject({ id: 'exp_harbour', layout: 'private' });
  });

  it('is written only by a runner on its computer: a song waits for one, then goes, and the server writes nothing there', async () => {
    // no runner yet: the new song is made, and waits
    const made = await json<{ project: { id: string }; waiting?: boolean }>('POST', '/api/creations/harbour/songs', {
      title: 'Theme',
    });
    expect(made.status).toBe(202);
    expect(made.body.waiting).toBe(true);
    const id = made.body.project.id;
    // a runner connects: the waiting send goes to it, new (no file to check against)
    const ws = runner();
    const first = await jobFor(ws, 1);
    expect(first).toMatchObject({
      project: id,
      creation: 'harbour',
      creationId: 'exp_harbour',
      piece: 'theme',
      base: null,
    });
    ws.say({
      type: 'music-done',
      id: first.id,
      path: '.holo/sessions/theme.holo.json',
      sha: 'a'.repeat(64),
      commit: null,
    });
    await new Promise((r) => setTimeout(r, 20));
    // the next send carries the file the song last had
    const sending = json<{ ok?: boolean; changed?: boolean; error?: string }>('POST', `/api/projects/${id}/send`);
    const second = await jobFor(ws, 2);
    expect(second.base).toBe('a'.repeat(64));
    // the game's copy changed meanwhile: which to keep
    ws.say({ type: 'music-failed', id: second.id, reason: 'changed', error: 'theme changed', current: 'c'.repeat(64) });
    const refused = await sending;
    expect(refused.status).toBe(409);
    expect(refused.body.changed).toBe(true);
    // "Keep this one": written regardless
    const forcing = json<{ ok?: boolean }>('POST', `/api/projects/${id}/send`, { force: true });
    const third = await jobFor(ws, 3);
    expect(third.base).toBeNull();
    ws.say({
      type: 'music-done',
      id: third.id,
      path: '.holo/sessions/theme.holo.json',
      sha: 'd'.repeat(64),
      commit: 'e'.repeat(40),
    });
    expect((await forcing).body.ok).toBe(true);
    // and nothing was written into its folder by the server
    expect(readdirSync(join(creations, 'harbour/.holo/sessions'))).toEqual([]);
  });

  it("opens a piece from it, remembering the file it had and its creation's id", async () => {
    const file = join(creations, 'harbour/.holo/sessions/storm.holo.json');
    // a piece as the runner wrote it
    const song = { ...(await json<Record<string, unknown>>('POST', '/api/projects', { title: 'Storm' })).body };
    writeFileSync(
      file,
      JSON.stringify({
        ...song,
        origin: { creation: 'harbour', piece: 'storm', exportedAt: '2026-12-14T00:00:00.000Z' },
      }),
    );
    const opened = await json<{ id: string }>('POST', '/api/creations/harbour/pieces/storm/open', { mode: 'new' });
    expect(opened.status).toBe(200);
    expect(built.services.store.creationLink(opened.body.id)).toEqual({
      creationId: 'exp_harbour',
      base: sha256(
        Buffer.from(
          JSON.stringify({
            ...song,
            origin: { creation: 'harbour', piece: 'storm', exportedAt: '2026-12-14T00:00:00.000Z' },
          }),
        ),
      ),
    });
  });

  it('refuses a send from a studio older than the experience’s engine', async () => {
    runner();
    const made = await json<{ project: { id: string } }>('POST', '/api/creations/future/songs', { title: 'Later' });
    expect(made.status).toBe(409);
    const sent = await json<{ error: string; older?: boolean }>('POST', `/api/projects/${made.body.project.id}/send`);
    expect(sent.status).toBe(409);
    expect(sent.body.older).toBe(true);
    expect(sent.body.error).toMatch(/newer than this HO\[LO\]/);
  });
});
