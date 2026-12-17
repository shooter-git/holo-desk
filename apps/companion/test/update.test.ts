/**
 * HO[LO] Engine keeping itself and its add-ons up to date (update.ts), against a stand-in release server:
 * a newer Engine downloaded, checked against its sha256 and run once before anything changes, then
 * swapped in and started again only once nothing plays through it; one that doesn't match its checksum,
 * or says another version, never used; an add-on's new zip unpacked beside it and swapped in with its
 * plugins looked at again; what an earlier move left cleaned up. The Engine run once and the start again
 * are stood in for, so it runs alike on every system.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { EngineUpdate } from '@holo/engine/companion';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FormatModule } from '../src/plugins/modules.ts';
import { findModules } from '../src/plugins/modules.ts';
import { addonPaths, enginePaths, parseAddonRelease, Updater, type UpdaterOptions } from '../src/update.ts';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const KEY = 'test-x64';
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-update-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A zip of these files (deflated), as zip makes them. */
function zipOf(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n, body);
    centrals.push(central, n);
    at += 30 + n.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The stand-in release server: paths to what they answer. */
let server: Server | null = null;
let files: Record<string, Buffer | string> = {};
let asked: string[] = [];
afterEach(() => {
  server?.close();
  server = null;
});
async function releases(answers: Record<string, Buffer | string>): Promise<string> {
  files = answers;
  asked = [];
  server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const body = files[req.url ?? ''];
    if (body === undefined) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200);
    res.end(body);
  });
  await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
  const a = server.address();
  return `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
}

/** A release's description offering these Engine downloads. */
function release(version: string, engine: Record<string, { url: string; data: Buffer }>): string {
  return JSON.stringify({
    format: 'holo-release',
    version,
    commit: 'c0ffee',
    bundle: { url: 'holo-desk.tar.gz', sha256: 'a'.repeat(64) },
    node: { version: '24.0.0', files: {} },
    engine: {
      files: Object.fromEntries(Object.entries(engine).map(([k, v]) => [k, { url: v.url, sha256: sha(v.data) }])),
    },
  });
}

/** An Engine and how its updater did: what it said, what it started again into, whether it stopped first. */
function engine(dir: string, more: Partial<UpdaterOptions> = {}) {
  const exe = join(dir, 'holo-engine');
  writeFileSync(exe, 'the engine as it was');
  const told: EngineUpdate[] = [];
  const started: { exe: string; args: string[]; bytes: string }[] = [];
  const lines: string[] = [];
  const forgot: string[] = [];
  let closed = 0;
  let busy: string | null = null;
  const updater = new Updater({
    exe,
    version: '0.23.0',
    args: ['--serve', 'https://studio.example'],
    key: KEY,
    platform: 'linux',
    modules: [],
    busy: () => busy,
    close: async () => {
      closed++;
    },
    said: (u) => told.push(u),
    forget: (f) => forgot.push(f),
    log: (l) => lines.push(l),
    probe: async (file) => {
      const text = readFileSync(file, 'utf8');
      return /says (\S+)/.exec(text)?.[1] ?? '';
    },
    relaunch: (e, args) => started.push({ exe: e, args, bytes: readFileSync(e, 'utf8') }),
    ...more,
  });
  return {
    exe,
    updater,
    told,
    started,
    lines,
    forgot,
    closed: () => closed,
    setBusy: (b: string | null) => {
      busy = b;
    },
  };
}

describe('HO[LO] Engine updating itself', () => {
  it('downloads a newer one, checks it, waits for quiet, swaps it in and starts again as it was started', async () => {
    const data = Buffer.from('the new engine says 0.23.1');
    const base = await releases({
      '/holo-release.json': release('0.23.1', { [KEY]: { url: 'holo-engine-test-x64', data } }),
      '/holo-engine-test-x64': data,
    });
    const e = engine(temp(), { base: `${base}/` });
    e.setBusy('a studio is playing through it');
    await e.updater.check();
    expect(e.started).toEqual([]);
    expect(e.updater.status()).toEqual({
      state: 'ready',
      version: '0.23.1',
      waiting: 'a studio is playing through it',
    });
    expect(readFileSync(e.exe, 'utf8')).toBe('the engine as it was');
    expect(e.told.some((u) => u.state === 'downloading' && u.version === '0.23.1')).toBe(true);
    // looked at again: not downloaded twice
    await e.updater.check();
    expect(asked.filter((u) => u === '/holo-engine-test-x64')).toHaveLength(1);
    // quiet: stopped, swapped, started again with its arguments
    e.setBusy(null);
    await e.updater.check();
    expect(e.closed()).toBe(1);
    expect(e.started).toEqual([
      { exe: e.exe, args: ['--serve', 'https://studio.example'], bytes: 'the new engine says 0.23.1' },
    ]);
    expect(existsSync(enginePaths(e.exe, 'linux').update)).toBe(false);
  });

  it('moves at once when the studio asks, whatever plays', async () => {
    const data = Buffer.from('the new engine says 0.24.0');
    const base = await releases({
      '/holo-release.json': release('0.24.0', { [KEY]: { url: 'e', data } }),
      '/e': data,
    });
    const e = engine(temp(), { base: `${base}/` });
    e.setBusy('a studio is playing through it');
    await e.updater.check();
    expect(e.started).toEqual([]);
    await e.updater.restartNow();
    expect(e.started.map((s) => s.bytes)).toEqual(['the new engine says 0.24.0']);
  });

  it('takes a zipped one (macOS, Linux) out of its zip', async () => {
    const zip = zipOf({ 'holo-engine-linux-x64': Buffer.from('zipped, it says 0.23.2') });
    const base = await releases({
      '/holo-release.json': release('0.23.2', { [KEY]: { url: 'holo-engine-linux-x64.zip', data: zip } }),
      '/holo-engine-linux-x64.zip': zip,
    });
    const e = engine(temp(), { base: `${base}/` });
    await e.updater.check();
    expect(e.started.map((s) => s.bytes)).toEqual(['zipped, it says 0.23.2']);
  });

  it('never uses one that isn’t what the release says, or that says another version', async () => {
    const data = Buffer.from('the new engine says 0.23.1');
    const base = await releases({
      '/holo-release.json': release('0.23.1', { [KEY]: { url: 'e', data } }),
      '/e': Buffer.from('something else entirely'),
    });
    const e = engine(temp(), { base: `${base}/` });
    await e.updater.check();
    expect(e.started).toEqual([]);
    expect(e.updater.status()).toMatchObject({ state: 'failed', version: '0.23.1' });
    expect(e.updater.status().error).toMatch(/checksum/);
    expect(readFileSync(e.exe, 'utf8')).toBe('the engine as it was');

    const liar = Buffer.from('this one says 0.22.0');
    files = {
      '/holo-release.json': release('0.23.1', { [KEY]: { url: 'e', data: liar } }),
      '/e': liar,
    };
    await e.updater.check();
    expect(e.started).toEqual([]);
    expect(e.updater.status().error).toMatch(/says it's 0\.22\.0, not 0\.23\.1/);
    expect(existsSync(enginePaths(e.exe, 'linux').update)).toBe(false);
  });

  it('leaves it be when the release is the same or older, or has no Engine for this computer', async () => {
    const data = Buffer.from('says 0.23.0');
    const base = await releases({
      '/holo-release.json': release('0.23.0', { [KEY]: { url: 'e', data } }),
      '/e': data,
    });
    const e = engine(temp(), { base: `${base}/` });
    await e.updater.check();
    expect(e.updater.status()).toEqual({ state: 'current' });
    files['/holo-release.json'] = release('0.30.0', { 'other-arm64': { url: 'e', data } });
    await e.updater.check();
    expect(e.updater.status()).toEqual({ state: 'current' });
    expect(asked).not.toContain('/e');
  });

  it('cleans up what an earlier move left', () => {
    const dir = temp();
    const p = enginePaths(join(dir, 'holo-engine'), 'linux');
    for (const f of [p.old, p.update, `${p.download}.zip.part`]) writeFileSync(f, 'left');
    engine(dir);
    expect(readdirSync(dir).sort()).toEqual(['holo-engine']);
    const win = enginePaths('C:\\HOLO\\holo-engine-windows-x64.exe', 'win32');
    expect(win.update.endsWith('holo-engine-windows-x64.update.exe')).toBe(true);
    expect(win.old.endsWith('holo-engine-windows-x64.old.exe')).toBe(true);
  });
});

describe('an add-on updating itself', () => {
  /** An add-on folder, as findModules reads it. */
  function addon(root: string, version: string, updates: string): FormatModule {
    const dir = join(root, 'addons', 'test-fmt');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'module.json'),
      JSON.stringify({
        format: 'test-fmt',
        name: 'TESTFMT',
        protocol: 1,
        exe: 'helper',
        ext: ['.x'],
        version,
        updates,
      }),
    );
    writeFileSync(join(dir, 'helper'), 'old helper');
    const [m] = findModules([join(root, 'addons')], []);
    if (!m) throw new Error('the add-on wasn’t found');
    return m;
  }

  it('downloads its new zip, unpacks it beside it, and swaps it in, its plugins looked at again', async () => {
    const zip = zipOf({
      'module.json': Buffer.from(
        JSON.stringify({
          format: 'test-fmt',
          name: 'TESTFMT',
          protocol: 1,
          exe: 'helper',
          ext: ['.x'],
          version: '0.2.0',
        }),
      ),
      helper: Buffer.from('new helper'),
      'docs/README.md': Buffer.from('read me'),
    });
    const base = await releases({
      '/holo-addon.json': JSON.stringify({
        format: 'holo-addon',
        id: 'test-fmt',
        version: '0.2.0',
        protocol: 1,
        files: { [KEY]: { url: 'test-fmt.zip', sha256: sha(zip) } },
      }),
      '/test-fmt.zip': zip,
      // (no Engine release: only the add-on moves)
    });
    const root = temp();
    const m = addon(root, '0.1.0', `${base}/holo-addon.json`);
    expect(m).toMatchObject({ version: '0.1.0', updates: `${base}/holo-addon.json` });
    const e = engine(root, { base: `${base}/`, modules: [m] });
    e.setBusy('installed plugins are loaded');
    await e.updater.check();
    expect(e.updater.status()).toMatchObject({
      state: 'ready',
      addons: [{ name: 'TESTFMT', version: '0.2.0' }],
      waiting: 'installed plugins are loaded',
    });
    // the unpacked one isn't a module of its own meanwhile
    expect(findModules([join(root, 'addons')], []).map((x) => x.dir)).toEqual([m.dir]);
    expect(readFileSync(join(m.dir, 'helper'), 'utf8')).toBe('old helper');
    e.setBusy(null);
    await e.updater.check();
    expect(readFileSync(join(m.dir, 'helper'), 'utf8')).toBe('new helper');
    expect(readFileSync(join(m.dir, 'docs', 'README.md'), 'utf8')).toBe('read me');
    expect(e.forgot).toEqual(['test-fmt']);
    expect(e.started).toHaveLength(1);
    // (the Engine itself stayed as it was)
    expect(readFileSync(e.exe, 'utf8')).toBe('the engine as it was');
    expect(existsSync(addonPaths(m.dir).update)).toBe(false);
  });

  it('refuses a release for another helper protocol, or one whose zip isn’t a module', async () => {
    const bad = zipOf({ helper: Buffer.from('no module.json here') });
    const base = await releases({
      '/holo-addon.json': JSON.stringify({
        format: 'holo-addon',
        id: 'test-fmt',
        version: '0.2.0',
        protocol: 2,
        files: { [KEY]: { url: 'z.zip', sha256: sha(bad) } },
      }),
      '/z.zip': bad,
    });
    const root = temp();
    const m = addon(root, '0.1.0', `${base}/holo-addon.json`);
    const e = engine(root, { base: `${base}/`, modules: [m] });
    await e.updater.check();
    expect(e.updater.status().error).toMatch(/helper protocol 2/);
    expect(asked).not.toContain('/z.zip');
    files['/holo-addon.json'] = JSON.stringify({
      format: 'holo-addon',
      id: 'test-fmt',
      version: '0.2.0',
      protocol: 1,
      files: { [KEY]: { url: 'z.zip', sha256: sha(bad) } },
    });
    await e.updater.check();
    expect(e.updater.status().error).toMatch(/no module\.json/);
    expect(e.started).toEqual([]);
    expect(readFileSync(join(m.dir, 'helper'), 'utf8')).toBe('old helper');
  });

  it('reads a release’s description strictly', () => {
    const base = 'https://example.com/releases/latest/download/holo-addon.json';
    const r = parseAddonRelease(
      JSON.stringify({
        format: 'holo-addon',
        id: 'vst2',
        version: '0.1.2',
        protocol: 1,
        files: { darwin: { url: 'holo-vst2-darwin.zip', sha256: 'B'.repeat(64) } },
      }),
      base,
    );
    expect(r.files.darwin).toEqual({
      url: 'https://example.com/releases/latest/download/holo-vst2-darwin.zip',
      sha256: 'b'.repeat(64),
    });
    expect(() => parseAddonRelease('{"format":"holo-release"}', base)).toThrow(/isn't an add-on/);
    expect(() =>
      parseAddonRelease(
        JSON.stringify({
          format: 'holo-addon',
          id: 'vst2',
          version: '1',
          protocol: 1,
          files: { x: { url: 'http://elsewhere.example/z.zip', sha256: 'b'.repeat(64) } },
        }),
        base,
      ),
    ).toThrow(/https/);
  });
});
