/**
 * A song too big for this phone or tablet (audio/phone-budget.ts). Its browser allows a page far less
 * than a computer's, and a song past that would end the page as it loads, and again each time it opens.
 *
 * - **Weighed first.** On a touch device a song is weighed before anything of it loads: its instruments'
 *   maps say what each sample holds, and nothing plays or loads meanwhile (engine.setHeldBack('all')).
 * - **Asked about.** Past the budget, the studio asks instead of loading: freeze the heaviest tracks (on
 *   the host: light here, the same sound), open without them on this device, or load anyway.
 * - **Left out.** A track left out plays here as an inactive track would (nothing of it loaded or
 *   heard), the song itself as it is. It's remembered for the song on this device, so a page that ends
 *   anyway opens it without them the next time, and its menu's "Load on this phone" brings it back. One
 *   frozen to a current render isn't left out: its render costs next to nothing.
 */
import { freezeRefusal, frozenState, type Project } from '@holo/session';
import { engine } from '../audio/engine.ts';
import { type InstrumentMap, instrumentManifest } from '../audio/pack-files.ts';
import { PHONE_BUDGET, type SongCost, songCost, tracksToLeaveOut } from '../audio/phone-budget.ts';
import { songKeys } from '../audio/song-samples.ts';
import { streamStore } from '../audio/store.ts';
import { freezeTracks } from './freeze-actions.ts';
import { isTouch } from './layout.ts';
import { store, toast } from './store.ts';

/** What the studio asks about a song too big for this device (its memory: the song is weighed first). */
export interface MemoryAsk {
  kind?: 'memory';
  song: string;
  cost: SongCost;
  budget: number;
  /** The tracks it would leave out (those of the biggest instruments), by id. */
  leave: string[];
  /** Whether the host can freeze all of them (none armed, inactive…). */
  freezable: boolean;
}

/**
 * What the studio asks when the device's storage has no room for some tracks' recordings, even with
 * everything else it keeps there let go of (audio/kept-audio.ts): leave them out here, or hold them in
 * memory instead.
 */
export interface SpaceAsk {
  kind: 'space';
  song: string;
  /** The tracks whose recordings don't fit, by id. */
  leave: string[];
  /** About how much they need in the device's storage (bytes). */
  need: number;
  /** About what they'd hold in memory instead (bytes: 16-bit on a phone or a tablet). */
  memory: number;
  /** Whether holding them too would take the song past what a phone's or a tablet's browser allows. */
  over: boolean;
}

export type HeavyAsk = MemoryAsk | SpaceAsk;

const KEY = 'holo:left-out';
const NONE: ReadonlySet<string> = new Set();

/** The tracks left out on this device, by song (kept on the device). */
function remembered(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

function remember(song: string, ids: readonly string[]): void {
  const all = remembered();
  if (ids.length) all[song] = [...ids];
  else delete all[song];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // (no storage here: left out for as long as the page is open)
  }
}

/**
 * The song's tracks left out here now: those remembered and still there. One frozen to a current render
 * since is let go of (its render costs next to nothing); unfrozen again, the song is weighed again.
 */
function leftOutOf(project: Project): string[] {
  const kept = remembered()[project.id] ?? [];
  const ids = kept.filter((id) => {
    const t = project.tracks.find((x) => x.id === id);
    return t && !(t.frozen && frozenState(project, id) === 'fresh');
  });
  if (ids.length !== kept.length) remember(project.id, ids);
  return ids;
}

/** Songs weighed in this page (and what was decided: they load as that says). */
const weighed = new Set<string>();
let weighing: string | null = null;
let reload: (() => void) | null = null;
let answer: ((choice: 'freeze' | 'without' | 'anyway') => void) | null = null;

/**
 * Tracks left out on this device because its storage had no room for their recordings (SpaceAsk), by
 * song: for as long as the page is open (the device may have room the next time), frozen ones too.
 */
const spaceHeld = new Map<string, Set<string>>();
/** What each song was weighed at here (what holding more would add to). */
const weights = new Map<string, number>();

function hold(remembered: readonly string[]): void {
  const song = store.get().project?.id;
  const full = song ? spaceHeld.get(song) : undefined;
  const ids = full?.size ? [...new Set([...remembered, ...full])] : remembered;
  engine.setHeldBack(ids.length ? new Set(ids) : NONE);
  const same = store.get().leftOut;
  if (same.length !== ids.length || same.some((id, i) => id !== ids[i])) store.set({ leftOut: [...ids] });
}

/** The question about recordings the device's storage has no room for, gathered while it's asked. */
let spaceAsking: {
  song: string;
  tracks: Set<string>;
  need: number;
  waiting: ((choice: 'without' | 'anyway') => void)[];
  timer: ReturnType<typeof setTimeout> | null;
} | null = null;

/**
 * A recording the device's storage has no room for (engine.noRoom): asked about, once for all those
 * that don't fit together (a moment's gathering, then one question, which takes more while it's up).
 * 'without' leaves their tracks out here; 'anyway' holds them in memory.
 */
export function noRoomFor(ask: { project: string; tracks: string[]; bytes: number }): Promise<'without' | 'anyway'> {
  return new Promise((resolve) => {
    if (!spaceAsking || spaceAsking.song !== ask.project)
      spaceAsking = { song: ask.project, tracks: new Set(), need: 0, waiting: [], timer: null };
    const a = spaceAsking;
    for (const id of ask.tracks) a.tracks.add(id);
    a.need += ask.bytes;
    a.waiting.push(resolve);
    if (store.get().heavy?.kind === 'space') showSpace(a);
    else a.timer ??= setTimeout(() => showSpace(a), 1500);
  });
}

function showSpace(a: NonNullable<typeof spaceAsking>): void {
  const project = store.get().project;
  if (!project || project.id !== a.song) {
    answerSpace('without');
    return;
  }
  // (the question about the song's size is up: this one waits its turn, never put in its place, where
  // that question's answer would never come)
  if (store.get().heavy && store.get().heavy?.kind !== 'space') {
    const off = store.subscribe(() => {
      if (store.get().heavy) return;
      off();
      if (spaceAsking === a) showSpace(a);
    });
    return;
  }
  const memory = isTouch() ? Math.round(a.need / 2) : a.need;
  store.set({
    heavy: {
      kind: 'space',
      song: a.song,
      leave: [...a.tracks],
      need: a.need,
      memory,
      over: isTouch() && (weights.get(a.song) ?? 0) + memory > PHONE_BUDGET,
    },
  });
}

function answerSpace(choice: 'without' | 'anyway'): void {
  const a = spaceAsking;
  spaceAsking = null;
  if (!a) return;
  if (a.timer) clearTimeout(a.timer);
  if (store.get().heavy?.kind === 'space') store.set({ heavy: null });
  if (choice === 'without') {
    const held = spaceHeld.get(a.song) ?? new Set<string>();
    for (const id of a.tracks) held.add(id);
    spaceHeld.set(a.song, held);
    const project = store.get().project;
    if (project?.id === a.song) {
      hold(isTouch() ? leftOutOf(project) : []);
      toast(`Left out on this device, no room for its recordings: ${names(project, [...a.tracks])}`, 'info', 8000);
    }
  }
  for (const resolve of a.waiting) resolve(choice);
}

/** Whether a song is still being weighed here (nothing of it loads until it is). */
export function weighingSong(id: string): boolean {
  return weighing === id;
}

/**
 * A song opening here (or its audio starting): on a touch device, weighed first, `load` called once
 * it's known what loads; elsewhere, nothing left out.
 */
export function openingSong(project: Project, load: () => void): void {
  reload = load;
  if (!isTouch()) {
    hold([]);
    return;
  }
  if (weighed.has(project.id)) {
    hold(leftOutOf(project));
    return;
  }
  if (weighing === project.id) return;
  weighing = project.id;
  engine.setHeldBack('all');
  void weigh(project).finally(() => {
    if (weighing === project.id) weighing = null;
    const now = store.get().project;
    if (now?.id === project.id) reload?.();
  });
}

/** What a song would hold here, from its instruments' maps. */
async function costOf(project: Project): Promise<SongCost> {
  const maps = new Map<string, InstrumentMap>();
  await Promise.all(
    [...songKeys(project).keys()].map(async (key) => {
      const [pack = '', ...rest] = key.split('/');
      try {
        maps.set(key, await instrumentManifest(pack, rest.join('/')));
      } catch {
        // (an instrument not installed here plays nothing, and holds nothing)
      }
    }),
  );
  // (as this device will play them: Automatic is the storage on a phone, known once the store's been asked)
  await streamStore.probe().catch(() => false);
  const streams = engine.wouldStream(store.get().streamFrom);
  return songCost(project, maps, engine.ctx?.sampleRate ?? 48000, streams);
}

async function weigh(opened: Project): Promise<void> {
  const cost = await costOf(opened).catch(() => null);
  const project = store.get().project;
  if (!project || project.id !== opened.id) return;
  weighed.add(project.id);
  if (cost) weights.set(project.id, cost.bytes);
  if (!cost) return hold(leftOutOf(project));
  // what was left out here before, out again: enough, and it opens so
  const before = leftOutOf(project);
  // the whole song fits now (tracks frozen since, or a song once weighed wrongly): none stays left out
  if (cost.bytes <= PHONE_BUDGET) {
    if (before.length) {
      remember(project.id, []);
      toast(`Loaded on this device again, it fits now: ${names(project, before)}`, 'info', 8000);
    }
    return hold([]);
  }
  const withoutBefore = new Set(before);
  const rest = cost.instruments.reduce(
    (n, i) => n + (i.tracks.length && i.tracks.every((t) => withoutBefore.has(t.id)) ? 0 : i.bytes),
    cost.recordings,
  );
  if (rest <= PHONE_BUDGET) {
    hold(before);
    if (before.length)
      toast(
        `Left out on this device, too big to load here: ${names(project, before)}. A track’s menu loads it again`,
        'info',
        8000,
      );
    return;
  }
  const leave = tracksToLeaveOut(project, cost);
  if (!leave.length) return hold(before);
  const choice = await new Promise<'freeze' | 'without' | 'anyway'>((resolve) => {
    answer = resolve;
    const freezable = canFreezeAll(project, leave);
    store.set({ heavy: { song: project.id, cost, budget: PHONE_BUDGET, leave, freezable } });
  });
  answer = null;
  store.set({ heavy: null });
  const now = store.get().project;
  if (!now || now.id !== project.id) return;
  if (choice === 'anyway') return hold([]);
  remember(now.id, leave);
  hold(leave);
  if (choice === 'freeze') void freezeTracks({ tracks: leave });
}

/**
 * Whether the host can freeze every one of these tracks (none armed, monitored or inactive, none with
 * nothing to play: freeze.ts freezeRefusal): only then is Freeze offered for them.
 */
export function canFreezeAll(project: Project, ids: readonly string[]): boolean {
  return ids.length > 0 && ids.every((id) => freezeRefusal(project, id) === null);
}

/** The answer to the question about a song too big for this device (or its storage too full for its recordings). */
export function answerHeavy(choice: 'freeze' | 'without' | 'anyway'): void {
  if (store.get().heavy?.kind === 'space') answerSpace(choice === 'anyway' ? 'anyway' : 'without');
  else answer?.(choice);
}

/** A track left out on this device loaded again (its menu's "Load on this phone"). */
export function loadHere(id: string): void {
  const project = store.get().project;
  if (!project) return;
  const ids = (remembered()[project.id] ?? []).filter((x) => x !== id);
  remember(project.id, ids);
  spaceHeld.get(project.id)?.delete(id);
  hold(leftOutOf(project));
  reload?.();
}

/** As the song changes: a track frozen to a current render since is no longer left out. */
export function songChanged(project: Project): void {
  if (!isTouch() || weighing === project.id || !weighed.has(project.id)) return;
  hold(leftOutOf(project));
}

const names = (project: Project, ids: readonly string[]) =>
  ids.map((id) => project.tracks.find((t) => t.id === id)?.name ?? id).join(', ');
