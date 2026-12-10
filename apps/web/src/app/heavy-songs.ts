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
import { frozenState, type Project } from '@holo/session';
import { aheadThreads } from '../audio/ahead.ts';
import { engine } from '../audio/engine.ts';
import { type InstrumentMap, instrumentManifest } from '../audio/pack-files.ts';
import { PHONE_BUDGET, type SongCost, songCost, tracksToLeaveOut } from '../audio/phone-budget.ts';
import { songKeys } from '../audio/song-samples.ts';
import { streamStore } from '../audio/store.ts';
import { streamsOnDevice } from '../audio/stream-policy.ts';
import { freezeTracks } from './freeze-actions.ts';
import { isTouch } from './layout.ts';
import { store, toast } from './store.ts';

/** What the studio asks about a song too big for this device. */
export interface HeavyAsk {
  song: string;
  cost: SongCost;
  budget: number;
  /** The tracks it would leave out (those of the biggest instruments), by id. */
  leave: string[];
  /** Whether the host can freeze all of them (none armed, inactive…). */
  freezable: boolean;
}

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

function hold(ids: readonly string[]): void {
  engine.setHeldBack(ids.length ? new Set(ids) : NONE);
  const same = store.get().leftOut;
  if (same.length !== ids.length || same.some((id, i) => id !== ids[i])) store.set({ leftOut: [...ids] });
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
  const shared = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';
  const probed = shared
    ? await Promise.race([streamStore.probe(), new Promise<boolean>((r) => setTimeout(() => r(false), 1500))])
    : false;
  const streams =
    engine.streamsRecordings ||
    streamsOnDevice({
      choice: store.get().streamFrom,
      touch: true,
      shared,
      workers: aheadThreads(),
      probed,
      remote: engine.remote,
    });
  return songCost(project, maps, engine.ctx?.sampleRate ?? 48000, streams);
}

async function weigh(opened: Project): Promise<void> {
  const cost = await costOf(opened).catch(() => null);
  const project = store.get().project;
  if (!project || project.id !== opened.id) return;
  weighed.add(project.id);
  if (!cost) return hold(leftOutOf(project));
  // what was left out here before, out again: enough, and it opens so
  const before = leftOutOf(project);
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
    const freezable = leave.every((id) => {
      const t = project.tracks.find((x) => x.id === id);
      return t && !t.armed && !t.audioInput?.monitor;
    });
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

/** The answer to the question about a song too big for this device. */
export function answerHeavy(choice: 'freeze' | 'without' | 'anyway'): void {
  answer?.(choice);
}

/** A track left out on this device loaded again (its menu's "Load on this phone"). */
export function loadHere(id: string): void {
  const project = store.get().project;
  if (!project) return;
  const ids = (remembered()[project.id] ?? []).filter((x) => x !== id);
  remember(project.id, ids);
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
