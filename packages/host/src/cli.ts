/**
 * `holo host …`: an installed copy of HO[LO] on this computer.
 *   status    whether it runs: its version, the server's and the runner's processes
 *   start     start it, the way sign-in does (it's never a child of this terminal)
 *   stop      stop it, and every process it started
 *   restart   start the server and the runner again
 *   logs [host|server|runner] [--lines N] [--follow]
 *   run       the supervisor itself (bin/holo-host runs it at sign-in)
 */
import { existsSync, readFileSync, statSync, watch } from 'node:fs';
import { join } from 'node:path';
import { askHost, readHostFile } from './control.ts';
import { killTree } from './keeper.ts';
import { holoHome, layout } from './layout.ts';
import { hostProcesses, startHost } from './os.ts';
import { type HostStatus, runSupervisor } from './supervisor.ts';

export const HOST_HELP = `holo host: HO[LO] installed on this computer
  holo host status                    whether it runs: its version, the server's and the runner's processes
  holo host start                     start it, as sign-in does
  holo host stop                      stop it, and every process it started
  holo host restart                   start the server and the runner again
  holo host logs [host|server|runner] [--lines N] [--follow]
                                      its logs (host: the supervisor's own)`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ago = (t: number | null) => (t === null ? '' : ` for ${Math.max(0, Math.round((Date.now() - t) / 1000))} s`);

function describe(s: HostStatus): string {
  const lines = [`HO[LO] ${s.version} is running here (Node ${s.node}, supervisor pid ${s.pid}${ago(s.started)})`];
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
  } catch {
    return false;
  }
}

/** Stop HO[LO] installed in `home`, and every process it started. Resolves once they're gone. */
export async function stopHost(home: string): Promise<void> {
  const host = readHostFile(join(home, 'host.json'));
  await askHost(home, 'stop', 5000);
  if (host) {
    const end = Date.now() + 20_000;
    while (alive(host.pid) && Date.now() < end) await sleep(300);
    if (alive(host.pid)) killTree(host.pid);
  }
  // anything left (a child a supervisor that died left behind)
  for (const pid of hostProcesses(home)) if (pid !== process.pid) killTree(pid);
}

function tail(file: string, lines: number): string {
  if (!existsSync(file)) return '';
  const text = readFileSync(file, 'utf8');
  return text
    .split('\n')
    .slice(-lines - 1)
    .join('\n');
}

export async function hostCommand(args: string[], home = holoHome()): Promise<number> {
  const [sub = 'status', ...rest] = args;
  const L = layout(home);
  switch (sub) {
    case 'status': {
      const s = (await askHost(home, 'status')) as HostStatus | null;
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
      startHost(home);
      const s = await waitRunning(home, 60_000);
      if (!s) {
        console.log(`HO[LO] didn't start: see holo host logs host (${join(L.logs, 'host.log')})`);
        return 1;
      }
      console.log(describe(s));
      return 0;
    }
    case 'stop':
      await stopHost(home);
      console.log('HO[LO] stopped');
      return 0;
    case 'restart': {
      const s = (await askHost(home, 'restart', 60_000)) as HostStatus | null;
      if (!s?.pid) {
        console.log("HO[LO] isn't running here: holo host start starts it");
        return 3;
      }
      console.log(describe(s));
      return 0;
    }
    case 'logs': {
      const name = ['host', 'server', 'runner'].includes(rest[0] ?? '') ? (rest[0] as string) : 'server';
      const i = rest.indexOf('--lines');
      const lines = i >= 0 ? Number(rest[i + 1]) || 50 : 50;
      const file = join(L.logs, `${name}.log`);
      process.stdout.write(tail(file, lines));
      if (!rest.includes('--follow')) return 0;
      let size = existsSync(file) ? statSync(file).size : 0;
      watch(L.logs, () => {
        if (!existsSync(file)) return;
        const now = statSync(file).size;
        if (now < size) size = 0; // rotated
        if (now > size) {
          process.stdout.write(readFileSync(file).subarray(size).toString());
          size = now;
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
