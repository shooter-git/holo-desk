import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sessionText } from '@holo/agent/creation-files';
import { encodeWav } from '@holo/engine';
import { formatPinnedPacks, sha256, studioEngine } from '@holo/music';
import { newProject, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { runnerKey } from '../src/agent/keys.ts';
import { buildApp } from '../src/app.ts';
import { plainSha, songSha } from '../src/creation-match.ts';
import { FakeSocket, type Msg } from './agent-fakes.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-links-'));
const creations = join(work, 'creations');
const repo = resolve(import.meta.dirname, '../../..');
const studio = studioEngine(repo);
const KEY = () => runnerKey(join(work, 'data'));
let built: Awaited<ReturnType<typeof buildApp>>;
/** An allowed device's token (Settings › Agent): what approves and removes links. */
let device = '';

const engineOf = (date: string | null, source = studio.source) => ({
  version: '0.1.0',
  source,
  date,
  commit: date === studio.date ? studio.commit : 'b'.repeat(40),
  node: '24.0.0',
  file: '.holo/engine/holo-music.mjs',
  sha256: '0'.repeat(64),
  packs: '.holo/engine/packs.json',
  packsSha256: sha256(Buffer.from(formatPinnedPacks([]))),
});

/** A creation as a link offers it. */
const offer = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  title: `${name} (${id})`,
  layout: 'private',
  canRender: true,
  engine: engineOf(studio.date),
  pieces: [{ piece: 'theme', title: 'Theme', modified: '2026-12-14T00:00:00.000Z', tracks: 1, edited: 0 }],
  ...over,
});

beforeAll(async () => {
  // a private experience on this computer's own disk, named as the linked ones are
  const root = join(creations, 'harbour');
  mkdirSync(join(root, '.holo/sessions'), { recursive: true });
  mkdirSync(join(root, '.holo/engine'), { recursive: true });
  writeFileSync(join(root, '.holo/engine/packs.json'), formatPinnedPacks([]));
  writeFileSync(
    join(root, '.holo/holo.creation.json'),
    JSON.stringify({
      format: 'holo-creation',
      version: 1,
      id: 'exp_local',
      layout: 'private',
      name: 'harbour',
      title: 'Harbour here',
      sessions: '.holo/sessions',
      render: { command: ['true'], output: '{out}/{piece}.wav' },
      engine: { ...engineOf(studio.date), commit: studio.commit },
    }),
  );
  built = await buildApp(
    {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: creations,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: repo,
      networkMidi: null,
    },
    // the studio in a container, whose computer's name is its id (made up)
    { computerName: '0f1e2d3c4b5a' },
  );
  // the first device, paired with a code the runner key asked for (as `holo pair` does)
  const started = await built.app.inject({
    method: 'POST',
    url: '/api/agent/pairing',
    headers: { 'x-holo-runner-key': KEY() },
  });
  const { code } = started.json() as { code: string };
  const paired = await built.app.inject({ method: 'POST', url: '/api/agent/pair', payload: { code, name: 'Desk' } });
  device = (paired.json() as { token: string }).token;
}, 30_000);
afterAll(async () => {
  await built.app.close();
  rmSync(work, { recursive: true, force: true });
});

type Method = 'GET' | 'POST' | 'DELETE';
const call = async <T = Record<string, unknown>>(
  method: Method,
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) => {
  const res = await built.app.inject({ method, url, headers, ...(payload ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as T };
};
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/** A link asked for and approved: its id and token. */
async function linked(name: string, creations: unknown[]): Promise<{ id: string; token: string }> {
  const asked = await call<{ id: string; secret: string }>('POST', '/api/links/requests', { name, creations });
  expect(asked.status).toBe(200);
  expect((await call('POST', `/api/links/requests/${asked.body.id}/approve`, {}, bearer(device))).status).toBe(200);
  const polled = await call<{ token: string; link: { id: string } }>(
    'GET',
    `/api/links/requests/${asked.body.id}?secret=${asked.body.secret}`,
  );
  return { id: polled.body.link.id, token: polled.body.token };
}

function connect(hello: Msg): FakeSocket {
  const ws = new FakeSocket();
  built.services.live.attach(ws as unknown as WebSocket);
  ws.say({ type: 'hello', ...hello });
  return ws;
}

const linkSocket = (token: string, creations: unknown[]) => connect({ role: 'link', name: 'laptop', token, creations });

async function until<T>(get: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = get();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no ${what} came`);
}
const jobs = (ws: FakeSocket, type: string) => ws.got(type);
const nextJob = (ws: FakeSocket, type: string, n: number) => until(() => jobs(ws, type)[n - 1], type);

describe('what a piece’s file says apart from when it was sent', () => {
  it('is what sending the song would write, and nothing else in it goes unseen', () => {
    const song = {
      ...newProject('Theme'),
      origin: { creation: 'same', piece: 'theme', exportedAt: '2026-12-15T00:00:00.000Z' },
    };
    const sent = sessionText(song);
    expect(sent).toContain('sentAt');
    expect(plainSha(sent)).toBe(songSha(song));
    expect(plainSha(sessionText(song, false))).toBe(songSha(song));
    expect(plainSha(sent.replace('"Theme"', '"Themes"'))).not.toBe(songSha(song));
    expect(plainSha('not a song')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('linking an experience’s folder on another computer', () => {
  it('asks to be linked, is approved by an allowed device only, and gets a token of its own, once', async () => {
    expect((await call('POST', '/api/links/requests', { name: 'laptop', creations: [] })).status).toBe(400);
    const studioWs = connect({ role: 'editor', name: 'studio', agentToken: device });
    const asked = await call<{ id: string; secret: string; code: string }>('POST', '/api/links/requests', {
      name: 'laptop',
      creations: [offer('exp_one', 'one')],
    });
    expect(asked.body.code).toMatch(/^[A-Z2-9]{4}$/);
    // the allowed device's studio hears it asks (a notice)
    expect(studioWs.got('link-asks').at(-1)).toMatchObject({ name: 'laptop', creations: ['one (exp_one)'] });
    // anyone sees the links; only an allowed device sees who asks, and approves
    expect((await call('GET', '/api/links')).body).toMatchObject({ canApprove: false });
    expect((await call('GET', '/api/links')).body.requests).toBeUndefined();
    const seen = await call<{ requests: { id: string; code: string }[] }>(
      'GET',
      '/api/links',
      undefined,
      bearer(device),
    );
    expect(seen.body.requests).toEqual([
      expect.objectContaining({ id: asked.body.id, code: asked.body.code, creations: ['one (exp_one)'] }),
    ]);
    expect((await call('POST', `/api/links/requests/${asked.body.id}/approve`)).status).toBe(401);
    expect(
      (await call('POST', `/api/links/requests/${asked.body.id}/approve`, {}, bearer('x'.repeat(43)))).status,
    ).toBe(401);
    // still waiting, until a device approves
    expect((await call('GET', `/api/links/requests/${asked.body.id}?secret=${asked.body.secret}`)).body).toEqual({
      state: 'pending',
    });
    expect((await call('POST', `/api/links/requests/${asked.body.id}/approve`, {}, bearer(device))).status).toBe(200);
    const first = await call<{ state: string; token: string; link: { id: string; name: string } }>(
      'GET',
      `/api/links/requests/${asked.body.id}?secret=${asked.body.secret}`,
    );
    expect(first.body).toMatchObject({ state: 'approved', link: { name: 'laptop' } });
    expect(first.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // the token comes once; with the wrong secret, nothing at all
    expect((await call('GET', `/api/links/requests/${asked.body.id}?secret=${asked.body.secret}`)).body).toEqual({
      state: 'approved',
    });
    expect((await call('GET', `/api/links/requests/${asked.body.id}?secret=${'y'.repeat(43)}`)).status).toBe(404);
    // the link and its experiences, listed (not connected yet)
    const list = await call<{ links: { id: string; connected: boolean; creations: { id: string }[] }[] }>(
      'GET',
      '/api/links',
    );
    expect(list.body.links.find((l) => l.id === first.body.link.id)).toMatchObject({
      connected: false,
      creations: [{ id: 'exp_one' }],
    });
    // a denied one gets no token
    const other = await call<{ id: string; secret: string }>('POST', '/api/links/requests', {
      name: 'stranger',
      creations: [offer('exp_two', 'two')],
    });
    expect((await call('POST', `/api/links/requests/${other.body.id}/deny`, {}, bearer(device))).status).toBe(200);
    expect((await call('GET', `/api/links/requests/${other.body.id}?secret=${other.body.secret}`)).body).toEqual({
      state: 'denied',
    });
    studioWs.close();
  });

  it("is refused everything outside the creation transport: it's no device, no runner, and never needs the runner key", async () => {
    const { token } = await linked('laptop-scope', [offer('exp_scope', 'scope')]);
    // a token HO[LO] didn't give: refused, and closed
    const stranger = linkSocket('z'.repeat(43), [offer('exp_scope', 'scope')]);
    expect(stranger.got('link-refused')).toHaveLength(1);
    expect(stranger.readyState).toBe(3);
    // its own: linked, with no runner key said
    const ws = linkSocket(token, [offer('exp_scope', 'scope')]);
    expect(ws.got('link-ok')).toHaveLength(1);
    expect(ws.readyState).toBe(1);
    // its token is no device's, and no runner key
    expect((await call('GET', '/api/agent/devices', undefined, bearer(token))).status).toBe(401);
    expect((await call('POST', '/api/links/requests/lkr_x/approve', {}, bearer(token))).status).toBe(401);
    expect((await call('POST', '/api/backup', {}, { 'x-holo-runner-key': token })).status).toBe(403);
    expect((await call('POST', '/api/agent/pairing', {}, { 'x-holo-runner-key': token })).status).toBe(403);
    // it's no runner: no agent jobs, no pairing code, no Tailscale, no speech
    const { live } = built.services;
    expect(live.agentRunners()).toEqual([]);
    expect(live.runners().connected).toBe(false);
    expect((await call('POST', '/api/agent/pairing', {})).status).toBe(409);
    expect(ws.got('pairing-code')).toEqual([]);
    // what it says beyond its jobs goes unheard: a hello as a runner, a studio's state, notes, agent messages
    const watcher = connect({ role: 'editor', name: 'studio' });
    ws.say({ type: 'hello', role: 'runner', key: KEY(), caps: { agent: true, music: true } });
    ws.say({ type: 'midi', data: [0x90, 60, 100] });
    ws.say({ type: 'command', action: 'play' });
    ws.say({ type: 'harnesses', list: [] });
    ws.say({ type: 'state', state: { project: 'x' } });
    expect(live.agentRunners()).toEqual([]);
    expect(live.runners().connected).toBe(false);
    expect(watcher.got('midi')).toEqual([]);
    expect(watcher.got('command')).toEqual([]);
    // nor does it hear who else is here
    expect(ws.got('peers')).toEqual([]);
    watcher.close();
    ws.close();
  });

  it('is unlinked at once: told, closed, and refused from then on', async () => {
    const { id, token } = await linked('laptop-gone', [offer('exp_gone', 'gone')]);
    const ws = linkSocket(token, [offer('exp_gone', 'gone')]);
    expect((await call('GET', '/api/links/self', undefined, bearer(token))).body).toMatchObject({
      id,
      connected: true,
    });
    // only an allowed device removes one
    expect((await call('DELETE', `/api/links/${id}`)).status).toBe(401);
    expect((await call('DELETE', `/api/links/${id}`, undefined, bearer(device))).status).toBe(200);
    expect(ws.got('link-removed')).toHaveLength(1);
    expect(ws.readyState).toBe(3);
    expect(linkSocket(token, []).got('link-refused')).toHaveLength(1);
    expect((await call('GET', '/api/links/self', undefined, bearer(token))).status).toBe(401);
    // its experiences are gone from the studio's list
    const list = await call<{ id?: string }[]>('GET', '/api/creations');
    expect(list.body.some((c) => c.id === 'exp_gone')).toBe(false);
  });
});

describe('a linked experience in the studio', () => {
  it('goes by its id: two links offering experiences of one name, and the runner here, each get only their own', async () => {
    const a = await linked('laptop-a', [offer('exp_a', 'harbour')]);
    const b = await linked('laptop-b', [offer('exp_b', 'harbour')]);
    const wa = linkSocket(a.token, [offer('exp_a', 'harbour')]);
    const wb = linkSocket(b.token, [offer('exp_b', 'harbour')]);
    const runner = connect({
      role: 'runner',
      name: 'runner',
      key: KEY(),
      caps: { render: true, music: true },
      creations: [{ id: 'exp_local', name: 'harbour' }],
    });
    // listed under their computers, the one on this disk first
    const list = await call<{ id: string; name: string; on?: string; connected?: boolean }[]>('GET', '/api/creations');
    const harbours = list.body.filter((c) => c.name === 'harbour');
    expect(harbours.map((c) => [c.id, c.on ?? null, c.connected ?? null])).toEqual([
      ['exp_local', null, null],
      ['exp_a', 'laptop-a', true],
      ['exp_b', 'laptop-b', true],
    ]);
    // a name alone is ambiguous between the links, but the disk's comes first (a song from before ids)
    // (each new song is answered once its computer has written it)
    const making = ['exp_a', 'exp_b', 'exp_local'].map((id) =>
      call<{ project: { id: string } }>('POST', '/api/creations/harbour/songs', { title: `Song for ${id}`, id }),
    );
    const sendA = await nextJob(wa, 'music-send', 1);
    const sendB = await nextJob(wb, 'music-send', 1);
    const sendHere = await until(
      () => runner.got('music-send').find((j) => j.creationId === 'exp_local'),
      'music-send',
    );
    expect(sendA).toMatchObject({ creationId: 'exp_a', link: expect.any(String) });
    expect(sendB).toMatchObject({ creationId: 'exp_b' });
    expect(sendHere).toMatchObject({ link: null });
    runner.say({ type: 'music-done', id: sendHere.id, path: 'x', sha: 'e'.repeat(64), commit: null });
    expect(jobs(wa, 'music-send')).toHaveLength(1);
    expect(jobs(wb, 'music-send')).toHaveLength(1);
    expect(runner.got('music-send').some((j) => j.creationId !== 'exp_local')).toBe(false);
    // each answers its own (and a link can't answer another's)
    wb.say({ type: 'music-done', id: sendA.id, path: 'x', sha: 'f'.repeat(64), commit: null });
    expect(built.services.store.creationLink(String(sendA.project)).base).toBeNull();
    wa.say({
      type: 'music-done',
      id: sendA.id,
      path: '.holo/sessions/song.holo.json',
      sha: 'a'.repeat(64),
      commit: 'c'.repeat(40),
    });
    wb.say({
      type: 'music-done',
      id: sendB.id,
      path: '.holo/sessions/song.holo.json',
      sha: 'b'.repeat(64),
      commit: null,
    });
    const answered = await Promise.all(making);
    expect(answered.map((r) => r.status)).toEqual([201, 201, 201]);
    const made: Record<string, string> = {
      exp_a: String(sendA.project),
      exp_b: String(sendB.project),
      exp_local: String(sendHere.project),
    };
    expect(answered.map((r) => r.body.project.id)).toEqual([made.exp_a, made.exp_b, made.exp_local]);
    expect(built.services.store.creationLink(made.exp_a as string)).toEqual({
      creationId: 'exp_a',
      base: 'a'.repeat(64),
    });
    expect(built.services.store.creationLink(made.exp_b as string).base).toBe('b'.repeat(64));
    // the link's last Send, in Settings
    const links = await call<{ links: { name: string; lastSend: { piece: string; commit: string | null } | null }[] }>(
      'GET',
      '/api/links',
    );
    expect(links.body.links.find((l) => l.name === 'laptop-a')?.lastSend).toMatchObject({ commit: 'c'.repeat(40) });
    // Hear it as the experience: each render goes to the computer that has the experience
    for (const id of ['exp_a', 'exp_b', 'exp_local'])
      expect((await call('POST', `/api/projects/${made[id]}/render`)).status).toBe(200);
    expect(wa.got('render').map((r) => r.creationId)).toEqual(['exp_a']);
    expect(wb.got('render').map((r) => r.creationId)).toEqual(['exp_b']);
    expect(runner.got('render').map((r) => r.creationId)).toEqual(['exp_local']);
    // and only that computer says how it goes
    const renderA = wa.got('render')[0] as Msg;
    wb.say({ type: 'render-failed', id: renderA.id, error: 'not mine' });
    expect(built.services.live.renders.get(String(renderA.id))?.state).toBe('waiting');
    wa.say({ type: 'render-done', id: renderA.id });
    expect(built.services.live.renders.get(String(renderA.id))?.state).toBe('done');
    // opening a piece asks the link that has the experience, and no other
    const opening = call<{ id: string }>('POST', '/api/creations/harbour/pieces/theme/open', { id: 'exp_b' });
    const get = await nextJob(wb, 'piece-get', 1);
    expect(jobs(wa, 'piece-get')).toEqual([]);
    const text = JSON.stringify({
      ...newProject('Theme from B'),
      origin: { creation: 'harbour', piece: 'theme', exportedAt: '2026-12-14T00:00:00.000Z' },
    });
    wb.say({ type: 'piece', id: get.id, text, sha: sha256(Buffer.from(text)), renamed: {} });
    const opened = await opening;
    expect(opened.status).toBe(200);
    expect(built.services.store.creationLink(opened.body.id)).toEqual({
      creationId: 'exp_b',
      base: sha256(Buffer.from(text)),
    });
    wa.close();
    wb.close();
    runner.close();
  });

  it('brings a piece in with its recordings, keeping their ids, and sends only those the song lacks', async () => {
    const c = await linked('laptop-rec', [offer('exp_rec', 'reef')]);
    const ws = linkSocket(c.token, [offer('exp_rec', 'reef')]);
    const take = Buffer.from(encodeWav([new Float32Array(4800).fill(0.25)], 48000, 'pcm24'));
    const sha = createHash('sha256').update(take).digest('hex');
    const upload = (project: string, id: string, bytes: Buffer, hash: string) =>
      built.app.inject({
        method: 'POST',
        url: `/api/projects/${project}/files?name=${id}.wav&id=${id}&sha256=${hash}`,
        headers: { 'content-type': 'application/x-holo-audio' },
        payload: bytes,
      });
    // no song of that id, and none on its way: refused
    expect((await upload('prj_nothing', 'aud_take1', take, sha)).statusCode).toBe(404);
    const opening = call<{ id: string; files: { id: string }[] }>('POST', '/api/creations/reef/pieces/theme/open', {
      id: 'exp_rec',
    });
    const get = await nextJob(ws, 'piece-get', 1);
    expect(get.have).toEqual({});
    const project = String(get.project);
    // bytes that aren't what the hash says: refused
    expect((await upload(project, 'aud_take1', take, 'e'.repeat(64))).statusCode).toBe(400);
    const up = await upload(project, 'aud_take1', take, sha);
    expect(up.statusCode).toBe(201);
    expect(up.json()).toMatchObject({ id: 'aud_take1', seconds: 0.1, rate: 48000, channels: 1 });
    const song = {
      ...newProject('Reef'),
      files: [{ id: 'aud_take1', name: 'take.wav', seconds: 0.1, rate: 48000, channels: 1 }],
      origin: { creation: 'reef', piece: 'theme', exportedAt: '2026-12-14T00:00:00.000Z' },
    };
    const text = JSON.stringify(song);
    ws.say({ type: 'piece', id: get.id, text, sha: sha256(Buffer.from(text)), renamed: {} });
    const opened = await opening;
    expect(opened.status).toBe(200);
    expect(opened.body.id).toBe(project);
    expect(opened.body.files.map((f) => f.id)).toEqual(['aud_take1']);
    const got = await built.app.inject({ method: 'GET', url: `/api/projects/${project}/files/aud_take1` });
    expect(Buffer.from(got.rawPayload)).toEqual(take);
    // the same bytes again: kept, nothing written; other bytes under that id: a new id, said
    expect((await upload(project, 'aud_take1', take, sha)).json()).toMatchObject({ id: 'aud_take1', kept: true });
    const other = Buffer.from(encodeWav([new Float32Array(4800).fill(0.5)], 48000, 'pcm24'));
    const moved = (await upload(project, 'aud_take1', other, createHash('sha256').update(other).digest('hex'))).json();
    expect(moved).toMatchObject({ renamed: true });
    expect(moved.id).not.toBe('aud_take1');
    // opened again: the link is told which recordings the song has, by hash
    const again = call('POST', '/api/creations/reef/pieces/theme/open', { id: 'exp_rec' });
    const second = await nextJob(ws, 'piece-get', 2);
    expect(second.project).toBe(project);
    expect((second.have as Record<string, string>).aud_take1).toBe(sha);
    ws.say({ type: 'piece', id: second.id, text, sha: sha256(Buffer.from(text)), renamed: {} });
    expect((await again).status).toBe(200);
    // a link that went away: opening says so
    ws.close();
    const away = await call<{ error: string }>('POST', '/api/creations/reef/pieces/theme/open', { id: 'exp_rec' });
    expect(away.status).toBe(409);
    expect(away.body.error).toMatch(/laptop-rec is offline: its own copy of a song opens as soon as it’s back/);
  });

  it('brings the experience’s copy in place of a song open in the studio, told as the experience’s copy, and lists each link’s pieces', async () => {
    const c = await linked('laptop-copy', [offer('exp_copy', 'kelp')]);
    const ws = linkSocket(c.token, [
      offer('exp_copy', 'kelp', { pieces: [{ piece: 'theme', title: 'Theme', sha: 'a'.repeat(64) }] }),
    ]);
    // what anyone (the agent, holo links) sees of it: its computer, connected, its experiences and their pieces
    const listed = await call<{ links: { name: string; connected: boolean; creations: { pieces: string[] }[] }[] }>(
      'GET',
      '/api/links',
    );
    expect(listed.body.links.find((l) => l.name === 'laptop-copy')).toMatchObject({
      connected: true,
      creations: [{ id: 'exp_copy', name: 'kelp', layout: 'private', pieces: ['theme'] }],
    });
    // a song of its piece, as the studio last had it ('a'…), open in a studio
    const doc = {
      ...newProject('Kelp'),
      origin: { creation: 'kelp', piece: 'theme', exportedAt: '2026-12-15T00:00:00.000Z' },
    };
    const id = (await call<{ id: string }>('POST', '/api/projects', { doc })).body.id;
    built.services.store.linkCreation(id, { creationId: 'exp_copy', base: 'a'.repeat(64) });
    const studioWs = connect({ role: 'editor', name: 'studio' });
    studioWs.say({
      type: 'state',
      state: { project: id, revision: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    const piece = () =>
      call<{ id: string; pieces: { piece: string; project: string | null; changed?: boolean }[] }[]>(
        'GET',
        '/api/creations',
      ).then((r) => r.body.find((x) => x.id === 'exp_copy')?.pieces.find((p) => p.piece === 'theme'));
    expect(await piece()).toMatchObject({ project: id });
    expect((await piece())?.changed).toBeUndefined();
    // the experience's file moves on: Songs says so
    ws.say({
      type: 'offer',
      creations: [offer('exp_copy', 'kelp', { pieces: [{ piece: 'theme', title: 'Theme', sha: 'b'.repeat(64) }] })],
    });
    expect(await piece()).toMatchObject({ project: id, changed: true });
    // Get its copy: the link brings it in place of this song, which studios are told is the experience's copy
    const getting = call<Project>('POST', `/api/projects/${id}/creation/copy`);
    const get = await nextJob(ws, 'piece-get', 1);
    expect(get).toMatchObject({ project: id, creationId: 'exp_copy', piece: 'theme' });
    const text = JSON.stringify({ ...doc, title: 'Kelp, as the film has it' });
    ws.say({ type: 'piece', id: get.id, text, sha: 'b'.repeat(64), renamed: {} });
    const got = await getting;
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id, title: 'Kelp, as the film has it', revision: 1 });
    expect(studioWs.got('saved').at(-1)).toMatchObject({ project: id, revision: 1, copy: true });
    expect(built.services.store.creationLink(id).base).toBe('b'.repeat(64));
    expect((await piece())?.changed).toBeUndefined();
    for (const w of [ws, studioWs]) w.close();
  });

  it('waits for that link while it is away, and gives it only the newest send of each piece when it is back', async () => {
    const c = await linked('laptop-away', [offer('exp_away', 'tide')]);
    const other = await linked('laptop-other', [offer('exp_other', 'tide')]);
    // it said what it has, then went
    linkSocket(c.token, [offer('exp_away', 'tide')]).close();
    const made = await call<{ project: { id: string }; waiting: boolean; note: string }>(
      'POST',
      '/api/creations/tide/songs',
      { title: 'Ebb', id: 'exp_away' },
    );
    expect(made.status).toBe(202);
    expect(made.body.note).toMatch(/Kept to send: laptop-away is offline/);
    const id = made.body.project.id;
    const again = await call<{ waiting: boolean }>('POST', `/api/projects/${id}/send`);
    expect(again.status).toBe(202);
    expect(built.services.live.musicWaitingCount(c.id)).toBe(1);
    // another link, and the runner here, get none of it
    const wo = linkSocket(other.token, [offer('exp_other', 'tide')]);
    const runner = connect({ role: 'runner', name: 'runner', key: KEY(), caps: { render: true, music: true } });
    await new Promise((r) => setTimeout(r, 30));
    expect(jobs(wo, 'music-send')).toEqual([]);
    expect(runner.got('music-send').filter((j) => j.project === id)).toEqual([]);
    // back: the newest send goes to it, once
    const wa = linkSocket(c.token, [offer('exp_away', 'tide')]);
    const job = await nextJob(wa, 'music-send', 1);
    expect(job).toMatchObject({ project: id, creationId: 'exp_away' });
    expect(jobs(wa, 'music-send')).toHaveLength(1);
    expect(built.services.live.musicWaitingCount(c.id)).toBe(0);
    // it went before answering: it waits again, and goes again when it's back
    wa.close();
    expect(built.services.live.musicWaitingCount(c.id)).toBe(1);
    const back = linkSocket(c.token, [offer('exp_away', 'tide')]);
    expect((await nextJob(back, 'music-send', 1)).id).toBe(job.id);
    // a studio hears when it's in
    const studioWs = connect({ role: 'editor', name: 'studio' });
    studioWs.say({
      type: 'state',
      state: { project: id, revision: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    back.say({
      type: 'music-done',
      id: job.id,
      path: '.holo/sessions/ebb.holo.json',
      sha: 'd'.repeat(64),
      commit: null,
    });
    expect(studioWs.got('creation-sent').at(-1)).toMatchObject({ project: id, ok: true, on: 'laptop-away' });
    for (const w of [wo, runner, back, studioWs]) w.close();
  });

  it('takes a piece out through its link: waiting while it is away, and told of when it is done', async () => {
    const c = await linked('laptop-rm', [offer('exp_rm', 'reef')]);
    linkSocket(c.token, [offer('exp_rm', 'reef')]).close();
    /** A song of the experience's piece, as the studio has it after opening it. */
    const songOf = async (piece: string) => {
      const doc = { ...newProject(piece), origin: { creation: 'reef', piece, exportedAt: '2026-12-15T00:00:00.000Z' } };
      const id = (await call<{ id: string }>('POST', '/api/projects', { doc })).body.id;
      built.services.store.linkCreation(id, { creationId: 'exp_rm', base: 'a'.repeat(64) });
      return id;
    };
    const id = await songOf('theme');
    // away: the song goes to the bin, and its piece is taken out once the link is back
    const binned = await call<{ removed: { waiting: boolean; note: string } }>(
      'DELETE',
      `/api/projects/${id}?piece=remove`,
    );
    expect(binned.status).toBe(200);
    expect(binned.body.removed).toMatchObject({ waiting: true });
    expect(binned.body.removed.note).toMatch(/laptop-rm is offline: theme is taken out of reef/);
    expect((await call('GET', `/api/projects/${id}`)).status).toBe(404);
    expect(built.services.live.musicWaitingCount(c.id)).toBe(1);
    // every studio hears how it went (the song is in the bin)
    const studioWs = connect({ role: 'editor', name: 'studio' });
    const back = connect({
      role: 'link',
      name: 'laptop',
      token: c.token,
      creations: [offer('exp_rm', 'reef')],
      caps: { musicRemove: true },
    });
    const job = await nextJob(back, 'music-remove', 1);
    expect(job).toMatchObject({ project: id, creationId: 'exp_rm', piece: 'theme', base: 'a'.repeat(64) });
    expect(jobs(back, 'music-send')).toEqual([]);
    back.say({
      type: 'music-done',
      id: job.id,
      path: '.holo/sessions/theme.holo.json',
      sha: '',
      commit: 'e'.repeat(40),
      removed: true,
    });
    expect(studioWs.got('piece-removed').at(-1)).toMatchObject({
      project: id,
      piece: 'theme',
      ok: true,
      removed: true,
      on: 'laptop-rm',
    });
    back.close();
    // a link from before it could take pieces out is never handed one: the song stays, and says why
    const old = linkSocket(c.token, [offer('exp_rm', 'reef')]);
    const kept = await songOf('swell');
    const refused = await call<{ error: string }>('POST', `/api/projects/${kept}/creation/remove`);
    expect(refused.status).toBe(500);
    expect(refused.body.error).toMatch(/holo link on laptop-rm is from an older HO\[LO\]/);
    expect(jobs(old, 'music-remove')).toEqual([]);
    for (const w of [old, studioWs]) w.close();
  });

  it('names the studio in the experience’s history by the name it was reached by, its computer’s name being a container’s id', async () => {
    const c = await linked('laptop-name', [offer('exp_name', 'shoal')]);
    const ws = linkSocket(c.token, [offer('exp_name', 'shoal')]);
    const doc = {
      ...newProject('Shoal'),
      origin: { creation: 'shoal', piece: 'theme', exportedAt: '2026-12-15T00:00:00.000Z' },
    };
    const id = (await call<{ id: string }>('POST', '/api/projects', { doc })).body.id;
    built.services.store.linkCreation(id, { creationId: 'exp_name' });
    const send = (host: string) =>
      built.app.inject({ method: 'POST', url: `/api/projects/${id}/send`, headers: { host } });
    // reached by a tailnet's name (made up): its first part
    const named = send('studio-pc.example-tailnet.ts.net');
    const first = await nextJob(ws, 'music-send', 1);
    expect(first.from).toBe('studio-pc');
    ws.say({
      type: 'music-done',
      id: first.id,
      path: '.holo/sessions/theme.holo.json',
      sha: 'a'.repeat(64),
      commit: null,
    });
    await named;
    // by an address alone, or this computer's own: HO[LO]
    for (const [host, n] of [
      ['127.0.0.1:47800', 2],
      ['[::1]:47800', 3],
      ['localhost:47800', 4],
    ] as const) {
      const sending = send(host);
      const job = await nextJob(ws, 'music-send', n);
      expect(job.from, host).toBe('HO[LO]');
      ws.say({
        type: 'music-done',
        id: job.id,
        path: '.holo/sessions/theme.holo.json',
        sha: 'a'.repeat(64),
        commit: null,
      });
      await sending;
    }
    ws.close();
  });

  it('hands what an old connection had to the new one, when the link connects again before the old one closes', async () => {
    const c = await linked('laptop-twice', [offer('exp_twice', 'swell')]);
    const first = linkSocket(c.token, [offer('exp_twice', 'swell')]);
    const sending = call('POST', '/api/creations/swell/songs', { title: 'Crest', id: 'exp_twice' });
    const job = await nextJob(first, 'music-send', 1);
    // its network dropped, and it's back on a new connection before the old one is seen to close
    const second = linkSocket(c.token, [offer('exp_twice', 'swell')]);
    expect(jobs(second, 'music-send')).toEqual([]);
    first.close();
    expect((await nextJob(second, 'music-send', 1)).id).toBe(job.id);
    second.say({
      type: 'music-done',
      id: job.id,
      path: '.holo/sessions/crest.holo.json',
      sha: 'c'.repeat(64),
      commit: null,
    });
    expect((await sending).status).toBe(201);
    second.close();
  });

  it('still knows an experience its computer stops offering, and gives it what waited when it’s shared again', async () => {
    const both = [offer('exp_star', 'star'), offer('exp_city', 'city')];
    const c = await linked('laptop-two', both);
    linkSocket(c.token, both).close();
    // its link comes back sharing one folder alone: the other is known still, and said not to be shared
    const one = linkSocket(c.token, [offer('exp_star', 'star')]);
    const state = async (id: string) => {
      const all = await call<{ id?: string; on?: string; state?: string }[]>('GET', '/api/creations');
      const e = all.body.find((x) => x.id === id);
      return e && [e.on, e.state];
    };
    expect(await state('exp_star')).toEqual(['laptop-two', 'connected']);
    expect(await state('exp_city')).toEqual(['laptop-two', 'left']);
    // a song made for it is kept to send, handed to nobody meanwhile, and said to wait in the song list
    const made = await call<{ project: { id: string }; note: string }>('POST', '/api/creations/city/songs', {
      title: 'Avenue',
      id: 'exp_city',
    });
    expect(made.status).toBe(202);
    expect(made.body.note).toMatch(/city \(exp_city\) isn’t being shared from laptop-two right now/);
    const id = made.body.project.id;
    const row = async () =>
      (await call<{ id: string; waitingFor?: string }[]>('GET', '/api/projects')).body.find((r) => r.id === id);
    expect((await row())?.waitingFor).toBe('laptop-two');
    expect(jobs(one, 'music-send')).toEqual([]);
    // its folder isn't there: said as that
    one.say({ type: 'offer', creations: [offer('exp_star', 'star')], missing: ['exp_city', 'no such id!'] });
    expect(await state('exp_city')).toEqual(['laptop-two', 'missing']);
    // shared again: the song goes in
    one.say({ type: 'offer', creations: both });
    expect(await state('exp_city')).toEqual(['laptop-two', 'connected']);
    expect(await nextJob(one, 'music-send', 1)).toMatchObject({ project: id, creationId: 'exp_city' });
    expect((await row())?.waitingFor).toBeUndefined();
    one.close();
    expect(await state('exp_city')).toEqual(['laptop-two', 'offline']);
  });

  it('keeps a song whose experience’s folder went away as it was being sent, until the folder is back', async () => {
    const c = await linked('laptop-move', [offer('exp_mv', 'gull')]);
    const ws = linkSocket(c.token, [offer('exp_mv', 'gull')]);
    const sending = call<{ note: string }>('POST', '/api/creations/gull/songs', { title: 'Wing', id: 'exp_mv' });
    const job = await nextJob(ws, 'music-send', 1);
    ws.say({ type: 'music-failed', id: job.id, reason: 'missing', error: 'gull’s folder isn’t there any more' });
    ws.say({ type: 'offer', creations: [], missing: ['exp_mv'] });
    const kept = await sending;
    expect(kept.status).toBe(202);
    expect(kept.body.note).toMatch(/^Kept to send/);
    expect(jobs(ws, 'music-send')).toHaveLength(1);
    ws.say({ type: 'offer', creations: [offer('exp_mv', 'gull')] });
    expect((await nextJob(ws, 'music-send', 2)).id).toBe(job.id);
    ws.close();
  });

  it('stops sharing one experience from the studio, and shares it again: an allowed device’s to do', async () => {
    const both = [offer('exp_aster', 'aster'), offer('exp_birch', 'birch')];
    const c = await linked('laptop-stop', both);
    const ws = linkSocket(c.token, both);
    const path = `/api/links/${c.id}/creations/exp_aster`;
    expect((await call('POST', `${path}/stop`, {})).status).toBe(401);
    expect((await call('POST', `${path}/stop`, {}, bearer(c.token))).status).toBe(401);
    // (never one its computer didn't share, nor one that isn't stopped)
    expect((await call('POST', `/api/links/${c.id}/creations/exp_zz/share`, {}, bearer(device))).status).toBe(404);
    expect((await call('POST', `${path}/share`, {}, bearer(device))).status).toBe(404);
    expect((await call('POST', `${path}/stop`, {}, bearer(device))).status).toBe(200);
    expect(ws.got('sharing').at(-1)).toMatchObject({ stopped: ['exp_aster'] });
    const seen = async () =>
      (
        await call<{ links: { id: string; creations: { id: string; state: string; waiting: number }[] }[] }>(
          'GET',
          '/api/links',
        )
      ).body.links
        .find((l) => l.id === c.id)
        ?.creations.map((x) => `${x.id} ${x.state} ${x.waiting}`)
        .sort();
    expect(await seen()).toEqual(['exp_aster stopped 0', 'exp_birch connected 0']);
    // whatever its link offers (one from before it could be told), it's handed nothing for it
    ws.say({ type: 'offer', creations: both });
    const made = await call<{ project: { id: string } }>('POST', '/api/creations/aster/songs', {
      title: 'Petal',
      id: 'exp_aster',
    });
    expect(made.status).toBe(202);
    expect(jobs(ws, 'music-send')).toEqual([]);
    expect(await seen()).toEqual(['exp_aster stopped 1', 'exp_birch connected 0']);
    // it stays stopped when the computer comes back, which hears so
    ws.close();
    const back = linkSocket(c.token, both);
    expect(back.got('link-ok')[0]).toMatchObject({ stopped: ['exp_aster'] });
    expect(jobs(back, 'music-send')).toEqual([]);
    // shared again: it hears that first, then has the song
    expect((await call('POST', `${path}/share`, {}, bearer(device))).status).toBe(200);
    expect(back.got('sharing').at(-1)).toMatchObject({ stopped: [] });
    expect(await nextJob(back, 'music-send', 1)).toMatchObject({ project: made.body.project.id });
    // its own computer shares it no more: known, and not something the studio can start again
    expect((await call('DELETE', '/api/links/self/creations/exp_birch')).status).toBe(401);
    expect((await call('DELETE', '/api/links/self/creations/exp_birch', undefined, bearer(c.token))).status).toBe(200);
    expect(await seen()).toEqual(['exp_aster connected 0', 'exp_birch left 0']);
    expect((await call('POST', `/api/links/${c.id}/creations/exp_birch/share`, {}, bearer(device))).status).toBe(404);
    back.close();
  });

  it('doesn’t call a piece changed there when its file is the song already, and still does when it isn’t', async () => {
    const at = (sha: string, plain?: string) =>
      offer('exp_same', 'same', {
        pieces: [
          { piece: 'theme', title: 'Theme', modified: '', tracks: 0, edited: 0, sha, ...(plain ? { plain } : {}) },
        ],
      });
    const c = await linked('laptop-same', [at('a'.repeat(64))]);
    const ws = linkSocket(c.token, [at('a'.repeat(64))]);
    const studio = connect({ role: 'editor', name: 'studio' });
    const store = built.services.store;
    const origin = { creation: 'same', piece: 'theme', exportedAt: '2026-12-15T00:00:00.000Z' };
    const id = (await call<{ id: string }>('POST', '/api/projects', { doc: { ...newProject('Theme'), origin } })).body
      .id;
    const had = 'a'.repeat(64);
    store.linkCreation(id, { creationId: 'exp_same', base: had });
    const changed = async () =>
      (await call<{ id: string; pieces: { changed?: boolean }[] }[]>('GET', '/api/creations')).body.find(
        (x) => x.id === 'exp_same',
      )?.pieces[0]?.changed ?? false;
    expect(await changed()).toBe(false);
    // another file there, its music another: changed, however often it's asked, and what the song had stays
    ws.say({ type: 'offer', creations: [at('b'.repeat(64))] });
    for (let i = 0; i < 3; i++) {
      expect(await changed()).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(store.creationLink(id).base).toBe(had);
    // the file written to be the song as it is, by something else than a Send: the song has it, said to the studios
    const now = songSha(store.get(id) as Project) as string;
    const told = studio.got('links').length;
    ws.say({ type: 'offer', creations: [at(now)] });
    await until(() => (store.creationLink(id).base === now ? true : undefined), 'the base');
    expect(await changed()).toBe(false);
    expect(studio.got('links').length).toBeGreaterThan(told);
    // a public one's file says when it was sent: known by what it says apart from that
    ws.say({ type: 'offer', creations: [at('c'.repeat(64), now)] });
    await until(() => (store.creationLink(id).base === 'c'.repeat(64) ? true : undefined), 'the public file');
    expect(await changed()).toBe(false);
    for (const w of [ws, studio]) w.close();
  });

  it('takes the one shared now by its name, one of the same name shared no more not standing in its way', async () => {
    const a = await linked('laptop-n1', [offer('exp_n1', 'nettle')]);
    await linked('laptop-n2', [offer('exp_n2', 'nettle')]);
    const make = () => call<{ note?: string }>('POST', '/api/creations/nettle/songs', { title: 'Leaf' });
    expect((await make()).status).toBe(404);
    await call('POST', `/api/links/${a.id}/creations/exp_n1/stop`, {}, bearer(device));
    const made = await make();
    expect(made.status).toBe(202);
    expect(made.body.note).toMatch(/laptop-n2 is offline/);
  });

  it('says where an experience was once its computer is unlinked, until one shares it again', async () => {
    const c = await linked('laptop-old', [offer('exp_moved', 'moved')]);
    expect((await call('DELETE', `/api/links/${c.id}`, undefined, bearer(device))).status).toBe(200);
    const past = async () =>
      (await call<{ past: { id: string }[] }>('GET', '/api/links')).body.past.filter((p) => p.id === 'exp_moved');
    expect(await past()).toEqual([{ id: 'exp_moved', title: 'moved (exp_moved)', computer: 'laptop-old' }]);
    const next = await linked('laptop-new', [offer('exp_moved', 'moved')]);
    linkSocket(next.token, [offer('exp_moved', 'moved')]).close();
    expect(await past()).toEqual([]);
  });

  it('keeps a send that waits when HO[LO] is started again (an update, say)', async () => {
    const config = {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data-again'),
      creationsDir: join(work, 'none'),
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: repo,
      networkMidi: null,
    };
    const first = await buildApp(config);
    const post = async (app: typeof first.app, url: string, payload: object, headers = {}) =>
      (await app.inject({ method: 'POST', url, payload, headers })).json() as Record<string, unknown>;
    const code = await post(
      first.app,
      '/api/agent/pairing',
      {},
      {
        'x-holo-runner-key': runnerKey(config.dataDir),
      },
    );
    const desk = await post(first.app, '/api/agent/pair', { code: code.code, name: 'Desk' });
    const asked = await post(first.app, '/api/links/requests', { name: 'attic', creations: [offer('exp_k', 'kelp')] });
    await post(first.app, `/api/links/requests/${asked.id}/approve`, {}, bearer(String(desk.token)));
    const polled = (
      await first.app.inject({ method: 'GET', url: `/api/links/requests/${asked.id}?secret=${asked.secret}` })
    ).json() as { token: string };
    const made = await post(first.app, '/api/creations/kelp/songs', { title: 'Frond', id: 'exp_k' });
    expect(made.waiting).toBe(true);
    const id = (made.project as { id: string }).id;
    await first.app.close();

    const second = await buildApp(config);
    try {
      const ws = new FakeSocket();
      second.services.live.attach(ws as unknown as WebSocket);
      ws.say({ type: 'hello', role: 'link', name: 'attic', token: polled.token, creations: [offer('exp_k', 'kelp')] });
      const job = await nextJob(ws, 'music-send', 1);
      expect(job).toMatchObject({ project: id, piece: 'frond', creationId: 'exp_k' });
      ws.say({ type: 'music-done', id: job.id, path: 'x', sha: 'f'.repeat(64), commit: null });
      // in: the song knows its file as it is there, and nothing waits any more
      expect(second.services.store.creationLink(id)).toEqual({ creationId: 'exp_k', base: 'f'.repeat(64) });
      expect(second.services.store.database.prepare('SELECT * FROM music_sends').all()).toEqual([]);
    } finally {
      await second.app.close();
    }
  });

  it('shares what either of a computer’s two connections does, each handed only its own', async () => {
    const [a, b] = [offer('exp_dune', 'dune'), offer('exp_fern', 'fern')];
    const c = await linked('laptop-pair', [a, b]);
    const state = async () =>
      (
        await call<{ links: { id: string; stays: boolean; creations: { id: string; state: string }[] }[] }>(
          'GET',
          '/api/links',
        )
      ).body.links.find((l) => l.id === c.id);
    const states = async () => (await state())?.creations.map((x) => `${x.id} ${x.state}`).sort();
    // one in the background with both, and an older one in a terminal with one, whichever comes last
    const back = connect({ role: 'link', name: 'l', token: c.token, creations: [a, b], caps: { stays: true } });
    const old = linkSocket(c.token, [a]);
    expect(await states()).toEqual(['exp_dune connected', 'exp_fern connected']);
    expect((await state())?.stays).toBe(true);
    old.say({ type: 'offer', creations: [a] });
    expect(await states()).toEqual(['exp_dune connected', 'exp_fern connected']);
    // a song goes to one that has its folder
    const sending = call('POST', '/api/creations/fern/songs', { title: 'Frond', id: 'exp_fern' });
    const job = await nextJob(back, 'music-send', 1);
    expect(jobs(old, 'music-send')).toEqual([]);
    back.say({ type: 'music-done', id: job.id, path: 'x', sha: '1'.repeat(64), commit: null });
    expect((await sending).status).toBe(201);
    back.close();
    expect(await states()).toEqual(['exp_dune connected', 'exp_fern left']);
    expect((await state())?.stays).toBe(false);
    old.close();
  });

  it('lets a connection go that stopped saying it’s there, a computer asleep, and only one that would say so', async () => {
    const c = await linked('laptop-asleep', [offer('exp_doze', 'doze')]);
    const older = linkSocket(c.token, [offer('exp_doze', 'doze')]);
    const live = built.services.live;
    live.dropQuiet(Date.now() + 60_000);
    expect(older.readyState).toBe(1);
    older.close();
    const ws = connect({
      role: 'link',
      name: 'l',
      token: c.token,
      creations: [offer('exp_doze', 'doze')],
      caps: { ping: true },
    });
    expect(ws.got('link-ok')[0]).toMatchObject({ pings: true });
    ws.say({ type: 'ping' });
    expect(ws.got('pong')).toHaveLength(1);
    live.dropQuiet(Date.now() + 30_000);
    expect(live.linkConnected(c.id)).toBe(true);
    live.dropQuiet(Date.now() + 60_000);
    expect(live.linkConnected(c.id)).toBe(false);
  });

  it('says at once when a linked experience is pinned to an engine newer than the studio’s, with the fix', async () => {
    const future = offer('exp_future', 'future', { engine: engineOf('2099-01-01T00:00:00.000Z', 'f'.repeat(64)) });
    const c = await linked('laptop-new', [future]);
    const studioWs = connect({ role: 'editor', name: 'studio' });
    const ws = linkSocket(c.token, [future]);
    const ok = ws.got('link-ok')[0] as Msg;
    expect(ok.warnings).toEqual([
      expect.objectContaining({ creation: 'future', commit: studio.commit, version: expect.any(String) }),
    ]);
    expect(studioWs.got('link-engine').at(-1)).toMatchObject({ name: 'laptop-new' });
    // the studio's Songs says so too, and a Send is refused with the fix
    const listed = (await call<{ id: string; engine: { relation: string } }[]>('GET', '/api/creations')).body.find(
      (x) => x.id === 'exp_future',
    );
    expect(listed?.engine.relation).toBe('newer');
    const made = await call<{ older: boolean; error: string; project: { id: string } }>(
      'POST',
      '/api/creations/future/songs',
      { title: 'Later', id: 'exp_future' },
    );
    expect(made.status).toBe(409);
    expect(made.body.older).toBe(true);
    if (studio.commit)
      expect(made.body.error).toContain(`holo update-engine --ref ${studio.commit.slice(0, 12)} --older`);
    expect(jobs(ws, 'music-send')).toEqual([]);
    ws.close();
    studioWs.close();
  });
});
