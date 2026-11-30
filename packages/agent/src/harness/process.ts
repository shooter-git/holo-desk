/**
 * Starting a harness's program and stopping it, everything it started included. Never through a
 * shell: arguments go to the program as they are. On Linux and macOS each run is its own process
 * group (detached), so stopping it stops its MCP server and any daemon it leaves (Cursor's worker);
 * on Windows the tree is ended with taskkill.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { cmdLine } from '@holo/host/os';
import { registryPath } from '@holo/host/paths';
import type { Binary } from './types.ts';

/** The PATH in an environment, whatever its capitals (Windows' own is `Path`). */
export function pathOf(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return (key && env[key]) || '';
}

let signedIn: { at: number; dirs: string[] } | null = null;

/** The sign-in's PATH is read again at the next look (an installer just added a folder to it). */
export function forgetSignInPath(): void {
  signedIn = null;
}

/** Windows PowerShell (5.1), where Windows keeps it. */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = env[Object.keys(env).find((k) => k.toUpperCase() === 'SYSTEMROOT') ?? 'SystemRoot'] || 'C:\\Windows';
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Windows: the PATH a new sign-in would have now (the user's and the machine's, from the registry), read
 * again at most every 30 seconds. A harness's installer adds its folder there, which a runner started
 * before it doesn't see in its own PATH: found without a restart. `read` is for tests.
 */
export function signInPath(env: NodeJS.ProcessEnv = process.env, read = registryPath, now = Date.now()): string[] {
  if (!signedIn || now - signedIn.at > 30_000) signedIn = { at: now, dirs: read(env) };
  return signedIn.dirs;
}

/** Where a harness might be: its override variable, then PATH, then where its installers put it. */
export function candidates(
  names: readonly string[],
  dirs: readonly string[],
  override: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  fresh: () => string[] = () => (platform === 'win32' ? signInPath(env) : []),
): string[] {
  const exts = platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  const out: string[] = [];
  if (override) out.push(override);
  const path = pathOf(env);
  for (const dir of [...path.split(platform === 'win32' ? ';' : delimiter), ...fresh(), ...dirs]) {
    if (!dir) continue;
    for (const name of names) for (const ext of exts) out.push(join(dir, `${name}${ext}`));
  }
  return [...new Set(out)];
}

function runnable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a Windows `.cmd` launcher really runs, so it's started directly, never through cmd: npm's shim
 * (its `.exe`, or node with its script), or Cursor's (its newest version's node with its index.js). Null
 * when it's none of those: the harness is then shown as unavailable.
 */
export function resolveShim(file: string, text: string, node: string = process.execPath): Binary | null {
  return npmShim(file, text, node) ?? cursorLauncher(file, text);
}

/**
 * npm's shim: "%dp0%\\node_modules\\…\\cli.js" (or %~dp0, quoted or not) after its node. It names
 * %dp0%\\node.exe first (a node beside it, when there is one): that's the interpreter, not the target.
 */
function npmShim(file: string, text: string, node: string): Binary | null {
  const dir = dirname(file);
  const local = join(dir, 'node.exe');
  for (const m of text.matchAll(/"?%~?dp0%?\\([^"%\r\n]+?\.(?:js|cjs|mjs|exe))(?="|\s|$)/gim)) {
    const target = m[1] ?? '';
    if (/^node\.exe$/i.test(target)) continue;
    const path = resolve(dir, target.replace(/\\/g, '/'));
    if (!existsSync(path)) continue;
    if (/\.exe$/i.test(path)) return { path, prefix: [] };
    return { path: existsSync(local) ? local : node, prefix: [path] };
  }
  return null;
}

/** Cursor's version folders: YYYY.MM.DD-commit, or YYYY.MM.DD-HH-MM-SS-commit (its launcher's own rule). */
const CURSOR_VERSION = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2})-(\d{2})-(\d{2}))?-[a-f0-9]+$/;

/** A Cursor version folder's name as a number that orders them: the date, then the build's time. */
const cursorOrder = (name: string): number => {
  const m = CURSOR_VERSION.exec(name);
  if (!m) return -1;
  const [, y, mo, d, h = '0', mi = '0', se = '0'] = m;
  return (
    Number(`${y}${mo?.padStart(2, '0')}${d?.padStart(2, '0')}`) * 1e6 + Number(h) * 1e4 + Number(mi) * 100 + Number(se)
  );
};

/**
 * Cursor's launcher (cursor-agent.cmd runs cursor-agent.ps1, which runs its newest version's node.exe
 * with index.js): resolved the same way. An update it staged (versions\<name>.new) is first put in
 * place by its own promote-staged.cmd, as the launcher does before each run.
 */
function cursorLauncher(file: string, text: string): Binary | null {
  if (!/-File\s+"%SCRIPT_DIR%\\[^"]+\.ps1"/i.test(text)) return null;
  const dir = dirname(file);
  const env = { CURSOR_INVOKED_AS: basename(file) };
  if (existsSync(join(dir, 'node.exe')) && existsSync(join(dir, 'index.js'))) {
    return { path: join(dir, 'node.exe'), prefix: [join(dir, 'index.js')], env };
  }
  const versions = join(dir, 'versions');
  let names: string[] = [];
  try {
    names = readdirSync(versions);
  } catch {
    return null;
  }
  const promote = join(versions, 'promote-staged.cmd');
  if (names.some((n) => n.endsWith('.new')) && existsSync(promote)) {
    try {
      spawnSync('cmd.exe', [cmdLine(promote, [])], {
        stdio: 'ignore',
        timeout: 60_000,
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      names = readdirSync(versions);
    } catch {
      // as it is: the version that's in place runs
    }
  }
  const newest = names
    .filter((n) => cursorOrder(n) >= 0 && existsSync(join(versions, n, 'node.exe')))
    .sort((a, b) => cursorOrder(b) - cursorOrder(a))[0];
  if (!newest) return null;
  return { path: join(versions, newest, 'node.exe'), prefix: [join(versions, newest, 'index.js')], env };
}

export type Found = { binary: Binary } | { unresolved: string } | null;

/**
 * The first candidate that can run: a program, or a `.cmd` resolved to what it runs. A `.cmd` that can't
 * be resolved doesn't end the search (a program further on is still found); it's said only when nothing
 * else is.
 */
export function findBinary(list: readonly string[], platform: NodeJS.Platform = process.platform): Found {
  let unresolved: string | null = null;
  for (const path of list) {
    if (!runnable(path, platform)) continue;
    if (/\.(cmd|bat)$/i.test(path)) {
      let text = '';
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        // unreadable: as unresolved
      }
      const binary = resolveShim(path, text);
      if (binary) return { binary };
      unresolved ??= path;
      continue;
    }
    return { binary: { path, prefix: [] } };
  }
  return unresolved ? { unresolved } : null;
}

export const home = (env: NodeJS.ProcessEnv = process.env) => env.HOME?.trim() || homedir();

/** A variable of an environment, whatever its capitals (Windows'). */
const envVar = (env: NodeJS.ProcessEnv, name: string) =>
  env[Object.keys(env).find((k) => k.toUpperCase() === name) ?? name]?.trim() || undefined;

/**
 * Windows: a folder under the user's local or roaming app data, as an installer puts it there (Codex's
 * %LOCALAPPDATA%\Programs\OpenAI\Codex\bin, npm's %APPDATA%\npm); none elsewhere, or when it's unset.
 */
export function windowsDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  base: 'LOCALAPPDATA' | 'APPDATA',
  ...rel: string[]
): string[] {
  const root = platform === 'win32' ? envVar(env, base) : undefined;
  return root ? [join(root, ...rel)] : [];
}

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
}

/** Start a program in a process group of its own, with pipes for all three streams. */
export function start(bin: Binary, args: readonly string[], o: SpawnOptions): ChildProcess {
  return spawn(bin.path, [...bin.prefix, ...args], {
    cwd: o.cwd,
    env: bin.env ? { ...o.env, ...bin.env } : o.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    shell: false,
  });
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stop a program and everything in its group: SIGTERM, then SIGKILL for whatever is left after a while. */
export function stopGroup(child: ChildProcess, graceMs = 3000): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => undefined,
    );
    return;
  }
  if (!groupAlive(pid)) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return;
  }
  setTimeout(() => {
    if (groupAlive(pid)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // gone meanwhile
      }
    }
  }, graceMs).unref();
}

/** Calls `fn` with each line of a stream as it comes (the last one too, once the stream ends). */
export function eachLine(stream: NodeJS.ReadableStream | null, fn: (line: string) => void): void {
  if (!stream) return;
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    let i = pending.indexOf('\n');
    while (i >= 0) {
      fn(pending.slice(0, i).replace(/\r$/, ''));
      pending = pending.slice(i + 1);
      i = pending.indexOf('\n');
    }
    // a line that never ends shouldn't fill the memory
    if (pending.length > 4_000_000) pending = pending.slice(-1_000_000);
  });
  stream.on('end', () => {
    if (pending) fn(pending);
    pending = '';
  });
}

export interface Captured {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Run a short command (a version, a status) to the end, or until the time is up; never throws. */
export function capture(
  bin: Binary,
  args: readonly string[],
  o: SpawnOptions & { timeoutMs?: number; input?: string },
): Promise<Captured> {
  return new Promise((done) => {
    let child: ChildProcess;
    try {
      child = start(bin, args, o);
    } catch (err) {
      done({ code: null, stdout: '', stderr: err instanceof Error ? err.message : String(err), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = 2_000_000;
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      if (stdout.length < cap) stdout += c;
    });
    child.stderr?.on('data', (c: string) => {
      if (stderr.length < cap) stderr += c;
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(o.input ?? '');
    const timer = setTimeout(() => {
      timedOut = true;
      stopGroup(child, 500);
    }, o.timeoutMs ?? 15_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      done({ code: null, stdout, stderr: stderr || err.message, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // whatever it left behind goes too
      stopGroup(child, 500);
      done({ code, stdout, stderr, timedOut });
    });
  });
}

/** Text as a terminal would show it, less its colours and cursor moves. */
export function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sequences are what's removed
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');
}
