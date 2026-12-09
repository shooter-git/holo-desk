/**
 * Rendering ahead, as the page runs it: worker threads on the other cores that play the song a
 * little ahead of the playhead (@holo/engine's ahead.ts, whose AheadPool lays out who plays what).
 */
import { AheadPool, type AheadScale, type AheadTiming, aheadWorkersFor } from '@holo/engine';
import AheadWorkerScript from './ahead.worker.ts?worker';
import aheadWorkerUrl from './ahead.worker.ts?worker&url';

/** Workers to render ahead with on this device (aheadWorkersFor). */
export function aheadThreads(): number {
  return aheadWorkersFor(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2);
}

/** The workers' script, fetched into the browser's cache before the studio starts (its file is hashed: it won't go stale). */
export function warmAhead(): void {
  if (aheadThreads() > 0) void fetch(aheadWorkerUrl).catch(() => undefined);
}

/** The pool, its workers Web Workers. */
export function startAhead(count: number, sr: number, onError: (message: string) => void): AheadPool {
  return new AheadPool(
    count,
    (ahead) => {
      const w = new AheadWorkerScript();
      w.onmessage = (e: MessageEvent<{ type: string; message?: string }>) => {
        if (e.data?.type === 'error') onError(`Rendering ahead: ${e.data.message ?? ''}`);
      };
      w.onerror = (e) => onError(`Rendering ahead: ${e.message}`);
      w.postMessage({ type: 'aheadStart', sr, ahead });
      return {
        post: (msg) => w.postMessage(msg),
        close: () => {
          w.postMessage({ type: 'aheadQuit' });
          w.terminate();
        },
      };
    },
    sr,
  );
}

// ---- what this device has learned about its own speed, kept between visits ----

// (the 2: what was kept before it could come from timings taken while a song loaded or the workers
// fell behind, several times too high; those keys are cleared away)
const SCALE_KEY = 'holo:ahead2:scale';
const SONG_KEY = 'holo:ahead2:song:';
const SONGS_KEY = 'holo:ahead2:songs';

/** What an earlier build kept under other names: gone the first time this one looks. */
function clearEarlier(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('holo:ahead:')) localStorage.removeItem(key);
  } catch {
    // (no storage: nothing to clear)
  }
}
/** Songs whose strips' timings are kept (the most lately played). */
const SONGS_KEPT = 24;

function read<T>(key: string): T | null {
  try {
    const text = localStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // (no storage, or no room: the layout starts from guesses next time, as it always did)
  }
}

/** How far this device's timings run from the engine's guesses, as last learned here (null: never). */
export function loadAheadScale(): Partial<AheadScale> | null {
  clearEarlier();
  return read<Partial<AheadScale>>(SCALE_KEY);
}

/**
 * A song's strips as they were last timed playing on this device, by track or bus id (null: never,
 * or at another sample rate, where a block is another length of time).
 */
export function loadAheadTimings(project: string, rate: number): Map<string, AheadTiming> | null {
  const kept = read<{ rate: number; strips: Record<string, AheadTiming> }>(SONG_KEY + project);
  if (!kept || kept.rate !== rate || !kept.strips || typeof kept.strips !== 'object') return null;
  const out = new Map<string, AheadTiming>();
  for (const [id, t] of Object.entries(kept.strips))
    if (t && typeof t.share === 'number' && typeof t.made === 'string') out.set(id, t);
  return out;
}

interface SavedAhead {
  project: string;
  rate: number;
  strips: Map<string, AheadTiming>;
  scale: AheadScale;
}

let lastSaved: SavedAhead | null = null;
let pendingSave: SavedAhead | null = null;
let pendingIdle: number | null = null;

function scaleChanged(a: AheadScale, b: AheadScale): boolean {
  return Math.abs(a.tracks - b.tracks) >= 0.02 || Math.abs(a.buses - b.buses) >= 0.02;
}

function stripsChanged(a: Map<string, AheadTiming>, b: Map<string, AheadTiming>): boolean {
  if (a.size !== b.size) return true;
  for (const [id, cur] of a) {
    const prev = b.get(id);
    if (!prev || prev.made !== cur.made) return true;
    if (Math.abs(cur.share - prev.share) > Math.max(0.005, prev.share * 0.05)) return true;
  }
  return false;
}

function meaningfullyChanged(next: SavedAhead): boolean {
  if (!lastSaved) return true;
  if (lastSaved.project !== next.project || lastSaved.rate !== next.rate) return true;
  if (scaleChanged(next.scale, lastSaved.scale)) return true;
  return stripsChanged(next.strips, lastSaved.strips);
}

function persistNow(payload: SavedAhead): void {
  if (!meaningfullyChanged(payload)) return;
  write(SCALE_KEY, payload.scale);
  if (payload.strips.size) {
    write(SONG_KEY + payload.project, { rate: payload.rate, strips: Object.fromEntries(payload.strips) });
    const songs = [payload.project, ...(read<string[]>(SONGS_KEY) ?? []).filter((id) => id !== payload.project)];
    for (const old of songs.slice(SONGS_KEPT)) {
      try {
        localStorage.removeItem(SONG_KEY + old);
      } catch {
        // (as above)
      }
    }
    write(SONGS_KEY, songs.slice(0, SONGS_KEPT));
  }
  lastSaved = payload;
}

/** Flush any deferred ahead timing persistence immediately (e.g., on stop or tab hide). */
export function flushSavedAhead(): void {
  if (pendingIdle !== null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(pendingIdle);
    pendingIdle = null;
  }
  const payload = pendingSave;
  pendingSave = null;
  if (payload) persistNow(payload);
}

/**
 * Keep what a song's strips took as it played here, and how this device runs against the guesses.
 * Skips redundant localStorage writes when timings/calibration haven't changed meaningfully; when
 * `defer` is true, schedules the write via `requestIdleCallback` if available.
 */
export function saveAhead(
  project: string,
  rate: number,
  strips: Map<string, AheadTiming>,
  scale: AheadScale,
  defer = false,
): void {
  const payload: SavedAhead = {
    project,
    rate,
    strips: new Map(strips),
    scale: { tracks: scale.tracks, buses: scale.buses },
  };
  if (!meaningfullyChanged(payload)) return;
  if (defer && typeof requestIdleCallback === 'function') {
    pendingSave = payload;
    if (pendingIdle === null) {
      pendingIdle = requestIdleCallback(() => {
        pendingIdle = null;
        const p = pendingSave;
        pendingSave = null;
        if (p) persistNow(p);
      });
    }
    return;
  }
  if (pendingIdle !== null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(pendingIdle);
    pendingIdle = null;
  }
  pendingSave = null;
  persistNow(payload);
}
