/**
 * What a device keeps of songs' audio, decided (the app's device-audio.ts gathers what it's decided
 * from, and lets go of what this says). Two places hold it: the device's cache (each file as the host
 * has it, its download, and its waveform's peaks: files.ts) and the device's storage (a recording's
 * frames as the engine plays them, its copy: store.ts). The host keeps every song's files, so whatever
 * goes here comes back when it's asked for, and nothing here is ever the only one of anything (takes
 * not yet sent, unsaved changes: those are kept elsewhere, and never by this).
 *
 * - **Only the songs in use:** the song open here, a song open in another tab, the song opened before
 *   (and one about to open, a song with changes not saved yet). Anything of another song goes.
 * - **Only what the song can play:** the song open here keeps the files it, its undo history or its
 *   other versions name (audio-refs.ts); one none of them names goes.
 * - **One of each:** a file played from the device's storage keeps its copy, not its download (unless
 *   something reads the file itself); one held keeps its copy if it has one (it's read from there), else
 *   its download; a copy at another rate, or of a stretch no longer played, goes; a file only the
 *   history names keeps one of what it has (the download first: everything can read it).
 * - **Urgent** (the device's storage full, or Clear): everything the song open here doesn't play now
 *   goes, the song before's too; never a song open in another tab's, nor one with unsaved changes.
 * - A file still being written (by this tab or another) is left alone, and so is a download the song
 *   open here doesn't name yet, a moment old (a take just recorded, on its way into the song).
 */
import type { WantedClip } from './engine.ts';
import type { CachedFile } from './files.ts';
import type { KeptFile } from './store.worker.ts';

/** How long a file kept a moment ago is left alone (ms). */
export const GRACE_MS = 10 * 60 * 1000;

export interface KeepInput {
  now: number;
  /** Songs nothing of which goes, whatever's asked: open in another tab, or with changes not saved yet. */
  protect: ReadonlySet<string>;
  /** Songs left as they are, unless it's urgent: the song opened before, one about to open. */
  keep: ReadonlySet<string>;
  /**
   * The song open here, when this tab alone has it and knows what it plays: the files it, its history
   * and its versions name, and what the engines play now. Null: none (it's left as it is, as `keep`).
   */
  open: { project: string; named: ReadonlySet<string>; wanted: readonly WantedClip[] } | null;
  /** The song open here while it isn't known yet what it plays (left as it is). */
  opening?: string | null;
  urgent: boolean;
  /**
   * Whether copies can be played or held from here (false: a browser that can't read its storage into
   * shared memory): if not, a held file keeps its download, and the song's copies stay as they are.
   */
  readable?: boolean;
  copies: readonly KeptFile[];
  cached: readonly CachedFile[];
}

export interface KeepPlan {
  /** Copies in the device's storage to let go of, by name. */
  copies: string[];
  /** Downloads and peaks in the device's cache to let go of, by address. */
  cached: string[];
  /** About how much that frees (bytes: what's known of their sizes). */
  bytes: number;
}

export function keepPlan(input: KeepInput): KeepPlan {
  const { now, open, urgent } = input;
  const copies: string[] = [];
  const cached: string[] = [];
  let bytes = 0;
  const dropCopy = (c: KeptFile) => {
    copies.push(c.name);
    bytes += c.bytes || 0;
  };
  const dropCached = (c: CachedFile) => {
    cached.push(c.url);
    bytes += c.bytes || 0;
  };
  const fresh = (at: number | undefined) => now - (at ?? 0) < GRACE_MS;
  const writing = (c: KeptFile) => c.complete === false && fresh(c.at);
  // whose it is decides first: a song in use is kept as it is, unless it's the one open here
  const songKept = (project: string) =>
    input.protect.has(project) || project === input.opening || (!urgent && input.keep.has(project));

  // the song open here: by file
  const mine = new Map<string, { copies: KeptFile[]; download: CachedFile | null; peaks: CachedFile | null }>();
  for (const c of input.copies) {
    // (one being written: always left alone)
    if (writing(c)) continue;
    // one whose song can't be told (its header unreadable): left alone, unless it's urgent (the device
    // full, or Clear): a copy is never the only one of anything, the host has its song's file
    if (!c.project) {
      if (urgent) dropCopy(c);
      continue;
    }
    if (open && c.project === open.project && !input.protect.has(c.project)) {
      const f = mine.get(c.file ?? '') ?? { copies: [], download: null, peaks: null };
      f.copies.push(c);
      mine.set(c.file ?? '', f);
      continue;
    }
    if (songKept(c.project)) continue;
    dropCopy(c);
  }
  for (const c of input.cached) {
    if (open && c.project === open.project && !input.protect.has(c.project)) {
      const f = mine.get(c.file) ?? { copies: [], download: null, peaks: null };
      if (c.peaks) f.peaks = c;
      else f.download = c;
      mine.set(c.file, f);
      continue;
    }
    if (songKept(c.project)) continue;
    dropCached(c);
  }
  if (!open) return { copies, cached, bytes };

  const wantedBy = new Map<string, WantedClip[]>();
  for (const w of open.wanted) wantedBy.set(w.file, [...(wantedBy.get(w.file) ?? []), w]);
  for (const [file, f] of mine) {
    const wanted = wantedBy.get(file) ?? [];
    const named = wanted.length > 0 || open.named.has(file);
    const complete = f.copies.filter((c) => c.complete !== false);
    if (!named) {
      // nothing names it (frozen again, its region deleted and past undoing): all of it goes, but one a
      // moment old (a recording the song doesn't name yet)
      for (const c of f.copies) if (urgent || !fresh(c.at)) dropCopy(c);
      if (f.download && (urgent || !fresh(f.download.at))) dropCached(f.download);
      if (f.peaks && (urgent || !fresh(f.download?.at ?? f.peaks.at))) dropCached(f.peaks);
      continue;
    }
    if (wanted.length && input.readable === false) {
      // (copies can't be read here now: what's held comes from the download, and the copies wait)
      continue;
    }
    if (wanted.length) {
      // what's played: the copies its clips play or are held from, and the file itself if it's read
      const copiesWanted = new Set(wanted.map((w) => w.copy).filter((c): c is string => !!c));
      for (const c of f.copies) if (!copiesWanted.has(c.copy ?? '')) dropCopy(c);
      const needsFile = wanted.some((w) => w.needsFile);
      // (each clip's copy kept and whole: the download isn't what any of them is played or held from)
      const allCopied = wanted.every((w) => w.copy && complete.some((c) => c.copy === w.copy));
      if (f.download && !needsFile && allCopied) dropCached(f.download);
      continue;
    }
    // named only by the history, or a track that doesn't play here (inactive, left out): one of what it
    // has, the download first (any reader at any rate can read it), unless it's urgent
    if (urgent) {
      for (const c of f.copies) dropCopy(c);
      if (f.download) dropCached(f.download);
      continue;
    }
    if (f.download) {
      for (const c of f.copies) dropCopy(c);
      continue;
    }
    const newest = [...complete].sort((a, b) => (b.used ?? 0) - (a.used ?? 0))[0];
    for (const c of f.copies) if (c !== newest) dropCopy(c);
  }
  return { copies, cached, bytes };
}
