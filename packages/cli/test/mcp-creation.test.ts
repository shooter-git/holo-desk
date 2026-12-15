/**
 * `holo mcp --creation`'s own tools, on the experience's computer, against a real HO[LO] that has nothing of
 * the experience on its own disk (#547, section 1b): pieces made, sent, pulled into another HO[LO] (their
 * recordings keeping their ids), renamed and removed in the experience's folder, with the guards, the
 * base-hash check, the version guard and one commit each; the studio's record of each piece kept in step,
 * so a Send through a link afterwards finds the file as the song left it; the build with the pinned
 * Node.js; the private history pulled.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type Message } from '@holo/agent';
import { fileSha, writePiece } from '@holo/agent/creation-files';
import { encodeWav } from '@holo/engine';
import { readManifest } from '@holo/music';
import type { Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { init } from '../src/experience.ts';
import { creationAt, holoMcp, type McpOptions } from '../src/mcp.ts';
import { musicSend, readCreation } from '../src/music-send.ts';
import { nodePlaces, pinnedNode } from '../src/pinned-node.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const work = mkdtempSync(join(tmpdir(), 'holo-mcp-creation-'));
/** The experience (a game), on "the laptop": its music private, in .holo/. */
const harbour = join(work, 'laptop', 'harbour');
/** A second experience (a film), its music public (kept with the project). */
const open = join(work, 'laptop', 'open-sea');
const savedEnv = { ...process.env };
const take = Buffer.from(encodeWav([new Float32Array(4800).fill(0.25)], 48000, 'pcm24'));

const sh = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();

interface Studio {
  base: string;
  close: () => Promise<void>;
}
let studio: Studio;
/** Another HO[LO], for a piece pulled into a different one. */
let other: Studio;

async function startStudio(name: string): Promise<Studio> {
  const { buildApp } = await import('../../../apps/server/src/app.ts');
  const built = await buildApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: join(work, name, 'data'),
    // its own creations folder, without the experiences: they're on the laptop
    creationsDir: join(work, name, 'creations'),
    webDir: join(work, name, 'no-web'),
    install: 'checkout' as const,
    repoDir: REPO,
    networkMidi: null,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  return {
    base: `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`,
    close: () => built.app.close(),
  };
}

async function api<T = Record<string, unknown>>(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  return (await res.json()) as T;
}

beforeAll(async () => {
  const empty = join(work, 'gitconfig');
  writeFileSync(empty, '');
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  mkdirSync(harbour, { recursive: true });
  sh(harbour, 'init', '-q', '-b', 'main');
  // (git here knows no one: the experience's commits are by the --author it was set up with)
  await init(REPO, harbour, { private: true, author: 'Test Writer <test@example.com>', noLfs: true }, () => undefined);
  mkdirSync(open, { recursive: true });
  await init(REPO, open, { public: true }, () => undefined);
  studio = await startStudio('studio');
  other = await startStudio('other');
}, 120_000);

afterAll(async () => {
  await studio?.close();
  await other?.close();
  process.env = savedEnv;
  rmSync(work, { recursive: true, force: true });
});

type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

/** `holo mcp --creation DIR` in process, started by "Codex". */
async function client(dir: string, o: Partial<McpOptions> = {}) {
  const notes: Message[] = [];
  const server = createServer({
    ...holoMcp({ base: studio.base, creation: creationAt(dir), every: 0, ...o }),
    notify: (m) => notes.push(m),
  });
  let n = 0;
  const ask = async (method: string, params?: unknown) =>
    (await server.handle(
      JSON.stringify({ jsonrpc: '2.0', id: ++n, method, ...(params !== undefined ? { params } : {}) }),
    )) as Message;
  await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'codex-mcp-client', version: '1' } });
  const tool = async (name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) =>
    (await ask('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result as CallResult;
  const say = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    expect(r.isError, `${name}: ${r.content[0]?.text}`).toBeUndefined();
    return r.content[0]?.text ?? '';
  };
  const refused = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    expect(r.isError, `${name}: ${r.content[0]?.text}`).toBe(true);
    return r.content[0]?.text ?? '';
  };
  return { ask, tool, say, refused, notes };
}

const sessions = (dir: string) =>
  existsSync(join(dir, '.holo')) ? join(dir, '.holo', 'sessions') : join(dir, 'music', 'sessions');
const log = (dir: string) => sh(join(dir, '.holo'), 'log', '--format=%s');
const idOf = (text: string) => /\[(prj_\w+)\]/.exec(text)?.[1] as string;

describe('holo mcp --creation: the experience’s pieces, on the experience’s computer', () => {
  let song = '';

  it('makes a piece: a song in the studio, its file in the experience’s folder, one commit, the studio’s record in step', async () => {
    const c = await client(harbour);
    const made = await c.say('piece_new', { title: 'Forest Explore', piece: 'forest' });
    expect(made).toMatch(
      /^Made "Forest Explore" \[prj_\w+\] for Harbour: \.holo\/sessions\/forest\.holo\.json \([0-9a-f]{7}\)\./,
    );
    song = idOf(made);
    const file = join(sessions(harbour), 'forest.holo.json');
    expect(existsSync(file)).toBe(true);
    expect(log(harbour).split('\n')[0]).toBe('HO[LO]: new forest, from Codex');
    // the studio knows it as the experience's, by its id, and the file as it has it
    const id = readManifest(harbour).id;
    const link = await api<{ creationId: string; base: string }>(studio.base, 'GET', `/api/projects/${song}/creation`);
    expect(link).toMatchObject({ creationId: id, base: fileSha(file) });
    const rows = await api<{ id: string; creation: string; piece: string; creationId: string }[]>(
      studio.base,
      'GET',
      '/api/projects',
    );
    expect(rows.find((r) => r.id === song)).toMatchObject({ creation: 'harbour', piece: 'forest', creationId: id });
    expect(await c.say('songs_list')).toContain(`${song}  "Forest Explore"  (harbour/forest)`);
    // the folder's name taken: the next from the same title gets another
    expect(await c.say('piece_new', { title: 'Forest Explore' })).toContain('forest-explore');
    expect(await c.refused('piece_new', { title: 'Again', piece: 'forest' })).toBe(
      'Harbour has a song "forest" already',
    );
    expect(await c.refused('piece_new', { title: 'Out', piece: '../out' })).toContain("can't be a piece's name");
  });

  it('says when a piece is written but git could not commit it', async () => {
    const lost = join(work, 'laptop', 'lost-cove');
    mkdirSync(lost, { recursive: true });
    sh(lost, 'init', '-q', '-b', 'main');
    await init(REPO, lost, { private: true, author: 'Test Writer <test@example.com>', noLfs: true }, () => undefined);
    // a copy whose git knows no one (cloned here with no identity of its own, say)
    sh(join(lost, '.holo'), 'config', '--unset', 'user.name');
    const c = await client(lost);
    const made = await c.say('piece_new', { title: 'Cove', piece: 'cove' });
    expect(made).toMatch(/^Made "Cove" \[prj_\w+\] for Lost Cove: \.holo\/sessions\/cove\.holo\.json\. /);
    expect(made).toContain(
      "Not committed: git doesn't know who you are; set user.name and user.email, then commit .holo/.",
    );
    expect(log(lost)).toBe('HO[LO]: set up the music of Lost Cove');
  });

  it('sends a song as the server’s own writer writes it, its recordings by id, and keeps the base in step', async () => {
    const c = await client(harbour);
    await c.say('song_use', { song });
    await c.say('track_add', { name: 'Harp', instrument: 'synth:Soft Keys' });
    await c.say('notes_write', { track: 'Harp', at: '1', notes: 'D4:1 F4:1 A4:2' });
    // a recording brought in from a file in the experience's folder: an audio track, kept by the studio under its id
    writeFileSync(join(harbour, 'take.wav'), take);
    expect(await c.say('import', { attachment: 'take.wav' })).toContain('take.wav');
    rmSync(join(harbour, 'take.wav'));
    const rec = (await api<Project>(studio.base, 'GET', `/api/projects/${song}`)).files?.[0] as { id: string };
    const sent = await c.say('piece_send');
    expect(sent).toMatch(/^Sent "Forest Explore" into Harbour: \.holo\/sessions\/forest\.holo\.json \([0-9a-f]{7}\)\./);
    expect(log(harbour).split('\n')[0]).toBe('HO[LO]: send forest, from Codex');
    const file = join(sessions(harbour), 'forest.holo.json');
    expect(readdirSync(join(sessions(harbour), 'forest.audio'))).toEqual([`${rec.id}.wav`]);
    // byte for byte what the server's own writer (writePiece) makes of the song
    const now = await api<Project>(studio.base, 'GET', `/api/projects/${song}`);
    const scratch = join(work, 'scratch');
    writePiece({ sessions: scratch, piece: 'forest', project: now, stamp: false });
    expect(readFileSync(file)).toEqual(readFileSync(join(scratch, 'forest.holo.json')));
    expect((await api<{ base: string }>(studio.base, 'GET', `/api/projects/${song}/creation`)).base).toBe(
      fileSha(file),
    );
    // sent again unchanged: nothing written, nothing committed
    const before = log(harbour);
    await c.say('piece_send');
    expect(log(harbour)).toBe(before);
  });

  it('lets a Send through a link afterwards go in, as the song left the file (no wrong "changed")', async () => {
    const link = await api<{ creationId: string; base: string }>(studio.base, 'GET', `/api/projects/${song}/creation`);
    // changed in the studio since
    const c = await client(harbour);
    await c.say('song_use', { song });
    await c.say('song_set', { tempo: 96 });
    const found = readCreation(harbour);
    if (!found) throw new Error('no creation');
    const r = await musicSend(
      {
        id: 'snd_link',
        project: song,
        creation: 'harbour',
        creationId: link.creationId,
        piece: 'forest',
        base: link.base,
      },
      { base: studio.base, linked: () => found, log: () => undefined },
    );
    expect(r, JSON.stringify(r)).toMatchObject({ type: 'music-done' });
  });

  it('refuses to write over a file that changed since the song last had it, unless told to keep this one', async () => {
    const c = await client(harbour);
    const file = join(sessions(harbour), 'forest.holo.json');
    // another studio's Send, by hand here
    const text = readFileSync(file, 'utf8').replace('"Forest Explore"', '"Forest Explore (theirs)"');
    writeFileSync(file, text);
    sh(join(harbour, '.holo'), 'commit', '-qam', 'theirs');
    await c.say('song_use', { song });
    expect(await c.refused('piece_send')).toMatch(/^forest changed in Harbour since this song last had it/);
    expect(readFileSync(file, 'utf8')).toBe(text);
    await c.say('piece_send', { force: true });
    expect(readFileSync(file, 'utf8')).not.toContain('(theirs)');
  });

  it('pulls a piece into another HO[LO]: its recordings keep their ids, and are sent once', async () => {
    const c = await client(harbour, { base: other.base });
    const pulled = await c.say('piece_pull', { piece: 'forest' });
    expect(pulled).toMatch(/^Brought forest in from Harbour as "Forest Explore" \[prj_\w+\], with 1 recording sent\./);
    const there = idOf(pulled);
    const p = await api<Project>(other.base, 'GET', `/api/projects/${there}`);
    const file = join(sessions(harbour), 'forest.holo.json');
    const rec = readdirSync(join(sessions(harbour), 'forest.audio'))[0]?.replace(/\..*$/, '') as string;
    expect(p.files?.map((f) => f.id)).toEqual([rec]);
    const audio = await fetch(`${other.base}/api/projects/${there}/files/${rec}`);
    expect(Buffer.from(await audio.arrayBuffer())).toEqual(
      readFileSync(join(sessions(harbour), 'forest.audio', `${rec}.wav`)),
    );
    expect(await api(other.base, 'GET', `/api/projects/${there}/creation`)).toMatchObject({
      creationId: readManifest(harbour).id,
      base: fileSha(file),
    });
    // again: the same song, its recording there already
    const again = await c.say('piece_pull', { piece: 'forest' });
    expect(again).toContain(`[${there}], replacing the song it was open as, its recordings there already`);
    expect(await c.refused('piece_pull', { piece: 'nowhere' })).toContain('Harbour has no piece "nowhere"');
  });

  it('renames and removes a piece, a commit each, the studio’s song following the new name', async () => {
    const c = await client(harbour);
    const renamed = await c.say('piece_rename', { piece: 'forest', to: 'forest_explore' });
    expect(renamed).toMatch(
      /^Renamed forest to forest_explore \([0-9a-f]{7}\)\.\nThe song in HO\[LO\] \[prj_\w+\] is forest_explore too\.$/,
    );
    expect(existsSync(join(sessions(harbour), 'forest_explore.holo.json'))).toBe(true);
    expect(existsSync(join(sessions(harbour), 'forest_explore.audio'))).toBe(true);
    expect((await api<Project>(studio.base, 'GET', `/api/projects/${song}`)).origin?.piece).toBe('forest_explore');
    expect(log(harbour).split('\n')[0]).toBe('HO[LO]: rename forest to forest_explore');
    expect(await c.refused('piece_remove', { piece: 'forest-explore' })).toContain('needs "confirm": true');
    expect(await c.say('piece_remove', { piece: 'forest-explore', confirm: true })).toMatch(/^Removed forest-explore/);
    expect(log(harbour).split('\n')[0]).toBe('HO[LO]: remove forest-explore');
  });

  it('says how the experience stands, and what would let its sources out', async () => {
    const c = await client(harbour);
    const status = await c.say('creation_status');
    expect(status).toContain('Harbour (harbour, id exp_');
    expect(status).toContain('private music, its sources in .holo/');
    expect(status).toContain(`Builds with Node.js ${process.versions.node}: here`);
    expect(status).toMatch(/forest_explore: "Forest Explore", in step with prj_\w+; not built yet/);
    const check = await c.say('creation_check');
    expect(check).toContain('Harbour: private music');
    expect(check).toContain('Nothing would let its sources out.');
    // the manifest, as a resource
    const m = (await c.ask('resources/read', { uri: 'holo://creation/manifest' })).result as {
      contents: { text: string; mimeType: string }[];
    };
    expect(JSON.parse(m.contents[0]?.text ?? '{}')).toMatchObject({ name: 'harbour', layout: 'private' });
  });

  it('builds the experience’s music with its pinned engine and Node.js, waiting with progress', async () => {
    const c = await client(harbour);
    const building = c.tool('creation_build', {}, { progressToken: 'b1' });
    // while it builds, the experience's status says so, not "built"
    const status = await c.say('creation_status');
    expect(status).toContain('forest_explore: "Forest Explore", ');
    expect(status).toContain('a build is under way (creation_build waits for it)');
    const r = await building;
    expect(r.isError, r.content[0]?.text).toBeUndefined();
    expect(existsSync(join(harbour, 'assets', 'music', 'forest_explore.wav'))).toBe(true);
    expect(c.notes.length).toBeGreaterThan(0);
    expect((c.notes[0]?.params as { message: string } | undefined)?.message).toMatch(/^build: /);
    // its answer says what it wrote
    expect(r.content[0]?.text).toMatch(
      /\nWrote into assets\/music\/: (README\.md, )?forest_explore\.cues\.json, forest_explore\.wav\.$/,
    );
    expect(await c.say('creation_status')).toMatch(/forest_explore: "Forest Explore", [^\n]*; built\n/);
    // nothing to build: nothing written, and none said
    expect(await c.say('creation_build')).not.toContain('Wrote into');
  }, 120_000);

  it('never builds with another Node.js unasked, and says how to get the pinned one', async () => {
    const file = join(open, 'holo.creation.json');
    const was = readFileSync(file, 'utf8');
    const m = JSON.parse(was) as { engine: { node: string } };
    writeFileSync(file, JSON.stringify({ ...m, engine: { ...m.engine, node: '4.0.1' } }, null, 2));
    try {
      const c = await client(open);
      const said = await c.refused('creation_build');
      expect(said).toContain('builds with Node.js 4.0.1 exactly');
      expect(said).toContain('nvm install 4.0.1 (or fnm install 4.0.1, or volta install node@4.0.1)');
      expect(said).toContain('"any_node": true');
    } finally {
      writeFileSync(file, was);
    }
    expect(pinnedNode(process.versions.node)).toBe(process.execPath);
    expect(pinnedNode('4.0.1', { home: join(work, 'nobody') })).toBeNull();
    expect(nodePlaces('22.1.0', {}, '/h/me', 'linux')).toEqual(
      expect.arrayContaining([
        '/h/me/.nvm/versions/node/v22.1.0/bin/node',
        '/h/me/.local/share/fnm/node-versions/v22.1.0/installation/bin/node',
        '/h/me/.volta/tools/image/node/22.1.0/bin/node',
      ]),
    );
  });

  it('asks a pinned engine for no layers it would leave out, and names holo update-engine', async () => {
    const file = join(open, 'holo.creation.json');
    const was = readFileSync(file, 'utf8');
    const m = JSON.parse(was) as { engine: { file: string; sha256: string }; build: Record<string, unknown> };
    const pin = join(open, m.engine.file);
    const pinned = readFileSync(pin);
    // an engine pinned before layers: it says no "reads", and writes no cues
    const old = Buffer.from('if (process.argv[2] === \'version\') console.log(\'{"version": "0.1.0"}\');\n');
    writeFileSync(pin, old);
    writeFileSync(
      file,
      JSON.stringify({
        ...m,
        engine: { ...m.engine, sha256: createHash('sha256').update(old).digest('hex') },
        build: { ...m.build, stems: 'stacks' },
      }),
    );
    try {
      const c = await client(open);
      expect(await c.refused('creation_build')).toBe(
        "Open Sea's build asks for layers (\"stems\"), which its pinned engine doesn't make (it's older than they are). holo update-engine pins one that does: it changes what the project builds, so it's the user's choice.",
      );
    } finally {
      writeFileSync(pin, pinned);
      writeFileSync(file, was);
    }
  });

  it('refuses to send into an experience whose engine is newer than the studio plays', async () => {
    const file = join(open, 'holo.creation.json');
    const was = readFileSync(file, 'utf8');
    const m = JSON.parse(was) as { engine: Record<string, unknown> };
    writeFileSync(
      file,
      JSON.stringify({
        ...m,
        engine: { ...m.engine, source: 'f'.repeat(64), code: 'e'.repeat(64), date: '2099-01-01T00:00:00Z' },
      }),
    );
    try {
      const c = await client(open);
      const said = await c.refused('piece_new', { title: 'Too New' });
      expect(said).toContain("Open Sea's engine is newer than the one HO[LO] at");
      expect(said).toContain('--for-studio');
      expect(existsSync(join(open, 'music', 'sessions', 'too-new.holo.json'))).toBe(false);
    } finally {
      writeFileSync(file, was);
    }
  });

  it('writes a public experience’s pieces with the send stamp, as the server does at the same moment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
    try {
      const c = await client(open);
      const made = await c.say('piece_new', { title: 'Sea Theme', piece: 'sea' });
      const now = await api<Project>(studio.base, 'GET', `/api/projects/${idOf(made)}`);
      const scratch = join(work, 'scratch-public');
      writePiece({ sessions: scratch, piece: 'sea', project: now });
      const file = join(open, 'music', 'sessions', 'sea.holo.json');
      expect(readFileSync(file)).toEqual(readFileSync(join(scratch, 'sea.holo.json')));
      expect(readFileSync(file, 'utf8')).toContain('"sentAt": "2026-12-14T12:00:00.000Z"');
      expect(await c.refused('creation_pull')).toContain("Open Sea's music is kept with the project");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pulls the private history's new music, moving forward only, and says which pieces changed", async () => {
    // a remote, and a teammate's clone that sends a new version of a piece
    const remote = join(work, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', remote]);
    const holo = join(harbour, '.holo');
    sh(holo, 'remote', 'add', 'origin', remote);
    sh(holo, 'push', '-q', '-u', 'origin', 'HEAD');
    const mate = join(work, 'mate');
    execFileSync('git', ['clone', '-q', '-b', sh(holo, 'rev-parse', '--abbrev-ref', 'HEAD'), remote, mate]);
    const piece = readdirSync(join(mate, 'sessions')).find((f) => f.endsWith('.holo.json')) as string;
    writeFileSync(
      join(mate, 'sessions', piece),
      readFileSync(join(mate, 'sessions', piece), 'utf8').replace('"Forest Explore"', '"Forest Explore, faster"'),
    );
    sh(mate, 'commit', '-qam', 'faster');
    sh(mate, 'push', '-q');
    const c = await client(harbour);
    const said = await c.say('creation_pull');
    expect(said).toContain('Brought in 1 commit(s).');
    expect(said).toContain(
      `Songs that changed: ${piece.replace('.holo.json', '')}. piece_pull brings each into the studio.`,
    );
    expect(
      createHash('sha256')
        .update(readFileSync(join(sessions(harbour), piece)))
        .digest('hex'),
    ).toBe(
      createHash('sha256')
        .update(readFileSync(join(mate, 'sessions', piece)))
        .digest('hex'),
    );
    expect(await c.say('creation_pull')).toBe('Already up to date.');
  });
});
