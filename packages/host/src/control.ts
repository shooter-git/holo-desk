/**
 * How `holo host …` talks to the running supervisor: one line of JSON (`{token, cmd}`) and one line back,
 * over a named pipe on Windows (one per user and folder) or a socket file in HO[LO]'s folder elsewhere. The token
 * is in host.json, which only this user can read, so nobody else on the computer can stop HO[LO].
 * Only Node's own modules here (the supervisor imports this).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export type Command = 'status' | 'stop' | 'restart' | 'update' | 'rollback';
export const COMMANDS: readonly Command[] = ['status', 'stop', 'restart', 'update', 'rollback'];

/** What host.json says about the running supervisor. */
export interface HostFile {
  pid: number;
  started: number;
  control: string;
  token: string;
  version: string;
  node: string;
}

/** The control channel's address for HO[LO] installed in `home`. */
export function controlPath(home: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const user = (() => {
      try {
        return userInfo().username;
      } catch {
        return 'user';
      }
    })().replace(/[^0-9A-Za-z_-]/g, '_');
    // one per user and folder: two installs (or two tests) never share a pipe; any spelling of the folder
    // (a short 8.3 name, other capitals) gives the same one
    const real = (() => {
      try {
        return realpathSync.native(home);
      } catch {
        return home;
      }
    })();
    const folder = createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 10);
    return `\\\\.\\pipe\\holo-desk-host-${user}-${folder}`;
  }
  return join(home, 'host.sock');
}

export const newToken = (): string => randomBytes(24).toString('hex');

/** The running supervisor's host.json, or null. */
export function readHostFile(file: string): HostFile | null {
  try {
    const h = JSON.parse(readFileSync(file, 'utf8')) as HostFile;
    return typeof h.token === 'string' && typeof h.control === 'string' ? h : null;
  } catch {
    return null;
  }
}

/** Ask a channel something: its answer, or null when nothing answers. */
export function ask(path: string, token: string, cmd: Command, timeoutMs = 5000): Promise<unknown> {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const sock = connect(path);
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('connect', () => sock.write(`${JSON.stringify({ token, cmd })}\n`));
    sock.on('data', (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        finish(JSON.parse(buf.slice(0, nl)));
      } catch {
        finish(null);
      }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

/** Ask the supervisor of HO[LO] installed in `home`: its answer, or null when it isn't running. */
export function askHost(home: string, cmd: Command, timeoutMs?: number): Promise<unknown> {
  const host = readHostFile(join(home, 'host.json'));
  return host ? ask(host.control, host.token, cmd, timeoutMs) : Promise.resolve(null);
}

const sameToken = (given: unknown, token: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether something answers at a control channel's address. */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(path);
    const timer = setTimeout(() => {
      s.destroy();
      resolve(false);
    }, 2000);
    s.once('connect', () => {
      clearTimeout(timer);
      s.destroy();
      resolve(true);
    });
    s.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function tryListen(server: Server, path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(path);
  });
}

/**
 * Run `f` holding a lock file (created, or not at all, so two never both hold it). Undefined when another
 * holds it; a lock left more than 10 s by one that died is removed for the next try.
 */
async function withLock<T>(lock: string, f: () => Promise<T>): Promise<T | undefined> {
  let fd: number;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true });
    } catch {
      // gone meanwhile
    }
    return undefined;
  }
  try {
    return await f();
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

/**
 * Listen on the control channel. Resolves to the server, or to null when another supervisor already
 * answers there (then this one should leave it be). A socket file left by a supervisor that died is
 * taken over, by one supervisor only when two start at once.
 *
 * Each connection gets one request line (a few seconds to send it) and one answer.
 */
export async function listen(
  path: string,
  token: string,
  handle: (cmd: Command) => Promise<unknown> | unknown,
  idleMs = 10_000,
): Promise<Server | null> {
  const answer = async (line: string): Promise<unknown> => {
    try {
      const req = JSON.parse(line) as { token?: unknown; cmd?: unknown };
      if (!sameToken(req.token, token)) return { error: 'not allowed' };
      if (!COMMANDS.includes(req.cmd as Command)) return { error: `no such command: ${String(req.cmd)}` };
      return await handle(req.cmd as Command);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  };
  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.setTimeout(idleMs, () => sock.destroy());
    sock.on('error', () => undefined);
    const onData = (d: string) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) {
        if (buf.length > 4096) sock.destroy();
        return;
      }
      // one request: anything after it is ignored, and the answer may take a while (a restart)
      sock.off('data', onData);
      sock.setTimeout(0);
      void answer(buf.slice(0, nl)).then((reply) => {
        if (!sock.destroyed) sock.end(`${JSON.stringify(reply ?? { ok: true })}\n`);
      });
    };
    sock.on('data', onData);
  });
  const pipe = path.startsWith('\\\\.\\pipe\\');
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await tryListen(server, path)) return server;
    // something holds the address: another supervisor (it answers), or a socket file a dead one left
    if (await answers(path)) return null;
    if (!pipe) {
      const took = await withLock(`${path}.lock`, async () => {
        if (await answers(path)) return 'other' as const;
        if (existsSync(path)) rmSync(path, { force: true });
        if (await tryListen(server, path)) return 'mine' as const;
        return (await answers(path)) ? ('other' as const) : undefined;
      });
      if (took === 'mine') return server;
      if (took === 'other') return null;
    }
    await sleep(250);
  }
  return null;
}
