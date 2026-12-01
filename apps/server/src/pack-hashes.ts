/**
 * Pack files' sha256 on this computer: what a device keeps a pack's files by (pack-urls.ts on the studio's
 * side). Nothing waits for them: a file whose sha256 isn't known yet is left out of its instrument's map
 * (a device then fetches it as it is, and keeps nothing of it), and they're worked out in the background.
 *
 * Each pack's are kept beside the packs, in the data folder (`pack-hashes/<folder>.jsonl`, by the pack's
 * folder's name, never in the pack), by each file's path in the pack, so a data folder moved or copied
 * keeps them. A line is a file's path, its size, its write time, its change time, its inode and its
 * sha256, appended as it's worked out; the file is written whole again only once it holds many more lines
 * than files (each file's last line is the one that counts), and a pack's goes when the pack does. A
 * line cut short (a stop as it was written) costs only itself.
 *
 * A file's sha256 holds while the file is the one it was: its size and write time the same (`weak`: a
 * copy of the data folder keeps those), and its change time too (`strong`: nothing wrote to it since; its
 * inode isn't asked, as some network file systems number a file afresh each time they're mounted). A
 * weak one is used, and read through again in the background. One read within a few seconds of
 * the file's last change is kept as weak until it's read again (`racy`): a file system stamps a change
 * with a clock that moves in steps, so a file written again in the step it was read in would look the
 * same. What an importer wrote (and read as it wrote it: a song file's packs, `pnpm packs import`) is
 * kept as it says.
 *
 * The hasher reads one file at a time in the background, the files of an instrument just asked for
 * first, with a pause after each (a small computer's processor isn't held for hours), and a file a
 * request is waiting on at once, ahead of all of it. The reading and hashing is done off the server's
 * thread (hash-worker.ts).
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

/** What's kept of a file: its sha256, and what its stat said then. */
export interface Hashed {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  sha: string;
  /** Read just after it changed: only ever weak, until it's read again. */
  racy?: boolean;
}

/** How far a file's stat says it's still the one hashed: `strong`, `weak` (a copy of it, or read as it changed), or not (null). */
export function holds(h: Hashed | undefined, st: Stats): 'strong' | 'weak' | null {
  if (!h || h.size !== st.size || h.mtimeMs !== st.mtimeMs) return null;
  return h.ctimeMs === st.ctimeMs && !h.racy ? 'strong' : 'weak';
}

/** How long before or after a file last changed it must be read for its sha256 to be kept. */
export const SETTLED_MS = 3000;

/** Whether a file read at `at` (this computer's clock) had settled: its last change not within SETTLED_MS of it. */
export const settled = (st: Stats, at: number): boolean =>
  Math.abs(at - st.ctimeMs) > SETTLED_MS && Math.abs(at - st.mtimeMs) > SETTLED_MS;

const SHA = /^[0-9a-f]{64}$/;
/** Whether a pack's folder's name can name its file of hashes (only ever one in the data folder's pack-hashes). */
const nameable = (folder: string) => /^[^/\\\0]{1,200}$/.test(folder) && !folder.startsWith('.');
/** A pack's file of hashes, by its folder's name (null: a name that can't be one). */
const fileOf = (dir: string, folder: string) => (nameable(folder) ? join(dir, `${folder}.jsonl`) : null);
const statKey = (path: string): string => {
  try {
    const st = statSync(path);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '';
  }
};

const line = (rel: string, h: Hashed) =>
  JSON.stringify([rel, h.size, h.mtimeMs, h.ctimeMs, h.ino, h.sha, ...(h.racy ? [1] : [])]);

interface Kept {
  files: Map<string, Hashed>;
  /** Lines in its file (each file's last counts). */
  lines: number;
  /** Lines to append. */
  pending: string[];
  /** Its file's size and write time as this last read or wrote it (another process's write: read again). */
  seen: string;
}

/** Each pack's files' sha256, by their paths in the pack. */
export class PackHashes {
  private readonly dir: string | null;
  private readonly packs = new Map<string, Kept>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  /** `dir`: where they're kept between starts (null: only while this runs). */
  constructor(dir: string | null) {
    this.dir = dir;
  }

  /** A pack's, read from its file the first time (and again once another process has written it). */
  of(id: string): ReadonlyMap<string, Hashed> {
    return this.kept(id).files;
  }

  private kept(id: string): Kept {
    let k = this.packs.get(id);
    const file = this.dir ? fileOf(this.dir, id) : null;
    if (k && (!file || k.pending.length || statKey(file) === k.seen)) return k;
    k = { files: new Map(), lines: 0, pending: [], seen: '' };
    if (file && existsSync(file)) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
        // a line cut short at its end (a stop as it was written): ended, so what's appended next starts a line of its own
        if (text && !text.endsWith('\n')) {
          appendFileSync(file, '\n');
          text += '\n';
        }
      } catch {
        // (worked out again as they're asked for)
      }
      for (const line of text.split('\n')) {
        if (!line) continue;
        k.lines++;
        // (each line on its own: one cut short is skipped, and the ones after it still count)
        try {
          const v = JSON.parse(line) as unknown;
          if (!Array.isArray(v) || v.length < 6 || typeof v[0] !== 'string' || !SHA.test(String(v[5]))) continue;
          const [rel, size, mtimeMs, ctimeMs, ino, sha, racy] = v as [
            string,
            number,
            number,
            number,
            number,
            string,
            1?,
          ];
          k.files.set(rel, { size, mtimeMs, ctimeMs, ino, sha, ...(racy ? { racy: true } : {}) });
        } catch {
          // (a line cut short)
        }
      }
      k.seen = statKey(file);
    }
    this.packs.set(id, k);
    return k;
  }

  /** A file's sha256 (`rel`: its path in the pack), and the stat it holds for. */
  set(id: string, rel: string, h: Hashed): void {
    const k = this.kept(id);
    const had = k.files.get(rel);
    if (
      had &&
      had.sha === h.sha &&
      had.size === h.size &&
      had.mtimeMs === h.mtimeMs &&
      had.ctimeMs === h.ctimeMs &&
      Boolean(had.racy) === Boolean(h.racy)
    )
      return;
    k.files.set(rel, h);
    if (!this.dir || !fileOf(this.dir, id)) return;
    k.pending.push(line(rel, h));
    this.flushSoon();
  }

  /**
   * After a scan: the packs here (`present`, with each one's files by path). A pack that isn't has its
   * hashes let go of (its file removed); one whose file holds many more lines than it has files is
   * written whole again, with only the files it has.
   */
  keepOnly(present: ReadonlyMap<string, ReadonlySet<string>>): void {
    for (const id of [...this.packs.keys()]) if (!present.has(id)) this.packs.delete(id);
    if (!this.dir || !existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -'.jsonl'.length);
      if (!nameable(id)) continue;
      const files = present.get(id);
      if (!files) {
        rmSync(join(this.dir, name), { force: true });
        continue;
      }
      const k = this.packs.get(id);
      if (k && k.lines > 2 * files.size + 64) this.rewrite(id, k, files);
    }
  }

  private rewrite(id: string, k: Kept, files: ReadonlySet<string>): void {
    const file = this.dir ? fileOf(this.dir, id) : null;
    if (!file) return;
    for (const rel of [...k.files.keys()]) if (!files.has(rel)) k.files.delete(rel);
    const part = `${file}.${process.pid}.part`;
    try {
      const text = [...k.files].map(([rel, h]) => line(rel, h));
      writeFileSync(part, text.length ? `${text.join('\n')}\n` : '');
      renameSync(part, file);
      k.lines = text.length;
      k.pending = [];
      k.seen = statKey(file);
    } catch {
      rmSync(part, { force: true });
    }
  }

  private flushSoon(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 1000);
    this.flushTimer.unref?.();
  }

  /** What's been worked out since, appended to each pack's file now. */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dir) return;
    for (const [id, k] of this.packs) {
      const file = fileOf(this.dir, id);
      if (!k.pending.length || !file) continue;
      try {
        mkdirSync(this.dir, { recursive: true });
        appendFileSync(file, `${k.pending.join('\n')}\n`);
        k.lines += k.pending.length;
        k.pending = [];
        k.seen = statKey(file);
      } catch {
        // (kept for the next try; worked out again after a restart otherwise)
      }
    }
  }
}

/** Files read through and hashed off the server's thread, as many at once as are sent (null: no worker here). */
class HashWorker {
  private worker: Worker | null = null;
  private failed = false;
  private n = 0;
  private readonly waiting = new Map<number, (sha: string | null) => void>();

  /** A file's sha256 (null: it couldn't be read), read `chunk` bytes at a time; undefined: no worker could be made. */
  hash(path: string, chunk: number): Promise<string | null> | undefined {
    const w = this.ready();
    if (!w) return undefined;
    const id = ++this.n;
    return new Promise((done) => {
      this.waiting.set(id, done);
      w.ref();
      w.postMessage({ id, path, chunk });
    });
  }

  private ready(): Worker | null {
    if (this.worker || this.failed) return this.worker;
    try {
      const w = new Worker(new URL('./hash-worker.ts', import.meta.url));
      w.on('message', (m: { id: number; sha?: string }) => {
        const done = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (!this.waiting.size) w.unref();
        done?.(m.sha ?? null);
      });
      w.on('error', () => this.lost(w));
      w.on('exit', () => this.lost(w));
      w.unref();
      this.worker = w;
    } catch {
      this.failed = true;
    }
    return this.worker;
  }

  /** The worker gone: what it was asked answered as unread (asked again by whoever needs it), another made next time. */
  private lost(w: Worker): void {
    if (this.worker !== w) return;
    this.worker = null;
    for (const done of this.waiting.values()) done(null);
    this.waiting.clear();
  }

  stop(): void {
    const w = this.worker;
    this.worker = null;
    this.failed = true;
    void w?.terminate();
  }
}

/** A file's sha256 read through here, on this thread (where no worker can be made). */
async function hashHere(path: string, chunk: number): Promise<string | null> {
  try {
    const hash = createHash('sha256');
    for await (const c of createReadStream(path, { highWaterMark: chunk })) hash.update(c as Buffer);
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** How long the background rests after a file, for each millisecond it took (a small computer's processor isn't held). */
const REST = 0.5;

/** A file to hash: its pack, its path in the pack, where it is. */
export interface HashJob {
  id: string;
  rel: string;
  path: string;
}

/** How soon: a request waits for it (`now`), an instrument just asked for (`soon`), or whenever (`later`). */
type Priority = 'soon' | 'later';

/** Reads files through for their sha256: one a request waits for at once, the rest one at a time behind it. */
export class Hasher {
  private readonly store: PackHashes;
  private readonly queues: Record<Priority, Map<string, HashJob & { trusted: boolean }>> = {
    soon: new Map(),
    later: new Map(),
  };
  private readonly working = new Map<string, Promise<string | null>>();
  private bulk = false;
  private readonly heard = new Set<(id: string, rel: string, sha: string) => void>();
  private readonly now: () => number;
  private stopped = false;
  private readonly startAt: number;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private idlers: (() => void)[] = [];
  /** Files read in the background since start (for tests and the log). */
  reads = 0;
  /** Reading for requests, and for the background: apart, so a request never waits behind a big file. */
  private readonly askedWorker = new HashWorker();
  private readonly bulkWorker = new HashWorker();

  /** `startAfterMs`: the background waits this long first (a server starting); `now`: the clock (a test's). */
  constructor(store: PackHashes, o: { now?: () => number; startAfterMs?: number } = {}) {
    this.store = store;
    this.now = o.now ?? Date.now;
    this.startAt = Date.now() + (o.startAfterMs ?? 0);
  }

  /** Once nothing waits to be worked out in the background. */
  idle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((done) => this.idlers.push(done));
  }

  /** Called as each file's sha256 is worked out and kept. */
  onHashed(fn: (id: string, rel: string, sha: string) => void): () => void {
    this.heard.add(fn);
    return () => this.heard.delete(fn);
  }

  /**
   * A file's sha256 now, ahead of anything in the background (a request waits for it): what's kept, if
   * the file is still the one hashed (strongly), else read through. Null: no such file.
   */
  one(job: HashJob): Promise<string | null> {
    return this.hash({ ...job, trusted: false }, true);
  }

  /** Any file's sha256 now, off the server's thread, ahead of the background (nothing kept of it here). */
  whole(path: string): Promise<string | null> {
    const chunk = 1 << 20;
    return this.askedWorker.hash(path, chunk) ?? hashHere(path, chunk);
  }

  /** Files to work out in the background: `soon` (an instrument asked for) before `later`. `trusted`: an importer's (kept as read). */
  want(jobs: Iterable<HashJob>, priority: Priority, trusted = false): void {
    for (const j of jobs) {
      if (this.queues.soon.has(j.path)) continue;
      if (priority === 'soon') this.queues.later.delete(j.path);
      else if (this.queues.later.has(j.path)) continue;
      this.queues[priority].set(j.path, { ...j, trusted });
    }
    this.next();
  }

  /** Nothing more is started (the server is closing). */
  stop(): void {
    this.stopped = true;
    this.queues.soon.clear();
    this.queues.later.clear();
    if (this.startTimer) clearTimeout(this.startTimer);
    this.askedWorker.stop();
    this.bulkWorker.stop();
    for (const done of this.idlers.splice(0)) done();
  }

  /** Whether anything is waiting to be worked out. */
  get busy(): boolean {
    return this.bulk || this.queues.soon.size > 0 || this.queues.later.size > 0;
  }

  private next(): void {
    if (this.bulk || this.stopped) return;
    const wait = this.startAt - Date.now();
    if (wait > 0) {
      if (!this.startTimer) {
        this.startTimer = setTimeout(() => {
          this.startTimer = null;
          this.next();
        }, wait);
        this.startTimer.unref?.();
      }
      return;
    }
    const q = this.queues.soon.size ? this.queues.soon : this.queues.later;
    const first = q.entries().next();
    if (first.done) {
      for (const done of this.idlers.splice(0)) done();
      return;
    }
    const [path, job] = first.value;
    q.delete(path);
    this.bulk = true;
    const began = Date.now();
    void this.hash(job, false)
      .catch(() => null)
      .finally(() => {
        this.bulk = false;
        // (a rest after each file, as long as half the time it took: requests come first, and a small
        // computer's processor isn't held for hours)
        const rest = Math.min(2000, Math.max(5, (Date.now() - began) * REST));
        const t = setTimeout(() => this.next(), rest);
        t.unref?.();
      });
  }

  private hash(job: HashJob & { trusted: boolean }, asked: boolean): Promise<string | null> {
    const on = this.working.get(job.path);
    if (on) return on;
    const p = this.read(job, asked).finally(() => this.working.delete(job.path));
    this.working.set(job.path, p);
    return p;
  }

  private async read(job: HashJob & { trusted: boolean }, asked: boolean): Promise<string | null> {
    let before: Stats;
    try {
      before = statSync(job.path);
    } catch {
      return null;
    }
    const had = this.store.of(job.id).get(job.rel);
    // (one the background is asked for again: kept already, and the file still the one hashed)
    if (holds(had, before) === 'strong' && had) return had.sha;
    const at = this.now();
    const chunk = asked ? 1 << 20 : 256 << 10;
    const sha = await ((asked ? this.askedWorker : this.bulkWorker).hash(job.path, chunk) ?? hashHere(job.path, chunk));
    if (!sha) return null;
    if (!asked) this.reads++;
    let after: Stats;
    try {
      after = statSync(job.path);
    } catch {
      return sha;
    }
    const h: Hashed = { size: before.size, mtimeMs: before.mtimeMs, ctimeMs: before.ctimeMs, ino: before.ino, sha };
    // kept only if nothing wrote to it as it was read; as weak if it changed just before (unless an
    // importer wrote it), and read again once it has settled
    if (holds(h, after) !== 'strong') return sha;
    const racy = !job.trusted && !settled(before, at);
    this.store.set(job.id, job.rel, racy ? { ...h, racy } : h);
    for (const fn of this.heard) fn(job.id, job.rel, sha);
    if (racy && !this.stopped) {
      const again = setTimeout(
        () => this.want([{ id: job.id, rel: job.rel, path: job.path }], 'later'),
        SETTLED_MS + 500,
      );
      again.unref?.();
    }
    return sha;
  }
}

/**
 * A pack just written here (an import from the command line): its files' sha256 worked out and kept, as
 * written, so the library needn't read them through itself (`files`: their paths in the pack).
 */
export async function hashWritten(dataDir: string, id: string, root: string, files: Iterable<string>): Promise<void> {
  const store = new PackHashes(join(dataDir, 'pack-hashes'));
  const hasher = new Hasher(store);
  hasher.want(
    [...files].map((rel) => ({ id, rel, path: join(root, rel) })),
    'soon',
    true,
  );
  await hasher.idle();
  store.flush();
}
