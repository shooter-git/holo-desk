/**
 * Songs' audio kept on this device, tended as the studio goes (audio/kept-audio.ts decides what
 * stays): at the start, for songs no longer in use; once the song open here is in and its history
 * back, for what it no longer plays; after edits, a while after; at once when the device's storage is
 * full. Nothing to set and nothing to do: a device keeps what the songs in use play, one of each.
 *
 * Which songs are in use: the one open here, those open in other tabs (each tab says which it has,
 * every half minute, in this device's storage: one that hasn't for a minute and a half has closed),
 * the song opened before (`holo:recent`), and songs whose changes aren't saved yet.
 */
import type { Project } from '@holo/session';
import { engine } from '../audio/engine.ts';
import { audioFiles } from '../audio/files.ts';
import { keepPlan } from '../audio/kept-audio.ts';
import { forgetPackFilesExcept } from '../audio/pack-files.ts';
import { songKeys } from '../audio/song-samples.ts';
import { streamStore } from '../audio/store.ts';
import { takes } from '../audio/takes.ts';
import { audioRefIds } from './audio-refs.ts';
import { noRoomFor } from './heavy-songs.ts';
import { store, toast } from './store.ts';

const OPEN_PREFIX = 'holo:open:';
const RECENT = 'holo:recent';
const BEAT_MS = 30_000;
const GONE_MS = 90_000;
/** How long after an edit what the song no longer plays is let go of (ms). */
const AFTER_EDITS_MS = 30_000;

const tab = Math.random().toString(36).slice(2, 10);

/** What the studio knows of the open song that the store doesn't (actions.ts gives it). */
export interface SongState {
  /** The song's other versions this page holds: as the host has it, the agent's batches as they came. */
  versions(): (Project | null | undefined)[];
  /** Songs with changes this device keeps that the host doesn't have yet. */
  unsaved(): Promise<string[]>;
  /** Whether the song open here is in: opened from the host, and what this device kept of it back. */
  settled(id: string): boolean;
}

let state: SongState | null = null;
let beat: ReturnType<typeof setInterval> | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** This tab's song, said for the others to see. */
function sayOpen(): void {
  const ls = storage();
  const id = store.get().project?.id;
  try {
    if (id) ls?.setItem(OPEN_PREFIX + tab, JSON.stringify({ song: id, at: Date.now() }));
    else ls?.removeItem(OPEN_PREFIX + tab);
  } catch {
    // (another tab won't know: the song before stays anyway)
  }
}

/** The songs other tabs have open now, and how many have each. */
export function openElsewhere(now = Date.now()): Map<string, number> {
  const out = new Map<string, number>();
  const ls = storage();
  if (!ls) return out;
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (!k?.startsWith(OPEN_PREFIX) || k === OPEN_PREFIX + tab) continue;
    try {
      const v = JSON.parse(ls.getItem(k) ?? '') as { song?: unknown; at?: unknown };
      if (typeof v.song !== 'string' || typeof v.at !== 'number') continue;
      if (now - v.at > GONE_MS) {
        ls.removeItem(k);
        i--;
        continue;
      }
      out.set(v.song, (out.get(v.song) ?? 0) + 1);
    } catch {
      // (not one of ours)
    }
  }
  return out;
}

/** The songs opened on this device, the latest first. */
function recent(): string[] {
  try {
    const v = JSON.parse(storage()?.getItem(RECENT) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** A song opened here: the others see it, and it's the latest. */
export function songOpened(id: string): void {
  try {
    storage()?.setItem(RECENT, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 6)));
  } catch {
    // (the song before isn't known: what's in use still is)
  }
  sayOpen();
  openRun = true;
  schedule(0);
}

/** The song open here is in (actions.ts, once what was kept of it is back). */
export function songSettled(): void {
  openRun = true;
  schedule(0);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let due = 0;
/** Whether the song open here waits to be tended (it wasn't in yet the last time). */
let openRun = false;

/** Tended in a while (sooner if asked sooner). */
export function schedule(ms = AFTER_EDITS_MS): void {
  const at = Date.now() + ms;
  if (timer && due <= at) return;
  if (timer) clearTimeout(timer);
  due = at;
  timer = setTimeout(() => {
    timer = null;
    void tend();
  }, ms);
}

/** Each tending after the one before; one waiting is enough (an urgent one always goes). */
let chain: Promise<unknown> = Promise.resolve();
let waiting: Promise<number> | null = null;
/** The song about to open at the studio's start (kept as it is until it's in). */
let startOpening: string | null = null;

/**
 * What this device keeps tended now: what goes, by kept-audio.ts. `urgent`: everything the song open
 * here doesn't play now goes (the device's storage full, or Clear). How much was freed (bytes).
 */
export function tend({ urgent = false }: { urgent?: boolean } = {}): Promise<number> {
  // (not before the studio has started tending: it doesn't know yet what the device can keep)
  if (!state) return Promise.resolve(0);
  if (!urgent && waiting) return waiting;
  const job = chain.then(() => {
    if (!urgent) waiting = null;
    return tendNow(urgent);
  });
  if (!urgent) waiting = job;
  chain = job.catch(() => 0);
  return job;
}

async function tendNow(urgent: boolean): Promise<number> {
  const s = store.get();
  const opening = startOpening;
  const here = s.project?.id ?? null;
  const others = openElsewhere();
  const protect = new Set<string>(others.keys());
  for (const id of (await state?.unsaved().catch(() => [])) ?? []) protect.add(id);
  const before = recent().find((id) => id !== here && id !== opening && !others.has(id));
  // the song open here, finely: once it's in and the engines know what it plays, and only when no
  // other tab has it too (whose history this one can't see)
  let open: Parameters<typeof keepPlan>[0]['open'] = null;
  const wanted = here && !others.has(here) && state?.settled(here) ? engine.wantedAudio() : null;
  if (here && wanted?.project === here && s.project) {
    open = {
      project: here,
      named: audioRefIds([
        s.project,
        ...s.undo.map((x) => x.project),
        ...s.redo.map((x) => x.project),
        ...(state?.versions() ?? []),
      ]),
      wanted: wanted.clips,
    };
    openRun = false;
  }
  const [copies, cached, openHere] = await Promise.all([
    streamStore.files(),
    audioFiles.cached(),
    streamStore.openNames(),
  ]);
  const plan = keepPlan({
    now: Date.now(),
    protect,
    keep: new Set(before ? [before] : []),
    open,
    opening: open ? null : (here ?? opening),
    urgent,
    readable: streamStore.usable,
    copies,
    cached,
  });
  // (never a file this page has open: the engines may be playing it)
  const going = plan.copies.filter((n) => !openHere.has(n));
  const [{ freed, kept }] = await Promise.all([streamStore.forget(going), audioFiles.forgetCached(plan.cached)]);
  const cachedBytes = cached.filter((c) => plan.cached.includes(c.url)).reduce((sum, c) => sum + (c.bytes || 0), 0);
  lastTend = {
    at: Date.now(),
    urgent,
    open: open !== null,
    copies: going.length - kept.length,
    couldnt: kept.length,
    downloads: plan.cached.length,
    freed: freed + cachedBytes,
  };
  return freed + cachedBytes;
}

/** The last tending: when, how, and what went (Settings › Audio's details). */
export interface LastTend {
  at: number;
  urgent: boolean;
  /** Whether the open song was tended finely (known what it plays). */
  open: boolean;
  copies: number;
  /** Copies that couldn't be deleted (another tab has them open, or the browser refused). */
  couldnt: number;
  downloads: number;
  freed: number;
}
export let lastTend: LastTend | null = null;

/** Whether this device plays recordings from its storage, and whether it was full as the studio started. */
export function storeState(): {
  usable: boolean;
  full: boolean;
  noRoom: boolean;
  restarted: number;
  lost: boolean;
  troubles: string[];
} {
  return {
    usable: streamStore.usable,
    full: streamStore.fullAtStart,
    noRoom: streamStore.noRoom,
    restarted: streamStore.restarted,
    lost: streamStore.lost,
    troubles: streamStore.troubles,
  };
}

/** What this device keeps for HO[LO] (Settings › Audio): song audio by song, the largest first, and all it keeps. */
export interface KeptHere {
  songs: { id: string; bytes: number }[];
  songBytes: number;
  /** Copies whose song can't be told (their header unreadable): how many, how big. */
  unsorted: { count: number; bytes: number };
  /** What's kept, counted: the store's files, the cache's downloads (Settings › Audio's details). */
  counts: { copies: number; writing: number; downloads: number; downloadBytes: number };
  /** Everything this site keeps on the device, as the browser says (null: it doesn't say). */
  allBytes: number | null;
}

/** How much this site keeps on the device, as the browser counts it (null: it doesn't say). */
async function usage(): Promise<number | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return typeof e?.usage === 'number' ? e.usage : null;
  } catch {
    return null;
  }
}

/**
 * What this device keeps now: its songs' audio (copies and downloads, from the store's index and the
 * downloads' own sizes), and all it keeps (instruments and the rest, as the browser counts it: no
 * instrument's file is opened to be sized).
 */
export async function keptHere(): Promise<KeptHere> {
  const [copies, cached, all] = await Promise.all([streamStore.files(), audioFiles.cached(), usage()]);
  const by = new Map<string, number>();
  const unsorted = { count: 0, bytes: 0 };
  for (const c of copies) {
    if (c.project) by.set(c.project, (by.get(c.project) ?? 0) + (c.bytes || 0));
    else {
      unsorted.count++;
      unsorted.bytes += c.bytes || 0;
    }
  }
  const downloads = cached.filter((c) => !c.peaks);
  for (const c of cached) by.set(c.project, (by.get(c.project) ?? 0) + (c.bytes || 0));
  const songs = [...by].map(([id, bytes]) => ({ id, bytes })).sort((a, b) => b.bytes - a.bytes);
  const songBytes = songs.reduce((n, x) => n + x.bytes, 0);
  return {
    songs,
    songBytes,
    unsorted,
    counts: {
      copies: copies.length,
      writing: copies.filter((c) => c.complete === false).length,
      downloads: downloads.length,
      downloadBytes: downloads.reduce((n, c) => n + (c.bytes || 0), 0),
    },
    allBytes: all === null ? null : Math.max(all, songBytes + unsorted.bytes),
  };
}

/**
 * Settings › Audio's Clear: everything this device keeps that the song open here isn't playing now
 * let go of (other songs' audio, the song before's, what only the history names; instruments the open
 * song doesn't play). It all comes back from the host as it's needed. How much was freed (bytes: as
 * the browser counts it, where it says, else the song audio that went).
 */
export async function clearHere(): Promise<number> {
  const song = store.get().project;
  const packs = new Set(song ? [...songKeys(song).keys()].map((k) => k.split('/')[0] ?? '') : []);
  const before = await usage();
  const [audio] = await Promise.all([tend({ urgent: true }), forgetPackFilesExcept(packs)]);
  const after = await usage();
  const freed = before !== null && after !== null ? Math.max(audio, before - after) : audio;
  // (room made: copies may be begun again)
  if (freed > 0) streamStore.noRoom = false;
  return freed;
}

/**
 * Takes not yet sent to the host kept safe: this device's storage asked to be kept as it is (a browser
 * may otherwise clear a site's storage when the device runs short, takes and all). Asked once, as a
 * take begins (a press of Record: where a browser that asks the person does so). Safe to ask now that
 * what HO[LO] keeps here looks after itself.
 */
export function keepTakesSafe(): void {
  if (askedToPersist || typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  askedToPersist = true;
  void navigator.storage
    .persisted()
    .then((yes) => (yes ? true : navigator.storage.persist()))
    .catch(() => undefined);
}
let askedToPersist = false;

/**
 * Whether the studio runs as an app installed on the device (added to a phone's Home Screen, or
 * installed from a computer's browser): a browser keeps such an app's storage when asked, without
 * asking the person.
 */
function installed(): boolean {
  try {
    return (
      (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) ||
      (typeof navigator !== 'undefined' && (navigator as Navigator & { standalone?: boolean }).standalone === true)
    );
  } catch {
    return false;
  }
}

/**
 * Tending begun, at the studio's start (`opening`: the song about to open, kept as it is): each tab
 * says which song it has from now on, and the engines' storage full lets go of what nothing plays.
 */
export function startDeviceAudio(songState: SongState, opening: string | null): void {
  state = songState;
  startOpening = opening;
  if (beat) return;
  sayOpen();
  beat = setInterval(sayOpen, BEAT_MS);
  if (typeof addEventListener === 'function') {
    addEventListener('pagehide', () => {
      try {
        storage()?.removeItem(OPEN_PREFIX + tab);
      } catch {
        // (it goes on its own)
      }
    });
    addEventListener('pageshow', sayOpen);
  }
  engine.storageFull = async () => {
    await tend({ urgent: true });
  };
  // (and should that not be enough, asked: left out here, or held in memory)
  engine.noRoom = noRoomFor;
  // the browser's storage stopped answering, and a new start of the store was no better: said, with how
  // to get it back (a device whose storage is full, Safari's storage process gone with it)
  streamStore.onLost(() =>
    toast(
      'This device’s storage stopped answering, likely because it’s full. Free some space on the device, then reopen HO[LO].',
      'error',
      120_000,
      { label: 'Reopen', run: () => location.reload() },
    ),
  );
  // a take that can't be kept for want of room: what nothing plays goes first (a take is never let go of)
  takes.whenFull(() => tend({ urgent: true }));
  // the song open here, tended once the audio has started and it's sent (its clips on their way)
  engine.onPending(() => {
    if (openRun) schedule(2000);
  });
  // edits that may leave a file unnamed: undone past, or a new step clearing what could be redone
  let was = store.get();
  store.subscribe(() => {
    const s = store.get();
    if (s.undo !== was.undo || s.redo !== was.redo) schedule();
    was = s;
  });
  // an installed app's storage kept as it is from the start (its settings, this device's agent pass, takes
  // not yet sent): a phone short of room may otherwise clear it all (a browser in a tab waits for Record,
  // where one that asks the person does so)
  if (installed()) keepTakesSafe();
  // (the device's storage full as the studio starts: what nothing plays goes at once, as when a write fails)
  void tend({ urgent: streamStore.fullAtStart });
}
