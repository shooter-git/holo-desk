/**
 * Stopping an installed copy of HO[LO] (`holo host stop`, an update, uninstalling): its supervisor asked,
 * and only ended by force when it's really HO[LO]'s. Only Node's own modules here.
 */
import { rmSync } from 'node:fs';
import { askHost, readHostFile } from './control.ts';
import { killTree } from './keeper.ts';
import { layout, writeAtomic } from './layout.ts';
import { hostProcesses } from './os.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function alive(pid: number): boolean {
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
  // a supervisor that died (a crash) left its host.json, and bin/holo-host may be waiting to start it
  // again: the marker ends that instead (a supervisor that starts clears it)
  if (host && result === 'not running') writeAtomic(L.stopping, 'stopped\n');
  // a supervisor ended by force (or one that died) couldn't remove its host.json
  if (host && result !== 'stuck' && readHostFile(L.host)?.token === host.token) rmSync(L.host, { force: true });
  if (o.sweep) for (const p of hostProcesses(home)) if (p !== process.pid) killTree(p);
  return { result, pid: result === 'stuck' ? pid : null };
}
