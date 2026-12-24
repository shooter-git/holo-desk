/**
 * `holo link` end to end: a private experience's folder linked to a real HO[LO] server (on this computer,
 * standing in for one on another), approved by an allowed device, then a song made, recorded into,
 * sent, opened back, heard as the experience and sent while the link is away, all through the link.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav } from '@holo/engine';
import { CODE_PATHS, engineSource, readManifest, sha256, writeManifest } from '@holo/music';
import { newAudioTrack, newRegion, PPQ, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { init, studioRef } from '../src/experience.ts';
import { engineFix, joinStudio, type LinkHandle, readLinks, startLink, stopSharing, unlink } from '../src/link.ts';
import { AGAIN, keeperNow, keepLinks, stopKeeper } from '../src/link-keeper.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const MAIN = resolve(import.meta.dirname, '../src/main.ts');
const work = mkdtempSync(join(tmpdir(), 'holo-link-'));
const harbour = join(work, 'laptop', 'harbour');
/** A second experience (an app), its music public (in its own repository), set up before ids. */
const open = join(work, 'laptop', 'open-sea');
const linksJson = join(work, 'laptop', 'data', 'links.json');
const savedEnv = { ...process.env };
const take = Buffer.from(encodeWav([new Float32Array(4800).fill(0.25)], 48000, 'pcm24'));
let server: { close: () => Promise<void>; services: { live: { linkConnected(id: string): boolean } } } | null = null;
let base = '';
let device = '';
let link: LinkHandle | null = null;
let creationId = '';

const sh = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

async function until<T>(get: () => Promise<T | undefined> | T | undefined, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`no ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** `holo …` against the studio, run as a terminal would (never blocking this process, which serves it). */
function holo(...args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, ...args], {
      env: { ...process.env, HOLO_URL: base },
    });
    let out = '';
    child.stdout.on('data', (b: Buffer) => {
      out += b.toString();
    });
    child.stderr.on('data', (b: Buffer) => {
      out += b.toString();
    });
    child.on('close', (code) => done({ code, out }));
  });
}

/** The link started, asked for, and approved by the allowed device as the studio's Settings would. */
async function linkUp(roots: string[] = [harbour, open]): Promise<LinkHandle> {
  const starting = startLink({
    base,
    roots,
    file: linksJson,
    name: 'work-laptop',
    log: () => undefined,
    askEvery: 50,
    lookEvery: 200,
  });
  if (!readLinks(linksJson)[base]?.token) {
    const ask = await until(async () => {
      const r = await api<{ requests?: { id: string }[] }>('GET', '/api/links', undefined, {
        authorization: `Bearer ${device}`,
      });
      return r.body.requests?.[0];
    }, 'request');
    expect(
      (await api('POST', `/api/links/requests/${ask.id}/approve`, {}, { authorization: `Bearer ${device}` })).status,
    ).toBe(200);
  }
  const started = await starting;
  await started.ready;
  return started;
}

beforeAll(async () => {
  const empty = join(work, 'gitconfig');
  writeFileSync(empty, '');
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  // the experience (a game), on "the laptop": its music private, in .holo/
  mkdirSync(harbour, { recursive: true });
  sh(harbour, 'init', '-q', '-b', 'main');
  await init(REPO, harbour, { private: true, author: 'Test Writer <test@example.com>', noLfs: true }, () => undefined);
  sh(join(harbour, '.holo'), 'config', 'user.name', 'Test Writer');
  sh(join(harbour, '.holo'), 'config', 'user.email', 'test@example.com');
  creationId = readManifest(harbour).id as string;
  mkdirSync(open, { recursive: true });
  await init(REPO, open, { public: true }, () => undefined);
  // the studio, with nothing of the experience's on its own disk
  const { buildApp } = await import('../../../apps/server/src/app.ts');
  const { runnerKey } = await import('../../../apps/server/src/agent/keys.ts');
  const dataDir = join(work, 'studio', 'data');
  const built = await buildApp({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    creationsDir: join(work, 'studio', 'creations'),
    webDir: join(work, 'studio', 'no-web'),
    install: 'checkout' as const,
    repoDir: REPO,
    networkMidi: null,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const at = built.app.server.address();
  base = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
  server = { close: () => built.app.close(), services: built.services };
  const started = await api<{ code: string }>('POST', '/api/agent/pairing', undefined, {
    'x-holo-runner-key': runnerKey(dataDir),
  });
  device = (await api<{ token: string }>('POST', '/api/agent/pair', { code: started.body.code, name: 'Desk' })).body
    .token;
}, 120_000);

afterAll(async () => {
  link?.stop();
  await server?.close();
  process.env = savedEnv;
  rmSync(work, { recursive: true, force: true });
});

describe('holo link', () => {
  it('is approved once, keeps its token outside the project, and shows the experience in the studio', async () => {
    link = await linkUp();
    const held = readLinks(linksJson)[base];
    expect(held?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(linksJson).mode & 0o777).toBe(0o600);
    // the token is nowhere in the experience: no file under it has it
    const token = held?.token ?? 'x';
    const holding = readdirSync(harbour, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .filter((f) => readFileSync(f).includes(token));
    expect(holding).toEqual([]);
    const list = await api<{ id: string; on?: string; connected?: boolean; layout: string }[]>('GET', '/api/creations');
    // the public one was set up before ids: it was given one as it was linked
    const openId = readManifest(open).id;
    expect(openId).toMatch(/^exp_/);
    expect(list.body).toEqual([
      expect.objectContaining({ id: creationId, on: 'work-laptop', connected: true, layout: 'private' }),
      expect.objectContaining({ id: openId, on: 'work-laptop', connected: true, layout: 'public' }),
    ]);
  }, 60_000);

  it('offers the experience again when its manifest changes, not only its songs (a new engine, a new title)', async () => {
    const before = readManifest(harbour);
    const engine = before.engine;
    if (!engine) throw new Error('no engine');
    type Listed = { id: string; title: string; engine: { label: string } | null };
    const listed = async () => (await api<Listed[]>('GET', '/api/creations')).body.find((c) => c.id === creationId);
    // as `holo update-engine` leaves it: another engine pinned, and no song touched
    writeManifest(harbour, { ...before, title: 'Harbour Lights', engine: { ...engine, version: '99.0.0' } });
    try {
      const seen = await until(async () => {
        const c = await listed();
        return c?.engine?.label.startsWith('99.0.0+') && c.title === 'Harbour Lights' ? c : undefined;
      }, 'the new engine and title in the studio');
      expect(seen.engine?.label).toMatch(/^99\.0\.0\+/);
    } finally {
      writeManifest(harbour, before);
    }
    await until(async () => ((await listed())?.title === before.title ? true : undefined), 'the title back');
  }, 60_000);

  it('writes a public experience’s song into its sessions folder, as the studio would on its own disk', async () => {
    const m = readManifest(open);
    const made = await api<{ path: string }>('POST', `/api/creations/${m.name}/songs`, { title: 'Swell', id: m.id });
    expect(made.status).toBe(201);
    expect(made.body.path).toBe('music/sessions/swell.holo.json');
    // a public experience's file says when it was sent (its history isn't HO[LO]'s)
    expect(JSON.parse(readFileSync(join(open, 'music/sessions/swell.holo.json'), 'utf8')).origin.sentAt).toBeTruthy();
  }, 60_000);

  it('writes a new song, its recordings and a Send into the experience’s .holo/, committed there', async () => {
    const name = readManifest(harbour).name;
    const made = await api<{ project: Project; path: string }>('POST', `/api/creations/${name}/songs`, {
      title: 'Theme',
      id: creationId,
    });
    expect(made.status).toBe(201);
    expect(made.body.path).toBe('.holo/sessions/theme.holo.json');
    const holo = join(harbour, '.holo');
    expect(sh(holo, 'log', '-1', '--format=%s')).toBe(`HO[LO]: send theme, from ${hostname()}`);
    const id = made.body.project.id;
    // a take recorded in the studio
    const up = await fetch(`${base}/api/projects/${id}/files?name=take.wav`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-holo-audio' },
      body: take,
    });
    const file = ((await up.json()) as { id: string }).id;
    const track = newAudioTrack('Take');
    const region = newRegion(0, PPQ * 2, 'take');
    region.audio = { file, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    const ops = [
      { op: 'addFile', file: { id: file, name: 'take.wav', seconds: 0.1, rate: 48000, channels: 1 } },
      { op: 'addTrack', track },
      { op: 'addRegion', track: track.id, region },
    ];
    expect((await api('POST', `/api/projects/${id}/ops`, { ops, author: 'test', label: 'a take' })).status).toBe(200);
    const sent = await api<{ ok: boolean; commit: string; on: string }>('POST', `/api/projects/${id}/send`);
    expect(sent.body).toMatchObject({ ok: true, on: 'work-laptop' });
    expect(sent.body.commit).toBe(sh(holo, 'rev-parse', 'HEAD'));
    expect(readFileSync(join(holo, 'sessions/theme.audio', `${file}.wav`))).toEqual(take);
    // the experience's own repository sees none of it
    expect(sh(harbour, 'status', '--porcelain')).not.toMatch(/\.holo/);
    // the same song again: nothing new to commit
    const again = await api<{ ok: boolean; commit?: string }>('POST', `/api/projects/${id}/send`);
    expect(again.body.ok).toBe(true);
    expect(again.body.commit).toBeUndefined();
    expect(sh(holo, 'rev-parse', 'HEAD')).toBe(sent.body.commit);

    // opened in the studio again, as a new song: its recording keeps its id
    const opened = await api<Project>('POST', `/api/creations/${name}/pieces/theme/open`, {
      id: creationId,
      mode: 'new',
    });
    expect(opened.status).toBe(200);
    expect(opened.body.id).not.toBe(id);
    expect(opened.body.files?.map((f) => f.id)).toEqual([file]);
    const got = await fetch(`${base}/api/projects/${opened.body.id}/files/${file}`);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(take);

    // changed in the experience meanwhile (its coding agent, say): the studio's Send asks which to keep
    const piece = join(holo, 'sessions/theme.holo.json');
    writeFileSync(piece, readFileSync(piece, 'utf8').replace('"Theme"', '"Theme (the app’s)"'));
    const stale = await api<{ changed?: boolean }>('POST', `/api/projects/${id}/send`);
    expect(stale.status).toBe(409);
    expect(stale.body.changed).toBe(true);
    expect(readFileSync(piece, 'utf8')).toContain('the app’s');
    // "Keep this one"
    expect((await api('POST', `/api/projects/${id}/send`, { force: true })).status).toBe(200);
    expect(readFileSync(piece, 'utf8')).not.toContain('the app’s');
    // the experience's git would take .holo/ in: the link refuses to write, and says why
    const ignore = join(harbour, '.gitignore');
    const kept = readFileSync(ignore, 'utf8');
    writeFileSync(ignore, '');
    const leak = await api<{ reason: string; error: string }>('POST', `/api/projects/${id}/send`, { force: true });
    expect(leak.body.reason).toBe('leak');
    writeFileSync(ignore, kept);
  }, 120_000);

  it('renders the song with the experience’s own engine, on the experience’s computer', async () => {
    const rows = await api<{ id: string; title: string }[]>('GET', '/api/projects');
    const id = rows.body.find((r) => r.title === 'Theme')?.id as string;
    const r = await api<{ id: string }>('POST', `/api/projects/${id}/render`);
    expect(r.status).toBe(200);
    const job = await until(
      async () => {
        const j = (await api<{ state: string; error: string | null }>('GET', `/api/renders/${r.body.id}`)).body;
        return j.state === 'done' || j.state === 'failed' ? j : undefined;
      },
      'render',
      90_000,
    );
    expect(job).toMatchObject({ state: 'done' });
    const song = (await api<Project>('GET', `/api/projects/${id}`)).body;
    expect(song.tracks[0]?.name).toMatch(/render$/);
  }, 120_000);

  it('waits while the link is away, and delivers when it is back', async () => {
    const name = readManifest(harbour).name;
    link?.stop();
    const linkId = readLinks(linksJson)[base]?.link as string;
    await until(() => (server?.services.live.linkConnected(linkId) ? undefined : true), 'link gone');
    const made = await api<{ waiting: boolean; note: string }>('POST', `/api/creations/${name}/songs`, {
      title: 'Away',
      id: creationId,
    });
    expect(made.status).toBe(202);
    expect(made.body.note).toMatch(/Kept to send: work-laptop is offline/);
    link = await linkUp();
    await until(() => {
      try {
        return readFileSync(join(harbour, '.holo/sessions/away.holo.json'), 'utf8');
      } catch {
        return undefined;
      }
    }, 'the waiting song');
    expect(sh(join(harbour, '.holo'), 'log', '-1', '--format=%s')).toBe(`HO[LO]: send away, from ${hostname()}`);
  }, 60_000);

  it('takes a piece out of the experience as its song goes to the bin (holo bin --from-experience), committed there', async () => {
    const rows = await api<{ id: string; title: string }[]>('GET', '/api/projects');
    const away = rows.body.find((r) => r.title === 'Away')?.id as string;
    const holoDir = join(harbour, '.holo');
    expect(existsSync(join(holoDir, 'sessions/away.holo.json'))).toBe(true);
    // not confirmed: nothing moves
    const unsure = await holo('bin', away, '--from-experience');
    expect(unsure.code).not.toBe(0);
    expect(unsure.out).toMatch(/add --confirm/);
    const r = await holo('bin', away, '--confirm', '--from-experience');
    expect(r.out).toContain('Moved "Away" to the bin.');
    expect(r.out).toMatch(/Removed away from harbour on work-laptop \([0-9a-f]{7} in its music's history\)/);
    expect(r.code).toBe(0);
    expect(existsSync(join(holoDir, 'sessions/away.holo.json'))).toBe(false);
    expect(sh(holoDir, 'log', '-1', '--format=%s')).toBe('HO[LO]: remove away');
    expect(sh(harbour, 'status', '--porcelain')).not.toMatch(/\.holo/);
    expect((await api('GET', `/api/projects/${away}`)).status).toBe(404);
  }, 60_000);

  /** How the studio says an experience of the laptop's stands. */
  const states = async () => {
    const r = await api<{ links: { creations: { title: string; state: string }[] }[] }>('GET', '/api/links');
    return Object.fromEntries((r.body.links[0]?.creations ?? []).map((c) => [c.title, c.state]));
  };

  it('shares every experience again when started for one of them, or for none', async () => {
    const titles = [readManifest(harbour).title, readManifest(open).title] as [string, string];
    for (const roots of [[harbour], []]) {
      link?.stop();
      const linkId = readLinks(linksJson)[base]?.link as string;
      await until(() => (server?.services.live.linkConnected(linkId) ? undefined : true), 'link gone');
      link = await linkUp(roots);
      const now = await states();
      expect(titles.map((t) => now[t])).toEqual(['connected', 'connected']);
    }
  }, 60_000);

  it('says when a folder moved, keeps sharing the others, and finds it at its new place', async () => {
    const title = readManifest(open).title;
    const other = readManifest(harbour).title;
    const moved = join(work, 'laptop', 'open-sea-moved');
    renameSync(open, moved);
    await until(async () => ((await states())[title] === 'missing' ? true : undefined), 'missing');
    expect((await states())[other]).toBe('connected');
    // `holo link` in the folder where it is now (the one running takes it up)
    const second = await startLink({
      base,
      roots: [moved],
      file: linksJson,
      name: 'work-laptop',
      log: () => undefined,
    });
    await second.ready;
    second.stop();
    await until(async () => ((await states())[title] === 'connected' ? true : undefined), 'found again');
    expect(Object.values(readLinks(linksJson)[base]?.folders ?? {}).map((f) => f.root)).toContain(moved);
    renameSync(moved, open);
    const back = await startLink({ base, roots: [open], file: linksJson, name: 'work-laptop', log: () => undefined });
    await back.ready;
    back.stop();
  }, 60_000);

  it('is stopped in the studio and shared again there, without touching this computer', async () => {
    const auth = { authorization: `Bearer ${device}` };
    const linkId = readLinks(linksJson)[base]?.link as string;
    const title = readManifest(harbour).title;
    const at = `/api/links/${linkId}/creations/${creationId}`;
    expect((await api('POST', `${at}/stop`, {}, auth)).status).toBe(200);
    expect((await states())[title]).toBe('stopped');
    expect((await api('POST', `${at}/share`, {}, auth)).status).toBe(200);
    await until(async () => ((await states())[title] === 'connected' ? true : undefined), 'shared again');
  }, 30_000);

  it('shares one no more from its own computer, by its title, the others staying', async () => {
    const title = readManifest(open).title;
    const other = readManifest(harbour).title;
    const said: string[] = [];
    expect(await stopSharing(linksJson, base, 'nothing like it', (l) => said.push(l))).toBe(1);
    expect(await stopSharing(linksJson, undefined, title, (l) => said.push(l))).toBe(0);
    expect(said.at(-1)).toMatch(/is no longer shared with/);
    await until(async () => ((await states())[title] === 'left' ? true : undefined), 'left');
    expect((await states())[other]).toBe('connected');
  }, 30_000);

  it('asks again for the same experiences once the studio unlinked this computer', async () => {
    const linkId = readLinks(linksJson)[base]?.link as string;
    expect((await api('DELETE', `/api/links/${linkId}`, undefined, { authorization: `Bearer ${device}` })).status).toBe(
      200,
    );
    await link?.done;
    expect(readLinks(linksJson)[base]?.token).toBe('');
    link = await linkUp([]);
    expect(await states()).toEqual({ [readManifest(harbour).title]: 'connected' });
  }, 60_000);

  it('stays connected in the background: takes up a folder added, moves to a new version, stops when asked', async () => {
    const auth = { authorization: `Bearer ${device}` };
    const list = async () =>
      (await api<{ links: { connected: boolean; stays: boolean }[] }>('GET', '/api/links', undefined, auth)).body
        .links[0];
    link?.stop();
    await until(async () => ((await list())?.connected === false ? true : undefined), 'link gone');
    let version = '1.0.0';
    const said: string[] = [];
    const keep = () =>
      keepLinks({
        file: linksJson,
        version: () => version,
        log: (l) => said.push(l),
        name: 'work-laptop',
        every: 50,
        lookEvery: 100,
      });
    let running = keep();
    await until(async () => ((await list())?.connected ? true : undefined), 'connected');
    expect(await list()).toMatchObject({ stays: true });
    await until(() => (keeperNow(linksJson)?.studios[base] ? true : undefined), 'said so');
    // a folder added by `holo link` elsewhere is shared without it being started again
    await joinStudio({ base, roots: [open], file: linksJson, name: 'work-laptop', log: () => undefined });
    const title = readManifest(open).title;
    await until(async () => ((await states())[title] === 'connected' ? true : undefined), 'the new folder');
    // HO[LO] updated here: it ends to be started again
    version = '1.1.0';
    expect(await running).toBe(AGAIN);
    expect(keeperNow(linksJson)).toBeNull();
    running = keep();
    await until(async () => ((await list())?.connected ? true : undefined), 'connected again');
    expect(await stopKeeper(linksJson)).toBe(true);
    expect(await running).toBe(0);
    await until(async () => ((await list())?.connected === false ? true : undefined), 'stopped');
    link = await linkUp([]);
  }, 60_000);

  it('makes its connection again when the studio stops answering, as after a sleep', async () => {
    // a studio that takes the link and answers one ping, then says nothing (its connection dead)
    // (the server's own ws)
    const { WebSocketServer } = createRequire(join(REPO, 'apps/server/src/app.ts'))('ws') as typeof import('ws');
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    let connections = 0;
    wss.on('connection', (ws) => {
      connections++;
      ws.on('message', (raw: Buffer) => {
        const m = JSON.parse(raw.toString()) as { type: string };
        if (m.type === 'hello') ws.send(JSON.stringify({ type: 'link-ok', link: 'lnk_x', stopped: [], pings: true }));
      });
    });
    await new Promise((r) => wss.once('listening', r));
    const at = `http://127.0.0.1:${(wss.address() as { port: number }).port}`;
    const file = join(work, 'laptop', 'data', 'quiet.json');
    writeFileSync(
      file,
      JSON.stringify({
        [at]: { token: 't', link: 'lnk_x', name: 'l', folders: { [creationId]: { root: harbour, title: 'Harbour' } } },
      }),
    );
    const quiet = await startLink({ base: at, roots: [], file, name: 'l', log: () => undefined, pingEvery: 50 });
    await quiet.ready;
    expect(quiet.connected()).toBe(true);
    await until(() => (connections > 1 ? true : undefined), 'a second connection');
    quiet.stop();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }, 30_000);

  it('is unlinked from the experience’s computer: the studio forgets it, and so does this one', async () => {
    expect(await unlink(linksJson, base, () => undefined)).toBe(0);
    expect(readLinks(linksJson)[base]).toBeUndefined();
    await link?.done;
    const list = await api<{ links: unknown[] }>('GET', '/api/links');
    expect(list.body.links).toEqual([]);
  }, 30_000);
});

describe('an experience pinned for the studio it is made in', () => {
  it('pins the commit the studio says its engine is at (holo init --for-studio), from a checkout that has it', async () => {
    const health = (await api<{ engine: { commit: string | null } }>('GET', '/api/health')).body;
    if (health.engine.commit) expect((await studioRef(REPO, base)).ref).toBe(health.engine.commit);
    // a studio on a commit this checkout hasn't got, or one that doesn't say: the fix is said
    const say = (engine: Record<string, unknown>) =>
      createServer((_req, res) => res.writeHead(200).end(JSON.stringify({ version: '9.9.9', engine })));
    for (const [engine, error] of [
      [{ commit: 'e'.repeat(40), label: '9.9.9+eeeeeee' }, /hasn't got the studio's engine.*git fetch/],
      [{ commit: null, label: '9.9.9+abcdef0' }, /doesn't say which commit.*--ref/],
    ] as const) {
      const stand = say(engine);
      await new Promise<void>((done) => stand.listen(0, '127.0.0.1', done));
      const at = stand.address();
      const url = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
      await expect(studioRef(REPO, url)).rejects.toThrow(error);
      await new Promise((done) => stand.close(done));
    }
  });

  it('pins from an installed copy only when its release’s engine is the studio’s', async () => {
    // an installed copy: no git, this checkout's engine files, and the engine its release shipped
    const copy = join(work, 'installed-copy');
    for (const p of [...CODE_PATHS, 'packs.lock.json']) cpSync(join(REPO, p), join(copy, p), { recursive: true });
    const shipped = join(copy, 'packages/music/shipped');
    mkdirSync(shipped, { recursive: true });
    writeFileSync(join(shipped, 'holo-music.mjs'), '// the renderer\n');
    const source = engineSource(copy);
    writeFileSync(
      join(shipped, 'engine.json'),
      JSON.stringify({
        format: 'holo-shipped-engine',
        version: 1,
        engine: { version: '0.1.0', source, commit: 'c'.repeat(40), date: null },
        catalog: {},
        packsAt: { repo: 'https://example.com/packs', commit: 'd'.repeat(40) },
        sha256: sha256(readFileSync(join(shipped, 'holo-music.mjs'))),
        commit: 'c'.repeat(40),
        node: process.versions.node,
      }),
    );
    for (const [studio, ok] of [
      [source, true],
      ['f'.repeat(64), false],
    ] as const) {
      const stand = createServer((_req, res) =>
        res
          .writeHead(200)
          .end(JSON.stringify({ version: '9.9.9', engine: { source: studio, commit: null, label: '9.9.9' } })),
      );
      await new Promise<void>((done) => stand.listen(0, '127.0.0.1', done));
      const at = stand.address();
      const url = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
      if (ok) expect((await studioRef(copy, url)).ref).toBeNull();
      else await expect(studioRef(copy, url)).rejects.toThrow(/another engine.*install HO\[LO\] 9\.9\.9 here/);
      await new Promise((done) => stand.close(done));
    }
  });

  it('says, when linking, how to pin an experience newer than the studio to the studio’s release', () => {
    const lines = engineFix(
      {
        creation: 'harbour',
        title: 'Harbour',
        engine: '0.22.0+1234567',
        studio: '0.21.8+abcdef0',
        version: '0.21.8',
        commit: 'a'.repeat(40),
      },
      'http://studio.example:47800',
      '/work/harbour',
    );
    expect(lines.join('\n')).toContain('newer than the studio');
    expect(lines.join('\n')).toContain(
      'holo update-engine /work/harbour --for-studio http://studio.example:47800 --older',
    );
    expect(lines.join('\n')).toContain(`--ref ${'a'.repeat(12)}`);
    expect(lines.join('\n')).toContain('installed HO[LO] 0.21.8');
  });
});
