/**
 * How `holo host …` talks to the running supervisor: one line of JSON (`{token, cmd}`) and one line back,
 * over a named pipe on Windows (one per user and folder) or a socket file in HO[LO]'s folder elsewhere. The token
 * is in host.json, which only this user can read, so nobody else on the computer can stop HO[LO].
 * Only Node's own modules here (the supervisor imports this).
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export type Command = 'status' | 'stop' | 'restart' | 'update';
export const COMMANDS: readonly Command[] = ['status', 'stop', 'restart', 'update'];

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
    // one per user and folder: two installs (or two tests) never share a pipe
    const folder = createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0, 10);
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

/**
 * Listen on the control channel. Resolves to the server, or to null when another supervisor already
 * answers there (then this one should leave it be). A socket file left by a supervisor that died is
 * taken over.
 */
export async function listen(
  path: string,
  token: string,
  handle: (cmd: Command) => Promise<unknown> | unknown,
): Promise<Server | null> {
  const server = createServer((sock) => {
    let buf = '';
    sock.on('data', async (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl < 0) {
        if (buf.length > 4096) sock.destroy();
        return;
      }
      let reply: unknown;
      try {
        const req = JSON.parse(buf.slice(0, nl)) as { token?: string; cmd?: string };
        if (req.token !== token) reply = { error: 'not allowed' };
        else if (!COMMANDS.includes(req.cmd as Command)) reply = { error: `no such command: ${req.cmd}` };
        else reply = await handle(req.cmd as Command);
      } catch (err) {
        reply = { error: err instanceof Error ? err.message : String(err) };
      }
      sock.end(`${JSON.stringify(reply ?? { ok: true })}\n`);
    });
    sock.on('error', () => undefined);
  });
  const tryListen = () =>
    new Promise<boolean>((resolve, reject) => {
      server.once('error', (err: NodeJS.ErrnoException) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err)));
      server.listen(path, () => resolve(true));
    });
  if (await tryListen()) return server;
  // something holds the address: another supervisor (it answers), or a socket file a dead one left
  const alive = await new Promise<boolean>((resolve) => {
    const s = connect(path);
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
  if (alive) return null;
  if (!path.startsWith('\\\\.\\pipe\\') && existsSync(path)) rmSync(path, { force: true });
  return (await tryListen()) ? server : null;
}
