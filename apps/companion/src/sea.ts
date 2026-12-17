/**
 * HO[LO] Engine as one file (Node's single executable application): the render thread's code, the
 * code of the threads that render ahead and the native piece travel inside it as assets. It keeps itself
 * up to date (update.ts) unless started with --no-update. The native piece is written to this user's cache once (a
 * library has to be a file to load), under a name that changes with its contents.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAsset, getRawAsset } from 'node:sea';
import { Worker } from 'node:worker_threads';
import { helperFormats } from './native.ts';
import { HELP, parseArgs, run, VERSION } from './server.ts';
import { startAtSignIn, stopAtSignIn } from './sign-in.ts';
import { Updater } from './update.ts';

function cacheDir(): string {
  const home = homedir();
  if (platform() === 'win32') return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'HOLO Engine');
  if (platform() === 'darwin') return join(home, 'Library', 'Caches', 'HOLO Engine');
  return join(process.env.XDG_CACHE_HOME ?? join(home, '.cache'), 'holo-engine');
}

/** An asset written to this user's cache under a name that changes with its contents (once). */
function assetFile(asset: string, name: (hash: string) => string, executable = false): string {
  const bytes = new Uint8Array(getRawAsset(asset));
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  for (const dir of [cacheDir(), join(tmpdir(), 'holo-engine')]) {
    const file = join(dir, name(hash));
    if (existsSync(file)) return file;
    try {
      mkdirSync(dir, { recursive: true });
      const part = `${file}.${process.pid}`;
      writeFileSync(part, bytes);
      if (executable) chmodSync(part, 0o755);
      renameSync(part, file);
      return file;
    } catch {
      // not writable: the next place
    }
  }
  throw new Error(`HO[LO] Engine couldn’t write ${asset} to a cache folder`);
}

function nativeFile(): string {
  return assetFile('holo_native.node', (h) => `holo_native-${h}.node`);
}

/** The plugin helper, where the download carries one (downloads from before it don't). */
function helperFile(): string | null {
  try {
    return assetFile('holo-plugins', (h) => `holo-plugins-${h}${platform() === 'win32' ? '.exe' : ''}`, true);
  } catch {
    return null;
  }
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed === 'help') {
  console.log(HELP);
  process.exit(0);
}
if (parsed === 'version') {
  console.log(VERSION);
  process.exit(0);
}
// starting when you sign in (a plugin host: --serve <url> --start-at-sign-in), or no longer
if (parsed.signIn) {
  const args = process.argv.slice(2);
  for (const line of parsed.signIn === 'start' ? startAtSignIn(process.execPath, args) : stopAtSignIn())
    console.log(line);
  process.exit(0);
}
const render = getAsset('render.cjs', 'utf8');
const ahead = getAsset('ahead.cjs', 'utf8');
const job = getAsset('job.cjs', 'utf8');
// the fingerprint of the engine it was built with (the build leaves it as an asset)
try {
  parsed.engine = getAsset('engine.txt', 'utf8').trim();
} catch {
  // built before the fingerprint: a studio will say it's another engine
}
const helper = parsed.plugins ? helperFile() : null;
run(
  parsed,
  nativeFile(),
  {
    render: (workerData, transferList) => new Worker(render, { eval: true, workerData, transferList }),
    ahead: () => new Worker(ahead, { eval: true }),
    job: (workerData) => new Worker(job, { eval: true, workerData }),
  },
  undefined,
  helper ? { exe: helper, formats: helperFormats() } : null,
  // the download keeps itself and its add-ons up to date (update.ts), as it was started
  (hooks) => {
    const updater = new Updater({ ...hooks, exe: process.execPath, version: VERSION, args: process.argv.slice(2) });
    updater.start();
    return updater;
  },
).catch((err: unknown) => {
  const m = err instanceof Error ? err.message : String(err);
  console.error(
    /EADDRINUSE/.test(m)
      ? 'HO[LO] Engine is already running (or something else has its port).'
      : `HO[LO] Engine couldn’t start: ${m}`,
  );
  // a window opened by a double click would close before the message could be read
  setTimeout(() => process.exit(1), 10_000);
});
