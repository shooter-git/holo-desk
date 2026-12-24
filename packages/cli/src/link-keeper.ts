/**
 * `holo link run`: every studio this computer shares experiences with (links.json), kept connected by one
 * process in the background (what starts it: @holo/host/link-service). A studio linked, a folder added
 * or taken away, or a computer unlinked is taken up from links.json within a couple of seconds. It says
 * what it's doing in links.run.json beside it, and writes links.log. It exits 0 when asked to stop
 * (`links.stop`), and 75 once HO[LO] here is another version, to be started again as that one: never
 * while a song is being written or rendered.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeAtomic } from '@holo/host/layout';
import { type LinkHandle, readLinks, startLink } from './link.ts';

/** "Start me again": what keeps it going does, as the version there is now. */
export const AGAIN = 75;
const BEAT_MS = 10_000;

const runFile = (links: string) => join(dirname(links), 'links.run.json');
const stopFile = (links: string) => join(dirname(links), 'links.stop');
export const logFile = (links: string) => join(dirname(links), 'links.log');

export interface KeeperState {
  pid: number;
  version: string;
  /** When it last said so (ms). */
  beat: number;
  /** Each studio's address: whether it's connected. */
  studios: Record<string, boolean>;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The one running for this links.json, or null (one that stopped saying so is gone, whoever has its pid now). */
export function keeperNow(links: string): KeeperState | null {
  try {
    const s = JSON.parse(readFileSync(runFile(links), 'utf8')) as KeeperState;
    return Date.now() - s.beat < 3.5 * BEAT_MS && alive(s.pid) ? s : null;
  } catch {
    return null;
  }
}

/** Asks the one running to stop, and waits until it has: whether it did (or none was). */
export async function stopKeeper(links: string, ms = 15_000): Promise<boolean> {
  if (!keeperNow(links)) return true;
  writeFileSync(stopFile(links), 'stop\n');
  const end = Date.now() + ms;
  while (keeperNow(links) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  rmSync(stopFile(links), { force: true });
  return !keeperNow(links);
}

export interface KeeperOptions {
  /** links.json. */
  file: string;
  /** The version of HO[LO] there is here now: another than when it started means start again. */
  version: () => string;
  log: (line: string) => void;
  /** This computer's name, as studios list it (a test's own). */
  name?: string;
  /** How often links.json, the stop file and the version are looked at. */
  every?: number;
  lookEvery?: number;
}

/** Runs until it's asked to stop (0) or HO[LO] here is another version (75). */
export async function keepLinks(o: KeeperOptions): Promise<number> {
  const other = keeperNow(o.file);
  if (other && other.pid !== process.pid) {
    o.log(`Running already (pid ${other.pid}): this one ends.`);
    return 0;
  }
  rmSync(stopFile(o.file), { force: true });
  const version = o.version();
  /** Each studio's link, the token it was started with, and the folders it had at the last look. */
  const links = new Map<string, { token: string; folders: string; handle: LinkHandle | null }>();
  o.log(`HO[LO] ${version}: keeping what this computer shares connected.`);

  const look = () => {
    const held = readLinks(o.file);
    for (const [base, l] of links) {
      if (held[base]?.token === l.token && Object.keys(held[base]?.folders ?? {}).length) {
        const folders = JSON.stringify(held[base]?.folders);
        if (folders !== l.folders) l.handle?.look();
        l.folders = folders;
        continue;
      }
      l.handle?.stop();
      links.delete(base);
    }
    for (const [base, h] of Object.entries(held)) {
      if (!h.token || !Object.keys(h.folders ?? {}).length || links.has(base)) continue;
      const mine: { token: string; folders: string; handle: LinkHandle | null } = {
        token: h.token,
        folders: JSON.stringify(h.folders),
        handle: null,
      };
      links.set(base, mine);
      startLink({
        base,
        roots: [],
        file: o.file,
        stays: true,
        log: (line) => o.log(`[${base}] ${line}`),
        ...(o.name ? { name: o.name } : {}),
        ...(o.lookEvery ? { lookEvery: o.lookEvery } : {}),
      }).then(
        (handle) => {
          // (unlinked while it was starting)
          if (links.get(base) !== mine) return handle.stop();
          mine.handle = handle;
        },
        (err: unknown) => {
          o.log(`[${base}] ${err instanceof Error ? err.message : String(err)}`);
          if (links.get(base) === mine) links.delete(base);
        },
      );
    }
  };

  let said = '';
  let beat = 0;
  const say = () => {
    const studios = Object.fromEntries([...links].map(([base, l]) => [base, l.handle?.connected() ?? false]));
    const now = JSON.stringify(studios);
    if (now === said && Date.now() - beat < BEAT_MS) return;
    said = now;
    beat = Date.now();
    const state: KeeperState = { pid: process.pid, version, beat, studios };
    try {
      writeAtomic(runFile(o.file), `${JSON.stringify(state)}\n`);
    } catch {
      // (its folder can't be written for now: said the next time)
    }
  };

  let code = 0;
  for (;;) {
    try {
      look();
    } catch (err) {
      o.log(err instanceof Error ? err.message : String(err));
    }
    say();
    if (existsSync(stopFile(o.file))) break;
    if (o.version() !== version && ![...links.values()].some((l) => l.handle?.busy())) {
      o.log(`HO[LO] here is ${o.version()} now: starting again as that.`);
      code = AGAIN;
      break;
    }
    await new Promise((r) => setTimeout(r, o.every ?? 2000));
  }
  for (const l of links.values()) l.handle?.stop();
  rmSync(runFile(o.file), { force: true });
  rmSync(stopFile(o.file), { force: true });
  if (!code) o.log('Stopped.');
  return code;
}
