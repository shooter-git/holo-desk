/**
 * Made-up installed copies for the tests: a home with this Node as node/<version>, stand-in versions
 * (a server that answers /api/health and /api/backup as the real one does, a runner, and the files a
 * preflight loads), and a release server on this computer offering a version as the real releases do.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const win = process.platform === 'win32';
const made: string[] = [];

/**
 * A temporary folder of the tests' removed, tried again a while (Windows may hold one a moment after a
 * process in it ended): one that still can't be is left in the temporary folder, never failing the tests.
 */
export function removeTemp(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // left in the temporary folder
  }
}

/** Everything made here, removed (afterAll). */
export function cleanUp(): void {
  for (const d of made.splice(0)) removeTemp(d);
}

export function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** This Node, as node/<version> in `home` (a link where links can be made, else a copy). */
export function addNode(home: string, version: string): void {
  const node = win ? join(home, 'node', version, 'node.exe') : join(home, 'node', version, 'bin', 'node');
  mkdirSync(join(node, '..'), { recursive: true });
  if (win) {
    try {
      linkSync(process.execPath, node);
    } catch {
      copyFileSync(process.execPath, node);
    }
  } else symlinkSync(process.execPath, node);
}

/** A port nothing listens on just now. */
export async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

export interface StandIn {
  /** The server never answers (it runs, but its health says it's someone else). */
  silent?: boolean;
  /** The server's code doesn't load (a preflight finds it). */
  broken?: boolean;
  /** The server takes a second to stop when asked. */
  slowStop?: boolean;
}

/**
 * A stand-in version in `dir` (versions/<v>, or a folder to pack as a release). Its server answers
 * /api/health on HOLO_PORT as `version` (busy while `<home>/busy` exists) and /api/backup with the runner
 * key in HOLO_DATA_DIR (noting each in `<home>/backups.txt`); its runner says it's up. Both stop on
 * 'stop' or a closed channel, as the real ones do.
 */
export function standIn(dir: string, version: string, o: StandIn = {}): void {
  const files: Record<string, string> = {
    'release.json': `${JSON.stringify({ format: 'holo-bundle', version })}\n`,
    'packages/host/src/loader.cjs': '',
    'packages/host/src/supervisor.ts': 'export const supervisor = true;\n',
    'apps/server/src/app.ts': o.broken ? "throw new Error('this version is broken');\n" : 'export const app = true;\n',
    'packages/cli/src/runner.ts': 'export const runner = true;\n',
    'apps/server/src/main.ts': `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
const home = process.env.HOLO_HOME;
const server = createServer((req, res) => {
  if (req.url === '/api/health') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ok: true, version: ${JSON.stringify(o.silent ? 'someone else' : version)}, busy: existsSync(join(home, 'busy')), install: 'installer', host: process.env.HOLO_HOST_ID }));
  }
  if (req.url === '/api/backup' && req.method === 'POST') {
    const key = readFileSync(join(process.env.HOLO_DATA_DIR, 'runner.key'), 'utf8').trim();
    if (req.headers['x-holo-runner-key'] !== key) { res.statusCode = 403; return res.end('{}'); }
    appendFileSync(join(home, 'backups.txt'), ${JSON.stringify(`${version}\n`)});
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ file: 'backups/holo-before-update.db', size: 2048 }));
  }
  res.statusCode = 404;
  res.end();
});
server.listen(Number(process.env.HOLO_PORT), '127.0.0.1', () => console.log('server up', ${JSON.stringify(version)}));
const stop = () => setTimeout(() => server.close(() => process.exit(0)), ${o.slowStop ? 1000 : 0});
process.on('message', (m) => m === 'stop' && stop());
process.once('disconnect', stop);
`,
    'packages/cli/src/main.ts': `console.log('runner up', ${JSON.stringify(version)}, process.argv.slice(2).join(' '));
setInterval(() => {}, 1000);
process.on('message', (m) => m === 'stop' && process.exit(0));
process.once('disconnect', () => process.exit(0));
`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** A made-up installed copy running `version` (stand-in) on Node "24", its server on `port`. */
export function install(version: string, port: number, o: StandIn = {}): string {
  const home = tempDir('holo-update-test-');
  addNode(home, '24');
  standIn(join(home, 'versions', version), version, o);
  writeFileSync(join(home, 'current'), `${version} 24\n`);
  mkdirSync(join(home, 'data'));
  writeFileSync(join(home, 'data', 'runner.key'), 'the-runner-key\n');
  writeFileSync(
    join(home, 'holo.env'),
    `HOLO_INSTALL=installer\nHOLO_PORT=${port}\nHOLO_DATA_DIR=${join(home, 'data')}\nHOLO_UPDATE_WAIT_S=4\n`,
  );
  return home;
}

/** A folder packed as a release bundle is (names from its top, no top folder). */
export function pack(dir: string, out: string): string {
  const r = spawnSync('tar', ['-czf', out, '-C', dir, '.'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

export const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

export interface Release {
  base: string;
  /** Each path asked for, in order. */
  asked: string[];
  close(): Promise<void>;
}

/**
 * A release server offering stand-in `version` as the real releases do: holo-release.json, its bundle,
 * and (POSIX) a Node archive with a link to this Node, named for `nodeVersion`. `manifest` changes what
 * the description says (a wrong checksum, say).
 */
export async function release(
  version: string,
  o: StandIn & { nodeVersion?: string; manifest?: (m: Record<string, unknown>) => void } = {},
): Promise<Release> {
  const dir = tempDir('holo-release-');
  const stage = tempDir('holo-stage-');
  standIn(stage, version, o);
  const bundle = pack(stage, join(dir, `holo-desk-${version}.tar.gz`));
  const nodeVersion = o.nodeVersion ?? '24';
  const files: Record<string, { url: string; sha256: string }> = {};
  if (!win) {
    const n = tempDir('holo-node-');
    const name = `node-v${nodeVersion}-${process.platform}-${process.arch}`;
    const top = join(n, name);
    mkdirSync(join(top, 'bin'), { recursive: true });
    symlinkSync(process.execPath, join(top, 'bin', 'node'));
    const archive = join(dir, `node-v${nodeVersion}.tar.gz`);
    // as Node's own archives are: one top folder, named, with no ./ before it
    const r = spawnSync('tar', ['-czf', archive, '-C', n, name], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    files[`${process.platform}-${process.arch}`] = { url: `node-v${nodeVersion}.tar.gz`, sha256: sha256(archive) };
  }
  const manifest: Record<string, unknown> = {
    format: 'holo-release',
    version,
    commit: '0123456789abcdef',
    bundle: { url: `holo-desk-${version}.tar.gz`, sha256: sha256(bundle) },
    node: { version: nodeVersion, files },
  };
  o.manifest?.(manifest);
  writeFileSync(join(dir, 'holo-release.json'), JSON.stringify(manifest));
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1));
    asked.push(name);
    try {
      res.end(readFileSync(join(dir, name)));
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}/`,
    asked,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
