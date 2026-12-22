/**
 * `holo mcp` in process, against a stand-in for HO[LO]'s routes: the protocol as an app sees it, which
 * song the tools are on, a creation's confinement (songs and files), --read-only, progress on long
 * calls, the resources, and who the changes are by.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttp, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Message, PROTOCOL_VERSIONS } from '@holo/agent';
import { applyOps, describeProject, newProject, newRegion, newTrack, type Op, type Project } from '@holo/session';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TERMINAL_WORDS } from '../../../apps/server/src/agent/measure/terminal.ts';
import { type Creation, creationAt, holoMcp, type McpOptions, mcpWords } from '../src/mcp.ts';
import { newSongWords } from '../src/mcp-creation.ts';

const BAR = 3840;

// ---- a stand-in for HO[LO] ----

interface Song {
  project: Project;
  creation: string | null;
  /** The creation's id, as the host knows it (none: a song from before ids). */
  creationId?: string | null;
  piece: string | null;
  modified: string;
}

const songs = new Map<string, Song>();
const seen: { method: string; path: string; body: unknown }[] = [];
let studio = true;
let open: string | null = null;
/** What measuring answers, a call at a time (the last one again after); a string is a refusal. */
let measuring: unknown[] = [];
/** How many times a stems job is asked about before it's done. */
let stemPolls = 0;
let http: HttpServer;
let base = '';
const work = mkdtempSync(join(tmpdir(), 'holo-mcp-cli-'));

function song(
  id: string,
  title: string,
  creation: string | null,
  piece: string | null,
  modified: string,
  creationId: string | null = null,
): Song {
  const p = { ...newProject(title), id };
  const keys = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: `trk_${id}` };
  keys.regions = [{ ...newRegion(0, BAR, 'A'), id: `rgn_${id}`, notes: [{ t: 0, d: 960, p: 60, v: 90 }] }];
  p.tracks = [keys];
  return { project: p, creation, piece, modified, creationId };
}

function reset() {
  songs.clear();
  for (const s of [
    song('prj_mine', 'My Song', null, null, '2026-12-14T10:00:00Z'),
    song('prj_forest', 'Forest', 'ferry', 'forest', '2026-12-13T10:00:00Z', 'exp_ferry'),
    song('prj_desert', 'Desert', 'other', 'desert', '2026-12-12T10:00:00Z', 'exp_other'),
    // (a song of the experience from before ids: the host knows its creation by name alone)
    song('prj_combat', 'Combat', 'ferry', 'combat', '2026-12-11T10:00:00Z'),
    // (another experience of the same name, on another computer)
    song('prj_twin', 'Twin', 'ferry', 'twin', '2026-12-10T10:00:00Z', 'exp_twin'),
  ])
    songs.set(s.project.id, s);
  seen.length = 0;
  studio = true;
  open = null;
  measuring = [];
  stemPolls = 0;
}

const row = (s: Song) => ({
  id: s.project.id,
  title: s.project.title,
  modified: s.modified,
  creation: s.creation,
  piece: s.piece,
  creationId: s.creationId ?? null,
});

const mix = {
  kind: 'mix',
  source: 'render',
  tick: 0,
  end: BAR * 8,
  loudness: {
    seconds: 16,
    integrated: -14.2,
    momentaryMax: -9.8,
    shortTermMax: -11.6,
    range: 5.3,
    truePeak: 0.4,
    samplePeak: 0,
    over: 211,
    overRuns: 9,
  },
  sections: [],
  octaves: [-40, -22, -20, -21, -24, -26, -29, -33, -38, -50],
  tilt: -3.2,
  errors: [],
};

beforeAll(async () => {
  http = createHttp((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const body = raw && (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw) : raw || undefined;
      const url = new URL(req.url ?? '', 'http://x');
      const path = url.pathname;
      const method = req.method ?? '';
      seen.push({ method, path, body });
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const text = (value: string) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(value);
      };
      if (path === '/api/levels') {
        const ids = method === 'GET' ? (url.searchParams.get('songs') ?? '').split(',') : body.songs;
        const rows = ids.map((id: string) => ({
          id,
          title: songs.get(id)?.project.title,
          artist: null,
          album: null,
          creation: songs.get(id)?.creation,
          finish: null,
          levels: null,
          stale: false,
          state: 'waiting',
        }));
        return send(200, { rows });
      }
      const made = (s: Song) => {
        songs.set(s.project.id, s);
        return s;
      };
      if (method === 'GET' && path === '/api/projects')
        return send(200, [...songs.values()].sort((a, b) => b.modified.localeCompare(a.modified)).map(row));
      if (method === 'POST' && path === '/api/projects') {
        const s = made(
          song(`prj_new${songs.size}`, (body as { title: string }).title, null, null, '2026-12-15T00:00:00Z'),
        );
        return send(201, s.project);
      }
      const creation = /^\/api\/creations\/([^/]+)\/songs$/.exec(path);
      if (method === 'POST' && creation) {
        const b = body as { title: string; piece?: string };
        const piece = b.piece ?? b.title.toLowerCase().replace(/\W+/g, '-');
        const s = made(song(`prj_new${songs.size}`, b.title, creation[1] as string, piece, '2026-12-15T00:00:00Z'));
        return send(201, { project: { ...s.project, origin: { creation: creation[1], piece } }, path: 'x' });
      }
      const m = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(path);
      if (m) {
        const s = songs.get(m[1] as string);
        if (!s) return send(404, { error: 'No such project' });
        const rest = m[2] ?? '';
        if (method === 'GET' && rest === '') return send(200, s.project);
        if (method === 'GET' && rest === '/describe') return text(describeProject(s.project));
        if (method === 'POST' && rest === '/ops') {
          s.project = applyOps(s.project, (body as { ops: Op[] }).ops);
          s.project.revision += 1;
          return send(200, { via: 'saved', revision: s.project.revision });
        }
        if (rest === '/measure' || rest.startsWith('/measure/')) {
          const answer = measuring.length > 1 ? measuring.shift() : measuring[0];
          // (a refusal, as HO[LO] words it for the command line)
          if (typeof answer === 'string') return send(400, { error: answer });
          return send(200, answer);
        }
        if (method === 'POST' && rest === '/bounces/host') return send(200, { id: 'bnc_1' });
      }
      if (method === 'GET' && path === '/api/bounce-jobs/bnc_1') {
        stemPolls++;
        if (stemPolls < 3) return send(200, { state: 'running', line: `Rendering ${stemPolls}`, error: null });
        return send(200, {
          state: 'done',
          line: '',
          error: null,
          file: 'stems.zip',
          url: '/api/zip/stems.zip',
          path: '/host/bounces/stems.zip',
        });
      }
      if (method === 'GET' && path === '/api/zip/stems.zip') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        return res.end('PK-the-zip');
      }
      if (method === 'GET' && path === '/api/live/state')
        return send(200, {
          editor: studio,
          state: studio
            ? {
                project: open,
                tick: 0,
                playing: false,
                recording: false,
                bpm: 120,
                selection: { track: null, regions: [], notes: 0 },
                cycle: { on: false, start: 0, end: 0 },
                middleC: 'C4',
              }
            : null,
          peers: [],
        });
      if (method === 'POST' && path === '/api/live/open') {
        if (!studio) return send(409, { error: 'No studio is open' });
        open = (body as { project: string }).project;
        return send(200, { ok: true });
      }
      if (method === 'POST' && path === '/api/live/transport') return send(200, { ok: true });
      return send(404, { error: `Not found: ${method} ${path}` });
    });
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(() => {
  http?.close();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(reset);

// ---- talking to it ----

type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

function client(o: Partial<McpOptions> = {}) {
  const notes: Message[] = [];
  const server = createServer({ ...holoMcp({ base, every: 0, ...o }), notify: (m) => notes.push(m) });
  let n = 0;
  const ask = async (method: string, params?: unknown) =>
    (await server.handle(
      JSON.stringify({ jsonrpc: '2.0', id: ++n, method, ...(params !== undefined ? { params } : {}) }),
    )) as Message;
  const tool = async (name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) =>
    (await ask('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result as CallResult;
  const say = async (name: string, args: Record<string, unknown> = {}) =>
    (await tool(name, args)).content[0]?.text ?? '';
  return { server, ask, tool, say, notes };
}

const opsTo = () => seen.filter((s) => s.method === 'POST' && s.path.endsWith('/ops')).map((s) => s.path.split('/')[3]);

/** An experience's folder, its manifest at its root or in its .holo/. */
function experience(dir: string, name = 'ferry', inHolo = false): Creation {
  const root = join(work, dir);
  mkdirSync(inHolo ? join(root, '.holo') : root, { recursive: true });
  writeFileSync(
    join(root, inHolo ? '.holo/holo.creation.json' : 'holo.creation.json'),
    JSON.stringify({
      format: 'holo-creation',
      version: 1,
      id: `exp_${name}`,
      name,
      title: 'Night Ferry',
      sessions: 'music/sessions',
    }),
  );
  return creationAt(root);
}

// ---- the protocol ----

describe('holo mcp: the protocol', () => {
  it('starts with each protocol version, and says it has tools and resources', async () => {
    const { ask } = client();
    for (const v of PROTOCOL_VERSIONS) {
      const a = (await ask('initialize', { protocolVersion: v, capabilities: {} })).result as Record<string, unknown>;
      expect(a.protocolVersion).toBe(v);
      expect(a.capabilities).toEqual({
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      });
      expect(a.serverInfo).toEqual({ name: 'holo', version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
      expect(a.instructions).toContain('song_use');
    }
    const other = (await ask('initialize', { protocolVersion: '2099-01-01' })).result as { protocolVersion: string };
    expect(other.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
  });

  it('answers ping, a batch, an unknown method and garbage', async () => {
    const { server, ask } = client();
    expect((await ask('ping')).result).toEqual({});
    const batch = (await server.handle(
      JSON.stringify([
        { jsonrpc: '2.0', id: 'a', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
        { jsonrpc: '2.0', id: 'c', method: 'prompts/list' },
      ]),
    )) as Message[];
    expect(batch.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect((batch[1]?.result as { tools: unknown[] } | undefined)?.tools.length).toBeGreaterThan(40);
    expect(batch[2]?.error).toEqual({ code: -32601, message: 'Method not found: prompts/list' });
    expect(await server.handle('{nope')).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
  });

  it('lists its tools with well-formed schemas', async () => {
    const tools = (
      (await client().ask('tools/list')).result as {
        tools: { name: string; description: string; inputSchema: Record<string, unknown> }[];
      }
    ).tools;
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z][a-z0-9_]{0,40}$/);
      expect(t.description.length, t.name).toBeGreaterThan(40);
      const s = t.inputSchema as {
        type: string;
        properties: Record<string, { description?: string }>;
        required?: string[];
        additionalProperties: boolean;
      };
      expect(s.type).toBe('object');
      expect(s.additionalProperties).toBe(false);
      for (const r of s.required ?? []) expect(Object.keys(s.properties)).toContain(r);
      for (const [name, p] of Object.entries(s.properties))
        expect(typeof p.description, `${t.name}.${name}`).toBe('string');
    }
    expect(tools.find((t) => t.name === 'notes_write')?.description).toContain('Middle C (MIDI 60) is C4');
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['songs_list', 'song_use', 'stems']));
  });

  it('calls a tool, and answers bad arguments and failures as tool errors', async () => {
    const { tool } = client();
    const ok = await tool('song_show');
    expect(ok.isError).toBeUndefined();
    expect(ok.content[0]?.text).toContain('"My Song"');
    const bad = await tool('notes_write', { track: 'Keys', colour: 1 });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]?.text).toContain('Unknown field "colour"');
    const wrong = await tool('notes_show', { track: 'Violin' });
    expect(wrong).toEqual({
      content: [{ type: 'text', text: 'No track "Violin". The tracks: "Keys"' }],
      isError: true,
    });
    // a new song from a request is song_new's here
    expect((await tool('song_set', { new: true, title: 'Rain' })).content[0]?.text).toContain('Unknown field "new"');
  });

  it("says where a change went, as holo's commands do", async () => {
    const { say } = client({ song: 'prj_mine' });
    expect(await say('notes_write', { track: 'Keys', at: '2', notes: 'C4:2 E4:2' })).toBe(
      'Wrote 2 notes on Keys, bar 2. Saved, revision 1.',
    );
    expect(opsTo()).toEqual(['prj_mine']);
  });
});

// ---- which song ----

describe('holo mcp: which song the tools are on', () => {
  it("is the open studio's, else the newest; --song binds one", async () => {
    expect(await client().say('song_show')).toContain('"My Song"');
    open = 'prj_desert';
    expect(await client().say('song_show')).toContain('"Desert"');
    studio = false;
    expect(await client().say('song_show')).toContain('"My Song"');
    studio = true;
    expect(await client({ song: 'prj_combat' }).say('song_show')).toContain('"Combat"');
  });

  it('switches with song_use (by id or title), song_open and song_new, for every call after', async () => {
    const c = client();
    expect(await c.say('song_use', { song: 'forest' })).toBe(
      'The tools work on "Forest" [prj_forest] now. It is not open in the studio: song_open opens it there.',
    );
    expect(await c.say('song_show')).toContain('"Forest"');
    // the studio opening another song doesn't move them
    open = 'prj_desert';
    expect(await c.say('song_show')).toContain('"Forest"');
    expect(await c.say('song_open', { song: 'prj_combat' })).toBe(
      'Opened "Combat" [prj_combat] in the studio; the tools work on it.',
    );
    expect(open).toBe('prj_combat');
    expect(await c.say('song_show')).toContain('"Combat"');
    const made = await c.say('song_new', { title: 'Rain' });
    expect(made).toMatch(/^Made "Rain" \[prj_new5\]; the tools work on it\. It is open in the studio\.$/);
    expect(await c.say('song_show')).toContain('"Rain"');
    expect(open).toBe('prj_new5');
    // two songs a title could be: it asks which
    expect((await c.tool('song_use', { song: 'Nope' })).isError).toBe(true);
  });

  it('opens nothing when no studio is open, and says so', async () => {
    studio = false;
    const c = client();
    const r = await c.tool('song_open', { song: 'Forest' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toMatch(/^No studio is open in a browser/);
    expect(await c.say('song_new', { title: 'Rain' })).toContain('No studio is open to show it');
  });

  it('plays only the song the studio has open (the transport plays what it has)', async () => {
    open = 'prj_desert';
    const r = await client({ song: 'prj_mine' }).tool('transport', { action: 'play' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain('song_open opens "My Song" there first');
    expect(seen.some((s) => s.path === '/api/live/transport')).toBe(false);
    open = 'prj_mine';
    expect((await client({ song: 'prj_mine' }).tool('transport', { action: 'play' })).isError).toBeUndefined();
  });
});

// ---- a creation's songs and folder ----

describe('holo mcp --creation: only the creation’s songs and folder', () => {
  // (an experience: here a film)
  let ferry: Creation;
  beforeAll(() => {
    ferry = experience('ferry-folder');
    experience('old-ferry');
  });

  it('reads the creation from its manifest, at the root or in .holo/', () => {
    expect(ferry).toMatchObject({ name: 'ferry', title: 'Night Ferry' });
    expect(experience('private-folder', 'quiet', true)).toMatchObject({ name: 'quiet' });
    expect(() => creationAt(join(work, 'nowhere'))).toThrow(/no folder/);
    mkdirSync(join(work, 'empty'), { recursive: true });
    expect(() => creationAt(join(work, 'empty'))).toThrow(/has no holo\.creation\.json/);
  });

  it('lists only its songs, and starts on the newest of them, whatever the studio has open', async () => {
    open = 'prj_mine';
    const c = client({ creation: ferry });
    const list = await c.say('songs_list');
    expect(list).toContain('The songs of Night Ferry, the only ones these tools reach');
    expect(list).toContain('prj_forest  "Forest"  (ferry/forest)');
    expect(list).toContain('prj_combat');
    expect(list).not.toContain('prj_mine');
    expect(list).not.toContain('prj_desert');
    expect(await c.say('song_show')).toContain('"Forest"');
    await c.say('notes_write', { track: 'Keys', at: '2', notes: 'C4:1' });
    expect(opsTo()).toEqual(['prj_forest']);
  });

  it("can't use, open, read or change a song of another creation, or one of your own", async () => {
    const c = client({ creation: ferry });
    for (const song of ['prj_mine', 'My Song', 'prj_desert', 'Desert', 'prj_twin', 'Twin']) {
      const used = await c.tool('song_use', { song });
      expect(used.isError, song).toBe(true);
      expect(used.content[0]?.text).toBe(`No song "${song}" among Night Ferry's songs: songs_list lists them`);
      expect((await c.tool('song_open', { song })).isError, song).toBe(true);
    }
    expect(seen.some((s) => s.path === '/api/live/open')).toBe(false);
    // bound to one from outside: every tool refuses it
    const bound = client({ creation: ferry, song: 'prj_mine' });
    for (const [name, args] of [
      ['song_show', {}],
      ['notes_write', { track: 'Keys', at: '1', notes: 'C4:1' }],
      ['stems', {}],
    ] as const)
      expect((await bound.tool(name, args)).isError, name).toBe(true);
    expect(opsTo()).toEqual([]);
    expect(seen.some((s) => /prj_(mine|desert)/.test(s.path))).toBe(false);
    // nor read as a resource
    const read = await c.ask('resources/read', { uri: 'holo://song/prj_mine/summary' });
    expect(read.error).toEqual({
      code: -32002,
      message: 'Resource not found',
      data: { uri: 'holo://song/prj_mine/summary' },
    });
    const listed = (await c.ask('resources/list')).result as { resources: { uri: string }[] };
    expect(listed.resources.map((r) => r.uri)).toEqual([
      'holo://creation/manifest',
      'holo://song/prj_forest/summary',
      'holo://song/prj_forest/score',
      'holo://song/prj_combat/summary',
      'holo://song/prj_combat/score',
    ]);
  });

  it("reads and measures only its own songs beside the one it's on", async () => {
    const c = client({ creation: ferry });
    const listed = await c.say('song_status', { songs: true });
    expect(listed).toContain('"Combat" [prj_combat]');
    expect(listed).not.toMatch(/prj_mine|prj_desert|prj_twin/);
    expect(await c.say('song_show', { song: 'Combat' })).toContain('"Combat"');
    for (const song of ['prj_mine', 'My Song', 'Desert', 'prj_twin']) {
      expect((await c.tool('song_show', { song })).isError, song).toBe(true);
      expect((await c.tool('measure', { what: 'mix', song })).isError, song).toBe(true);
    }
    expect(await c.say('measure', { what: 'levels', album: 'all' })).toContain('- Combat: waiting to be measured');
    expect(seen.filter((s) => s.path === '/api/levels').map((s) => s.body)).toEqual([
      { songs: ['prj_forest', 'prj_combat'] },
    ]);
    expect(seen.some((s) => /prj_(mine|desert|twin)/.test(s.path))).toBe(false);
  });

  it("knows the experience's songs by its id, or by its name for a song from before ids", async () => {
    const list = await client({ creation: ferry }).say('songs_list');
    expect(list).toContain('prj_forest');
    expect(list).toContain('prj_combat');
    // another experience of the same name isn't this one
    expect(list).not.toContain('prj_twin');
    // an experience set up before ids is known by its name, as the host knew it then
    const old = creationAt(join(work, 'old-ferry'));
    const names = await client({ creation: { ...old, id: null } }).say('songs_list');
    expect(names).toContain('prj_twin');
  });

  it("makes the creation's songs with piece_new, in song_new's place", async () => {
    const names = (await client({ creation: ferry }).ask('tools/list')).result as { tools: { name: string }[] };
    const listed = names.tools.map((t) => t.name);
    expect(listed).not.toContain('song_new');
    expect(listed).toEqual(expect.arrayContaining(['piece_new', 'piece_send', 'creation_build']));
  });

  it('reaches every song with --all-songs', async () => {
    const c = client({ creation: ferry, allSongs: true });
    expect(await c.say('song_use', { song: 'My Song' })).toContain('"My Song" [prj_mine]');
    expect(await c.say('songs_list')).toContain('prj_desert');
  });

  it('reads files only inside its folder, and writes them only there', async () => {
    const outside = join(work, 'outside.mid');
    writeFileSync(outside, 'MThd');
    writeFileSync(join(ferry.root, 'notes.txt'), 'plain words');
    symlinkSync(outside, join(ferry.root, 'link.mid'));
    const c = client({ creation: ferry });
    for (const path of ['../outside.mid', outside, 'link.mid', `sub/../../outside.mid`]) {
      const r = await c.tool('import', { attachment: path });
      expect(r.isError, path).toBe(true);
      expect(r.content[0]?.text, path).toContain("is outside Night Ferry's folder");
    }
    expect((await c.tool('import', { attachment: 'missing.mid' })).content[0]?.text).toBe('No file missing.mid');
    // a file inside is read (and this one isn't music)
    const inside = await c.tool('import', { attachment: 'notes.txt' });
    expect(inside.content[0]?.text).toContain("notes.txt isn't a recording");
    // the stems' ZIP: inside it only
    for (const out of ['../stems.zip', join(work, 'stems.zip')])
      expect((await c.tool('stems', { out })).content[0]?.text, out).toContain("is outside Night Ferry's folder");
    expect(seen.some((s) => s.path.endsWith('/bounces/host'))).toBe(false);
    const saved = await c.say('stems', { out: 'stems.zip' });
    expect(saved).toContain(`Saved ${join(ferry.root, 'stems.zip')}`);
    // and without a creation, holo mcp writes no file at all
    const free = client();
    const schema = (
      (await free.ask('tools/list')).result as { tools: { name: string; inputSchema: { properties: object } }[] }
    ).tools.find((t) => t.name === 'stems');
    expect(Object.keys(schema?.inputSchema.properties ?? {})).toEqual(['by', 'whole', 'format']);
  });
});

// ---- read-only ----

describe('holo mcp --read-only', () => {
  it('serves the reading tools only, and refuses the rest as unknown', async () => {
    const c = client({ readOnly: true });
    expect(await c.say('song_show')).toContain('"My Song"');
    expect(await c.say('song_use', { song: 'Forest' })).toContain('"Forest"');
    const write = await c.ask('tools/call', {
      name: 'notes_write',
      arguments: { track: 'Keys', at: '1', notes: 'C4:1' },
    });
    expect(write.error).toEqual({ code: -32602, message: 'Unknown tool: notes_write' });
    expect(opsTo()).toEqual([]);
  });
});

// ---- long calls ----

describe('holo mcp: a long call', () => {
  const still = (progress: number) => ({
    done: false,
    task: 'msr_1',
    progress,
    eta: 20,
    stage: `Rendering… ${progress * 100}%`,
  });

  it('waits for a measurement, saying how far it has got, when the app follows its progress', async () => {
    measuring = [still(0.2), still(0.6), { done: true, task: 'msr_1', result: mix }];
    const c = client({ song: 'prj_mine' });
    const r = await c.tool('measure', { what: 'mix' }, { progressToken: 'p1' });
    expect(r.content[0]?.text).toContain('Integrated -14.2 LUFS');
    expect(seen.filter((s) => s.path.includes('/measure')).length).toBe(3);
    const progress = c.notes.map(
      (n) => n.params as { progressToken: string; progress: number; total?: number; message: string },
    );
    expect(progress.map((p) => [p.progressToken, p.progress, p.total])).toEqual([
      ['p1', 20, 100],
      ['p1', 60, 100],
    ]);
    expect(progress[0]?.message).toBe('measure: Rendering… 20%');
    expect(c.notes.every((n) => n.method === 'notifications/progress' && n.jsonrpc === '2.0')).toBe(true);
  });

  it('says how to wait on, without progress (an app may end a call at 60 s)', async () => {
    measuring = [still(0.2), { done: true, task: 'msr_1', result: mix }];
    const c = client({ song: 'prj_mine' });
    const r = await c.tool('measure', { what: 'mix' });
    expect(r.content[0]?.text).toContain('Still measuring the mix: 20% done');
    expect(r.content[0]?.text).toContain('call measure again with the same arguments');
    expect(c.notes).toEqual([]);
    expect((await c.tool('measure', { what: 'mix' })).content[0]?.text).toContain('Integrated -14.2 LUFS');
  });

  it('gives a call the app cancelled no answer, while its work carries on', async () => {
    measuring = [still(0.2), still(0.4), still(0.6), { done: true, task: 'msr_1', result: mix }];
    const c = client({ song: 'prj_mine' });
    const call = c.server.handle(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'c1',
        method: 'tools/call',
        params: { name: 'measure', arguments: { what: 'mix' }, _meta: { progressToken: 'p9' } },
      }),
    );
    // (Codex sends this when its own timeout ends the call)
    expect(
      await c.server.handle(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'c1' } }),
      ),
    ).toBeNull();
    expect(await call).toBeNull();
    expect(c.notes).toEqual([]);
    expect(seen.filter((s) => s.path.includes('/measure')).length).toBe(4);
    // a call after it is answered as ever
    measuring = [{ done: true, task: 'msr_1', result: mix }];
    expect((await c.tool('measure', { what: 'mix' })).content[0]?.text).toContain('Integrated -14.2 LUFS');
  });

  it("says measuring's refusals in the tools' words, not the command line's", async () => {
    for (const words of Object.values(TERMINAL_WORDS)) {
      const said = mcpWords(words);
      expect(said, words).not.toMatch(/--[a-z]/);
      expect(said, words).not.toContain('holo finish');
    }
    measuring = [TERMINAL_WORDS.noFinish];
    const c = client({ song: 'prj_mine' });
    const r = await c.tool('measure', { what: 'mix', source: 'finished' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toBe(
      'The song has no finish, so its bounces are the mix as it plays: leave "source" out, or set a finish first (finish_master)',
    );
  });

  it('makes the stems on the host, following them, and a call again waits for the same ones', async () => {
    const c = client({ song: 'prj_mine', shortWaitMs: 0 });
    const first = await c.say('stems');
    expect(first).toContain('1 stem of "My Song": ');
    expect(first).toContain('Still making them on the host: call stems again with the same arguments');
    // (asked again until the host has made them: the same job each time)
    let again = await c.say('stems');
    for (let i = 0; i < 3 && !again.includes('Exported'); i++) again = await c.say('stems');
    expect(again).toContain('Exported the stems to /host/bounces/stems.zip on the host');
    expect(seen.filter((s) => s.path.endsWith('/bounces/host')).length).toBe(1);
    // with progress: waited for, said as it goes
    stemPolls = 0;
    const followed = client({ song: 'prj_mine' });
    const r = await followed.tool('stems', { by: 'stacks' }, { progressToken: 9 });
    expect(r.content[0]?.text).toContain('Exported the stems');
    expect(followed.notes.map((n) => (n.params as { message: string }).message)).toEqual([
      'stems: Rendering 1',
      'stems: Rendering 2',
    ]);
    expect(seen.filter((s) => s.path.endsWith('/bounces/host')).at(-1)?.body).toMatchObject({ stems: 'stacks' });
    // as FLACs when asked: named so, and asked of the host as another set
    stemPolls = 0;
    const flacs = await client({ song: 'prj_mine' }).tool('stems', { format: 'flac' }, { progressToken: 10 });
    expect(flacs.content[0]?.text).toMatch(/1 stem of "My Song": 01 .+\.flac/);
    expect(seen.filter((s) => s.path.endsWith('/bounces/host')).at(-1)?.body).toMatchObject({ format: 'flac' });
  });
});

// ---- resources ----

describe('holo mcp: a new song', () => {
  it("says what a new song has, as the studio's New makes it", async () => {
    const tools = ((await client().ask('tools/list')).result as { tools: { name: string; description: string }[] })
      .tools;
    const said = tools.find((t) => t.name === 'song_new')?.description ?? '';
    expect(said).toContain(`It starts as the studio's New makes one: ${newSongWords()}.`);
    const fresh = newProject('');
    expect(newSongWords()).toContain(`${fresh.tracks[0]?.name} (synth:`);
    expect(said).not.toContain('starts empty');
    const own = client({ creation: experience('fresh-song') });
    const theirs = ((await own.ask('tools/list')).result as { tools: { name: string; description: string }[] }).tools;
    expect(theirs.find((t) => t.name === 'piece_new')?.description).toContain(
      `It starts as the studio's New makes one: ${newSongWords()}.`,
    );
  });
});

describe('holo mcp: resources', () => {
  it('lists the templates, and reads a song’s summary and score', async () => {
    const c = client();
    const t = (await c.ask('resources/templates/list')).result as { resourceTemplates: { uriTemplate: string }[] };
    expect(t.resourceTemplates.map((r) => r.uriTemplate)).toEqual([
      'holo://song/{id}/summary',
      'holo://song/{id}/score',
    ]);
    // the tools' song
    const listed = (await c.ask('resources/list')).result as { resources: { uri: string; name: string }[] };
    expect(listed.resources).toEqual([
      { uri: 'holo://song/prj_mine/summary', name: 'My Song: summary', mimeType: 'text/plain' },
      { uri: 'holo://song/prj_mine/score', name: 'My Song: score', mimeType: 'text/plain' },
    ]);
    const summary = (await c.ask('resources/read', { uri: 'holo://song/prj_forest/summary' })).result as {
      contents: { uri: string; mimeType: string; text: string }[];
    };
    expect(summary.contents[0]).toMatchObject({ uri: 'holo://song/prj_forest/summary', mimeType: 'text/plain' });
    expect(summary.contents[0]?.text).toContain('"Forest"');
    const score = (await c.ask('resources/read', { uri: 'holo://song/prj_forest/score' })).result as {
      contents: { text: string }[];
    };
    expect(score.contents[0]?.text).toContain('bar 1  time 4/4');
    for (const uri of ['holo://song/prj_nope/summary', 'holo://song/prj_forest/mix', 'file:///etc/hostname'])
      expect((await c.ask('resources/read', { uri })).error).toMatchObject({ code: -32002 });
  });
});

// ---- who made a change ----

describe('holo mcp: who a change is by', () => {
  const author = () => (seen.find((s) => s.path.endsWith('/ops'))?.body as { author: string } | undefined)?.author;
  const change = async (o: Partial<McpOptions>, clientInfo?: Record<string, unknown>) => {
    seen.length = 0;
    const c = client({ song: 'prj_mine', ...o });
    await c.ask('initialize', { protocolVersion: '2025-11-25', ...(clientInfo ? { clientInfo } : {}) });
    await c.say('marker', { at: '2', name: 'Verse' });
    return author();
  };

  it("is the app, by the name it gives itself, in the song's history; HOLO_AUTHOR when it's set", async () => {
    expect(await change({}, { name: 'claude-code', version: '2.1.0' })).toBe('Claude Code');
    expect(await change({}, { name: 'codex-mcp-client', version: '0.60.0' })).toBe('Codex');
    expect(await change({}, { name: 'cursor-vscode', version: '1.0.0' })).toBe('Cursor');
    // (as Antigravity 1.5.30 says it: no title)
    expect(await change({}, { name: 'antigravity-client', version: 'v1.0.0' })).toBe('Antigravity');
    expect(await change({}, { name: 'my-app', title: 'My\nApp', version: '1' })).toBe('My App');
    expect(await change({}, { name: 'local-model-chat' })).toBe('local-model-chat');
    expect(await change({})).toBe('AI');
    expect(await change({ author: 'Terminal agent' }, { name: 'claude-code' })).toBe('Terminal agent');
  });
});
