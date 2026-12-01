/**
 * Pack files' sha256, worked out the first time each is asked for and kept (in the data folder, beside
 * the packs, never in them) while the file is the one it was: the same size, write time, change time
 * and inode. A file written again, by an edit, a copy over it or another install, is read again. What
 * a device keeps of a pack's file is kept by its sha256 (pack-urls.ts): only ever those bytes, whatever
 * the pack is called, whoever made it, and whatever it says it is.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  type Stats,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

type Kept = [size: number, mtimeMs: number, ctimeMs: number, ino: number, sha: string];

/** Files read at once (an instrument of many files asked for whole). */
const READING = 4;
/**
 * How long ago a file must have last changed for its hash to be kept: a file system stamps a change with
 * a clock that moves in steps (some milliseconds, or seconds), so a file written again in the step it
 * was read in would look the same. One changed more recently is read again each time it's asked for.
 */
const SETTLED_MS = 3000;

const same = (st: Stats, k: Kept) => st.size === k[0] && st.mtimeMs === k[1] && st.ctimeMs === k[2] && st.ino === k[3];

export class FileHashes {
  private readonly file: string | null;
  private readonly kept = new Map<string, Kept>();
  private readonly working = new Map<string, Promise<string>>();
  private reading = 0;
  private readonly queue: (() => void)[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  /** `file`: where they're kept between starts (null: only while this runs); `now`: the clock (a test's). */
  constructor(file: string | null, opts: { now?: () => number } = {}) {
    this.file = file;
    this.now = opts.now ?? Date.now;
    if (!file || !existsSync(file)) return;
    try {
      const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Kept>;
      for (const [path, k] of Object.entries(all))
        if (Array.isArray(k) && k.length === 5 && typeof k[4] === 'string' && /^[0-9a-f]{64}$/.test(k[4]))
          this.kept.set(path, k);
    } catch {
      // (worked out again as they're asked for)
    }
  }

  /** A file's sha256 if it's known and the file is the one it was (null: not yet, or it's another now). */
  known(path: string): string | null {
    const k = this.kept.get(path);
    if (!k) return null;
    try {
      return same(statSync(path), k) ? k[4] : null;
    } catch {
      return null;
    }
  }

  /** A file's sha256: as known, else read through (once: two asking at once share it). */
  of(path: string): Promise<string> {
    const had = this.known(path);
    if (had) return Promise.resolve(had);
    let on = this.working.get(path);
    if (!on) {
      on = this.read(path).finally(() => this.working.delete(path));
      this.working.set(path, on);
    }
    return on;
  }

  private async read(path: string): Promise<string> {
    await this.turn();
    try {
      const at = this.now();
      const before = statSync(path);
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
      const sha = hash.digest('hex');
      // kept only if nothing wrote to it while it was read, nor just before (else read again next time)
      const after = statSync(path);
      const k: Kept = [before.size, before.mtimeMs, before.ctimeMs, before.ino, sha];
      if (same(after, k) && before.ctimeMs < at - SETTLED_MS) {
        this.kept.set(path, k);
        this.saveSoon();
      }
      return sha;
    } finally {
      this.reading--;
      this.queue.shift()?.();
    }
  }

  private turn(): Promise<void> {
    if (this.reading < READING) {
      this.reading++;
      return Promise.resolve();
    }
    return new Promise((resolve) =>
      this.queue.push(() => {
        this.reading++;
        resolve();
      }),
    );
  }

  /** Lets go of what's kept of files that aren't under any of these folders any more (packs removed). */
  keepOnly(folders: readonly string[]): void {
    let dropped = false;
    for (const path of [...this.kept.keys()])
      if (!folders.some((f) => path.startsWith(f))) {
        this.kept.delete(path);
        dropped = true;
      }
    if (dropped) this.saveSoon();
  }

  /** Kept on disk a moment after the last change. */
  private saveSoon(): void {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 2000);
    this.saveTimer.unref?.();
  }

  /** Kept on disk now (written whole, then put in place: a reader never sees half). */
  save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const part = `${this.file}.${randomBytes(4).toString('hex')}.part`;
      writeFileSync(part, JSON.stringify(Object.fromEntries(this.kept)));
      renameSync(part, this.file);
    } catch {
      // (worked out again next time)
    }
  }
}
