/**
 * What the device's download cache (files.ts `CACHE`) holds: each address kept, its size and when,
 * written beside it as it's kept (localStorage, one origin's tabs all see it). The cache itself is
 * never listed nor opened to be sized: to list a cache (`cache.keys()`) Safari reads every body in
 * it, and each response asked for (`cache.match`) whole, into its storage process, so a few GB of
 * downloads crash that process, and with it the page's storage and its connection to the host.
 *
 * A cache this index doesn't know (from before it, or whose index the device cleared) is let go of
 * whole, unread (files.ts `downloadsReady`): all it holds is a copy of the host's files, fetched again
 * when wanted.
 */

export interface DownloadEntry {
  url: string;
  /** Its size, bytes. */
  bytes: number;
  /** When it was kept, ms. */
  at: number;
}

/** Where the index is kept (holo:… as the studio's other keys). */
export const DOWNLOADS_KEY = 'holo:downloads';

interface Saved {
  v: 1;
  /** By address: [size, when]. */
  files: Record<string, [number, number]>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export class DownloadIndex {
  constructor(private readonly storage: StorageLike | null) {}

  private load(): Saved | null {
    try {
      const raw = this.storage?.getItem(DOWNLOADS_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw) as Partial<Saved>;
      if (saved?.v !== 1 || typeof saved.files !== 'object' || saved.files === null) return null;
      return saved as Saved;
    } catch {
      return null;
    }
  }

  private save(saved: Saved): void {
    try {
      this.storage?.setItem(DOWNLOADS_KEY, JSON.stringify(saved));
    } catch {
      // (the device's storage full: what's kept now isn't written down, and goes when the cache is let go of whole)
    }
  }

  /** Whether the index is there (begun once the cache was let go of whole, or found empty). */
  get begun(): boolean {
    return this.load() !== null;
  }

  /** Begun anew, knowing nothing: the cache it speaks of was just let go of. */
  begin(): void {
    this.save({ v: 1, files: {} });
  }

  /** Everything the cache holds, as the index knows it. */
  entries(): DownloadEntry[] {
    const saved = this.load();
    if (!saved) return [];
    return Object.entries(saved.files).flatMap(([url, e]) =>
      Array.isArray(e) ? [{ url, bytes: Number(e[0]) || 0, at: Number(e[1]) || 0 }] : [],
    );
  }

  /** Whether an address is in the index. */
  has(url: string): boolean {
    return Boolean(this.load()?.files[url]);
  }

  /**
   * An address about to be kept (written down before it's put in the cache: one the page closes on is
   * known, and let go of as any other). Nothing while the index isn't begun.
   */
  note(url: string, bytes: number, at: number = Date.now()): void {
    const saved = this.load();
    if (!saved) return;
    saved.files[url] = [bytes, at];
    this.save(saved);
  }

  /** Addresses let go of from the cache (or never put in it). */
  drop(urls: readonly string[]): void {
    if (!urls.length) return;
    const saved = this.load();
    if (!saved) return;
    for (const url of urls) delete saved.files[url];
    this.save(saved);
  }
}

/** The page's (or worker's) localStorage, when it may be used. */
export function localStorageOrNull(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
