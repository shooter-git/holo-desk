/**
 * What keeping an installed copy up to date takes, step by step (the supervisor runs them in order; see
 * supervisor.ts): a release's description, its files downloaded and checked, unpacked beside what runs,
 * loaded once with their own Node before anything switches, a copy of the songs' database, and the
 * versions nothing names any more removed. The same rules as the Docker updater (tools/update.mjs),
 * copied rather than shared, so that one, and every server that runs it, is untouched by this.
 *
 * Only Node's own modules here (the supervisor imports this, and must start whatever else is broken).
 */
import { spawn } from 'node:child_process';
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
import { rm } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage, request } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { launchOf } from './launch.ts';
import { layout, NAME, type Pointer, readEnvFile, readPointer, writeAtomic, writePointer } from './layout.ts';
import { allowed, type Download, type Manifest, parseManifest, platformKey, releaseBase } from './manifest.ts';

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

/**
 * A GET, following up to 5 redirects (https only, except on this computer): the response once its headers
 * are in. Node's own http client, not fetch: fetch's (undici) can end the process with an assertion of its
 * own when a server closes the connection while a download waits for the disk.
 */
function get(url: string, idleMs: number, hops = 5): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(u, { method: 'GET', headers: { 'user-agent': 'holo-desk-updater' } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        let next: URL;
        try {
          next = new URL(res.headers.location, u);
        } catch {
          return reject(new Error(`${url} sent this to an address that isn't one`));
        }
        if (hops <= 0) return reject(new Error(`${url}: too many redirects`));
        if (!allowed(next)) return reject(new Error(`${url} sent this elsewhere than https: ${next.href}`));
        return resolve(get(next.href, idleMs, hops - 1));
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`${url} answered ${status}`));
      }
      resolve(res);
    });
    req.setTimeout(idleMs, () => req.destroy(new Error(`${url}: nothing came for ${Math.round(idleMs / 1000)} s`)));
    req.on('error', reject);
    req.end();
  });
}

/** The release on offer at `base` (its holo-release.json). */
export async function fetchManifest(base: string, timeoutMs = 60_000): Promise<Manifest> {
  const where = new URL('holo-release.json', base);
  if (!allowed(where)) throw new Error(`Releases are looked for over https only (or on this computer): ${where.href}`);
  const url = where.href;
  let text = '';
  try {
    const res = await get(url, timeoutMs);
    res.setEncoding('utf8');
    for await (const chunk of res) {
      text += chunk;
      if (text.length > 1024 * 1024) throw new Error('it is far too long');
    }
  } catch (err) {
    throw new Error(`Couldn't read ${url}: ${said(err)}`);
  }
  // a name in it is a file of the release, beside it: never beside wherever a redirect landed (GitHub's
  // latest/download/ answers from a signed address of its own)
  return parseManifest(text, url);
}

/**
 * A file downloaded whole and checked: written to `<to>.part`, hashed as it comes, and only renamed to `to`
 * when its sha256 (and size, when given) is the release's. Given up when nothing comes for a minute.
 */
export async function downloadFile(d: Download, to: string, idleMs = 60_000): Promise<void> {
  const part = `${to}.part`;
  mkdirSync(join(to, '..'), { recursive: true });
  rmSync(part, { force: true });
  try {
    const res = await get(d.url, idleMs);
    const hash = createHash('sha256');
    let size = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        size += chunk.length;
        done(null, chunk);
      },
    });
    await pipeline(res, count, createWriteStream(part));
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

/** How a program run here went. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  /** It couldn't be started, or didn't finish in time: nothing to judge by. */
  unfinished: string | null;
}

/** Run a program without holding up this process (the supervisor answers meanwhile). */
function run(
  file: string,
  args: string[],
  o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<Ran> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let unfinished: string | null = null;
    const child = spawn(file, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
    });
    const timer = setTimeout(() => {
      unfinished = `it didn't finish within ${Math.round(o.timeoutMs / 1000)} s`;
      child.kill('SIGKILL');
    }, o.timeoutMs);
    child.on('error', (err) => {
      unfinished ??= `it couldn't be started: ${err.message}`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, unfinished });
    });
  });
}

const removeTree = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

/** A rename, tried again for a few seconds while Windows refuses it (a scan of what was just unpacked). */
async function renameSoon(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/**
 * An archive unpacked into `dir`, whole or not at all: into `<dir>.part`, renamed once it's all there.
 * `strip` drops that many leading folders from each name (Node's archives have one).
 */
export async function unpack(
  archive: string,
  dir: string,
  strip = 0,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const part = `${dir}.part`;
  await removeTree(part);
  mkdirSync(part, { recursive: true });
  const args = ['-xf', archive, '-C', part, ...(strip ? [`--strip-components=${strip}`] : [])];
  const r = await run(tarProgram(platform), args, { timeoutMs: 10 * 60_000 });
  if (r.code !== 0 || r.unfinished) {
    await removeTree(part);
    throw new Error(`Couldn't unpack ${archive}: ${(r.unfinished ?? (r.stderr || `tar exited ${r.code}`)).trim()}`);
  }
  await renameSoon(part, dir);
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
    await removeTree(L.nodeDir(m.node.version));
    await unpack(archive, L.nodeDir(m.node.version), 1, platform);
    rmSync(archive, { force: true });
    if (!existsSync(L.node(m.node.version, platform)))
      throw new Error(`Node ${m.node.version}'s download has no Node in it`);
  }
  if (bundleVersion(L.version(m.version)) !== m.version) {
    say(`Downloading HO[LO] ${m.version}`);
    const archive = join(downloads, `holo-desk-${m.version}.tar.gz`);
    await downloadFile(m.bundle, archive);
    await removeTree(L.version(m.version));
    await unpack(archive, L.version(m.version), 0, platform);
    rmSync(archive, { force: true });
    if (bundleVersion(L.version(m.version)) !== m.version) {
      await removeTree(L.version(m.version));
      throw new Error(`The download of HO[LO] ${m.version} is some other version`);
    }
  }
  return { version: m.version, node: m.node.version };
}

/** What a preflight runs: each of the version's launch.preflight files imported, in order. */
const PREFLIGHT = `import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, files] = process.argv.slice(1);
for (const f of JSON.parse(files)) await import(pathToFileURL(join(dir, f)).href);
console.log('loaded');
`;

/**
 * How loading a version once went. `broken`: it ran, and failed (it's never switched to, and skipped
 * from then on); otherwise it couldn't be checked this time (slow, a scan holding its files), and is
 * tried again at the next look.
 */
export type Preflight = { ok: true } | { ok: false; broken: boolean; why: string };

/**
 * A version loaded once with its own Node and loader, before anything switches to it: its supervisor,
 * server and runner (its launch's preflight), and everything they import.
 */
export async function preflight(
  home: string,
  p: Pointer,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<Preflight> {
  const L = layout(home);
  const dir = L.version(p.version);
  const launch = launchOf(dir);
  const args = ['--require', join(dir, launch.loader), ...launch.node, '--input-type=module', '-e', PREFLIGHT];
  const r = await run(L.node(p.node, platform), [...args, dir, JSON.stringify(launch.preflight)], {
    cwd: dir,
    env,
    timeoutMs: 180_000,
  });
  if (r.unfinished) return { ok: false, broken: false, why: r.unfinished };
  if (r.code === 0 && r.stdout.includes('loaded')) return { ok: true };
  const why = (r.stderr || r.stdout).trim().split('\n').slice(0, 6).join('\n');
  return { ok: false, broken: true, why: why || `it exited ${r.code}` };
}

/**
 * Where this copy's server answers (HOLO_PORT; HOLO_HOST unless it's every address), and the supervisor
 * that started it: a server there that says another (Docker's, a checkout's on the same port) isn't it.
 */
export interface Here {
  port: number;
  host: string;
  id?: string;
}

export function hereOf(env: NodeJS.ProcessEnv, id?: string): Here {
  const host = env.HOLO_HOST?.trim();
  return {
    port: Number(env.HOLO_PORT) || 47800,
    host: !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host,
    ...(id ? { id } : {}),
  };
}

/** What the server here says of itself (/api/health). */
export interface Health {
  ok?: boolean;
  version?: string;
  busy?: boolean;
  install?: string;
  host?: string;
}

/** This copy's server's health; null when nothing answers, or what answers is another HO[LO]. */
export async function health(here: Here, timeoutMs = 5000): Promise<Health | null> {
  const host = here.host.includes(':') ? `[${here.host}]` : here.host;
  try {
    const res = await get(`http://${host}:${here.port}/api/health`, timeoutMs, 0);
    res.setEncoding('utf8');
    let text = '';
    for await (const chunk of res) text += chunk;
    const h = JSON.parse(text) as Health;
    return here.id && h.host !== here.id ? null : h;
  } catch {
    return null;
  }
}

/** Whether this copy's server answers as `version` before `ms` is up. */
export async function answersAs(here: Here, version: string, ms: number, every = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    const h = await health(here);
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
  here: Here,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if ((await health(here))?.ok === true) {
    let key = env.HOLO_RUNNER_KEY?.trim() || '';
    try {
      key ||= readFileSync(join(dataDir, 'runner.key'), 'utf8').trim();
    } catch {
      // none: a data folder this user can't read
    }
    if (!key)
      return `No copy of the songs’ database (the runner key couldn’t be read in ${dataDir}): updating without one`;
    try {
      const host = here.host.includes(':') ? `[${here.host}]` : here.host;
      const res = await post(`http://${host}:${here.port}/api/backup`, { 'x-holo-runner-key': key }, 30 * 60_000);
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
export async function cleanup(
  home: string,
  keep: readonly Pointer[],
  remove: (path: string) => Promise<void> = removeTree,
): Promise<string[]> {
  if (keep.length === 0) return [];
  const L = layout(home);
  const gone: string[] = [];
  const sweep = async (dir: string, kept: Set<string>) => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (kept.has(name)) continue;
      try {
        await remove(join(dir, name));
        gone.push(join(dir, name));
      } catch {
        // in use: next time
      }
    }
  };
  await sweep(L.versions, new Set(keep.map((p) => p.version)));
  await sweep(join(home, 'node'), new Set(keep.map((p) => p.node)));
  await sweep(join(home, 'downloads'), new Set());
  return gone;
}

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
  if (readPointer(L.trial)) {
    return {
      result: 'failed',
      note: `HO[LO] ${current.version} hasn't been seen running here yet: start HO[LO] (holo host start) so it's checked, then update`,
    };
  }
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
  const loaded = await preflight(home, target, env, platform);
  if (!loaded.ok) {
    if (loaded.broken) writeState(L.state, { failed: withFailed(readState(L.state), m.version) });
    return {
      result: 'failed',
      version: m.version,
      note: loaded.broken
        ? `HO[LO] ${m.version} doesn't load here, so it isn't started: ${loaded.why}`
        : `HO[LO] ${m.version} couldn't be checked this time (${loaded.why}): try again`,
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
  // a version switched to and never seen running: back to the one it took over from, which ran
  const trial = readPointer(L.trial);
  if (trial && trial.version !== current.version) {
    writeState(L.state, {
      trying: null,
      failed: withFailed(readState(L.state), current.version),
      previous: null,
      note: `Back on HO[LO] ${trial.version}, as asked`,
    });
    writePointer(L.current, trial);
    rmSync(L.trial, { force: true });
    return { result: 'ready', version: trial.version, note: `HO[LO] ${trial.version} is back, and starts with HO[LO]` };
  }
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
