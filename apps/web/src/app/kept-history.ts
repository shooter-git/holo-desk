/**
 * The open song, kept on this device: its undo history, and its changes the host doesn't have yet.
 *
 * **The history.** A reload, or the song opened again later, brings its Undo and Redo back, the
 * agent's steps (and their job) among them. A history is kept with the revision it leads up to, once
 * the song is saved, so the song as it is then is that revision. It comes back only when the song
 * opens at that same revision: saved since somewhere else (another device, a creation, a scan read on
 * the host), its steps would undo to songs that no longer line up with it, and the history starts
 * afresh, as it always did. So it does when HO[LO] was updated with other code for songs (the session
 * and engine's fingerprint): its steps hold songs as the code before wrote them.
 *
 * **Changes not saved yet.** The studio saves a moment after an edit, and can't while the host is out
 * of reach or the song was changed somewhere else. Until it has, the song as it is, with its history
 * and the revision its changes were made on, is kept here a tenth of a second after each change, and
 * when the page is hidden. (A browser drops what a page writes as it goes, so this is written while
 * it's still there.) A reload, a closed tab, a phone that let the page go, or another song opened,
 * finds them when the song opens here again: it opens with them and saves them. If the host already
 * has the song as they left it (their save got there just before the page went), they're let go and
 * the history comes back; if it was changed somewhere else meanwhile, the save asks which version to
 * keep, as ever. Once saved, or the other version chosen, they're let go. Unsaved changes are never
 * let go to make room.
 *
 * Every step holds a whole song, but an edit makes a new song that shares each part it didn't change
 * with the one before, and the browser's database stores a part that's shared once (a history goes
 * in as one value), so a long history costs about one song and what each of its steps changed (a
 * few hundred bytes for most).
 */
import { type Project, parseProject } from '@holo/session';
import type { History } from './history.ts';
import type { SaveState, Step } from './store.ts';

/** How many songs' histories a device keeps: past that, the one kept longest ago goes. */
export const KEEP_SONGS = 20;

/** A song's undo history as it's kept. */
export interface Kept {
  /** The song's id. */
  project: string;
  /** The saved revision the history leads up to: the song as it was when the history was kept. */
  revision: number;
  undo: Step[];
  redo: Step[];
  /** When it was kept (ms since the epoch). */
  kept: number;
  /** The code that made its songs: the session and engine's fingerprint. */
  made: string;
}

/** A song's changes the host doesn't have yet, as they're kept. */
export interface Unsaved {
  /** The song's id. */
  project: string;
  /** The revision they were made on: their save is based on it. */
  base: number;
  /** The song with them. */
  song: Project;
  /** The history leading up to it. */
  undo: Step[];
  redo: Step[];
  /** When they were kept (ms since the epoch). */
  kept: number;
  /** The code that made the songs: the session and engine's fingerprint. */
  made: string;
}

/** Where songs are kept: the browser's database (or, in a test, maps). */
export interface Shelf {
  get(project: string): Promise<Kept | undefined>;
  /** Keep a song's history (it's saved): its unsaved changes, if any were kept, go with the same write. */
  put(kept: Kept): Promise<void>;
  delete(project: string): Promise<void>;
  /** Each kept history's song, and when it was kept. */
  list(): Promise<{ project: string; kept: number }[]>;
  unsaved(project: string): Promise<Unsaved | undefined>;
  keepUnsaved(unsaved: Unsaved): Promise<void>;
  dropUnsaved(project: string): Promise<void>;
  /** Read both unsaved changes and kept history in a single transaction when supported. */
  readBoth?(project: string): Promise<{ unsaved: Unsaved | null; kept: Kept | null }>;
  /** Delete multiple kept histories in a single transaction when supported. */
  dropMany?(projects: string[]): Promise<void>;
  /** Clear all kept histories, unsaved changes, and steps when supported. */
  clear?(): Promise<void>;
}

/** What of the studio's state is kept. */
export interface Keepable {
  project: Project | null;
  serverRevision: number;
  saveState: SaveState;
  undo: Step[];
  redo: Step[];
}

/** The save states in which the song has changes the host doesn't have. */
const UNSAVED_STATES: ReadonlySet<SaveState> = new Set(['dirty', 'saving', 'offline', 'conflict', 'error']);

/**
 * The history to keep, or null: there's none, or the song isn't saved as it is (its history would lead
 * to a song the host doesn't have).
 */
export function toKeep(s: Keepable, made: string, now = Date.now()): Kept | null {
  if (!s.project || s.saveState !== 'saved') return null;
  if (!s.undo.length && !s.redo.length) return null;
  return { project: s.project.id, revision: s.serverRevision, undo: s.undo, redo: s.redo, kept: now, made };
}

/** The changes to keep, or null: the song is saved as it is. */
export function toKeepUnsaved(s: Keepable, made: string, now = Date.now()): Unsaved | null {
  if (!s.project || !UNSAVED_STATES.has(s.saveState)) return null;
  return {
    project: s.project.id,
    base: s.serverRevision,
    song: s.project,
    undo: s.undo,
    redo: s.redo,
    kept: now,
    made,
  };
}

/** The kept history, if it's this song's at the revision it opened at, made by the same code. */
export function restorable(kept: Kept | undefined, project: Project, made: string): History | null {
  if (!kept || kept.project !== project.id || kept.revision !== project.revision || kept.made !== made) return null;
  if (!Array.isArray(kept.undo) || !Array.isArray(kept.redo)) return null;
  return { undo: kept.undo, redo: kept.redo };
}

/** Whether two songs are the same but for their revision and when they were saved. */
export function sameSong(a: Project, b: Project): boolean {
  const plain = (p: Project) => JSON.stringify({ ...parseProject(p), revision: 0, modified: '' });
  try {
    return plain(a) === plain(b);
  } catch {
    return false;
  }
}

/** The songs whose histories go, so that at most `max` are kept: those kept longest ago. */
export function overflow(list: readonly { project: string; kept: number }[], max = KEEP_SONGS): string[] {
  return [...list]
    .sort((a, b) => b.kept - a.kept)
    .slice(max)
    .map((k) => k.project);
}

/** The steps' jobs, each once. */
export function stepJobs(h: History): string[] {
  const jobs = new Set<string>();
  for (const s of [...h.undo, ...h.redo]) if (s.job) jobs.add(s.job);
  return [...jobs];
}

/** What a song opens with, of what was kept of it. */
export type Restored =
  /** Its history, at the revision it opened at. */
  | ({ kind: 'history' } & History)
  /** Its changes the host didn't get: the song with them, the revision they were made on, and its history. */
  | ({ kind: 'unsaved'; song: Project; base: number } & History);

/** One write of what's kept of a song. */
type Keep =
  | { kind: 'history'; kept: Kept }
  | { kind: 'unsaved'; unsaved: Unsaved }
  /** Saved, with no history to keep: unsaved changes kept from before go. */
  | { kind: 'saved'; project: string };

/** Whether two writes would keep the same thing. */
function sameKeep(a: Keep, b: Keep | undefined): boolean {
  if (!b || a.kind !== b.kind) return false;
  if (a.kind === 'history' && b.kind === 'history')
    return a.kept.revision === b.kept.revision && a.kept.undo === b.kept.undo && a.kept.redo === b.kept.redo;
  if (a.kind === 'unsaved' && b.kind === 'unsaved')
    return (
      a.unsaved.base === b.unsaved.base &&
      a.unsaved.song === b.unsaved.song &&
      a.unsaved.undo === b.unsaved.undo &&
      a.unsaved.redo === b.unsaved.redo
    );
  return true;
}

/**
 * Keeps the open song as it changes: debounced after a change (paused during drags/gestures), and at
 * once when flushed (e.g. pagehide, visibilitychange, or before switching songs). Nothing kept (no
 * database, a full or refused one) is never an error: what wasn't kept just isn't there after a
 * reload, as before.
 */
export class Keeper {
  private readonly shelf: Shelf | null;
  private readonly made: string;
  private readonly delay: number;
  /** What was last kept (or brought back) of each song, to not keep the same again. */
  private readonly last = new Map<string, Keep>();
  /** What's to be kept, a song each. */
  private readonly waiting = new Map<string, Keep>();
  /** The songs whose unsaved changes are kept, as far as this page knows. */
  private readonly unsavedKept = new Set<string>();
  /** The songs known to already have a kept history record, avoiding redundant `list()` scans. */
  private readonly knownKept = new Set<string>();
  /** The songs being opened: their state isn't kept until what was kept of them is read. */
  private readonly opening = new Map<string, number>();
  private gesturing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** When the last history was kept: each one after is later, so the oldest is always the one to go. */
  private clock = 0;

  /** `made`: the fingerprint of the code that makes the songs (kept with each). */
  constructor(shelf: Shelf | null, { made = '', delay = 250 }: { made?: string; delay?: number } = {}) {
    this.shelf = shelf;
    this.made = made;
    this.delay = delay;
  }

  /**
   * Pause debounced writes during an active gesture (fader/knob/region drag) to avoid mid-drag
   * structured-clone hitches; resume scheduling when the gesture ends. `flush()` / `flushNow()`
   * still writes immediately even while gesturing.
   */
  setGesturing(active: boolean): void {
    if (this.gesturing === active) return;
    this.gesturing = active;
    if (active) {
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    } else if (this.waiting.size) {
      this.schedule();
    }
  }

  /** The studio's state changed (or a song left behind was saved): what's new of it is kept soon. */
  changed(s: Keepable): void {
    if (!this.shelf || !s.project) return;
    const id = s.project.id;
    if (this.opening.has(id)) return;
    const keep = this.toWrite(s);
    if (!keep || sameKeep(keep, this.last.get(id))) return;
    if (keep.kind === 'history') {
      keep.kept.kept = Math.max(keep.kept.kept, this.clock + 1);
      this.clock = keep.kept.kept;
    }
    this.last.set(id, keep);
    this.waiting.set(id, keep);
    this.schedule();
  }

  private schedule(): void {
    if (this.gesturing || !this.waiting.size) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.delay);
  }

  private toWrite(s: Keepable): Keep | null {
    const unsaved = toKeepUnsaved(s, this.made);
    if (unsaved) return { kind: 'unsaved', unsaved };
    const kept = toKeep(s, this.made);
    if (kept) return { kind: 'history', kept };
    // saved, with no history (the other version was taken, say): changes kept from before go
    const id = s.project?.id;
    return id && this.unsavedKept.has(id) ? { kind: 'saved', project: id } : null;
  }

  /** Keep what's waiting now, even while gesturing. Resolves once it's kept (or couldn't be). */
  flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const keeps = [...this.waiting.values()];
    this.waiting.clear();
    const shelf = this.shelf;
    if (!keeps.length || !shelf) return this.writing;
    this.writing = this.writing.then(async () => {
      for (const k of keeps) {
        try {
          await this.write(shelf, k);
        } catch {
          // not kept: it's there until the page goes, as before
        }
      }
    });
    return this.writing;
  }

  /** Immediate crash-safe flush (pagehide / visibilitychange / song switch), even mid-gesture. */
  flushNow(): Promise<void> {
    return this.flush();
  }

  private async write(shelf: Shelf, k: Keep): Promise<void> {
    switch (k.kind) {
      case 'history': {
        const project = k.kept.project;
        this.unsavedKept.delete(project);
        await shelf.put(k.kept);
        if (!this.knownKept.has(project)) {
          const entries = await shelf.list();
          const drop = overflow(entries).filter((id) => id !== project);
          if (drop.length) {
            if (shelf.dropMany) await shelf.dropMany(drop);
            else for (const id of drop) await shelf.delete(id);
          }
          const dropped = new Set(drop);
          this.knownKept.clear();
          for (const e of entries) if (!dropped.has(e.project)) this.knownKept.add(e.project);
          this.knownKept.add(project);
        }
        return;
      }
      case 'unsaved':
        this.unsavedKept.add(k.unsaved.project);
        await shelf.keepUnsaved(k.unsaved);
        return;
      case 'saved':
        this.unsavedKept.delete(k.project);
        await shelf.dropUnsaved(k.project);
    }
  }

  /**
   * The song is opening: what was kept of it that can come back (its changes the host didn't get, or
   * its history at the revision it opened at). Call it before the studio's state changes to the song:
   * until it resolves, the song's state isn't kept, as that would let go of what's being read. With
   * `discard`, its unsaved changes go instead (the other version was chosen).
   */
  open(project: Project, { discard = false }: { discard?: boolean } = {}): Promise<Restored | null> {
    const id = project.id;
    this.opening.set(id, (this.opening.get(id) ?? 0) + 1);
    if (discard) {
      this.waiting.delete(id);
      this.last.delete(id);
    }
    return this.read(project, discard).finally(() => {
      const n = (this.opening.get(id) ?? 1) - 1;
      if (n > 0) this.opening.set(id, n);
      else this.opening.delete(id);
    });
  }

  private async read(project: Project, discard: boolean): Promise<Restored | null> {
    const shelf = this.shelf;
    if (!shelf) return null;
    // (what's on its way in, this song's included, goes in first)
    await this.flush();
    const id = project.id;
    try {
      let kept: Kept | undefined;
      if (discard) {
        this.unsavedKept.delete(id);
        await shelf.dropUnsaved(id);
        kept = await shelf.get(id);
      } else if (shelf.readBoth) {
        const both = await shelf.readBoth(id);
        if (both.unsaved) {
          const back = await this.resolveUnsaved(shelf, project, both.unsaved);
          if (back) return back;
        }
        kept = both.kept ?? undefined;
      } else {
        const u = await shelf.unsaved(id);
        if (u) {
          const back = await this.resolveUnsaved(shelf, project, u);
          if (back) return back;
        }
        kept = await shelf.get(id);
      }
      if (kept) this.knownKept.add(id);
      const h = restorable(kept, project, this.made);
      if (!h) return null;
      this.last.set(id, {
        kind: 'history',
        kept: { project: id, revision: project.revision, undo: h.undo, redo: h.redo, kept: 0, made: this.made },
      });
      return { kind: 'history', ...h };
    } catch {
      return null;
    }
  }

  /** The song's kept changes, as it opens with them (null: none, or the host has them already). */
  private async resolveUnsaved(shelf: Shelf, project: Project, u: Unsaved): Promise<Restored | null> {
    const id = project.id;
    if (u.project !== id) return null;
    this.unsavedKept.add(id);
    const sameCode = u.made === this.made;
    let song: Project;
    try {
      // kept by other code for songs: read as this code reads a song
      song = sameCode ? u.song : parseProject(u.song);
    } catch {
      this.unsavedKept.delete(id);
      await shelf.dropUnsaved(id);
      return null;
    }
    // (kept by other code, the history's songs are as that code wrote them: the changes come without it)
    const h: History =
      sameCode && Array.isArray(u.undo) && Array.isArray(u.redo)
        ? { undo: u.undo, redo: u.redo }
        : { undo: [], redo: [] };
    if (sameSong(song, project)) {
      // their save got to the host before the page went: the song is as saved, and the history leads up to it
      this.unsavedKept.delete(id);
      await shelf.dropUnsaved(id);
      return h.undo.length || h.redo.length ? { kind: 'history', ...h } : null;
    }
    this.last.set(id, { kind: 'unsaved', unsaved: { ...u, song, ...h } });
    return { kind: 'unsaved', song, base: u.base, ...h };
  }
}

// ---- the browser's database ----

const DB = 'holo-undo';
const DB_VERSION = 3;
const SONGS = 'songs';
const UNSAVED = 'unsaved';
const STEPS = 'steps';

interface StoredStep {
  project: string;
  id: string;
  step: Step;
}

interface StoredKeptRefs {
  project: string;
  revision: number;
  undoRefs: string[];
  redoRefs: string[];
  kept: number;
  made: string;
}

interface StoredUnsavedRefs {
  project: string;
  base: number;
  song: Project;
  undoRefs: string[];
  redoRefs: string[];
  kept: number;
  made: string;
}

type StoredKept = StoredKeptRefs | Kept;
type StoredUnsaved = StoredUnsavedRefs | Unsaved;

const stepIds = new WeakMap<Step, string>();
let nextStepSeq = 1;
const stepRunPrefix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_`;

function stepIdOf(step: Step): string {
  let id = stepIds.get(step);
  if (!id) {
    id = `${stepRunPrefix}${nextStepSeq++}`;
    stepIds.set(step, id);
  }
  return id;
}

function isKeptRefs(record: StoredKept): record is StoredKeptRefs {
  return Array.isArray((record as StoredKeptRefs).undoRefs) && Array.isArray((record as StoredKeptRefs).redoRefs);
}

function isUnsavedRefs(record: StoredUnsaved): record is StoredUnsavedRefs {
  return Array.isArray((record as StoredUnsavedRefs).undoRefs) && Array.isArray((record as StoredUnsavedRefs).redoRefs);
}

function indexStepRows(rows: StoredStep[]): { byId: Map<string, Step>; ids: Set<string> } {
  const byId = new Map<string, Step>();
  const ids = new Set<string>();
  for (const row of rows) {
    stepIds.set(row.step, row.id);
    byId.set(row.id, row.step);
    ids.add(row.id);
  }
  return { byId, ids };
}

function resolveRefs(refs: string[], byId: Map<string, Step>): Step[] | null {
  const out: Step[] = new Array(refs.length);
  for (let i = 0; i < refs.length; i++) {
    const step = byId.get(refs[i] as string);
    if (!step) return null;
    out[i] = step;
  }
  return out;
}

function hydrateKept(raw: StoredKept | undefined, byId: Map<string, Step>): Kept | undefined {
  if (!raw) return undefined;
  if (!isKeptRefs(raw)) return raw;
  const undo = resolveRefs(raw.undoRefs, byId);
  const redo = resolveRefs(raw.redoRefs, byId);
  if (!undo || !redo) return undefined;
  return {
    project: raw.project,
    revision: raw.revision,
    undo,
    redo,
    kept: raw.kept,
    made: raw.made,
  };
}

function hydrateUnsaved(raw: StoredUnsaved | undefined, byId: Map<string, Step>): Unsaved | undefined {
  if (!raw) return undefined;
  if (!isUnsavedRefs(raw)) return raw;
  const undo = resolveRefs(raw.undoRefs, byId);
  const redo = resolveRefs(raw.redoRefs, byId);
  return {
    project: raw.project,
    base: raw.base,
    song: raw.song,
    undo: undo && redo ? undo : [],
    redo: undo && redo ? redo : [],
    kept: raw.kept,
    made: raw.made,
  };
}

function collectRefs(
  undo: Step[],
  redo: Step[],
  known: ReadonlySet<string> | undefined,
): { undoRefs: string[]; redoRefs: string[]; activeIds: Set<string>; toWrite: Map<string, Step> } {
  const undoRefs: string[] = new Array(undo.length);
  const redoRefs: string[] = new Array(redo.length);
  const activeIds = new Set<string>();
  const toWrite = new Map<string, Step>();
  for (let i = 0; i < undo.length; i++) {
    const step = undo[i] as Step;
    const id = stepIdOf(step);
    undoRefs[i] = id;
    activeIds.add(id);
    if (!known?.has(id) && !toWrite.has(id)) toWrite.set(id, step);
  }
  for (let i = 0; i < redo.length; i++) {
    const step = redo[i] as Step;
    const id = stepIdOf(step);
    redoRefs[i] = id;
    activeIds.add(id);
    if (!known?.has(id) && !toWrite.has(id)) toWrite.set(id, step);
  }
  return { undoRefs, redoRefs, activeIds, toWrite };
}

function pruneStepsByCursor(stepsStore: IDBObjectStore, project: string, keepIds: ReadonlySet<string>): void {
  const req = stepsStore.index('byProject').openKeyCursor(project);
  req.onsuccess = () => {
    const c = req.result;
    if (!c) return;
    const pk = c.primaryKey as [string, string];
    if (!keepIds.has(pk[1])) stepsStore.delete(pk);
    c.continue();
  };
}

function opened(idb: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SONGS)) {
        const songs = db.createObjectStore(SONGS, { keyPath: 'project' });
        songs.createIndex('kept', 'kept');
      }
      // (a song's changes not saved yet: kept apart, so making room for histories never lets them go)
      if (!db.objectStoreNames.contains(UNSAVED)) db.createObjectStore(UNSAVED, { keyPath: 'project' });
      // (individual undo/redo steps stored incrementally so writes only clone newly added steps)
      if (!db.objectStoreNames.contains(STEPS)) {
        const steps = db.createObjectStore(STEPS, { keyPath: ['project', 'id'] });
        steps.createIndex('byProject', 'project');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('The undo history’s database is in use by an older page'));
  });
}

/** Run requests inside a single transaction, resolving with `readResult()` once the transaction completes. */
function runTx<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  run: (store: (name: string) => IDBObjectStore) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(stores, mode);
      const readResult = run((name) => tx.objectStore(name));
      tx.oncomplete = () => {
        try {
          resolve(readResult());
        } catch (err) {
          reject(err);
        }
      };
      tx.onabort = () => reject(tx.error ?? new Error('Aborted'));
      tx.onerror = () => reject(tx.error ?? new Error('Transaction error'));
    } catch (err) {
      // (a song that can't be cloned throws as it's put)
      reject(err);
    }
  });
}

/** IndexedDB-backed shelf with incremental per-step storage and single-transaction batch operations. */
export class IdbShelf implements Shelf {
  private readonly openDb: () => Promise<IDBDatabase>;
  private db: Promise<IDBDatabase> | null = null;
  /** Step IDs known to exist in `steps` for each project. */
  private readonly persisted = new Map<string, Set<string>>();
  /** Projects whose `persisted` set is a complete snapshot of `steps` in IDB. */
  private readonly persistedFull = new Set<string>();

  constructor(openDb: () => Promise<IDBDatabase> = () => opened()) {
    this.openDb = openDb;
  }

  private connect(): Promise<IDBDatabase> {
    this.db ??= this.openDb().then(
      (d) => {
        // a newer page that changes the database's shape: this one lets it go
        d.onversionchange = () => {
          d.close();
          this.db = null;
          this.persisted.clear();
          this.persistedFull.clear();
        };
        return d;
      },
      (err) => {
        this.db = null;
        throw err;
      },
    );
    return this.db;
  }

  async get(project: string): Promise<Kept | undefined> {
    const d = await this.connect();
    const { raw, rows } = await runTx(d, [SONGS, STEPS], 'readonly', (s) => {
      const kReq = s(SONGS).get(project) as IDBRequest<StoredKept | undefined>;
      const sReq = s(STEPS).index('byProject').getAll(project) as IDBRequest<StoredStep[]>;
      return () => ({ raw: kReq.result, rows: sReq.result ?? [] });
    });
    const { byId, ids } = indexStepRows(rows);
    this.persisted.set(project, ids);
    this.persistedFull.add(project);
    return hydrateKept(raw, byId);
  }

  async put(kept: Kept): Promise<void> {
    const d = await this.connect();
    const project = kept.project;
    const known = this.persisted.get(project);
    const full = this.persistedFull.has(project);
    const { undoRefs, redoRefs, activeIds, toWrite } = collectRefs(kept.undo, kept.redo, known);
    const record: StoredKeptRefs = {
      project,
      revision: kept.revision,
      undoRefs,
      redoRefs,
      kept: kept.kept,
      made: kept.made,
    };
    await runTx(d, [SONGS, UNSAVED, STEPS], 'readwrite', (s) => {
      const stepsStore = s(STEPS);
      s(UNSAVED).delete(project);
      for (const [id, step] of toWrite) stepsStore.put({ project, id, step } satisfies StoredStep);
      if (full && known) {
        for (const id of known) if (!activeIds.has(id)) stepsStore.delete([project, id]);
      } else {
        pruneStepsByCursor(stepsStore, project, activeIds);
      }
      s(SONGS).put(record);
      return () => undefined;
    });
    this.persisted.set(project, activeIds);
    this.persistedFull.add(project);
  }

  async delete(project: string): Promise<void> {
    return this.dropMany([project]);
  }

  async dropMany(projects: string[]): Promise<void> {
    if (!projects.length) return;
    const unique = [...new Set(projects)];
    const d = await this.connect();
    const remainingByProject = await runTx(d, [SONGS, UNSAVED, STEPS], 'readwrite', (s) => {
      const songsStore = s(SONGS);
      const unsavedStore = s(UNSAVED);
      const stepsStore = s(STEPS);
      const remaining = new Map<string, Set<string>>();
      for (const project of unique) {
        songsStore.delete(project);
        const uReq = unsavedStore.get(project) as IDBRequest<StoredUnsaved | undefined>;
        uReq.onsuccess = () => {
          const u = uReq.result;
          const keepIds = new Set<string>();
          if (u && isUnsavedRefs(u)) {
            for (const id of u.undoRefs) keepIds.add(id);
            for (const id of u.redoRefs) keepIds.add(id);
          }
          remaining.set(project, keepIds);
          pruneStepsByCursor(stepsStore, project, keepIds);
        };
      }
      return () => remaining;
    });
    for (const [project, keepIds] of remainingByProject) {
      if (keepIds.size) {
        this.persisted.set(project, keepIds);
        this.persistedFull.add(project);
      } else {
        this.persisted.delete(project);
        this.persistedFull.delete(project);
      }
    }
  }

  async list(): Promise<{ project: string; kept: number }[]> {
    const d = await this.connect();
    return new Promise((resolve, reject) => {
      const out: { project: string; kept: number }[] = [];
      // the index's keys alone: no history is read to list them
      const req = d.transaction(SONGS, 'readonly').objectStore(SONGS).index('kept').openKeyCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push({ project: String(c.primaryKey), kept: Number(c.key) });
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async unsaved(project: string): Promise<Unsaved | undefined> {
    const d = await this.connect();
    const { raw, rows } = await runTx(d, [UNSAVED, STEPS], 'readonly', (s) => {
      const uReq = s(UNSAVED).get(project) as IDBRequest<StoredUnsaved | undefined>;
      const sReq = s(STEPS).index('byProject').getAll(project) as IDBRequest<StoredStep[]>;
      return () => ({ raw: uReq.result, rows: sReq.result ?? [] });
    });
    const { byId, ids } = indexStepRows(rows);
    this.persisted.set(project, ids);
    this.persistedFull.add(project);
    return hydrateUnsaved(raw, byId);
  }

  async readBoth(project: string): Promise<{ unsaved: Unsaved | null; kept: Kept | null }> {
    const d = await this.connect();
    const { rawUnsaved, rawKept, rows } = await runTx(d, [UNSAVED, SONGS, STEPS], 'readonly', (s) => {
      const uReq = s(UNSAVED).get(project) as IDBRequest<StoredUnsaved | undefined>;
      const kReq = s(SONGS).get(project) as IDBRequest<StoredKept | undefined>;
      const sReq = s(STEPS).index('byProject').getAll(project) as IDBRequest<StoredStep[]>;
      return () => ({ rawUnsaved: uReq.result, rawKept: kReq.result, rows: sReq.result ?? [] });
    });
    const { byId, ids } = indexStepRows(rows);
    this.persisted.set(project, ids);
    this.persistedFull.add(project);
    return {
      unsaved: hydrateUnsaved(rawUnsaved, byId) ?? null,
      kept: hydrateKept(rawKept, byId) ?? null,
    };
  }

  async keepUnsaved(unsaved: Unsaved): Promise<void> {
    const d = await this.connect();
    const project = unsaved.project;
    const known = this.persisted.get(project);
    const { undoRefs, redoRefs, activeIds, toWrite } = collectRefs(unsaved.undo, unsaved.redo, known);
    const record: StoredUnsavedRefs = {
      project,
      base: unsaved.base,
      song: unsaved.song,
      undoRefs,
      redoRefs,
      kept: unsaved.kept,
      made: unsaved.made,
    };
    await runTx(d, [UNSAVED, STEPS], 'readwrite', (s) => {
      const stepsStore = s(STEPS);
      for (const [id, step] of toWrite) stepsStore.put({ project, id, step } satisfies StoredStep);
      s(UNSAVED).put(record);
      return () => undefined;
    });
    const nextKnown = new Set(known);
    for (const id of activeIds) nextKnown.add(id);
    this.persisted.set(project, nextKnown);
  }

  async dropUnsaved(project: string): Promise<void> {
    const d = await this.connect();
    const keepIds = await runTx(d, [SONGS, UNSAVED, STEPS], 'readwrite', (s) => {
      const songsStore = s(SONGS);
      const unsavedStore = s(UNSAVED);
      const stepsStore = s(STEPS);
      const kept = new Set<string>();
      unsavedStore.delete(project);
      const kReq = songsStore.get(project) as IDBRequest<StoredKept | undefined>;
      kReq.onsuccess = () => {
        const k = kReq.result;
        if (k && isKeptRefs(k)) {
          for (const id of k.undoRefs) kept.add(id);
          for (const id of k.redoRefs) kept.add(id);
        }
        pruneStepsByCursor(stepsStore, project, kept);
      };
      return () => kept;
    });
    if (keepIds.size) {
      this.persisted.set(project, keepIds);
      this.persistedFull.add(project);
    } else {
      this.persisted.delete(project);
      this.persistedFull.delete(project);
    }
  }

  async clear(): Promise<void> {
    const d = await this.connect();
    await runTx(d, [SONGS, UNSAVED, STEPS], 'readwrite', (s) => {
      s(SONGS).clear();
      s(UNSAVED).clear();
      s(STEPS).clear();
      return () => undefined;
    });
    this.persisted.clear();
    this.persistedFull.clear();
  }
}

/** The browser's database as a shelf, or null where there's none (a private window may refuse it). */
export function browserShelf(idb?: IDBFactory): Shelf | null {
  const factory = idb ?? (typeof indexedDB === 'undefined' ? null : indexedDB);
  if (!factory) return null;
  return new IdbShelf(() => opened(factory));
}
