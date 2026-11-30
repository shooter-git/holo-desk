/**
 * What keeping an installed copy up to date takes, step by step (the supervisor runs them in order; see
 * supervisor.ts): a release's description, its files downloaded and checked, unpacked beside what runs,
 * loaded once with their own Node before anything switches, a copy of the songs' database, and the
 * versions nothing names any more removed. The same rules as the Docker updater (tools/update.mjs),
 * copied rather than shared, so that one, and every server that runs it, is untouched by this.
 *
 * Only Node's own modules here (the supervisor imports this, and must start whatever else is broken).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { layout, NAME, type Pointer, readEnvFile, readPointer, writeAtomic, writePointer } from './layout.ts';
import { type Download, type Manifest, parseManifest, platformKey, releaseBase } from './manifest.ts';

/** What the updater knows, in state.json. */
export interface UpdateState {
  /** When a release was last looked for, and the version it offered. */
  checked: string | null;
  latest: string | null;
  /** Versions that didn't start here: automatic looks wait for a newer one (by hand, they're tried again). */
  failed: string[];
  /** A version switched to and not yet seen running: its supervisor clears this once its server answers. */
  trying: string | null;
  /** The version before the one running: what `holo host rollback` goes back to. */
  previous: Pointer | null;
  /** The last thing an update said. */
  note: string | null;
}

/** How an update (or a rollback) went. */
export interface UpdateResult {
  result: 'up to date' | 'skipped' | 'waiting' | 'failed' | 'switching' | 'ready';
  note: string;
  version?: string;
}

const EMPTY: UpdateState = { checked: null, latest: null, failed: [], trying: null, previous: null, note: null };

const isPointer = (p: unknown): p is Pointer => {
  const q = p as Pointer | null;
  return (
    !!q && typeof q.version === 'string' && NAME.test(q.version) && typeof q.node === 'string' && NAME.test(q.node)
  );
};

export function readState(file: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<UpdateState>;
    return {
      checked: typeof raw.checked === 'string' ? raw.checked : null,
      latest: typeof raw.latest === 'string' ? raw.latest : null,
      failed: Array.isArray(raw.failed) ? raw.failed.filter((v): v is string => typeof v === 'string') : [],
      trying: typeof raw.trying === 'string' ? raw.trying : null,
      previous: isPointer(raw.previous) ? raw.previous : null,
      note: typeof raw.note === 'string' ? raw.note : null,
    };
  } catch {
    return { ...EMPTY, failed: [] };
  }
}

/** state.json changed by `patch`, written whole. What it now says. */
export function writeState(file: string, patch: Partial<UpdateState>): UpdateState {
  const next = { ...readState(file), ...patch };
  writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** A version added to the ones that didn't start (the last 20 kept). */
export const withFailed = (s: UpdateState, version: string): string[] =>
  [...s.failed.filter((v) => v !== version), version].slice(-20);

const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The release on offer at `base` (its holo-release.json). */
export async function fetchManifest(base: string, timeoutMs = 60_000): Promise<Manifest> {
  const url = new URL('holo-release.json', base).href;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (err) {
    throw new Error(`Couldn't reach ${url}: ${said(err)}`);
  }
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return parseManifest(await res.text(), res.url || url);
}

/**
 * A file downloaded whole and checked: written to `<to>.part`, hashed as it comes, and only renamed to `to`
 * when its sha256 (and size, when given) is the release's.
 */
export async function downloadFile(d: Download, to: string, timeoutMs = 30 * 60_000): Promise<void> {
  const part = `${to}.part`;
  mkdirSync(join(to, '..'), { recursive: true });
  rmSync(part, { force: true });
  try {
    const res = await fetch(d.url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`${d.url} answered ${res.status}`);
    const hash = createHash('sha256');
    let size = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        size += chunk.length;
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
      count,
      createWriteStream(part),
    );
    const sum = hash.digest('hex');
    if (sum !== d.sha256) throw new Error(`${d.url} isn't what the release says it is (its checksum doesn't match)`);
    if (d.size !== undefined && size !== d.size) throw new Error(`${d.url} isn't the size the release says`);
    renameSync(part, to);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/** The system's own tar (Windows has one since 10: bsdtar, which reads .zip too). */
const tarProgram = (platform: NodeJS.Platform) =>
  platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/**
 * An archive unpacked into `dir`, whole or not at all: into `<dir>.part`, renamed once it's all there.
 * `strip` drops that many leading folders from each name (Node's archives have one).
 */
export function unpack(archive: string, dir: string, strip = 0, platform: NodeJS.Platform = process.platform): void {
  const part = `${dir}.part`;
  rmSync(part, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(part, { recursive: true });
  const r = spawnSync(
    tarProgram(platform),
    ['-xf', archive, '-C', part, ...(strip ? [`--strip-components=${strip}`] : [])],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  if (r.status !== 0) {
    rmSync(part, { recursive: true, force: true, maxRetries: 3 });
    throw new Error(`Couldn't unpack ${archive}: ${(r.stderr || r.error?.message || `tar exited ${r.status}`).trim()}`);
  }
  renameSync(part, dir);
}

/** The archive type a url names, as its file's ending (tar tells them apart by what's in them anyway). */
const ending = (url: string) => /(\.zip|\.tar\.gz|\.tgz|\.tar\.xz)$/i.exec(new URL(url).pathname)?.[1] ?? '.tar.gz';

/** The version a bundle's release.json names, or null. */
export function bundleVersion(dir: string): string | null {
  try {
    const r = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')) as { version?: unknown };
    return typeof r.version === 'string' ? r.version : null;
  } catch {
    return null;
  }
}

/**
 * A release ready to run here: its Node and its bundle, each downloaded, checked and unpacked unless
 * they're here already (a version is unpacked whole or not at all, so one that's here is complete).
 */
export async function prepare(
  home: string,
  m: Manifest,
  o: { platform?: NodeJS.Platform; arch?: string; say?: (line: string) => void } = {},
): Promise<Pointer> {
  const platform = o.platform ?? process.platform;
  const L = layout(home);
  const say = o.say ?? (() => undefined);
  const downloads = join(home, 'downloads');
  if (!existsSync(L.node(m.node.version, platform))) {
    const key = platformKey(platform, o.arch ?? process.arch);
    const file = m.node.files[key];
    if (!file) throw new Error(`HO[LO] ${m.version} has no Node for this computer (${key})`);
    say(`Downloading Node ${m.node.version}`);
    const archive = join(downloads, `node-${m.node.version}${ending(file.url)}`);
    await downloadFile(file, archive);
    rmSync(L.nodeDir(m.node.version), { recursive: true, force: true, maxRetries: 3 });
    unpack(archive, L.nodeDir(m.node.version), 1, platform);
    rmSync(archive, { force: true });
    if (!existsSync(L.node(m.node.version, platform)))
      throw new Error(`Node ${m.node.version}'s download has no Node in it`);
  }
  if (bundleVersion(L.version(m.version)) !== m.version) {
    say(`Downloading HO[LO] ${m.version}`);
    const archive = join(downloads, `holo-desk-${m.version}.tar.gz`);
    await downloadFile(m.bundle, archive);
    rmSync(L.version(m.version), { recursive: true, force: true, maxRetries: 3 });
    unpack(archive, L.version(m.version), 0, platform);
    rmSync(archive, { force: true });
    if (bundleVersion(L.version(m.version)) !== m.version) {
      rmSync(L.version(m.version), { recursive: true, force: true, maxRetries: 3 });
      throw new Error(`The download of HO[LO] ${m.version} is some other version`);
    }
  }
  return { version: m.version, node: m.node.version };
}

/** What a preflight loads: the supervisor first (what nothing would recover from), the server, the runner. */
const PREFLIGHT = `import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
for (const f of ['packages/host/src/supervisor.ts', 'apps/server/src/app.ts', 'packages/cli/src/runner.ts']) {
  await import(pathToFileURL(join(dir, f)).href);
}
console.log('loaded');
`;

/**
 * A version loaded once with its own Node and loader, before anything switches to it: its supervisor,
 * server and runner, and everything they import. Null when it loads; else what went wrong.
 */
export function preflight(
  home: string,
  p: Pointer,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const L = layout(home);
  const dir = L.version(p.version);
  const r = spawnSync(
    L.node(p.node, platform),
    [
      '--require',
      join(dir, 'packages', 'host', 'src', 'loader.cjs'),
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '-e',
      PREFLIGHT,
      dir,
    ],
    { cwd: dir, encoding: 'utf8', env, timeout: 120_000, windowsHide: true },
  );
  if (r.status === 0 && r.stdout.includes('loaded')) return null;
  const why = (r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(0, 6).join('\n');
  return why || `it exited ${r.status ?? r.signal}`;
}

/** What the server here says of itself (/api/health), or null when it doesn't answer. */
export interface Health {
  ok?: boolean;
  version?: string;
  busy?: boolean;
}

export async function health(port: number, timeoutMs = 5000): Promise<Health | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? ((await res.json()) as Health) : null;
  } catch {
    return null;
  }
}

/** Whether the server here answers as `version` before `ms` is up. */
export async function answersAs(port: number, version: string, ms: number, every = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    const h = await health(port);
    if (h?.ok === true && h.version === version) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, every));
  }
}

/** A size as people say it. */
const sizeText = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${Math.round(bytes / 1024 ** 2)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** What became of the copy the server was asked for (POST /api/backup), as the log says it. */
export function copyNote(
  status: number,
  body: { file?: unknown; size?: unknown; need?: unknown; free?: unknown } | null,
): string {
  if (status === 200 && typeof body?.file === 'string')
    return `The songs’ database was copied first: ${body.file}${typeof body.size === 'number' ? ` (${sizeText(body.size)})` : ''}`;
  if (status === 507)
    return `No room for a copy of the songs’ database${
      typeof body?.need === 'number' && typeof body?.free === 'number'
        ? ` (it needs ${sizeText(body.need)}, ${sizeText(body.free)} are free)`
        : ''
    }: updating without one`;
  if (status === 404) return 'The version running can’t copy its database yet: the next update is copied first';
  if (status === 403) return 'No copy of the songs’ database: the runner key in the data folder isn’t this HO[LO]’s';
  return `No copy of the songs’ database (the server answered ${status}): updating without one`;
}

/** Room left over once a copy is made, at least (as the server asks: apps/server/src/backup.ts). */
const SPARE_BYTES = 64 * 1024 * 1024;

/**
 * The copy made from here, for a server that isn't running: SQLite's own backup of `holo.db` into the data
 * folder's `backups`. What it did, as a line for the log; null when there's no database yet.
 */
export async function copyHere(dataDir: string, now = new Date(), free: number | null = null): Promise<string | null> {
  const db = join(dataDir, 'holo.db');
  if (!existsSync(db)) return null;
  const size = (f: string) => (existsSync(f) ? statSync(f).size : 0);
  const need = size(db) + size(`${db}-wal`) + SPARE_BYTES;
  const left = free ?? Number(statfsSync(dataDir).bavail) * Number(statfsSync(dataDir).bsize);
  if (left < need) return copyNote(507, { need, free: left });
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const dir = join(dataDir, 'backups');
  const file = join(dir, `holo-before-update-${stamp}.db`);
  const part = `${file}.part`;
  let source: { close(): void } | undefined;
  try {
    const { DatabaseSync, backup } = await import('node:sqlite');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    rmSync(part, { force: true });
    const opened = new DatabaseSync(db, { readOnly: true });
    source = opened;
    await backup(opened, part);
    chmodSync(part, 0o600);
    renameSync(part, file);
    return copyNote(200, { file: join('backups', `holo-before-update-${stamp}.db`), size: size(file) });
  } catch (err) {
    rmSync(part, { force: true });
    return `No copy of the songs’ database (${said(err)}): updating without one`;
  } finally {
    try {
      source?.close();
    } catch {
      // closed already
    }
  }
}

/** POST with no body, however long the answer takes up to `timeoutMs` (a big database takes a while). */
function post(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; body: unknown }> {
  return new Promise((done, fail) => {
    const req = request(url, { method: 'POST', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        text += c;
      });
      res.on('end', () => {
        let body: unknown = null;
        try {
          body = JSON.parse(text);
        } catch {
          // not JSON: the status says enough
        }
        done({ status: res.statusCode ?? 0, body });
      });
      res.on('error', fail);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('no answer in time')));
    req.on('error', fail);
    req.end();
  });
}

/**
 * A copy of the songs' database before a version switches: the running server is asked for it (with the
 * runner key in the data folder), and never stopped for it; with none running, it's made from here.
 * Never fatal: an update goes on without one, saying so. The line for the log.
 */
export async function copyFirst(
  port: number,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if ((await health(port))?.ok === true) {
    let key = env.HOLO_RUNNER_KEY?.trim() || '';
    try {
      key ||= readFileSync(join(dataDir, 'runner.key'), 'utf8').trim();
    } catch {
      // none: a data folder this user can't read
    }
    if (!key)
      return `No copy of the songs’ database (the runner key couldn’t be read in ${dataDir}): updating without one`;
    try {
      const res = await post(`http://127.0.0.1:${port}/api/backup`, { 'x-holo-runner-key': key }, 30 * 60_000);
      return copyNote(res.status, res.body as Parameters<typeof copyNote>[1]);
    } catch (err) {
      return `No copy of the songs’ database (the server didn’t answer for it: ${said(err)}): updating without one`;
    }
  }
  return copyHere(dataDir);
}

/**
 * What no pointer names any more, removed: versions, Node versions, half-made folders and downloads. One
 * that can't be removed now (a file in use, on Windows) is left for the next time. What went.
 */
export function cleanup(home: string, keep: readonly Pointer[], remove: (path: string) => void = removeDir): string[] {
  if (keep.length === 0) return [];
  const L = layout(home);
  const gone: string[] = [];
  const sweep = (dir: string, kept: Set<string>) => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (kept.has(name)) continue;
      try {
        remove(join(dir, name));
        gone.push(join(dir, name));
      } catch {
        // in use: next time
      }
    }
  };
  sweep(L.versions, new Set(keep.map((p) => p.version)));
  sweep(join(home, 'node'), new Set(keep.map((p) => p.node)));
  sweep(join(home, 'downloads'), new Set());
  return gone;
}

const removeDir = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

/**
 * `holo host update` with HO[LO] not running: the latest release downloaded, checked and loaded once, the
 * songs' database copied, and `current` switched with the version before on trial. The next start (its
 * own supervisor) waits for the new server to answer, and puts the version before back if it doesn't.
 */
export async function updateHere(
  home: string,
  o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; say?: (line: string) => void } = {},
): Promise<UpdateResult> {
  const L = layout(home);
  const platform = o.platform ?? process.platform;
  const env = { ...readEnvFile(L.env), ...(o.env ?? process.env) };
  const current = readPointer(L.current);
  if (!current) return { result: 'failed', note: `HO[LO] isn't installed in ${home}` };
  let m: Manifest;
  try {
    m = await fetchManifest(releaseBase(env));
  } catch (err) {
    return { result: 'failed', note: `No look at the latest release: ${said(err)}` };
  }
  writeState(L.state, { checked: new Date().toISOString(), latest: m.version });
  if (m.version === current.version)
    return { result: 'up to date', version: m.version, note: `HO[LO] ${m.version} is the latest` };
  let target: Pointer;
  try {
    target = await prepare(home, m, { platform, say: o.say });
  } catch (err) {
    return { result: 'failed', version: m.version, note: `HO[LO] ${m.version} couldn't be downloaded: ${said(err)}` };
  }
  const broken = preflight(home, target, env, platform);
  if (broken) {
    writeState(L.state, { failed: withFailed(readState(L.state), m.version) });
    return {
      result: 'failed',
      version: m.version,
      note: `HO[LO] ${m.version} doesn't load here, so it isn't started: ${broken}`,
    };
  }
  const copy = await copyHere(env.HOLO_DATA_DIR || L.data);
  if (copy) o.say?.(copy);
  return onTrial(home, current, target, false);
}

/** `holo host rollback` with HO[LO] not running: the version before, on trial for the next start. */
export function rollbackHere(home: string, platform: NodeJS.Platform = process.platform): UpdateResult {
  const L = layout(home);
  const current = readPointer(L.current);
  const prev = readState(L.state).previous;
  if (!current) return { result: 'failed', note: `HO[LO] isn't installed in ${home}` };
  if (!prev || !existsSync(L.version(prev.version)) || !existsSync(L.node(prev.node, platform))) {
    return { result: 'failed', note: 'There’s no earlier version here to go back to' };
  }
  if (prev.version === current.version) return { result: 'up to date', note: `HO[LO] ${prev.version} is the one here` };
  return onTrial(home, current, prev, true);
}

/** `current` switched to `target`, `from` on trial, and the state to match (leaving: `from` is skipped). */
function onTrial(home: string, from: Pointer, target: Pointer, leaving: boolean): UpdateResult {
  const L = layout(home);
  const s = readState(L.state);
  writeState(L.state, {
    trying: target.version,
    previous: from,
    failed: leaving ? withFailed(s, from.version) : s.failed.filter((v) => v !== target.version),
    note: `HO[LO] ${target.version} is ready: it starts with HO[LO]`,
  });
  writePointer(L.trial, from);
  writePointer(L.current, target);
  return {
    result: 'ready',
    version: target.version,
    note: `HO[LO] ${target.version} is ready, and starts with HO[LO] (holo host start); if it doesn't answer, ${from.version} is put back`,
  };
}
