/**
 * Songs side by side. A song renders on one core, so a project's songs are built several at a time,
 * each in a process of its own: the same files as one after another, sooner. How many depends on the
 * computer's cores and on its free memory, since each process holds its song's samples.
 */
import { statSync, writeFileSync } from 'node:fs';
import { availableParallelism, constants, setPriority, totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';

/** The memory left free for each song (a big orchestral one, its samples decoded, takes about this). */
export const SONG_MEMORY = 3 * 1024 ** 3;

/** The most at once, however big the computer: past this, memory's speed holds them back, not the cores. */
const MOST = 12;

/** Memory a new process could have now: the system's own figure, or a container's when it has less. */
function freeMemory(): number {
  // (macOS counts as free only what nothing has used yet, a sliver of what it would give)
  if (process.platform === 'darwin') return totalmem() / 2;
  return process.availableMemory();
}

/**
 * How many of `songs` to render at once: as many as were asked for, else one for each core but one
 * and no more than there is memory for. Always one at least.
 */
export function songsAtOnce(
  songs: number,
  asked?: number,
  computer: { cores: number; memory: number } = { cores: availableParallelism(), memory: freeMemory() },
): number {
  const most =
    asked ?? Math.min(MOST, Math.floor(computer.cores) - 1, Math.floor(Math.max(0, computer.memory) / SONG_MEMORY));
  return Math.max(1, Math.min(songs, Math.floor(most)));
}

/**
 * Songs in the order to begin them side by side: the biggest files first, which mostly take longest, so
 * a long one isn't left rendering by itself at the end.
 */
export function biggestFirst<T extends { file: string }>(songs: readonly T[]): T[] {
  const size = new Map(songs.map((s) => [s, statSync(s.file, { throwIfNoEntry: false })?.size ?? 0]));
  return [...songs].sort((a, b) => (size.get(b) as number) - (size.get(a) as number));
}

/** A `--jobs` as it was typed: how many at once, or nothing when it wasn't given. */
export function jobsAsked(text: string | true | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (text === true || !Number.isInteger(n) || n < 1)
    throw new Error('--jobs N: how many songs to render at once (1: one after another)');
  return n;
}

/** A song's process was stopped from outside (as a computer out of memory does), not by its song. */
export class Stopped extends Error {}

/**
 * Work on each item, `jobs` at a time, begun in order. One whose process was stopped from outside is
 * done again by itself once the others are through. When one fails, no more are begun: those under
 * way finish (what they made is kept), and then its error is thrown. `alone`: nothing is beside it, so
 * being stopped is final.
 */
export async function sideBySide<T>(
  items: readonly T[],
  jobs: number,
  work: (item: T, alone: boolean) => Promise<void>,
): Promise<void> {
  const again: T[] = [];
  let failed: { err: unknown } | null = null;
  let next = 0;
  const lane = async (list: readonly T[], alone: boolean) => {
    while (!failed && next < list.length) {
      const item = list[next++] as T;
      try {
        await work(item, alone);
      } catch (err) {
        if (err instanceof Stopped && !alone) again.push(item);
        else failed ??= { err };
      }
    }
  };
  const lanes = Math.max(1, Math.min(jobs, items.length));
  await Promise.all(Array.from({ length: lanes }, () => lane(items, lanes === 1)));
  next = 0;
  await lane(again, true);
  if (failed) throw (failed as { err: unknown }).err;
}

/**
 * A song's process (this one, or a child's by its number) made to give way: whatever plays live on
 * this computer goes first.
 */
export function giveWay(pid = 0): void {
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // (not allowed here, or ended already)
  }
  try {
    // should the computer run out of memory, this is what the system stops, not the studio
    writeFileSync(`/proc/${pid || 'self'}/oom_score_adj`, '900');
  } catch {
    // (not Linux, or not allowed)
  }
}

/**
 * End this process soon after the one that started it (`parent`, its id) ends, however that went:
 * nobody keeps what it makes. Watched from a thread of its own: a render is one long calculation, and
 * hears nothing else. (Told the id, since a parent gone before this looked would be another by then.)
 */
export function quitWithParent(parent: number): void {
  // (where a process keeps its parent's id once that's gone, as on Windows, there's no such process)
  const watch = `
    const parent = ${parent};
    setInterval(() => {
      let gone = process.ppid !== parent;
      try { process.kill(parent, 0); } catch (err) { gone ||= err.code === 'ESRCH'; }
      if (gone) process.kill(process.pid, 'SIGKILL');
    }, 300);`;
  new Worker(watch, { eval: true }).unref();
}
