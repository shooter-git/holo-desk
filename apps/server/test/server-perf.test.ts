import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatJson, newProject, newTrack, type Project } from '@holo/session';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { convertToWav, convertToWavAsync, writeWav } from '../src/audio-files.ts';
import { Creations } from '../src/creations.ts';
import { Store } from '../src/db.ts';
import { folderBytes, Packs } from '../src/packs.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-server-perf-test-'));
const repoDir = resolve(import.meta.dirname, '../../..');
const FIXTURES = resolve(repoDir, 'packages/music/test/fixtures');

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Reference 32-bit float WAV encoder using per-sample Buffer.writeFloatLE to verify byte-exactness. */
function referenceFloatWav(channels: Float32Array[], rate: number): Buffer {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * count * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(count, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * count * 4, 28);
  buf.writeUInt16LE(count * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(dataBytes, 40);
  let p = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < count; c++) {
      buf.writeFloatLE((channels[c] as Float32Array)[f] as number, p);
      p += 4;
    }
  }
  return buf;
}

describe('Store SQLite tuning, indexes, lightweight queries, transactions & trim', () => {
  it('enables WAL PRAGMAs and creates project indexes', () => {
    const store = new Store(join(work, 'db-pragmas'));
    try {
      const db = store.database;
      expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
      expect((db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous).toBe(1);
      expect((db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
      expect((db.prepare('PRAGMA temp_store').get() as { temp_store: number }).temp_store).toBe(2);

      const indexes = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'projects'").all() as {
          name: string;
        }[]
      ).map((r) => r.name);
      expect(indexes).toContain('idx_projects_active_modified');
      expect(indexes).toContain('idx_projects_origin');
    } finally {
      store.close();
    }
  });

  it('provides exists(), revisionOf(), and originMap() accurately across saves and deletes', () => {
    const store = new Store(join(work, 'db-queries'));
    try {
      expect(store.exists('prj_missing')).toBe(false);
      expect(store.revisionOf('prj_missing')).toBeNull();

      const p1 = newProject('First');
      p1.origin = { creation: 'moon', piece: 'theme', exportedAt: '2026-01-01T00:00:00.000Z' };
      const s1 = store.save({ ...p1, revision: 0 }, null, 'studio') as Project;
      expect(store.exists(s1.id)).toBe(true);
      expect(store.revisionOf(s1.id)).toBe(0);

      // Save increments revision; stale baseRevision conflicts cleanly without breaking subsequent saves
      const s2 = store.save({ ...s1, title: 'First v2' }, 0, 'studio') as Project;
      expect(s2.revision).toBe(1);
      expect(store.revisionOf(s1.id)).toBe(1);
      expect(store.save({ ...s1, title: 'Stale' }, 0, 'studio')).toBeNull();
      const s3 = store.save({ ...s2, title: 'First v3' }, 1, 'studio') as Project;
      expect(s3.revision).toBe(2);

      // Older vs newer project for the same origin: originMap picks newest modified
      const p2 = newProject('Second');
      p2.origin = { creation: 'moon', piece: 'theme', exportedAt: '2026-01-02T00:00:00.000Z' };
      const p2Saved = store.save({ ...p2, revision: 0 }, null, 'studio') as Project;
      // Force deterministic modified timestamps
      store.database.prepare('UPDATE projects SET modified = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', s1.id);
      store.database
        .prepare('UPDATE projects SET modified = ? WHERE id = ?')
        .run('2026-02-01T00:00:00.000Z', p2Saved.id);

      const p3 = newProject('No Origin');
      store.save({ ...p3, revision: 0 }, null, 'studio');

      const origins = store.originMap();
      expect(origins.size).toBe(1);
      expect(origins.get('moon\0theme')).toBe(p2Saved.id);

      // Soft-deleting p2 makes s1 the newest active match
      expect(store.remove(p2Saved.id)).toBe(true);
      expect(store.exists(p2Saved.id)).toBe(false);
      expect(store.revisionOf(p2Saved.id)).toBeNull();
      expect(store.originMap().get('moon\0theme')).toBe(s1.id);
    } finally {
      store.close();
    }
  });

  it('trims revision history via primary-key range delete accurately at <= 200 and > 200 boundary', () => {
    const store = new Store(join(work, 'db-trim'));
    try {
      const song = store.save({ ...newProject('History Test'), revision: 0 }, null, 'studio') as Project;
      const other = store.save({ ...newProject('Other Song'), revision: 0 }, null, 'studio') as Project;
      const doc = JSON.stringify(song);

      // Insert revisions 1..199 directly (plus rev 0 from initial save = 200 total)
      const insert = store.database.prepare(
        'INSERT OR REPLACE INTO revisions (project, revision, saved, author, doc) VALUES (?, ?, ?, ?, ?)',
      );
      store.database.exec('BEGIN');
      for (let r = 1; r < 200; r++) {
        insert.run(song.id, r, '2026-01-01T00:00:00.000Z', 'studio', doc);
      }
      store.database.exec('COMMIT');
      expect(store.history(song.id)).toHaveLength(200);

      // snapshotNow on revision 0 already exists (IGNORE) -> triggers trim with exact count 200: keeps all 200
      store.snapshotNow(song.id, 'agent');
      expect(store.history(song.id)).toHaveLength(200);

      // Add revisions 200..204 (205 total), then save a new revision (206 total) -> trims to latest 200
      store.database.exec('BEGIN');
      for (let r = 200; r <= 204; r++) {
        insert.run(song.id, r, '2026-01-01T00:00:00.000Z', 'studio', doc);
      }
      store.database.exec('COMMIT');
      store.database.prepare('UPDATE projects SET revision = 204 WHERE id = ?').run(song.id);

      const saved = store.save({ ...song, title: 'Latest' }, 204, 'agent') as Project;
      expect(saved.revision).toBe(205);

      const kept = store.history(song.id).map((h) => h.revision);
      expect(kept).toHaveLength(200);
      expect(kept[0]).toBe(205);
      expect(kept[kept.length - 1]).toBe(6);
      // Other song's history untouched
      expect(store.history(other.id)).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});

describe('Packs zero-syscall file lookup, shared-zone size deduplication & payload ETag caching', () => {
  function writePack(packsDir: string, id: string, title: string, sampleBytes: number) {
    const dir = join(packsDir, id);
    mkdirSync(join(dir, 'samples/drums'), { recursive: true });
    writeFileSync(join(dir, 'samples/drums/kick.wav'), Buffer.alloc(sampleBytes));
    writeFileSync(join(dir, 'samples/room.wav'), Buffer.alloc(512));
    const zone = {
      file: 'drums/kick.wav',
      root: 36,
      lo: 36,
      hi: 36,
      lovel: 1,
      hivel: 127,
      gain: 0,
      start: 0,
      end: 100,
      loopStart: 0,
      loopEnd: 0,
      rate: 48000,
      rr: 1,
    };
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({
        id,
        name: title,
        license: 'CC0-1.0',
        credit: 'test',
        source: { kind: 'local' },
        root: 'samples',
        instruments: [
          {
            name: 'kit',
            title,
            category: 'Drums',
            release: 0.1,
            attack: 0,
            oneShot: true,
            velocityRange: 12,
            // Two zones sharing the exact same sample file
            zones: [zone, { ...zone, lovel: 64, hivel: 127 }],
          },
        ],
        impulses: [{ name: 'room', title: 'Room', file: 'room.wav', seconds: 1.2 }],
      }),
    );
  }

  it('validates paths in O(1) without syscalls, deduplicates shared zone sizes, and caches ETags across scans', async () => {
    const packsDir = join(work, 'packs-test');
    const oneMiB = 1024 * 1024;
    writePack(packsDir, 'demo', 'Demo Kit', oneMiB);

    const packs = new Packs(packsDir);
    // Deduplicated across two zones referencing drums/kick.wav: 1.0 MB, NOT 2.0 MB
    expect(packs.instrument('demo', 'kit')?.size).toBe(1);
    expect(packs.summaries()[0]?.bytes).toBe(folderBytes(join(packsDir, 'demo')));

    // O(1) file lookup with nested path, normalized path, and security traversal rejection
    const kickPath = packs.file('demo', 'drums/kick.wav');
    expect(kickPath).toBe(resolve(packsDir, 'demo/samples/drums/kick.wav'));
    expect(packs.file('demo', 'drums/../drums/kick.wav')).toBe(kickPath);
    expect(packs.file('demo', 'drums\\kick.wav')).toBe(kickPath);
    expect(packs.impulse('demo', 'room')).toBe(resolve(packsDir, 'demo/samples/room.wav'));
    expect(packs.file('demo', '../holo-pack.json')).toBeNull();
    expect(packs.file('demo', '../../etc/passwd')).toBeNull();
    expect(packs.file('demo', '/etc/passwd')).toBeNull();
    expect(packs.file('demo', 'drums')).toBeNull();
    expect(packs.file('demo', 'drums/missing.wav')).toBeNull();
    expect(packs.file('unknown', 'drums/kick.wav')).toBeNull();

    // Cached payloads return stable references and ETags
    const s1 = packs.summariesPayload();
    const s2 = packs.summariesPayload();
    expect(s1).toBe(s2);
    expect(s1.etag).toMatch(/^W\/"[A-Za-z0-9_-]{16}"$/);

    const i1 = packs.instrumentPayload('demo', 'kit');
    const i2 = packs.instrumentPayload('demo', 'kit');
    expect(i1).not.toBeNull();
    expect(i1).toBe(i2);
    expect(packs.instrumentPayload('demo', 'nope')).toBeNull();

    // Prove file() does NOT stat disk on lookup: removing the file does not change lookup until scanAsync()
    rmSync(join(packsDir, 'demo/samples/drums/kick.wav'));
    expect(packs.file('demo', 'drums/kick.wav')).toBe(kickPath);

    // After scanAsync(), file set and cached payloads invalidate and update
    writePack(packsDir, 'demo', 'Demo Kit Renamed', oneMiB);
    await packs.scanAsync();
    const s3 = packs.summariesPayload();
    const i3 = packs.instrumentPayload('demo', 'kit');
    expect(s3.etag).not.toBe(s1.etag);
    expect(i3?.etag).not.toBe(i1?.etag);
    expect(JSON.parse(i3?.json ?? '{}').title).toBe('Demo Kit Renamed');
  });
});

describe('Creations mtime/size summary cache', () => {
  it('caches unchanged piece summaries and invalidates on content/mtime change or write()', async () => {
    const creationsDir = join(work, 'creations-cache');
    const root = join(creationsDir, 'game');
    const sessions = join(root, 'sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(root, 'holo.creation.json'),
      JSON.stringify({
        format: 'holo-creation',
        version: 1,
        name: 'game',
        title: 'Game',
        sessions: 'sessions',
      }),
    );
    const p = newProject('Title One');
    p.origin = { creation: 'game', piece: 'overworld', exportedAt: '2026-01-01T00:00:00.000Z' };
    p.tracks = [newTrack('Lead', { type: 'synth', preset: 'lead' }, '#fff')];
    const file = join(sessions, 'overworld.holo.json');
    writeFileSync(file, formatJson(p));

    const creations = new Creations(creationsDir);
    const first = await creations.listAsync();
    expect(first[0]?.pieces).toEqual([
      expect.objectContaining({ piece: 'overworld', title: 'Title One', tracks: 1, edited: 0 }),
    ]);

    // Sync list() hits the same cache cleanly
    const second = creations.list();
    expect(second[0]?.pieces).toEqual(first[0]?.pieces);

    // Updating the file with new content + future mtime invalidates cache
    const updated = { ...p, title: 'Title Two Extended' };
    writeFileSync(file, formatJson(updated));
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future);
    const third = await creations.listAsync();
    expect(third[0]?.pieces[0]?.title).toBe('Title Two Extended');

    // write() explicitly invalidates cache immediately
    const written = { ...updated, title: 'Via Write' };
    creations.write(written);
    const fourth = await creations.listAsync();
    expect(fourth[0]?.pieces[0]?.title).toBe('Via Write');
  });
});

describe('audio-files writeWav byte-exactness and worker_threads convertToWavAsync', () => {
  it('writes byte-identical 32-bit float WAV files for mono, stereo, and 4ch multi-chunk audio', () => {
    const dir = join(work, 'wav-exact');
    mkdirSync(dir, { recursive: true });

    const makeChannel = (len: number, offset: number) => {
      const ch = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        ch[i] = Math.sin((i + offset) * 0.013) * 0.8;
      }
      ch[0] = 0;
      ch[1] = -0;
      ch[2] = 1;
      ch[3] = -1;
      ch[4] = 1e-38; // subnormal float32
      ch[5] = -1e-38;
      return ch;
    };

    for (const count of [1, 2, 4]) {
      // > 16384 frames so multi-chunk writing is exercised
      const frames = 20003;
      const channels = Array.from({ length: count }, (_, c) => makeChannel(frames, c * 17));
      const outPath = join(dir, `ch${count}.wav`);
      const info = writeWav(outPath, channels, 48000);
      expect(info).toEqual({ rate: 48000, channels: count, frames, seconds: frames / 48000 });

      const actual = readFileSync(outPath);
      const expected = referenceFloatWav(channels, 48000);
      expect(actual.equals(expected)).toBe(true);
    }
  });

  it('converts FLAC in a worker thread with byte-identical output to sync convertToWav and rejects corrupt input', async () => {
    const dir = join(work, 'worker-convert');
    mkdirSync(dir, { recursive: true });
    const src = join(FIXTURES, 'stereo16-ls.flac');
    const syncOut = join(dir, 'sync.wav');
    const asyncOut = join(dir, 'async.wav');

    const syncInfo = convertToWav(src, syncOut);
    const asyncInfo = await convertToWavAsync(src, asyncOut);

    expect(asyncInfo).toEqual(syncInfo);
    expect(readFileSync(asyncOut).equals(readFileSync(syncOut))).toBe(true);

    const bad = join(dir, 'bad.flac');
    writeFileSync(bad, 'fLaC definitely corrupt');
    await expect(convertToWavAsync(bad, join(dir, 'bad.wav'))).rejects.toThrow();
  });
});

describe('HTTP ETags / 304, originMap in /api/creations, and fast .wav probe', () => {
  it('serves 304 on ETag hits without reading project blobs, and probes .wav before fallback readdir', async () => {
    const dataDir = join(work, 'http-data');
    const creationsDir = join(work, 'http-creations');
    const packsDir = join(dataDir, 'packs');

    // Create a pack + creation before building app
    mkdirSync(join(packsDir, 'p1/samples'), { recursive: true });
    writeFileSync(join(packsDir, 'p1/samples/hit.wav'), Buffer.alloc(256));
    writeFileSync(
      join(packsDir, 'p1/holo-pack.json'),
      JSON.stringify({
        id: 'p1',
        name: 'Pack One',
        license: 'CC0-1.0',
        credit: 'test',
        source: { kind: 'local' },
        root: 'samples',
        instruments: [
          {
            name: 'drum',
            title: 'Drum',
            category: 'Drums',
            release: 0.1,
            attack: 0,
            oneShot: true,
            velocityRange: 12,
            zones: [
              {
                file: 'hit.wav',
                root: 36,
                lo: 36,
                hi: 36,
                lovel: 1,
                hivel: 127,
                gain: 0,
                start: 0,
                end: 10,
                loopStart: 0,
                loopEnd: 0,
                rate: 48000,
                rr: 1,
              },
            ],
          },
        ],
      }),
    );

    const cRoot = join(creationsDir, 'mygame');
    mkdirSync(join(cRoot, 'sessions'), { recursive: true });
    writeFileSync(
      join(cRoot, 'holo.creation.json'),
      JSON.stringify({
        format: 'holo-creation',
        version: 1,
        name: 'mygame',
        title: 'My Game',
        sessions: 'sessions',
      }),
    );
    const pieceDoc = newProject('Boss');
    pieceDoc.origin = { creation: 'mygame', piece: 'boss', exportedAt: '2026-01-01T00:00:00.000Z' };
    writeFileSync(join(cRoot, 'sessions/boss.holo.json'), formatJson(pieceDoc));

    const { app, services } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      creationsDir,
      webDir: join(work, 'no-web'),
      repoDir,
      networkMidi: null,
    });

    try {
      // 1. Project ETag + 304 without calling store.get()
      const created = (
        await app.inject({
          method: 'POST',
          url: '/api/projects',
          payload: { doc: pieceDoc },
        })
      ).json() as Project;

      const r1 = await app.inject({ method: 'GET', url: `/api/projects/${created.id}` });
      expect(r1.statusCode).toBe(200);
      expect(r1.headers.etag).toBe(`W/"${created.id}-r0"`);
      expect(r1.headers['cache-control']).toBe('no-cache');

      const getSpy = vi.spyOn(services.store, 'get');
      const r304 = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}`,
        headers: { 'if-none-match': `W/"other", ${r1.headers.etag}` },
      });
      expect(r304.statusCode).toBe(304);
      expect(r304.body).toBe('');
      expect(getSpy).not.toHaveBeenCalled();
      getSpy.mockRestore();

      // After save increments revision to 1, old ETag returns 200 with new ETag
      const put = await app.inject({
        method: 'PUT',
        url: `/api/projects/${created.id}`,
        payload: { doc: { ...created, title: 'Boss v2' }, baseRevision: 0 },
      });
      expect(put.statusCode).toBe(200);
      const r2 = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}`,
        headers: { 'if-none-match': String(r1.headers.etag) },
      });
      expect(r2.statusCode).toBe(200);
      expect(r2.headers.etag).toBe(`W/"${created.id}-r1"`);

      // 2. GET /api/packs and /api/packs/:pack/instruments/:name ETag + 304
      const pRes1 = await app.inject({ method: 'GET', url: '/api/packs' });
      expect(pRes1.statusCode).toBe(200);
      expect(pRes1.headers.etag).toMatch(/^W\/"/);
      expect(pRes1.headers['cache-control']).toBe('no-cache');
      const pRes304 = await app.inject({
        method: 'GET',
        url: '/api/packs',
        headers: { 'if-none-match': String(pRes1.headers.etag) },
      });
      expect(pRes304.statusCode).toBe(304);

      const iRes1 = await app.inject({ method: 'GET', url: '/api/packs/p1/instruments/drum' });
      expect(iRes1.statusCode).toBe(200);
      expect(iRes1.headers.etag).toMatch(/^W\/"/);
      const iRes304 = await app.inject({
        method: 'GET',
        url: '/api/packs/p1/instruments/drum',
        headers: { 'if-none-match': String(iRes1.headers.etag) },
      });
      expect(iRes304.statusCode).toBe(304);

      // 3. GET /api/creations uses store.originMap() instead of N+1 findByOrigin()
      const findOriginSpy = vi.spyOn(services.store, 'findByOrigin');
      const cRes = await app.inject({ method: 'GET', url: '/api/creations' });
      expect(cRes.statusCode).toBe(200);
      const cList = cRes.json() as { name: string; pieces: { piece: string; project: string | null }[] }[];
      expect(cList[0]?.pieces[0]?.project).toBe(created.id);
      expect(findOriginSpy).not.toHaveBeenCalled();
      findOriginSpy.mockRestore();

      // 4. GET /api/projects/:id/files/:file fast .wav probe + non-.wav fallback + 404
      const audioDir = join(dataDir, 'audio', created.id);
      mkdirSync(audioDir, { recursive: true });
      writeFileSync(join(audioDir, 'aud_wav123.wav'), 'RIFF-wav-bytes');
      writeFileSync(join(audioDir, 'aud_mp3123.mp3'), 'ID3-mp3-bytes');

      const wavGet = await app.inject({ method: 'GET', url: `/api/projects/${created.id}/files/aud_wav123` });
      expect(wavGet.statusCode).toBe(200);
      expect(wavGet.headers['content-type']).toBe('audio/wav');
      expect(wavGet.headers['cache-control']).toBe('private, max-age=31536000, immutable');
      expect(wavGet.body).toBe('RIFF-wav-bytes');

      const mp3Get = await app.inject({ method: 'GET', url: `/api/projects/${created.id}/files/aud_mp3123` });
      expect(mp3Get.statusCode).toBe(200);
      expect(mp3Get.headers['content-type']).toBe('audio/mpeg');
      expect(mp3Get.body).toBe('ID3-mp3-bytes');

      expect(
        (await app.inject({ method: 'GET', url: `/api/projects/${created.id}/files/aud_missing` })).statusCode,
      ).toBe(404);
      expect((await app.inject({ method: 'GET', url: `/api/projects/prj_no_dir/files/aud_missing` })).statusCode).toBe(
        404,
      );
      expect((await app.inject({ method: 'GET', url: `/api/projects/${created.id}/files/bad..id` })).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  });
});
