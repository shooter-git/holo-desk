/**
 * Where an installed copy of HO[LO] keeps everything, for this user (no administrator):
 *
 *   bin/holo(.cmd)        the `holo` command: runs the current version's CLI
 *   bin/holo-host(.cmd)   started at sign-in: runs the current version's supervisor, again on exit 75
 *   node/<version>/       Node, side by side
 *   versions/<version>/   release bundles, side by side
 *   current, trial        pointer files: "<version> <node version>" (trial: the one to go back to)
 *   state.json            what the updater knows (the last look, a version that failed to start)
 *   host.json             the running supervisor: its pid, its control channel and that channel's token
 *   stopping              written by a stop that has to end the supervisor by force: bin/holo-host
 *                         then ends too, rather than starting it again (or the version on trial)
 *   settled               written once a supervisor has run 10 minutes: bin/holo-host's count of
 *                         crashes in a row starts over
 *   holo.env              the settings HO[LO] runs with (HOLO_INSTALL=installer, HOLO_DATA_DIR, …)
 *   logs/                 host.log, server.log, runner.log, rotated
 *   engine/               HO[LO] Engine
 *   agent/                the agent's workspaces, one per conversation (HOLO_AGENT_DIR; a copy installed
 *                         before there was one keeps them in the user's cache, where they were)
 *   data/, creations/     songs, packs and keys (kept when HO[LO] is uninstalled, unless asked)
 *
 * Only Node's own modules here: the supervisor imports this, and must start whatever else is broken.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';

/** Where HO[LO] is installed for this user: HOLO_HOME if set, else the system's place for app data. */
export function holoHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.HOLO_HOME) return env.HOLO_HOME;
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'HOLO');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'HOLO');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'holo');
}

export interface Layout {
  home: string;
  bin: string;
  versions: string;
  current: string;
  trial: string;
  state: string;
  host: string;
  stopping: string;
  settled: string;
  env: string;
  logs: string;
  data: string;
  creations: string;
  engine: string;
  /** The agent's workspaces. */
  agent: string;
  /** A version's folder. */
  version(v: string): string;
  /** A Node version's folder. */
  nodeDir(v: string): string;
  /** A Node version's program. */
  node(v: string, platform?: NodeJS.Platform): string;
}

export function layout(home: string): Layout {
  return {
    home,
    bin: join(home, 'bin'),
    versions: join(home, 'versions'),
    current: join(home, 'current'),
    trial: join(home, 'trial'),
    state: join(home, 'state.json'),
    host: join(home, 'host.json'),
    stopping: join(home, 'stopping'),
    settled: join(home, 'settled'),
    env: join(home, 'holo.env'),
    logs: join(home, 'logs'),
    data: join(home, 'data'),
    creations: join(home, 'creations'),
    engine: join(home, 'engine'),
    agent: join(home, 'agent'),
    version: (v) => join(home, 'versions', v),
    nodeDir: (v) => join(home, 'node', v),
    node: (v, platform = process.platform) =>
      platform === 'win32' ? join(home, 'node', v, 'node.exe') : join(home, 'node', v, 'bin', 'node'),
  };
}

/** A pointer file's contents: a HO[LO] version and the Node version it runs on. */
export interface Pointer {
  version: string;
  node: string;
}

export const NAME = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;

/** A pointer file ("<version> <node version>"), or null when there's none or it's not one. */
export function readPointer(file: string): Pointer | null {
  if (!existsSync(file)) return null;
  const [version, node] = readFileSync(file, 'utf8').trim().split(/\s+/);
  return version && node && NAME.test(version) && NAME.test(node) ? { version, node } : null;
}

/**
 * Write a file whole or not at all (a temporary file renamed over it): a pointer is never half there. On
 * Windows a file another program has open for a moment (an antivirus scan, say) refuses the rename: it's
 * tried again for a second or so before giving up.
 */
export function writeAtomic(file: string, text: string, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) {
        rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export function writePointer(file: string, p: Pointer): void {
  if (!NAME.test(p.version) || !NAME.test(p.node)) throw new Error(`Not a version: ${p.version} ${p.node}`);
  writeAtomic(file, `${p.version} ${p.node}\n`);
}

/** A KEY=value file (holo.env), read exactly as `node --env-file` reads it (quotes, comments, export). */
export function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  return parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
}
