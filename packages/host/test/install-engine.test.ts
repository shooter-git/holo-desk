/**
 * HO[LO] Engine on its own (deploy/installer/install-engine.sh and .ps1): plain ASCII, POSIX sh that reads
 * nothing from its input, and the shell one run for real against a stand-in release with a stand-in
 * Engine: it downloads only what matches the release's checksum, puts it in place, leaves it be when it's
 * there already, and with HOLO_SERVE has the Engine start when you sign in, serving that studio.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cleanUp, tempDir, win } from './made-up.ts';

afterAll(cleanUp);
const REPO = join(import.meta.dirname, '..', '..', '..');
const SH = join(REPO, 'deploy', 'installer', 'install-engine.sh');
const PS1 = join(REPO, 'deploy', 'installer', 'install-engine.ps1');

/** A zip of one file, as zip makes it. */
function zipOf(name: string, data: Buffer): Buffer {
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
  central.writeUInt32LE(0o100755 * 0x10000, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([local, n, body, central, n, end]);
}

describe('the installers for HO[LO] Engine on its own', () => {
  it('are plain ASCII; the shell one POSIX sh that reads nothing from its input', () => {
    for (const file of [SH, PS1]) {
      const text = readFileSync(file, 'utf8');
      expect(
        [...text].filter((c) => c.charCodeAt(0) > 126),
        file,
      ).toEqual([]);
    }
    const script = readFileSync(SH, 'utf8');
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    for (const sh of ['sh', 'dash']) {
      const r = spawnSync(sh, ['-n', SH], { encoding: 'utf8' });
      if (r.error) continue;
      expect(r.status, `${sh} -n: ${r.stderr}`).toBe(0);
    }
    const code = script
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\[\[|^\s*function\s|\$\{\w+\/\/|<<<|^\s*(declare|local)\s/m);
    expect(code).not.toMatch(/(^|[;&|{(]\s*)read\s/m);
    expect(code).toMatch(/--start-at-sign-in <\/dev\/null/);
  });

  it('parses as PowerShell', () => {
    const pwsh = spawnSync(win ? 'powershell' : 'pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8',
    });
    if (pwsh.error || pwsh.status !== 0) return; // (no PowerShell here)
    const check = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${PS1.replace(/'/g, "''")}', [ref]$null, [ref]$e); $e.Count`;
    const r = spawnSync(win ? 'powershell' : 'pwsh', ['-NoProfile', '-Command', check], { encoding: 'utf8' });
    expect(r.stdout.trim(), r.stderr).toBe('0');
  });
});

describe.skipIf(win)('install-engine.sh, run', () => {
  let server: Server | null = null;
  let asked: string[] = [];
  afterEach(() => {
    server?.close();
    server = null;
  });

  /** A stand-in release offering a stand-in Engine for this computer, and where it's served. */
  async function release(engine: Buffer, sha = '') {
    const os = process.platform === 'darwin' ? 'darwin' : 'linux';
    const key = `${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    const zip = zipOf(`holo-engine-${key}`, engine);
    const description = JSON.stringify(
      {
        format: 'holo-release',
        version: '0.24.0',
        commit: 'c0ffee',
        bundle: { url: 'holo-desk-0.24.0.tar.gz', sha256: 'a'.repeat(64) },
        // (the same computer's Node, which the installer must not take for the Engine)
        node: { version: '24.0.0', files: { [key]: { url: 'node.tar.gz', sha256: 'b'.repeat(64) } } },
        engine: {
          files: {
            [key]: { url: `holo-engine-${key}.zip`, sha256: sha || createHash('sha256').update(zip).digest('hex') },
          },
        },
      },
      null,
      2,
    );
    asked = [];
    server = createServer((req, res) => {
      asked.push(req.url ?? '');
      if (req.url === '/holo-release.json') return res.end(description);
      if (req.url === `/holo-engine-${key}.zip`) return res.end(zip);
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const a = server.address();
    return `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/`;
  }

  /** Run the installer (its own process: the server answers meanwhile). */
  function install(env: Record<string, string>): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve) => {
      const child = spawn('sh', [SH], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => {
        out += d;
      });
      child.stderr.on('data', (d) => {
        out += d;
      });
      child.on('close', (code) => resolve({ code, out }));
    });
  }

  // a stand-in Engine: writes down the arguments it was given, one a line
  const standIn = (log: string) => Buffer.from(`#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done >>'${log}'\n`);

  it('puts the Engine in place, checked, and has it start when you sign in, serving the studio named', async () => {
    const home = tempDir('holo-engine-only-');
    const said = join(home, 'said.txt');
    const base = await release(standIn(said));
    const env = {
      HOLO_HOME: join(home, 'holo'),
      HOLO_RELEASE_BASE: base,
      HOLO_SERVE: 'https://studio.example:47801',
      HOLO_ENGINE_NAME: 'Plugin PC',
    };
    const first = await install(env);
    expect(first.code, first.out).toBe(0);
    const engine = join(home, 'holo', 'engine', 'holo-engine');
    expect(statSync(engine).mode & 0o111).not.toBe(0);
    expect(readFileSync(said, 'utf8').split('\n')).toEqual([
      '--serve',
      'https://studio.example:47801',
      '--name',
      'Plugin PC',
      '--start-at-sign-in',
      '',
    ]);
    expect(asked.filter((u) => u.endsWith('.zip'))).toHaveLength(1);
    // again: here already, not downloaded again
    asked.length = 0;
    const again = await install(env);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('(here already)');
    expect(asked.filter((u) => u.endsWith('.zip'))).toHaveLength(0);
  }, 30_000);

  it('refuses an Engine that isn’t what the release says, and puts nothing in place', async () => {
    const home = tempDir('holo-engine-only-');
    const base = await release(standIn(join(home, 'said.txt')), 'c'.repeat(64));
    const r = await install({ HOLO_HOME: join(home, 'holo'), HOLO_RELEASE_BASE: base });
    expect(r.code).toBe(1);
    expect(r.out).toContain('its checksum doesn’t match'.replace('’', "'"));
    expect(existsSync(join(home, 'holo', 'engine', 'holo-engine'))).toBe(false);
  }, 30_000);

  it('without HOLO_SERVE, only puts it in place; and never takes a studio address that isn’t one', async () => {
    const home = tempDir('holo-engine-only-');
    const said = join(home, 'said.txt');
    const base = await release(standIn(said));
    const r = await install({ HOLO_HOME: join(home, 'holo'), HOLO_RELEASE_BASE: base });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('start it in a terminal');
    expect(existsSync(said)).toBe(false);
    writeFileSync(said, '');
    const bad = await install({ HOLO_HOME: join(home, 'holo'), HOLO_RELEASE_BASE: base, HOLO_SERVE: 'studio.example' });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("HOLO_SERVE isn't a studio's address");
  }, 30_000);
});
