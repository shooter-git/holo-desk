import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatPinnedPacks, sha256, studioEngine } from '@holo/music';
import { newProject } from '@holo/session';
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

const json = async <T>(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
  const res = await built.app.inject({ method, url, ...(payload ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};

/**
 * A keyed runner that writes private creations, as `holo runner` connects (`more`: what else its hello
 * says: that it takes pieces out too, the creations it has).
 */
function runner(more: { caps?: Record<string, boolean>; creations?: unknown[]; name?: string } = {}): FakeSocket {
  const ws = new FakeSocket();
  built.services.live.attach(ws as unknown as Parameters<typeof built.services.live.attach>[0]);
  ws.say({
    type: 'hello',
    role: 'runner',
    name: more.name ?? 'runner',
    key: runnerKey(join(work, 'data')),
    caps: { render: true, music: true, ...more.caps },
    ...(more.creations ? { creations: more.creations } : {}),
  });
  return ws;
}

/** Waits until the runner has been sent a job (a send, or `type`). */
async function jobFor(ws: FakeSocket, n: number, type = 'music-send'): Promise<Msg> {
  for (let i = 0; i < 200; i++) {
    const jobs = ws.got(type);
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
    // the experience's copy changed meanwhile: which to keep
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

describe('a private experience’s song moved to the bin', () => {
  /** A song of harbour's piece, as the studio has it after opening the piece (its file's sha256 known). */
  async function songOf(piece: string): Promise<string> {
    const doc = {
      ...newProject(piece),
      origin: { creation: 'harbour', piece, exportedAt: '2026-12-15T00:00:00.000Z' },
    };
    const made = await json<{ id: string }>('POST', '/api/projects', { doc });
    built.services.store.linkCreation(made.body.id, { creationId: 'exp_harbour', base: 'a'.repeat(64) });
    return made.body.id;
  }

  it('takes its piece out of the experience through the runner, as the song last had it, only when asked', async () => {
    const ws = runner({
      caps: { musicRemove: true },
      creations: [{ id: 'exp_harbour', name: 'harbour' }],
      name: 'remover',
    });
    // changed in the experience since the song had it: refused, and the song stays
    const id = await songOf('gull');
    const asking = json<{ changed?: boolean; error: string }>('DELETE', `/api/projects/${id}?piece=remove`);
    const first = await jobFor(ws, 1, 'music-remove');
    expect(first).toMatchObject({
      project: id,
      creationId: 'exp_harbour',
      piece: 'gull',
      base: 'a'.repeat(64),
      remove: true,
    });
    ws.say({ type: 'music-failed', id: first.id, reason: 'changed', error: 'gull changed', current: 'c'.repeat(64) });
    const refused = await asking;
    expect(refused.status).toBe(409);
    expect(refused.body.changed).toBe(true);
    expect((await json('GET', `/api/projects/${id}`)).status).toBe(200);
    // as the song had it: taken out (and committed there), then the song goes to the bin
    const again = json<{ ok: boolean; removed: { removed: boolean; commit: string } }>(
      'DELETE',
      `/api/projects/${id}?piece=remove`,
    );
    const second = await jobFor(ws, 2, 'music-remove');
    ws.say({
      type: 'music-done',
      id: second.id,
      path: '.holo/sessions/gull.holo.json',
      sha: '',
      commit: 'f'.repeat(40),
      removed: true,
    });
    const done = await again;
    expect(done.status).toBe(200);
    expect(done.body.removed).toMatchObject({ ok: true, removed: true, commit: 'f'.repeat(40) });
    expect((await json('GET', `/api/projects/${id}`)).status).toBe(404);
    expect(built.services.store.creationLink(id).base).toBeNull();
    // without asking, an experience's song goes to the bin alone: nothing reaches the runner
    const other = await songOf('tern');
    expect((await json('DELETE', `/api/projects/${other}`)).status).toBe(200);
    expect(ws.got('music-remove')).toHaveLength(2);
    // the song stays as it is, its piece taken out (the agent's user allowing it)
    const kept = await songOf('heron');
    const out = json<{ ok: boolean }>('POST', `/api/projects/${kept}/creation/remove`);
    const third = await jobFor(ws, 3, 'music-remove');
    ws.say({
      type: 'music-done',
      id: third.id,
      path: '.holo/sessions/heron.holo.json',
      sha: '',
      commit: null,
      removed: false,
    });
    expect((await out).body).toMatchObject({ ok: true, removed: false });
    expect((await json('GET', `/api/projects/${kept}`)).status).toBe(200);
    ws.close();
  });

  it('says to update a runner from before it took pieces out, and keeps the song', async () => {
    const old = runner({ creations: [{ id: 'exp_harbour', name: 'harbour' }], name: 'older' });
    const id = await songOf('plover');
    const r = await json<{ error: string }>('DELETE', `/api/projects/${id}?piece=remove`);
    expect(r.status).toBe(500);
    expect(r.body.error).toMatch(/older HO\[LO\].*update HO\[LO\] there.*holo experience remove plover --confirm/);
    expect(old.got('music-remove')).toEqual([]);
    expect((await json('GET', `/api/projects/${id}`)).status).toBe(200);
    old.close();
  });
});

describe('the experience’s copy of a song’s piece, on the host’s disk', () => {
  it('comes in place of the song (Get its copy, holo pull), told to studios as the experience’s copy', async () => {
    const sessions = join(creations, 'harbour/.holo/sessions');
    const file = join(sessions, 'swell.holo.json');
    const piece = (title: string) =>
      JSON.stringify({
        ...newProject(title),
        origin: { creation: 'harbour', piece: 'swell', exportedAt: '2026-12-15T00:00:00.000Z' },
      });
    writeFileSync(file, piece('Swell'));
    // a recording of the piece's, beside it
    mkdirSync(join(sessions, 'swell.audio'), { recursive: true });
    writeFileSync(join(sessions, 'swell.audio/aud_swell1.wav'), 'RIFF-swell');
    const opened = await json<{ id: string; revision: number }>('POST', '/api/creations/harbour/pieces/swell/open', {
      mode: 'new',
    });
    const id = opened.body.id;
    const listed = async () =>
      (
        await json<{ id?: string; pieces: { piece: string; project: string | null; changed?: boolean }[] }[]>(
          'GET',
          '/api/creations',
        )
      ).body
        .find((c) => c.id === 'exp_harbour')
        ?.pieces.find((p) => p.piece === 'swell');
    expect(await listed()).toMatchObject({ project: id });
    expect((await listed())?.changed).toBeUndefined();
    // changed in the experience since (its coding agent, a pull): Songs says so
    writeFileSync(file, piece('Swell, as the app has it'));
    expect(await listed()).toMatchObject({ project: id, changed: true });
    // a studio with the song open hears the experience's copy came in its place (and takes it as one undo step)
    const studioWs = new FakeSocket();
    built.services.live.attach(studioWs as unknown as Parameters<typeof built.services.live.attach>[0]);
    studioWs.say({ type: 'hello', role: 'editor', name: 'studio' });
    studioWs.say({
      type: 'state',
      state: { project: id, revision: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    const got = await json<{ id: string; title: string; revision: number }>(
      'POST',
      `/api/projects/${id}/creation/copy`,
    );
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id, title: 'Swell, as the app has it' });
    expect(got.body.revision).toBeGreaterThan(opened.body.revision);
    expect(studioWs.got('saved').at(-1)).toMatchObject({ project: id, revision: got.body.revision, copy: true });
    expect(built.services.store.creationLink(id).base).toBe(sha256(readFileSync(file)));
    expect((await listed())?.changed).toBeUndefined();
    expect(readFileSync(join(work, 'data/audio', id, 'aud_swell1.wav'), 'utf8')).toBe('RIFF-swell');
    // holo pull (the piece opened again, in place of its song): the same
    writeFileSync(file, piece('Swell, pulled'));
    const pulled = await json<{ id: string; revision: number }>('POST', '/api/creations/harbour/pieces/swell/open', {});
    expect(pulled.body.id).toBe(id);
    expect(studioWs.got('saved').at(-1)).toMatchObject({ project: id, revision: pulled.body.revision, copy: true });
    // holo mcp's piece_pull (it brings the piece in itself, and says the save is the experience's copy): the same
    const now = (await json<Record<string, unknown>>('GET', `/api/projects/${id}`)).body;
    const put = await built.app.inject({
      method: 'PUT',
      url: `/api/projects/${id}`,
      payload: {
        doc: { ...now, title: 'Swell, from the coding agent' },
        baseRevision: null,
        author: 'mcp',
        copy: true,
      },
    });
    expect(put.statusCode).toBe(200);
    expect(studioWs.got('saved').at(-1)).toMatchObject({ project: id, copy: true });
    // an ordinary save from elsewhere isn't
    await built.app.inject({ method: 'PUT', url: `/api/projects/${id}`, payload: { doc: now, baseRevision: null } });
    expect(studioWs.got('saved').at(-1)?.copy).toBeUndefined();
    // a song of no creation has none
    const own = await json<{ id: string }>('POST', '/api/projects', { title: 'Mine' });
    expect((await json('POST', `/api/projects/${own.body.id}/creation/copy`)).status).toBe(400);
    studioWs.close();
  });
});
