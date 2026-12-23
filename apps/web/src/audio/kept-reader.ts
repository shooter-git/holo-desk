/**
 * Files this device keeps (the packs' cache storage), read in a few workers (kept.worker.ts) and handed
 * over whole, not copied. What isn't kept, or can't be read there, comes back as null: whoever asked
 * goes on as if there were no workers.
 */
export interface KeptAsk {
  id: number;
  cache: string;
  key: string;
}
export interface KeptReply {
  id: number;
  bytes: ArrayBuffer | null;
}

export interface KeptWorker {
  onmessage: ((e: MessageEvent<KeptReply>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(ask: KeptAsk): void;
  terminate(): void;
}

type Waiting = Map<number, (bytes: ArrayBuffer | null) => void>;

export class KeptReader {
  private readonly make: () => KeptWorker;
  private readonly most: number;
  private readonly idleMs: number;
  /** Each worker, with what it's reading. */
  private readonly workers = new Map<KeptWorker, Waiting>();
  private count = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** No worker runs here: found out once. */
  private none = false;

  /** At most `most` workers; they go when nothing has been asked for `idleMs`. */
  constructor(o: { make: () => KeptWorker; most: number; idleMs?: number }) {
    this.make = o.make;
    this.most = o.most;
    this.idleMs = o.idleMs ?? 30_000;
  }

  /** The bytes kept in `cache` under `key` (null: none, or not readable here). */
  read(cache: string, key: string): Promise<ArrayBuffer | null> {
    const w = this.worker();
    if (!w) return Promise.resolve(null);
    clearTimeout(this.idle);
    const id = ++this.count;
    return new Promise((ok) => {
      this.workers.get(w)?.set(id, ok);
      w.postMessage({ id, cache, key });
    });
  }

  /** The least busy worker, or one more while there may be and all are busy. */
  private worker(): KeptWorker | null {
    if (this.none) return null;
    let best: KeptWorker | null = null;
    let least = Number.POSITIVE_INFINITY;
    for (const [w, waiting] of this.workers)
      if (waiting.size < least) {
        best = w;
        least = waiting.size;
      }
    if (least === 0 || this.workers.size >= this.most) return best;
    try {
      const w = this.make();
      const waiting: Waiting = new Map();
      this.workers.set(w, waiting);
      w.onmessage = ({ data }) => {
        const ok = waiting.get(data.id);
        waiting.delete(data.id);
        ok?.(data.bytes);
        this.rest();
      };
      // (it never started, or died: what it was asked for is read on the page, and all after it)
      w.onerror = () => {
        this.none = true;
        w.terminate();
        this.workers.delete(w);
        for (const ok of waiting.values()) ok(null);
      };
      return w;
    } catch {
      this.none = true;
      return null;
    }
  }

  private rest(): void {
    clearTimeout(this.idle);
    if ([...this.workers.values()].some((w) => w.size)) return;
    this.idle = setTimeout(() => {
      for (const w of this.workers.keys()) w.terminate();
      this.workers.clear();
    }, this.idleMs);
  }
}
