/**
 * A song as one file (`.holo`): exported with its audio files, imported on another computer as a new song,
 * the same song with the same recordings, byte for byte; and a file that isn't one, or is made to harm,
 * refused with nothing left behind.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { encodeWav } from '@holo/engine';
import { newAudioTrack, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { readSongFile, SONG_FILE_LIMITS, songAudioIds, songFileRoutes } from '../src/song-file.ts';
import { openZip } from '../src/zip-read.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-song-file-'));
  made.push(dir);
  return join(dir, 'data');
};
const config = (dataDir: string) => ({
  port: 0,
  host: '127.0.0.1',
  dataDir,
  creationsDir: null,
  webDir: join(dataDir, 'no-web'),
  install: 'checkout' as const,
  repoDir: resolve(import.meta.dirname, '../../..'),
  networkMidi: null,
});

/** A ZIP made by hand: each entry as it's given (a name that escapes, a size that lies, a way it's packed). */
function zipOf(
  entries: { name: string; data: Uint8Array; method?: 0 | 8 | 12; declared?: number; crc?: number }[],
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const method = e.method ?? 0;
    const packed = method === 8 ? deflateRawSync(e.data) : Buffer.from(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const length = e.declared ?? e.data.length;
    const crc = e.crc ?? crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    at += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}

const text = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

/** A song with a recording on an audio track and a Sampler playing a second file. */
function song(files: { take: string; hit: string }): Project {
  const p = newProject('Take Five, with “quotes” — and ümlauts');
  const vox = newAudioTrack('Vocal');
  vox.regions = [
    {
      ...newRegion(0, PPQ * 8, 'Vocal #01'),
      audio: { file: files.take, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    },
  ];
  const sampler = newTrack('Hits', { type: 'sample', file: files.hit });
  p.tracks = [vox, sampler];
  p.files = [
    { id: files.take, name: 'Vocal #01.wav', seconds: 1, rate: 48000, channels: 1 },
    { id: files.hit, name: 'Hit.wav', seconds: 0.25, rate: 48000, channels: 1 },
  ];
  p.origin = { creation: 'some-game', piece: 'title', exportedAt: '2026-12-01T00:00:00.000Z' };
  return p;
}

/** Without what each copy makes its own (its id, revision, times, creation link). */
const content = (p: Project) => {
  const { id: _id, revision: _r, created: _c, modified: _m, origin: _o, ...rest } = p;
  return rest;
};

describe('a song as one file', () => {
  it('goes to another computer as a new song, with its recordings byte for byte', async () => {
    const hereDir = scratch();
    const thereDir = scratch();
    const here = await buildApp(config(hereDir));
    const there = await buildApp(config(thereDir));
    try {
      const made = (
        await here.app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'x' } })
      ).json() as {
        id: string;
      };
      const upload = async (name: string, seconds: number) => {
        const tone = Float32Array.from({ length: 48000 * seconds }, (_, i) => 0.2 * Math.sin(i / 7));
        const res = await here.app.inject({
          method: 'POST',
          url: `/api/projects/${made.id}/files?name=${name}`,
          headers: { 'content-type': 'application/x-holo-audio' },
          payload: Buffer.from(encodeWav([tone], 48000)),
        });
        return (res.json() as { id: string }).id;
      };
      const files = { take: await upload('Vocal.wav', 1), hit: await upload('Hit.wav', 0.25) };
      const original = { ...song(files), id: made.id, revision: 0 };
      const put = await here.app.inject({
        method: 'PUT',
        url: `/api/projects/${made.id}`,
        payload: { doc: original, baseRevision: 0 },
      });
      expect(put.statusCode).toBe(200);
      here.services.store.setDetails(made.id, { artist: 'The Quartet', album: 'Time Out' });
      const saved = here.services.store.get(made.id) as Project;

      const exported = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
      expect(exported.statusCode).toBe(200);
      expect(exported.headers['content-type']).toBe('application/x-holo-song');
      expect(exported.headers['content-disposition']).toContain('filename="Take Five with quotes  and mlauts.holo"');
      expect(exported.headers['content-disposition']).toContain(
        `filename*=UTF-8''${encodeURIComponent('Take Five, with “quotes” — and ümlauts.holo')}`,
      );
      const file = exported.rawPayload;
      // nothing left of the export once it's been sent
      await vi.waitFor(() => expect(readdirSync(join(hereDir, '.song-files'))).toEqual([]));

      const imported = await there.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: file,
      });
      expect(imported.statusCode).toBe(201);
      const got = imported.json() as Project;
      expect(got.id).not.toBe(made.id);
      expect(got.revision).toBe(0);
      expect(got.origin).toBeNull();
      expect(content(got)).toEqual(content(saved));
      // the recordings, byte for byte, under the new song
      for (const id of [files.take, files.hit]) {
        const a = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/files/${id}` });
        const b = await there.app.inject({ method: 'GET', url: `/api/projects/${got.id}/files/${id}` });
        expect(b.statusCode).toBe(200);
        expect(Buffer.compare(a.rawPayload, b.rawPayload)).toBe(0);
      }
      expect(there.services.store.row(got.id)).toMatchObject({ artist: 'The Quartet', album: 'Time Out' });
      // imported twice: two songs, each with its own files
      const again = (
        await there.app.inject({
          method: 'POST',
          url: '/api/import/song',
          headers: { 'content-type': 'application/zip' },
          payload: file,
        })
      ).json() as Project;
      expect(again.id).not.toBe(got.id);
      expect(readdirSync(join(thereDir, '.song-files'))).toEqual([]);
    } finally {
      await here.app.close();
      await there.app.close();
    }
  }, 30_000);

  it('names every audio file a song plays: those it lists and those it names elsewhere', () => {
    const p = song({ take: 'aud_take1', hit: 'aud_hit1' });
    p.files = p.files?.slice(0, 1);
    expect(songAudioIds(p)).toEqual(['aud_hit1', 'aud_take1']);
  });

  it('says what the computer it came from no longer had, and is taken all the same', async () => {
    const hereDir = scratch();
    const here = await buildApp(config(hereDir));
    const there = await buildApp(config(scratch()));
    try {
      const doc = song({ take: 'aud_gone1', hit: 'aud_gone2' });
      const made = (
        await here.app.inject({ method: 'POST', url: '/api/projects', payload: { doc } })
      ).json() as Project;
      const exported = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
      const zip = join(hereDir, 'got.holo');
      writeFileSync(zip, exported.rawPayload);
      const z = openZip(zip);
      expect(readSongFile(z).header.missing).toEqual(['aud_gone1', 'aud_gone2']);
      z.close();
      const imported = await there.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: exported.rawPayload,
      });
      expect(imported.statusCode).toBe(201);
    } finally {
      await here.app.close();
      await there.app.close();
    }
  });
});

describe('a song file that isn’t one, or is made to harm', () => {
  const header = (o: Partial<Record<string, unknown>> = {}) => ({
    format: 'holo-song',
    version: 1,
    app: 'HO[LO] Desk test',
    exported: '2026-12-01T00:00:00.000Z',
    song: { ...newProject('Song'), id: 'prj_abcdefghij' },
    ...o,
  });
  const wav = Buffer.from(encodeWav([new Float32Array(4800)], 48000));
  const withFile = (o: Partial<Record<string, unknown>> = {}) => {
    const p = song({ take: 'aud_take1', hit: 'aud_hit1' });
    return header({ song: { ...p, id: 'prj_abcdefghij' }, ...o });
  };

  /** A small app with only the song file routes, to try a file on (its limits given). */
  async function tryOn(body: Buffer, limits = SONG_FILE_LIMITS) {
    const dataDir = scratch();
    mkdirSync(dataDir, { recursive: true });
    const store = new Store(dataDir);
    const app = Fastify();
    app.addContentTypeParser('application/zip', (_r, payload, done) => done(null, payload));
    const audioDir = (id: string) => join(dataDir, 'audio', id);
    songFileRoutes(app, { store, dataDir, audioDir, version: 'test', limits });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: body,
      });
      const left = {
        songs: store.list().length,
        audio: existsSync(join(dataDir, 'audio')) ? readdirSync(join(dataDir, 'audio')) : [],
        work: readdirSync(join(dataDir, '.song-files')),
      };
      return { status: res.statusCode, error: (res.json() as { error?: string }).error ?? '', left, dataDir };
    } finally {
      await app.close();
      store.close();
    }
  }
  const nothingLeft = { songs: 0, audio: [], work: [] };

  it('refuses what isn’t a song file: not a ZIP, no song.json, not HO[LO]’s, from a newer HO[LO], not a song', async () => {
    const tries: [Buffer, RegExp][] = [
      [Buffer.from('just some bytes, not a zip at all'), /isn’t a HO\[LO\] song file/],
      [Buffer.alloc(0), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'readme.txt', data: text('hi') }]), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'song.json', data: text({ format: 'something-else' }) }]), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'song.json', data: new TextEncoder().encode('{ not json') }]), /song\.json can’t be read/],
      [zipOf([{ name: 'song.json', data: text(header({ version: 2 })) }]), /newer HO\[LO\]/],
      [zipOf([{ name: 'song.json', data: text(header({ song: { title: 3 } })) }]), /isn’t one HO\[LO\] reads/],
    ];
    for (const [body, why] of tries) {
      const r = await tryOn(body);
      expect(r.status, String(why)).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.left).toEqual(nothingLeft);
    }
  });

  it('refuses a name that points outside it, and writes nothing there', async () => {
    for (const name of [
      '../evil.wav',
      'audio/../../evil.wav',
      '/etc/evil.wav',
      'C:/evil.wav',
      'audio\\..\\..\\evil.wav',
    ]) {
      const r = await tryOn(
        zipOf([
          { name: 'song.json', data: text(withFile()) },
          { name: 'audio/aud_take1.wav', data: wav },
          { name: 'audio/aud_hit1.wav', data: wav },
          { name, data: wav },
        ]),
      );
      expect(r.status, name).toBe(400);
      expect(r.error).toMatch(/points outside it/);
      expect(r.left).toEqual(nothingLeft);
      expect(existsSync(join(r.dataDir, '..', 'evil.wav'))).toBe(false);
    }
  });

  it('refuses one missing a recording the song plays', async () => {
    const r = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav },
      ]),
    );
    expect(r.status).toBe(400);
    expect(r.error).toMatch(/missing one of its recordings \(Hit\.wav\)/);
    expect(r.left).toEqual(nothingLeft);
  });

  it('refuses one too big, with too many entries, or unpacking to more than it may', async () => {
    const ok = zipOf([
      { name: 'song.json', data: text(withFile()) },
      { name: 'audio/aud_take1.wav', data: wav },
      { name: 'audio/aud_hit1.wav', data: wav },
    ]);
    const big = await tryOn(ok, { ...SONG_FILE_LIMITS, bytes: ok.length - 1 });
    expect(big.status).toBe(413);
    expect(big.error).toMatch(/bigger than HO\[LO\] takes/);
    expect(big.left).toEqual(nothingLeft);
    const many = await tryOn(ok, { ...SONG_FILE_LIMITS, entries: 2 });
    expect(many.error).toMatch(/Too many files/);
    expect(many.left).toEqual(nothingLeft);
    const unpacked = await tryOn(ok, { ...SONG_FILE_LIMITS, unpacked: wav.length });
    expect(unpacked.error).toMatch(/unpacks to more than HO\[LO\] takes/);
    expect(unpacked.left).toEqual(nothingLeft);
    // what's left of a file that fits: taken
    expect((await tryOn(ok)).status).toBe(201);
  });

  it('refuses an entry that unpacks to more than it says (a ZIP bomb), or that isn’t what its CRC says', async () => {
    const lots = new Uint8Array(20 * 1024 * 1024);
    const bomb = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: lots, method: 8, declared: 1000 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(bomb.status).toBe(400);
    expect(bomb.error).toMatch(/damaged \(audio\/aud_take1\.wav\)/);
    expect(bomb.left).toEqual(nothingLeft);
    const wrong = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav, crc: 12345 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(wrong.error).toMatch(/damaged/);
    expect(wrong.left).toEqual(nothingLeft);
    const packed = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav, method: 12 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(packed.error).toMatch(/damaged/);
    expect(packed.left).toEqual(nothingLeft);
  });

  it('refuses a "WAV" that isn’t one, and takes only what the song names (other entries ignored)', async () => {
    const fake = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: new Uint8Array(5000).fill(7) },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(fake.error).toMatch(/isn’t a WAV/);
    expect(fake.left).toEqual(nothingLeft);
    const extra = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav },
        { name: 'audio/aud_hit1.wav', data: wav },
        { name: 'audio/aud_other1.wav', data: wav },
        { name: 'notes.txt', data: text('hello') },
        { name: 'audio/aud_take1.exe', data: wav },
      ]),
    );
    expect(extra.status).toBe(201);
    expect(extra.left.songs).toBe(1);
    const dir = join(extra.dataDir, 'audio', extra.left.audio[0] as string);
    expect(readdirSync(dir).sort()).toEqual(['aud_hit1.wav', 'aud_take1.wav']);
  });
});
