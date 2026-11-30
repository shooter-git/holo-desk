/**
 * `holo host …`: an installed copy of HO[LO] on this computer.
 *   status    whether it runs: its version, the server's and the runner's processes
 *   start     start it, the way sign-in does (it's never a child of this terminal)
 *   stop      stop it, and every process it started
 *   restart   start the server and the runner again
 *   update    look for a newer release now, and switch to it
 *   rollback  go back to the version before
 *   logs [host|server|runner] [--lines N] [--follow]
 *   run       the supervisor itself (bin/holo-host runs it at sign-in)
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync, statSync, watch } from 'node:fs';
import { join } from 'node:path';
import { askHost, readHostFile } from './control.ts';
import { killTree } from './keeper.ts';
import { holoHome, layout, writeAtomic } from './layout.ts';
import { hostProcesses, startHost } from './os.ts';
import { type HostStatus, runSupervisor } from './supervisor.ts';
import { readState, rollbackHere, type UpdateResult, updateHere } from './update.ts';

export const HOST_HELP = `holo host: HO[LO] installed on this computer
  holo host status                    whether it runs: its version, the server's and the runner's processes
  holo host start                     start it, as sign-in does
  holo host stop                      stop it, and every process it started
  holo host restart                   start the server and the runner again
  holo host update                    look for a newer release now and switch to it (it also looks by
                                      itself every 15 minutes); one that didn't start before is tried again
  holo host rollback                  go back to the version before
  holo host logs [host|server|runner] [--lines N] [--follow]
                                      its logs (host: the supervisor's own)`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ago = (t: number | null) => (t === null ? '' : ` for ${Math.max(0, Math.round((Date.now() - t) / 1000))} s`);

function describe(s: HostStatus): string {
  const lines = [`HO[LO] ${s.version} is running here (Node ${s.node}, supervisor pid ${s.pid}${ago(s.started)})`];
  if (s.update?.note) lines.push(`  update  ${s.update.note}`);
  for (const c of s.children) {
    lines.push(
      `  ${c.name.padEnd(7)} ${c.running ? `running, pid ${c.pid}${ago(c.since)}` : 'starting again'}${c.restarts ? `, started again ${c.restarts} time(s)` : ''}`,
    );
  }
  return lines.join('\n');
}

async function waitRunning(home: string, ms: number): Promise<HostStatus | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = (await askHost(home, 'status', 2000)) as HostStatus | null;
    if (s?.pid) return s;
    await sleep(500);
  }
  return null;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // someone else's process (EPERM) is alive too, but it's never one of ours
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function gone(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await sleep(300);
  return !alive(pid);
}

export interface StopOptions {
  /** Also end every other process started from this copy's Node (an update or uninstalling, which
   * must replace or remove that Node): a `holo` command running in a terminal, say. */
  sweep?: boolean;
  /** How long the supervisor gets to stop by itself (ms). */
  grace?: number;
}

/** How a stop went: stopped; nothing was running; or it couldn't be ended (still running as `pid`). */
export interface StopResult {
  result: 'stopped' | 'not running' | 'stuck';
  pid: number | null;
}

/**
 * Stop HO[LO] installed in `home`, and every process it started. Resolves once they're gone, or once
 * it's clear they can't be ended from here (Windows: a sign-in over SSH can't end what runs in the
 * desktop session, even the same person's; asking over the control channel still works from there).
 *
 * host.json's pid is only trusted as the supervisor's when the supervisor answered, or when that pid
 * runs from this copy's Node: a supervisor that died leaves a host.json whose pid may be anyone's by now.
 */
export async function stopHost(home: string, o: StopOptions = {}): Promise<StopResult> {
  const L = layout(home);
  const host = readHostFile(L.host);
  const answer = (await askHost(home, 'stop', 5000)) as { ok?: boolean } | null;
  const pid = host && Number.isSafeInteger(host.pid) && host.pid > 0 && host.pid !== process.pid ? host.pid : null;
  const ours = pid !== null && (answer?.ok === true || hostProcesses(home).includes(pid));
  let result: StopResult['result'] = ours ? 'stopped' : 'not running';
  if (pid !== null && ours && !(await gone(pid, o.grace ?? 20_000))) {
    // it didn't stop by itself: bin/holo-host must end too, not start it again
    writeAtomic(L.stopping, `${pid}\n`);
    killTree(pid);
    if (!(await gone(pid, 5000))) {
      rmSync(L.stopping, { force: true });
      result = 'stuck';
    }
  }
  // a supervisor ended by force (or one that died) couldn't remove its host.json
  if (host && result !== 'stuck' && readHostFile(L.host)?.token === host.token) rmSync(L.host, { force: true });
  if (o.sweep) for (const p of hostProcesses(home)) if (p !== process.pid) killTree(p);
  return { result, pid: result === 'stuck' ? pid : null };
}

/** The last `lines` lines of a log file. */
function tail(file: string, lines: number): string {
  if (!existsSync(file)) return '';
  const text = readFileSync(file, 'utf8');
  return text
    .split('\n')
    .slice(-lines - 1)
    .join('\n');
}

/** What a file gained since `from` bytes (only those bytes are read). */
function readFrom(file: string, from: number, to: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(to - from);
    const n = readSync(fd, buf, 0, buf.length, from);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * After a switch: the new version's supervisor answering and its server confirmed (`trial` gone), or put
 * back to the version before (it didn't answer: what the update said, then), or null after `ms`.
 */
async function waitSwitched(
  home: string,
  version: string,
  ms: number,
): Promise<{ running: HostStatus } | { back: string } | null> {
  const L = layout(home);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = (await askHost(home, 'status', 2000)) as HostStatus | null;
    const state = readState(L.state);
    // confirmed: its server answered (no trial), and it isn't being put back
    if (s?.pid && s.version === version && !existsSync(L.trial) && !state.trying && !state.failed.includes(version)) {
      return { running: s };
    }
    if (s?.pid && s.version !== version && !state.trying && state.failed.includes(version)) {
      return { back: state.note ?? `HO[LO] ${version} didn't start: back on ${s.version}` };
    }
    await sleep(1000);
  }
  return null;
}

/** `holo host update` / `rollback`: asked of the running supervisor, else done here for the next start. */
/**
 * A supervisor that runs but didn't answer just now (busy for a moment): its pid, else null. What looks
 * stopped is only taken as stopped when this is null, so nothing is done beside a running one.
 */
function silentHost(home: string): number | null {
  const host = readHostFile(layout(home).host);
  return host && Number.isSafeInteger(host.pid) && alive(host.pid) && hostProcesses(home).includes(host.pid)
    ? host.pid
    : null;
}

/** How long a switch may take to be confirmed: the new version's wait twice over, and some. */
const switchMs = () => {
  const s = Number(process.env.HOLO_UPDATE_WAIT_S);
  return ((Number.isFinite(s) && s > 0 ? s : 180) * 2 + 120) * 1000;
};

async function switchCommand(home: string, cmd: 'update' | 'rollback'): Promise<number> {
  const running = (await askHost(home, 'status', 5000)) as HostStatus | null;
  if (!running?.pid) {
    const pid = silentHost(home);
    if (pid !== null) {
      console.log(`HO[LO] is running (supervisor pid ${pid}) but didn't answer just now: try again in a moment`);
      return 1;
    }
    const r = cmd === 'update' ? await updateHere(home, { say: (line) => console.log(line) }) : rollbackHere(home);
    console.log(r.note);
    return r.result === 'failed' ? 1 : 0;
  }
  if (cmd === 'update') console.log('Looking for a newer HO[LO]…');
  const r = (await askHost(home, cmd, 45 * 60_000)) as UpdateResult | { error: string } | null;
  if (!r || 'error' in r) {
    console.log(r ? r.error : "HO[LO] didn't answer: see holo host logs host");
    return 1;
  }
  console.log(r.note);
  if (r.result !== 'switching' || !r.version) {
    // a rollback that has to wait didn't happen: only an update is taken up again by a look
    return r.result === 'failed' || (r.result === 'waiting' && cmd === 'rollback') ? 1 : 0;
  }
  const after = await waitSwitched(home, r.version, switchMs());
  if (!after) {
    console.log("HO[LO]'s new version hasn't answered yet: see holo host logs host");
    return 1;
  }
  if ('back' in after) {
    console.log(after.back);
    return 1;
  }
  console.log(describe(after.running));
  return 0;
}

export async function hostCommand(args: string[], home = holoHome()): Promise<number> {
  const [sub = 'status', ...rest] = args;
  const L = layout(home);
  switch (sub) {
    case 'status': {
      const s = (await askHost(home, 'status')) as HostStatus | null;
      const silent = s?.pid ? null : silentHost(home);
      if (silent !== null) {
        console.log(
          `HO[LO] is running here (supervisor pid ${silent}), but didn't answer just now: it's busy for a moment`,
        );
        return 0;
      }
      if (!s?.pid) {
        console.log(
          existsSync(L.current)
            ? "HO[LO] isn't running here: holo host start starts it"
            : `HO[LO] isn't installed in ${home}`,
        );
        return 3;
      }
      console.log(describe(s));
      return 0;
    }
    case 'start': {
      const running = (await askHost(home, 'status')) as HostStatus | null;
      if (running?.pid) {
        console.log(describe(running));
        return 0;
      }
      const how = startHost(home);
      const s = await waitRunning(home, 60_000);
      if (!s) {
        console.log(`HO[LO] didn't start: see holo host logs host (${join(L.logs, 'host.log')})`);
        return 1;
      }
      console.log(describe(s));
      // Windows ends what an SSH sign-in started when it ends; the sign-in task runs it in the desktop
      if (how === 'direct' && process.platform === 'win32' && (process.env.SSH_CONNECTION || process.env.SSH_CLIENT)) {
        console.log(
          'Started from this SSH sign-in, HO[LO] stops when it ends. Started by its sign-in task (its installer adds it), it keeps running.',
        );
      }
      return 0;
    }
    case 'stop': {
      const r = await stopHost(home);
      if (r.result === 'stuck') {
        console.log(
          `HO[LO] didn't stop, and couldn't be ended from here (its supervisor is pid ${r.pid}). Run holo host stop on the computer itself, or sign out of it.`,
        );
        return 1;
      }
      console.log(r.result === 'stopped' ? 'HO[LO] stopped' : "HO[LO] wasn't running");
      return 0;
    }
    case 'restart': {
      const s = (await askHost(home, 'restart', 60_000)) as HostStatus | null;
      if (!s?.pid) {
        console.log("HO[LO] isn't running here: holo host start starts it");
        return 3;
      }
      console.log(describe(s));
      return 0;
    }
    case 'update':
    case 'rollback':
      return switchCommand(home, sub);
    case 'logs': {
      const name = ['host', 'server', 'runner'].includes(rest[0] ?? '') ? (rest[0] as string) : 'server';
      const i = rest.indexOf('--lines');
      const lines = i >= 0 ? Number(rest[i + 1]) || 50 : 50;
      const file = join(L.logs, `${name}.log`);
      process.stdout.write(tail(file, lines));
      if (!rest.includes('--follow')) return 0;
      let size = existsSync(file) ? statSync(file).size : 0;
      watch(L.logs, () => {
        try {
          const now = statSync(file).size;
          if (now < size) size = 0; // rotated: a new file
          if (now > size) {
            process.stdout.write(readFrom(file, size, now));
            size = now;
          }
        } catch {
          // between files while it rotates
        }
      });
      await new Promise(() => undefined);
      return 0;
    }
    case 'run':
      return runSupervisor({ home });
    default:
      console.log(HOST_HELP);
      return sub === 'help' || sub === '--help' ? 0 : 2;
  }
}
