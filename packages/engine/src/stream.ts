/**
 * Recordings played from the device's storage: a phone's browser lets a page hold a gigabyte or two,
 * and a song's long takes, decoded, can be most of that. A recording kept in the store (a file of its
 * frames, exactly as they'd be held) is read a page at a time as it plays, into slots of memory every
 * engine shares, so only the pages about to play are held.
 *
 * Each engine (the audio thread, and each worker rendering ahead) has its own share of the slots, and
 * is the only one to hand them out: it asks for a page by writing the store's number for the file
 * and the page into a free slot and marking it asked; whoever reads the store (StreamServer) fills it
 * and marks it ready; the engine reads it in place. One engine and one reader of the store per slot,
 * each moving it on only from the states that are its own, so no slot is written while it's read.
 *
 * A worker asks for the pages ahead of where it plays (a few seconds, and where the song goes around
 * a cycle), and one that still isn't there when it's needed is waited for: to everyone else the
 * worker is only slow, and the audio thread, short of its block, plays silence and the song waits
 * (rendering ahead's stall, counted apart: ahead.ts). The audio thread never waits: what it plays
 * from the store must be there before it plays (an audition starts once its pages are; a block of a
 * track it plays itself, streamReady in core.ts).
 *
 * The frames read are the frames written, so a recording played this way is the same numbers as one
 * held: what it changes is how much is held, and when it's there.
 */
import type { StreamSpec } from './protocol.ts';

/** A slot: 64 KB of frames. */
export const STREAM_SLOT_FLOATS = 16384;
export const STREAM_SLOT_BYTES = STREAM_SLOT_FLOATS * 4;

/** Frames in a page of a recording: a slot's, its two channels one after the other when it has two. */
export function streamPageFrames(channels: number): number {
  return channels > 1 ? STREAM_SLOT_FLOATS / 2 : STREAM_SLOT_FLOATS;
}

/** A slot's states: free, asked for, ready, failed (its page can't be read), asked for and waited on. */
export const SLOT_FREE = 0;
export const SLOT_ASKED = 1;
export const SLOT_READY = 2;
export const SLOT_FAILED = 3;
export const SLOT_URGENT = 4;

/** Each slot's numbers: its state, the file, the page (and one to spare). */
const SLOT_INTS = 4;
/** The counters before them: the doorbell (rung at each ask), pages failed, pages the audio thread was short of, waits. */
const C_BELL = 0;
const C_FAILED = 1;
const C_MISSED = 2;
const C_WAITS = 3;
const CTL_INTS = 8;

/** The memory for each engine's share of slots (the audio thread's first), reading `ahead` frames ahead. */
export function streamMemory(shares: readonly number[], ahead: number): StreamSpec {
  const total = shares.reduce((sum, n) => sum + Math.max(0, Math.floor(n)), 0);
  return {
    data: new SharedArrayBuffer(Math.max(1, total) * STREAM_SLOT_BYTES),
    slots: new SharedArrayBuffer((CTL_INTS + total * SLOT_INTS) * 4),
    shares: shares.map((n) => Math.max(0, Math.floor(n))),
    ahead: Math.max(0, Math.round(ahead)),
  };
}

/** What the engines have counted so far: times a worker waited for a page, pages that failed, pages the audio thread was short of. */
export function streamCounts(spec: StreamSpec): { waits: number; failed: number; missed: number } {
  const st = new Int32Array(spec.slots);
  return { waits: Atomics.load(st, C_WAITS), failed: Atomics.load(st, C_FAILED), missed: Atomics.load(st, C_MISSED) };
}

const EMPTY = -1;
const GONE = -2;

/**
 * One engine's share of the slots: which page each holds, when it was last used (in the engine's
 * blocks: a tab put away and back doesn't make a slot look older), and a table to find them by. Made
 * once; nothing is made while it plays.
 */
export class StreamPool {
  /** Every slot's frames (an engine reads its own in place). */
  readonly data: Float32Array;
  /** Frames a worker reads ahead. */
  readonly ahead: number;
  /** Slots of this engine's. */
  readonly size: number;
  /** A worker may wait for a page; the audio thread never does. */
  readonly canWait: boolean;
  /** The engine's blocks (what a slot's last use is counted in), set by it as it plays. */
  tick = 0;
  /** Told as this engine starts and stops waiting for a page. */
  waiting: ((on: boolean) => void) | null = null;
  /** Told the milliseconds each wait took (the engine leaves them out of its timings). */
  waited: ((ms: number) => void) | null = null;
  /** A clock to time those by (ms). */
  clock: (() => number) | null = null;
  /** For a test in one thread: called in place of sleeping while a page is waited for (whoever serves it can, then). */
  onWait: (() => void) | null = null;
  private readonly st: Int32Array;
  private readonly first: number;
  private readonly used: Float64Array;
  private readonly fileOf: Int32Array;
  private readonly pageOf: Int32Array;
  private readonly table: Int32Array;
  private readonly mask: number;
  private gone = 0;

  constructor(spec: StreamSpec, self: number) {
    const index = self < 0 ? 0 : self + 1;
    let first = 0;
    for (let i = 0; i < index; i++) first += spec.shares[i] ?? 0;
    this.first = first;
    this.size = spec.shares[index] ?? 0;
    this.canWait = self >= 0;
    this.ahead = spec.ahead;
    this.data = new Float32Array(spec.data);
    this.st = new Int32Array(spec.slots);
    this.used = new Float64Array(this.size);
    this.fileOf = new Int32Array(this.size).fill(-1);
    this.pageOf = new Int32Array(this.size).fill(-1);
    let n = 16;
    while (n < this.size * 2) n *= 2;
    this.table = new Int32Array(n).fill(EMPTY);
    this.mask = n - 1;
  }

  /**
   * A page's frames, where they start in `data`, when they're there (-1: not yet, and asked for if
   * there's room; -2: the page can't be read). Never waits.
   */
  ready(file: number, page: number): number {
    const v = this.want(file, page, false);
    if (v < 0) return -1;
    const s = Atomics.load(this.st, this.stateAt(v));
    return s === SLOT_READY ? this.offset(v) : s === SLOT_FAILED ? -2 : -1;
  }

  /**
   * A page's frames, where they start in `data`, waited for until they're there (a worker); -2 when
   * the page can't be read. The audio thread doesn't wait: -1 when they aren't there yet.
   */
  need(file: number, page: number): number {
    // (an engine with no slots plays nothing from the store: as a page that can't be read)
    if (this.size === 0) return -2;
    let v = this.want(file, page, true);
    if (v < 0) {
      // every slot of this engine's is being filled: wait for one
      if (!this.canWait) return -1;
      this.begin();
      try {
        while (v < 0) {
          this.sleep(C_BELL, Atomics.load(this.st, C_BELL), 1);
          v = this.want(file, page, true);
        }
      } finally {
        this.end();
      }
    }
    const at = this.stateAt(v);
    let s = Atomics.load(this.st, at);
    if (s === SLOT_READY) return this.offset(v);
    if (s === SLOT_FAILED) return -2;
    if (!this.canWait) return -1;
    // waited on: whoever reads the store serves it first
    if (Atomics.compareExchange(this.st, at, SLOT_ASKED, SLOT_URGENT) === SLOT_ASKED) this.ring();
    Atomics.add(this.st, C_WAITS, 1);
    this.begin();
    try {
      for (;;) {
        s = Atomics.load(this.st, at);
        if (s === SLOT_READY || s === SLOT_FAILED) break;
        this.sleep(at, s, 50);
      }
    } finally {
      this.end();
    }
    return s === SLOT_READY ? this.offset(v) : -2;
  }

  /**
   * Ask for a page ahead of its use (nothing waits): false when every slot is taken by pages used
   * this block (no room: whoever reads ahead stops there).
   */
  fetch(file: number, page: number): boolean {
    return this.want(file, page, false) >= 0;
  }

  /** Whether a page is there (or can't be: nothing will come), without asking for it or touching it. */
  has(file: number, page: number): boolean {
    const v = this.find(file, page);
    if (v < 0) return false;
    const s = Atomics.load(this.st, this.stateAt(v));
    return s === SLOT_READY || s === SLOT_FAILED;
  }

  /** The audio thread was short of a page part way through a block (counted: it should never be). */
  missed(): void {
    Atomics.add(this.st, C_MISSED, 1);
  }

  /** A file's pages let go of (its recording forgotten, or held again): their slots are the first to be used again. */
  forget(file: number): void {
    for (let v = 0; v < this.size; v++) {
      if (this.fileOf[v] !== file) continue;
      this.remove(v);
      this.fileOf[v] = -1;
      this.pageOf[v] = -1;
      this.used[v] = Number.NEGATIVE_INFINITY;
    }
  }

  /**
   * The slot holding a page, found or handed out (-1: none to hand out). `force`: any slot the store
   * isn't filling may go, else only those not used this block. A slot found or handed out is used now.
   */
  private want(file: number, page: number, force: boolean): number {
    const have = this.find(file, page);
    if (have >= 0) {
      this.used[have] = this.tick;
      return have;
    }
    const v = this.victim(force);
    if (v < 0) return -1;
    if ((this.fileOf[v] as number) >= 0) this.remove(v);
    this.fileOf[v] = file;
    this.pageOf[v] = page;
    this.insert(v);
    this.used[v] = this.tick;
    const at = this.stateAt(v);
    Atomics.store(this.st, at + 1, file);
    Atomics.store(this.st, at + 2, page);
    Atomics.store(this.st, at, SLOT_ASKED);
    this.ring();
    return v;
  }

  /** The slot to hand out next: one holding nothing, else the longest unused (never one the store is filling). */
  private victim(force: boolean): number {
    let best = -1;
    let oldest = Number.POSITIVE_INFINITY;
    for (let v = 0; v < this.size; v++) {
      const s = Atomics.load(this.st, this.stateAt(v));
      if (s === SLOT_ASKED || s === SLOT_URGENT) continue;
      const u = (this.fileOf[v] as number) < 0 ? Number.NEGATIVE_INFINITY : (this.used[v] as number);
      if (!force && u >= this.tick) continue;
      if (u < oldest) {
        oldest = u;
        best = v;
      }
    }
    return best;
  }

  private ring(): void {
    Atomics.add(this.st, C_BELL, 1);
    Atomics.notify(this.st, C_BELL);
  }

  private begin(): void {
    this.waiting?.(true);
    this.started = this.clock ? this.clock() : 0;
  }
  private end(): void {
    this.waiting?.(false);
    if (this.clock) this.waited?.(this.clock() - this.started);
  }
  private started = 0;

  private sleep(index: number, value: number, ms: number): void {
    if (this.onWait) this.onWait();
    else Atomics.wait(this.st, index, value, ms);
  }

  private stateAt(v: number): number {
    return CTL_INTS + (this.first + v) * SLOT_INTS;
  }
  private offset(v: number): number {
    return (this.first + v) * STREAM_SLOT_FLOATS;
  }

  private home(file: number, page: number): number {
    return ((Math.imul(file + 1, 0x9e3779b1) ^ Math.imul(page + 1, 0x85ebca77)) >>> 0) & this.mask;
  }
  private find(file: number, page: number): number {
    for (let h = this.home(file, page); ; h = (h + 1) & this.mask) {
      const v = this.table[h] as number;
      if (v === EMPTY) return -1;
      if (v >= 0 && this.fileOf[v] === file && this.pageOf[v] === page) return v;
    }
  }
  private insert(v: number): void {
    let h = this.home(this.fileOf[v] as number, this.pageOf[v] as number);
    while ((this.table[h] as number) >= 0) h = (h + 1) & this.mask;
    if (this.table[h] === GONE) this.gone--;
    this.table[h] = v;
  }
  private remove(v: number): void {
    for (let h = this.home(this.fileOf[v] as number, this.pageOf[v] as number); ; h = (h + 1) & this.mask) {
      const x = this.table[h] as number;
      if (x === EMPTY) return;
      if (x !== v) continue;
      this.table[h] = GONE;
      this.gone++;
      break;
    }
    // (marks of slots gone fill the table: made again, from the slots that hold a page)
    if (this.gone * 4 > this.table.length) {
      this.table.fill(EMPTY);
      this.gone = 0;
      for (let x = 0; x < this.size; x++) if ((this.fileOf[x] as number) >= 0 && x !== v) this.insert(x);
    }
  }
}

/** Reading a page of a file into a slot's frames: read, it can't be (failed), or not now (the slot stays asked, and is served again). */
export type StreamRead = (file: number, page: number, into: Float32Array) => 'ok' | 'failed' | 'later';

type WaitAsync = (
  a: Int32Array,
  index: number,
  value: number,
  timeout?: number,
) => { async: boolean; value: Promise<string> | string };

/**
 * Whoever reads the store: it fills the slots the engines ask for (the ones waited on first), with
 * the `read` it's given (the browser's store, a test's frames).
 */
export class StreamServer {
  private readonly st: Int32Array;
  private readonly views: Float32Array[];
  private readonly read: StreamRead;

  constructor(spec: StreamSpec, read: StreamRead) {
    this.st = new Int32Array(spec.slots);
    const total = spec.shares.reduce((sum, n) => sum + n, 0);
    this.views = Array.from(
      { length: total },
      (_, i) => new Float32Array(spec.data, i * STREAM_SLOT_BYTES, STREAM_SLOT_FLOATS),
    );
    this.read = read;
  }

  /** The doorbell: it moves each time an engine asks for a page. */
  get bell(): number {
    return Atomics.load(this.st, C_BELL);
  }

  /**
   * Every slot asked for, filled (those an engine waits on first): how many were. `waitedOnly`: only
   * those an engine waits on (whoever reads the store has no time for the rest now).
   */
  serve(waitedOnly = false): number {
    let served = 0;
    for (let i = 0; i < this.views.length; i++)
      if (Atomics.load(this.st, CTL_INTS + i * SLOT_INTS) === SLOT_URGENT) served += this.fill(i);
    if (waitedOnly) return served;
    for (let i = 0; i < this.views.length; i++)
      if (Atomics.load(this.st, CTL_INTS + i * SLOT_INTS) === SLOT_ASKED) served += this.fill(i);
    return served;
  }

  /** Whether any slot is still asked for (one read said not now). */
  get asked(): boolean {
    for (let i = 0; i < this.views.length; i++) {
      const s = Atomics.load(this.st, CTL_INTS + i * SLOT_INTS);
      if (s === SLOT_ASKED || s === SLOT_URGENT) return true;
    }
    return false;
  }

  /** Until the doorbell moves off `seen`, or `ms` pass (a thread with nothing else to do: it blocks). */
  waitBell(seen: number, ms: number): void {
    Atomics.wait(this.st, C_BELL, seen, ms);
  }

  /** The same without blocking: the thread's messages still arrive meanwhile. */
  async untilBell(seen: number, ms: number): Promise<void> {
    const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;
    const waited = waitAsync?.(this.st, C_BELL, seen, ms);
    if (waited?.async) await waited.value;
    else if (!waited) await new Promise<void>((done) => setTimeout(done, Math.min(ms, 2)));
  }

  private fill(i: number): number {
    const at = CTL_INTS + i * SLOT_INTS;
    const file = Atomics.load(this.st, at + 1);
    const page = Atomics.load(this.st, at + 2);
    let got: 'ok' | 'failed' | 'later';
    try {
      got = this.read(file, page, this.views[i] as Float32Array);
    } catch {
      got = 'failed';
    }
    if (got === 'later') return 0;
    if (got === 'failed') Atomics.add(this.st, C_FAILED, 1);
    // (an asked slot is the store's alone: no engine moves it on meanwhile)
    Atomics.store(this.st, at, got === 'ok' ? SLOT_READY : SLOT_FAILED);
    Atomics.notify(this.st, at);
    return 1;
  }
}
