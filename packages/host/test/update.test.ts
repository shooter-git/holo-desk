/**
 * The updater's steps on their own: a release's description read and checked, files downloaded only
 * when their checksum matches, unpacked whole or not at all, a release made ready (and not downloaded
 * twice), a version loaded once before anything switches, the songs' database copied, and what nothing
 * names any more removed. Also an update and a rollback done while HO[LO] isn't running.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { layout, readPointer } from '../src/layout.ts';
import { compareVersions, parseManifest, releaseBase } from '../src/manifest.ts';
import {
  cleanup,
  copyHere,
  copyNote,
  downloadFile,
  fetchManifest,
  preflight,
  prepare,
  readState,
  rollbackHere,
  unpack,
  updateHere,
  withFailed,
  writeState,
} from '../src/update.ts';
import { cleanUp, install, pack, release, sha256, standIn, tempDir, win } from './made-up.ts';

afterAll(cleanUp);
const SHA = 'a'.repeat(64);

describe('a release’s description', () => {
  it('is read with its urls made whole, and checked', () => {
    const m = parseManifest(
      JSON.stringify({
        format: 'holo-release',
        version: '0.13.0',
        commit: 'abc',
        bundle: { url: 'holo-desk-0.13.0.tar.gz', sha256: SHA.toUpperCase(), size: 10 },
        node: {
          version: '24.22.3',
          files: { 'win32-x64': { url: 'https://nodejs.org/dist/v24.22.3/n.zip', sha256: SHA } },
        },
      }),
      'https://github.com/o/r/releases/latest/download/',
    );
    expect(m.bundle).toEqual({
      url: 'https://github.com/o/r/releases/latest/download/holo-desk-0.13.0.tar.gz',
      sha256: SHA,
      size: 10,
    });
    expect(m.node.files['win32-x64']?.url).toBe('https://nodejs.org/dist/v24.22.3/n.zip');
  });

  it('refuses one that isn’t whole, or that would fetch over plain http from elsewhere', () => {
    const base = 'https://example.com/r/';
    const ok = {
      format: 'holo-release',
      version: '1.0.0',
      bundle: { url: 'b.tar.gz', sha256: SHA },
      node: { version: '24', files: {} },
    };
    const bad = (change: (m: Record<string, unknown>) => void) => {
      const m = structuredClone(ok) as Record<string, unknown>;
      change(m);
      return () => parseManifest(JSON.stringify(m), base);
    };
    expect(() => parseManifest('not json', base)).toThrow(/readable/);
    expect(bad((m) => (m.format = 'other'))).toThrow(/isn't a HO\[LO\] release/);
    expect(bad((m) => (m.version = '../../x'))).toThrow(/version/);
    expect(bad((m) => (m.bundle = { url: 'b', sha256: 'short' }))).toThrow(/bundle/);
    expect(bad((m) => (m.bundle = { url: 'http://example.com/b', sha256: SHA }))).toThrow(/https/);
    expect(bad((m) => (m.node = { version: '24/../..', files: {} }))).toThrow(/Node/);
    // from this computer, plain http is fine (a test, or releases served from a folder here)
    expect(parseManifest(JSON.stringify(ok), 'http://127.0.0.1:9/').bundle.url).toBe('http://127.0.0.1:9/b.tar.gz');
  });

  it('is looked for at HOLO_RELEASE_BASE, else the public repository’s latest release', () => {
    expect(releaseBase({})).toBe('https://github.com/shooter-git/holo-desk/releases/latest/download/');
    expect(releaseBase({ HOLO_RELEASE_BASE: 'http://127.0.0.1:8080/r' })).toBe('http://127.0.0.1:8080/r/');
  });

  it('orders versions as numbers, a pre-release before its release', () => {
    expect(compareVersions('0.13.0', '0.9.40')).toBeGreaterThan(0);
    expect(compareVersions('0.12.2', '0.12.10')).toBeLessThan(0);
    expect(compareVersions('0.13.0-rc.1', '0.13.0')).toBeLessThan(0);
    expect(compareVersions('0.13.0-rc.2', '0.13.0-rc.10')).toBeLessThan(0);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
  });
});

/** A server giving `body` at /f, a redirect to it at /r, and 404 elsewhere. */
async function serve(body: Buffer) {
  const s = createServer((req, res) => {
    if (req.url === '/f') return res.end(body);
    if (req.url === '/r') {
      res.writeHead(302, { location: '/f' });
      return res.end();
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((r) => s.close(r)) };
}

describe('downloading', () => {
  it('keeps a file only when its checksum (and size) are the release’s', async () => {
    const body = Buffer.from('the bundle');
    const right = sha256Of(body);
    const s = await serve(body);
    const dir = tempDir('holo-dl-');
    try {
      await downloadFile({ url: `${s.base}/r`, sha256: right, size: body.length }, join(dir, 'ok'));
      expect(readFileSync(join(dir, 'ok'), 'utf8')).toBe('the bundle');
      await expect(downloadFile({ url: `${s.base}/f`, sha256: SHA }, join(dir, 'bad'))).rejects.toThrow(/checksum/);
      await expect(downloadFile({ url: `${s.base}/f`, sha256: right, size: 3 }, join(dir, 'size'))).rejects.toThrow(
        /size/,
      );
      await expect(downloadFile({ url: `${s.base}/none`, sha256: right }, join(dir, 'gone'))).rejects.toThrow(/404/);
      expect(readdirSync(dir).sort()).toEqual(['ok']);
    } finally {
      await s.close();
    }
  });
});

const sha256Of = (b: Buffer) => {
  const f = join(tempDir('holo-sum-'), 'f');
  writeFileSync(f, b);
  return sha256(f);
};

describe('unpacking', () => {
  it('unpacks whole, dropping leading folders when asked', () => {
    const src = tempDir('holo-src-');
    mkdirSync(join(src, 'top', 'bin'), { recursive: true });
    writeFileSync(join(src, 'top', 'bin', 'x'), 'x');
    const archive = pack(src, join(tempDir('holo-arc-'), 'a.tar.gz'));
    const to = join(tempDir('holo-to-'), 'out');
    unpack(archive, to, 2);
    expect(readFileSync(join(to, 'bin', 'x'), 'utf8')).toBe('x');
  });

  it('leaves nothing behind when it can’t', () => {
    const dir = tempDir('holo-bad-');
    writeFileSync(join(dir, 'a.tar.gz'), 'not an archive');
    expect(() => unpack(join(dir, 'a.tar.gz'), join(dir, 'out'))).toThrow(/Couldn't unpack/);
    expect(readdirSync(dir)).toEqual(['a.tar.gz']);
  });
});

describe('a release made ready here', () => {
  it.skipIf(win)('downloads its Node and its bundle once, and checks what it unpacked', async () => {
    const home = install('1.0.0', 1);
    const r = await release('2.0.0', { nodeVersion: '24.99.0' });
    try {
      const m = await fetchManifest(r.base);
      const said: string[] = [];
      expect(await prepare(home, m, { say: (l) => said.push(l) })).toEqual({ version: '2.0.0', node: '24.99.0' });
      const L = layout(home);
      expect(existsSync(L.node('24.99.0'))).toBe(true);
      expect(JSON.parse(readFileSync(join(L.version('2.0.0'), 'release.json'), 'utf8')).version).toBe('2.0.0');
      expect(said).toEqual(['Downloading Node 24.99.0', 'Downloading HO[LO] 2.0.0']);
      expect(readdirSync(join(home, 'downloads'))).toEqual([]);
      // ready already: nothing downloaded again
      const before = r.asked.length;
      await prepare(home, m);
      expect(r.asked.length).toBe(before);
    } finally {
      await r.close();
    }
  });

  it('uses the Node it has, and refuses a bundle that’s some other version', async () => {
    const home = install('1.0.0', 1);
    // the description says 3.0.0, its bundle is 2.0.0's
    const r = await release('2.0.0', { manifest: (m) => (m.version = '3.0.0') });
    try {
      const m = await fetchManifest(r.base);
      await expect(prepare(home, m)).rejects.toThrow(/some other version/);
      expect(existsSync(layout(home).version('3.0.0'))).toBe(false);
      expect(r.asked.some((a) => a.startsWith('node-'))).toBe(false);
    } finally {
      await r.close();
    }
  });

  it('says so when the release has no Node for this computer', async () => {
    const home = install('1.0.0', 1);
    const r = await release('2.0.0', {
      nodeVersion: '25.0.0',
      manifest: (m) => ((m.node as { files: object }).files = {}),
    });
    try {
      await expect(prepare(home, await fetchManifest(r.base))).rejects.toThrow(/no Node for this computer/);
    } finally {
      await r.close();
    }
  });
});

describe('before switching', () => {
  it('loads a version once with its own Node: its supervisor, server and runner', () => {
    const home = install('1.0.0', 1);
    standIn(layout(home).version('2.0.0'), '2.0.0', { broken: true });
    expect(preflight(home, { version: '1.0.0', node: '24' })).toBeNull();
    expect(preflight(home, { version: '2.0.0', node: '24' })).toMatch(/this version is broken/);
  });

  it('copies the songs’ database from here when no server is running', async () => {
    const data = tempDir('holo-data-');
    expect(await copyHere(data)).toBeNull(); // nothing yet
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(data, 'holo.db'));
    db.exec("create table songs (name text); insert into songs values ('one')");
    db.close();
    const said = await copyHere(data, new Date('2026-01-02T03:04:05.000Z'));
    expect(said).toMatch(/copied first: backups[/\\]holo-before-update-20260102T030405Z\.db/);
    const copy = new DatabaseSync(join(data, 'backups', 'holo-before-update-20260102T030405Z.db'));
    expect(copy.prepare('select name from songs').all()).toEqual([{ name: 'one' }]);
    copy.close();
    expect(await copyHere(data, new Date(), 1)).toMatch(/No room/);
  });

  it('says what became of a copy the server was asked for', () => {
    expect(copyNote(200, { file: 'backups/x.db', size: 3 * 1024 ** 2 })).toBe(
      'The songs’ database was copied first: backups/x.db (3 MB)',
    );
    expect(copyNote(507, { need: 2 * 1024 ** 3, free: 1024 ** 3 })).toMatch(
      /No room .* needs 2\.0 GB, 1\.0 GB are free/,
    );
    expect(copyNote(403, null)).toMatch(/runner key/);
  });
});

describe('what the updater knows', () => {
  it('keeps state.json whole, and the last 20 versions that didn’t start', () => {
    const file = join(tempDir('holo-state-'), 'state.json');
    expect(readState(file)).toMatchObject({ failed: [], trying: null, previous: null });
    let s = writeState(file, { trying: '2.0.0', previous: { version: '1.0.0', node: '24' } });
    expect(readState(file)).toEqual(s);
    for (let i = 0; i < 25; i++) s = writeState(file, { failed: withFailed(s, `1.${i}.0`) });
    expect(s.failed.length).toBe(20);
    expect(withFailed(s, '1.24.0').at(-1)).toBe('1.24.0');
    writeFileSync(file, '{"previous": {"version": "../x", "node": "24"}, "failed": [1, "2.0.0"]}');
    expect(readState(file)).toMatchObject({ previous: null, failed: ['2.0.0'] });
  });

  it('removes what nothing names any more, and leaves what it can’t for next time', () => {
    const home = tempDir('holo-clean-');
    for (const d of [
      'versions/1.0.0',
      'versions/2.0.0',
      'versions/0.9.0',
      'versions/3.0.0.part',
      'node/24',
      'node/22',
      'downloads/x.tar.gz.part',
    ]) {
      mkdirSync(join(home, d), { recursive: true });
    }
    const gone = cleanup(
      home,
      [
        { version: '2.0.0', node: '24' },
        { version: '1.0.0', node: '24' },
      ],
      (path) => {
        if (path.endsWith('0.9.0')) throw new Error('EBUSY');
        rmSync(path, { recursive: true, force: true });
      },
    );
    expect(gone.map((g) => g.slice(home.length + 1).replace(/\\/g, '/')).sort()).toEqual([
      'downloads/x.tar.gz.part',
      'node/22',
      'versions/3.0.0.part',
    ]);
    expect(readdirSync(join(home, 'versions')).sort()).toEqual(['0.9.0', '1.0.0', '2.0.0']);
    expect(cleanup(home, [])).toEqual([]);
  });
});

describe('updating while HO[LO] isn’t running', () => {
  it('makes the latest release ready, on trial for the next start, the database copied', async () => {
    const home = install('1.0.0', 1);
    const r = await release('2.0.0');
    try {
      const said: string[] = [];
      const res = await updateHere(home, { env: { HOLO_RELEASE_BASE: r.base }, say: (l) => said.push(l) });
      expect(res).toMatchObject({ result: 'ready', version: '2.0.0' });
      const L = layout(home);
      expect(readPointer(L.current)).toEqual({ version: '2.0.0', node: '24' });
      expect(readPointer(L.trial)).toEqual({ version: '1.0.0', node: '24' });
      expect(readState(L.state)).toMatchObject({
        trying: '2.0.0',
        previous: { version: '1.0.0', node: '24' },
        latest: '2.0.0',
      });
      // again: nothing more to do
      writeFileSync(L.current, '2.0.0 24\n');
      expect(await updateHere(home, { env: { HOLO_RELEASE_BASE: r.base } })).toMatchObject({ result: 'up to date' });
    } finally {
      await r.close();
    }
  });

  it('switches nothing to a version that doesn’t load, and skips it from then on', async () => {
    const home = install('1.0.0', 1);
    const r = await release('2.0.0', { broken: true });
    try {
      const res = await updateHere(home, { env: { HOLO_RELEASE_BASE: r.base } });
      expect(res).toMatchObject({ result: 'failed', version: '2.0.0' });
      expect(res.note).toMatch(/doesn't load here/);
      const L = layout(home);
      expect(readPointer(L.current)?.version).toBe('1.0.0');
      expect(existsSync(L.trial)).toBe(false);
      expect(readState(L.state).failed).toEqual(['2.0.0']);
    } finally {
      await r.close();
    }
  });

  it('goes back to the version before, which then waits for a start, and skips the one left', () => {
    const home = install('2.0.0', 1);
    const L = layout(home);
    expect(rollbackHere(home)).toMatchObject({ result: 'failed' }); // nothing before it
    standIn(L.version('1.0.0'), '1.0.0');
    writeState(L.state, { previous: { version: '1.0.0', node: '24' } });
    expect(rollbackHere(home)).toMatchObject({ result: 'ready', version: '1.0.0' });
    expect(readPointer(L.current)?.version).toBe('1.0.0');
    expect(readPointer(L.trial)?.version).toBe('2.0.0');
    expect(readState(L.state)).toMatchObject({ failed: ['2.0.0'], previous: { version: '2.0.0', node: '24' } });
  });
});
