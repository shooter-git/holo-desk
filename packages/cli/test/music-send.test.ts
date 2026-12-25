import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileSha } from '@holo/agent/creation-files';
import { withTempoAt } from '@holo/agent/edits';
import { encodeWav } from '@holo/engine';
import { type PackManifest, readManifest, ZipWriter } from '@holo/music';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { init } from '../src/experience.ts';
import { type MusicJob, musicRemove, musicSend, readCreation } from '../src/music-send.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const work = mkdtempSync(join(tmpdir(), 'holo-music-send-'));
const creations = join(work, 'creations');
const AUTHOR = 'Test Writer <test@example.com>';
const savedEnv = { ...process.env };
let host: Server;
let base = '';
/** The songs the stand-in host has, by id. */
const songs = new Map<string, Project>();
/** The packs-only song file the stand-in host gives for a song, by id. */
const packFiles = new Map<string, Uint8Array>();
/** Songs whose packs the stand-in host won't give (413, as for packs too big to give). */
const packsRefused = new Set<string>();
const take = encodeWav([new Float32Array(4800).fill(0.25)], 48000, 'pcm24');

const sh = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();

beforeAll(async () => {
  const empty = join(work, 'gitconfig');
  writeFileSync(empty, '');
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  // a host that has the songs, and one recording
  host = createServer((req, res) => {
    const packs = /^\/api\/projects\/([^/]+)\/song\?packs=only$/.exec(req.url ?? '');
    if (packs?.[1]) {
      if (packsRefused.has(packs[1])) return res.writeHead(413).end('{}');
      const zip = packFiles.get(packs[1]);
      return zip
        ? res.writeHead(200, { 'content-type': 'application/x-holo-song' }).end(Buffer.from(zip))
        : res.writeHead(404).end('{}');
    }
    const m = /^\/api\/projects\/([^/]+)(?:\/files\/([^/]+))?$/.exec(req.url ?? '');
    const song = m?.[1] ? songs.get(m[1]) : undefined;
    if (!song) return res.writeHead(404).end('{}');
    if (m?.[2]) return res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.from(take));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(song));
  });
  await new Promise<void>((done) => host.listen(0, '127.0.0.1', done));
  const at = host.address();
  base = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
});
afterAll(async () => {
  process.env = savedEnv;
  await new Promise((done) => host.close(done));
  rmSync(work, { recursive: true, force: true });
});

/** An experience in the creations folder, its music private, its .holo/ knowing who commits. */
async function experience(name: string): Promise<string> {
  const dir = join(creations, name);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, () => undefined);
  sh(join(dir, '.holo'), 'config', 'user.name', 'Test Writer');
  sh(join(dir, '.holo'), 'config', 'user.email', 'test@example.com');
  return dir;
}

/** A song of the experience's, with a recording on an audio track. */
function song(id: string, creation: string, piece: string): Project {
  const p = { ...newProject(piece), id };
  p.origin = { creation, piece, exportedAt: '2026-12-14T00:00:00.000Z' };
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff');
  pad.regions = [{ ...newRegion(0, PPQ * 4, ''), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  const audio = newTrack('Take', { type: 'none' }, '#fff');
  audio.kind = 'audio';
  const r = newRegion(0, PPQ * 2, 'take');
  r.audio = { file: 'aud_take1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
  audio.regions = [r];
  p.tracks = [pad, audio];
  p.files = [{ id: 'aud_take1', name: 'take.wav', seconds: 0.1, rate: 48000, channels: 1 }];
  songs.set(id, p);
  return p;
}

const job = (over: Partial<MusicJob>): MusicJob => ({
  id: 'snd_1',
  project: 'prj_1',
  creation: 'harbour',
  creationId: null,
  piece: 'theme',
  base: null,
  mapsDir: null,
  ...over,
});

/** A packs-only song file carrying one pack of your own: its map and its one file. */
function ownPackZip(id: string, name: string, instrument: string): Uint8Array {
  const file = join(work, `${id}-${instrument}.zip`);
  const zip = new ZipWriter(file);
  zip.add('song.json', Buffer.from('{}'));
  zip.add(
    `packs/${id}/holo-pack.json`,
    Buffer.from(
      JSON.stringify({
        format: 'holo-pack',
        version: 1,
        id,
        name,
        license: 'Your own license',
        credit: '',
        source: { kind: 'imported' },
        instruments: [{ name: instrument, release: 0.2, attack: 0, oneShot: false, velocityRange: 12, zones: [] }],
      }),
    ),
  );
  zip.add(`packs/${id}/files/${instrument}.wav`, take);
  zip.close();
  return new Uint8Array(readFileSync(file));
}

describe("the runner's send into a private experience", () => {
  it('writes the song and its recordings into .holo/, commits them, and says the file it wrote', async () => {
    const dir = await experience('harbour');
    const id = readManifest(dir).id ?? null;
    song('prj_1', 'harbour', 'theme');
    const done = await musicSend(job({ creationId: id }), { base, creationsDir: creations, log: () => undefined });
    expect(done).toMatchObject({ type: 'music-done', id: 'snd_1', path: '.holo/sessions/theme.holo.json' });
    const file = join(dir, '.holo/sessions/theme.holo.json');
    expect(fileSha(file)).toBe(done.sha);
    // no time of sending in a private project's file: its history says when
    expect(JSON.parse(readFileSync(file, 'utf8')).origin.sentAt).toBeUndefined();
    expect(readFileSync(join(dir, '.holo/sessions/theme.audio/aud_take1.wav'))).toEqual(Buffer.from(take));
    expect(sh(join(dir, '.holo'), 'log', '-1', '--format=%s')).toBe('HO[LO]: send theme');
    expect(done.commit).toBe(sh(join(dir, '.holo'), 'rev-parse', 'HEAD'));
    // the experience's own repository sees none of it
    expect(sh(dir, 'status', '--porcelain')).not.toMatch(/\.holo/);
    // the same song again: the same file, no new commit
    const again = await musicSend(job({ creationId: id, base: String(done.sha) }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(again).toMatchObject({ type: 'music-done', sha: done.sha, commit: null });
  }, 60_000);

  it('writes a gradual change with the steps it plays as, from a song file that had none', async () => {
    const dir = await experience('reef');
    const p = song('prj_ramp', 'reef', 'theme');
    const bar = PPQ * 4;
    // a rit. written by hand: its points, none of its steps
    p.tempo = [...withTempoAt(p, bar, { ramp: { end: bar * 3, to: 60 }, text: 'rit.' }), { tick: bar * 3, bpm: 60 }];
    expect(p.tempo.some((t) => t.gen)).toBe(false);
    const done = await musicSend(job({ project: 'prj_ramp', creation: 'reef' }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(done.type).toBe('music-done');
    const written = JSON.parse(readFileSync(join(dir, '.holo/sessions/theme.holo.json'), 'utf8')) as Project;
    expect(written.tempo.filter((t) => t.gen).length).toBeGreaterThan(1);
  }, 60_000);

  it("won't write over a file that changed since the song had it", async () => {
    const dir = await experience('lagoon');
    song('prj_2', 'lagoon', 'theme');
    const first = await musicSend(job({ project: 'prj_2', creation: 'lagoon' }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    // someone else's version goes in meanwhile
    const file = join(dir, '.holo/sessions/theme.holo.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"theme"', '"theme (another studio)"'));
    const stale = await musicSend(job({ project: 'prj_2', creation: 'lagoon', base: String(first.sha) }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(stale).toMatchObject({ type: 'music-failed', reason: 'changed', current: fileSha(file) });
    expect(readFileSync(file, 'utf8')).toContain('another studio');
  }, 60_000);

  it('refuses while the experience’s git would take .holo/ in, a public experience, and an experience it hasn’t got', async () => {
    const dir = await experience('estuary');
    song('prj_3', 'estuary', 'theme');
    writeFileSync(join(dir, '.gitignore'), '');
    const leak = await musicSend(job({ project: 'prj_3', creation: 'estuary' }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(leak).toMatchObject({ type: 'music-failed', reason: 'leak' });
    expect(existsSync(join(dir, '.holo/sessions/theme.holo.json'))).toBe(false);
    const open = join(creations, 'open-sea');
    mkdirSync(open, { recursive: true });
    await init(REPO, open, { public: true }, () => undefined);
    expect(
      await musicSend(job({ creation: 'open-sea' }), { base, creationsDir: creations, log: () => undefined }),
    ).toMatchObject({
      type: 'music-failed',
      reason: 'failed',
    });
    expect(
      await musicSend(job({ creation: 'nowhere' }), { base, creationsDir: creations, log: () => undefined }),
    ).toMatchObject({
      type: 'music-failed',
      reason: 'missing',
    });
  }, 60_000);

  it('carries the packs of your own a song plays into .holo/packs, adding to what other songs play', async () => {
    const dir = await experience('cove');
    const p = song('prj_4', 'cove', 'theme');
    (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-bells', name: 'bell' };
    packFiles.set('prj_4', ownPackZip('mine-bells', 'My Bells', 'bell'));
    const done = await musicSend(job({ project: 'prj_4', creation: 'cove' }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(done.type).toBe('music-done');
    expect(String(done.note)).toMatch(/"My Bells" is copied into Cove's private music folder: check its licence/);
    expect(readFileSync(join(dir, '.holo/packs/mine-bells/files/bell.wav'))).toEqual(Buffer.from(take));
    // another song plays another of its instruments: both are kept, and the licence isn't pointed at again
    const q = song('prj_5', 'cove', 'storm');
    (q.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-bells', name: 'gong' };
    packFiles.set('prj_5', ownPackZip('mine-bells', 'My Bells', 'gong'));
    const second = await musicSend(job({ id: 'snd_2', project: 'prj_5', creation: 'cove', piece: 'storm' }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(String(second.note ?? '')).not.toMatch(/copied into/);
    const map = JSON.parse(readFileSync(join(dir, '.holo/packs/mine-bells/holo-pack.json'), 'utf8'));
    expect(map.instruments.map((i: { name: string }) => i.name).sort()).toEqual(['bell', 'gong']);
    expect(existsSync(join(dir, '.holo/packs/mine-bells/files/gong.wav'))).toBe(true);
    // in .holo's history, never the experience's
    expect(sh(join(dir, '.holo'), 'show', '--stat', '--format=', 'HEAD~1')).toMatch(/packs\/mine-bells/);
    expect(sh(dir, 'status', '--porcelain')).not.toMatch(/\.holo/);
  }, 60_000);

  it('leaves the piece as it was when the packs can’t be carried, so sending again goes through', async () => {
    const dir = await experience('atoll');
    const id = readManifest(dir).id ?? null;
    song('prj_20', 'atoll', 'theme');
    const first = await musicSend(job({ project: 'prj_20', creation: 'atoll', creationId: id }), {
      base,
      creationsDir: creations,
      log: () => undefined,
    });
    expect(first.type).toBe('music-done');
    const file = join(dir, '.holo/sessions/theme.holo.json');
    const before = readFileSync(file, 'utf8');
    // the song now plays a pack of your own the host won't give
    const p = songs.get('prj_20') as Project;
    (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-kit', name: 'kick' };
    packsRefused.add('prj_20');
    const refused = await musicSend(
      job({ id: 'snd_2', project: 'prj_20', creation: 'atoll', creationId: id, base: first.sha as string }),
      { base, creationsDir: creations, log: () => undefined },
    );
    expect(refused).toMatchObject({ type: 'music-failed', reason: 'failed' });
    expect(String(refused.error)).toMatch(/didn't give the song's packs \(413\)/);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(sh(join(dir, '.holo'), 'status', '--porcelain')).toBe('');
    // once it gives them, the same send goes through (not taken for a change made in the project)
    packsRefused.delete('prj_20');
    packFiles.set('prj_20', ownPackZip('mine-kit', 'My Kit', 'kick'));
    const again = await musicSend(
      job({ id: 'snd_3', project: 'prj_20', creation: 'atoll', creationId: id, base: first.sha as string }),
      { base, creationsDir: creations, log: () => undefined },
    );
    expect(again.type).toBe('music-done');
    expect(readFileSync(join(dir, '.holo/packs/mine-kit/files/kick.wav'))).toEqual(Buffer.from(take));
    expect(readFileSync(file, 'utf8')).not.toBe(before);
    // a piece in already but without its packs (as a send that couldn't carry them once left it, swept
    // into a later commit): sent again, its packs are carried and committed, not taken for a change
    rmSync(join(dir, '.holo/packs/mine-kit'), { recursive: true, force: true });
    sh(join(dir, '.holo'), 'add', '-A');
    sh(join(dir, '.holo'), 'commit', '-q', '-m', 'without its packs');
    const carried = await musicSend(
      job({ id: 'snd_4', project: 'prj_20', creation: 'atoll', creationId: id, base: first.sha as string }),
      { base, creationsDir: creations, log: () => undefined },
    );
    expect(carried).toMatchObject({ type: 'music-done', sha: again.sha });
    expect(carried.commit).toBeTruthy();
    expect(readFileSync(join(dir, '.holo/packs/mine-kit/files/kick.wav'))).toEqual(Buffer.from(take));
    // and once they're there, the same send again is nothing to do
    const idle = await musicSend(
      job({ id: 'snd_5', project: 'prj_20', creation: 'atoll', creationId: id, base: again.sha as string }),
      { base, creationsDir: creations, log: () => undefined },
    );
    expect(idle).toMatchObject({ type: 'music-done', sha: again.sha, commit: null });
  }, 60_000);

  it('leaves the pack files a project has already as they are, so no other song looks changed', async () => {
    const dir = await experience('sandbar');
    const id = readManifest(dir).id ?? null;
    const pack = join(dir, '.holo/packs/mine-kit');
    const send = async (project: string, piece: string, instrument: string) => {
      const p = song(project, 'sandbar', piece);
      (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-kit', name: instrument };
      packFiles.set(project, ownPackZip('mine-kit', 'My Kit', instrument));
      const done = await musicSend(job({ id: `snd_${project}`, project, piece, creation: 'sandbar', creationId: id }), {
        base,
        creationsDir: creations,
        log: () => undefined,
      });
      expect(done.type).toBe('music-done');
    };
    const names = () =>
      (JSON.parse(readFileSync(join(pack, 'holo-pack.json'), 'utf8')) as PackManifest).instruments.map((i) => i.name);
    await send('prj_30', 'theme', 'kick');
    await send('prj_31', 'storm', 'snare');
    expect(names()).toEqual(['kick', 'snare']);
    // long ago, so a file written again shows
    const then = new Date('2026-01-02T03:04:05Z');
    const files = ['holo-pack.json', 'files/kick.wav', 'files/snare.wav'].map((f) => join(pack, f));
    for (const f of files) utimesSync(f, then, then);
    // another song of the first's instrument: nothing new to carry
    await send('prj_32', 'calm', 'kick');
    expect(names()).toEqual(['kick', 'snare']);
    for (const f of files) expect(statSync(f).mtime, f).toEqual(then);
    // a file that isn't as it was sent is put right
    writeFileSync(files[1] as string, 'cut short');
    await send('prj_33', 'dawn', 'kick');
    expect(readFileSync(files[1] as string)).toEqual(Buffer.from(take));
    expect(statSync(files[2] as string).mtime).toEqual(then);
  }, 60_000);
});

describe("a link's send (holo link, for an experience on its computer)", () => {
  it('goes by id only, writes a public experience’s sessions folder too, and never carries packs of your own into one', async () => {
    const dir = join(work, 'linked', 'shore');
    mkdirSync(dir, { recursive: true });
    await init(REPO, dir, { public: true }, () => undefined);
    const found = readCreation(dir);
    const linked = (id: string | null) => (id === 'exp_shore' ? found : null);
    const p = song('prj_6', 'shore', 'theme');
    (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-shells', name: 'shell' };
    packFiles.set('prj_6', ownPackZip('mine-shells', 'My Shells', 'shell'));
    // a creation it wasn't given (another id, or none) isn't written
    expect(
      await musicSend(job({ id: 'snd_6', project: 'prj_6', creation: 'shore', creationId: 'exp_other' }), {
        base,
        linked,
        log: () => undefined,
      }),
    ).toMatchObject({ type: 'music-failed', reason: 'missing' });
    const done = await musicSend(job({ id: 'snd_7', project: 'prj_6', creation: 'shore', creationId: 'exp_shore' }), {
      base,
      linked,
      log: () => undefined,
    });
    expect(done).toMatchObject({ type: 'music-done', path: 'music/sessions/theme.holo.json', commit: null });
    // as the studio writes a public experience on its own disk: the time it was sent, and its recordings
    expect(JSON.parse(readFileSync(join(dir, 'music/sessions/theme.holo.json'), 'utf8')).origin.sentAt).toBeTruthy();
    expect(readFileSync(join(dir, 'music/sessions/theme.audio/aud_take1.wav'))).toEqual(Buffer.from(take));
    // its own pack would be published with it: not copied
    expect(existsSync(join(dir, 'music/packs'))).toBe(false);
    expect(existsSync(join(dir, '.holo'))).toBe(false);
  }, 60_000);
});

describe('a piece taken out of an experience (its song moved to the bin in the studio)', () => {
  it('goes from .holo/ with its recordings, as one commit, and only as the song last had it', async () => {
    const dir = await experience('bay');
    const id = readManifest(dir).id ?? null;
    song('prj_rm', 'bay', 'theme');
    const quiet = { base, creationsDir: creations, log: () => undefined };
    const sent = await musicSend(job({ id: 'snd_rm', project: 'prj_rm', creation: 'bay', creationId: id }), quiet);
    const holo = join(dir, '.holo');
    const file = join(holo, 'sessions/theme.holo.json');
    // changed in the experience since the song had it: not taken out unseen
    writeFileSync(file, readFileSync(file, 'utf8').replace('"theme"', '"theme (the film’s)"'));
    const stale = await musicRemove(
      job({ id: 'rmv_1', project: 'prj_rm', creation: 'bay', creationId: id, base: String(sent.sha) }),
      quiet,
    );
    expect(stale).toMatchObject({ type: 'music-failed', reason: 'changed', current: fileSha(file) });
    expect(existsSync(file)).toBe(true);
    // as the song last had it: gone, with its recordings, as one commit in .holo/ only
    const done = await musicRemove(
      job({ id: 'rmv_2', project: 'prj_rm', creation: 'bay', creationId: id, base: fileSha(file) }),
      quiet,
    );
    expect(done).toMatchObject({
      type: 'music-done',
      id: 'rmv_2',
      path: '.holo/sessions/theme.holo.json',
      removed: true,
    });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(holo, 'sessions/theme.audio'))).toBe(false);
    expect(sh(holo, 'log', '-1', '--format=%s')).toBe('HO[LO]: remove theme');
    expect(done.commit).toBe(sh(holo, 'rev-parse', 'HEAD'));
    expect(sh(dir, 'status', '--porcelain')).not.toMatch(/\.holo/);
    // its history still has it, as it was last committed
    expect(sh(holo, 'show', 'HEAD~1:sessions/theme.holo.json')).toContain('"piece":"theme"');
    // gone already: done, nothing to commit
    const again = await musicRemove(job({ id: 'rmv_3', project: 'prj_rm', creation: 'bay', creationId: id }), quiet);
    expect(again).toMatchObject({ type: 'music-done', removed: false, commit: null });
  }, 60_000);

  it('refuses while the experience’s git would take .holo/ in, a public experience (the studio’s), and an experience it hasn’t got', async () => {
    const dir = await experience('fjord');
    song('prj_rm2', 'fjord', 'theme');
    const quiet = { base, creationsDir: creations, log: () => undefined };
    await musicSend(job({ id: 'snd_rm2', project: 'prj_rm2', creation: 'fjord' }), quiet);
    writeFileSync(join(dir, '.gitignore'), '');
    const leak = await musicRemove(job({ id: 'rmv_4', project: 'prj_rm2', creation: 'fjord' }), quiet);
    expect(leak).toMatchObject({ type: 'music-failed', reason: 'leak' });
    expect(existsSync(join(dir, '.holo/sessions/theme.holo.json'))).toBe(true);
    const open = join(creations, 'open-strait');
    mkdirSync(open, { recursive: true });
    await init(REPO, open, { public: true }, () => undefined);
    expect(await musicRemove(job({ creation: 'open-strait' }), quiet)).toMatchObject({ reason: 'failed' });
    expect(await musicRemove(job({ creation: 'nowhere' }), quiet)).toMatchObject({ reason: 'missing' });
  }, 60_000);

  it('through a link, takes a public experience’s piece out of its sessions folder, by id only', async () => {
    const dir = join(work, 'linked', 'dunes');
    mkdirSync(dir, { recursive: true });
    await init(REPO, dir, { public: true }, () => undefined);
    const found = readCreation(dir);
    const linked = (id: string | null) => (id === 'exp_dunes' ? found : null);
    song('prj_rm3', 'dunes', 'theme');
    await musicSend(job({ id: 'snd_rm3', project: 'prj_rm3', creation: 'dunes', creationId: 'exp_dunes' }), {
      base,
      linked,
      log: () => undefined,
    });
    const file = join(dir, 'music/sessions/theme.holo.json');
    expect(existsSync(file)).toBe(true);
    const other = await musicRemove(job({ creation: 'dunes', creationId: 'exp_other' }), {
      base,
      linked,
      log: () => undefined,
    });
    expect(other).toMatchObject({ reason: 'missing' });
    const done = await musicRemove(
      job({ id: 'rmv_5', creation: 'dunes', creationId: 'exp_dunes', base: fileSha(file) }),
      {
        base,
        linked,
        log: () => undefined,
      },
    );
    expect(done).toMatchObject({
      type: 'music-done',
      path: 'music/sessions/theme.holo.json',
      removed: true,
      commit: null,
    });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(dir, 'music/sessions/theme.audio'))).toBe(false);
  }, 60_000);
});
