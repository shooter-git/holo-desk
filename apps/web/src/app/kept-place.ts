/**
 * Where the studio was in the open song, kept on this device: the playhead, the selected track and
 * regions, and how far the tracks area was scrolled. A page that opens again on the same song (the
 * browser reloaded it by itself, as a phone's does when the page takes more memory than it allows; or
 * the app was closed and opened) is put back there, not at the song's start with its first track
 * selected.
 *
 * One song's place is kept, the open one's: it's for coming back, not for every song's last visit.
 */
import type { Project } from '@holo/session';

const KEY = 'holo:place';

type Shelf = Pick<Storage, 'getItem' | 'setItem'>;
const shelfNow = (): Shelf | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

/** Where the tracks area is scrolled: its first tick at the left, and pixels from the top. */
export interface Scrolled {
  x: number;
  y: number;
}

export interface Place {
  song: string;
  /** The playhead, in ticks of the song as written. */
  tick: number;
  track: string | null;
  regions: string[];
  /** Absent until the tracks area has been shown. */
  sight?: Scrolled;
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The place kept on this device (whichever song's), or null. */
export function keptPlace(shelf: Shelf | null = shelfNow()): Place | null {
  try {
    const raw = JSON.parse(shelf?.getItem(KEY) ?? 'null') as Partial<Place> | null;
    if (!raw || typeof raw.song !== 'string' || !count(raw.tick)) return null;
    const sight = raw.sight && count(raw.sight.x) && count(raw.sight.y) ? { x: raw.sight.x, y: raw.sight.y } : null;
    return {
      song: raw.song,
      tick: Math.round(raw.tick),
      track: typeof raw.track === 'string' ? raw.track : null,
      regions: Array.isArray(raw.regions) ? raw.regions.filter((r): r is string => typeof r === 'string') : [],
      ...(sight ? { sight } : {}),
    };
  } catch {
    return null;
  }
}

/** Whether two places are the same (nothing to write). */
export function samePlace(a: Place | null, b: Place | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.song === b.song &&
    a.tick === b.tick &&
    a.track === b.track &&
    a.regions.length === b.regions.length &&
    a.regions.every((r, i) => r === b.regions[i]) &&
    a.sight?.x === b.sight?.x &&
    a.sight?.y === b.sight?.y
  );
}

/** Keep where the studio is in the open song. */
export function keepPlace(place: Place, shelf: Shelf | null = shelfNow()): void {
  try {
    shelf?.setItem(KEY, JSON.stringify(place));
  } catch {
    // (storage refused or full: the song opens at its start, as before)
  }
}

/** A place fitted to a song: what to select in it, and where to put the playhead and the view. */
export type PlaceBack = Omit<Place, 'song'>;

/**
 * A kept place fitted to a song as it opens: null if it's another song's (or there's none). A track
 * that's gone gives way to the song's first, and regions that are gone are left out.
 */
export function placeIn(project: Pick<Project, 'id' | 'tracks'>, kept: Place | null): PlaceBack | null {
  if (!kept || kept.song !== project.id) return null;
  const track = project.tracks.some((t) => t.id === kept.track) ? kept.track : (project.tracks[0]?.id ?? null);
  const have = new Set(project.tracks.flatMap((t) => t.regions.map((r) => r.id)));
  return {
    tick: kept.tick,
    track,
    regions: kept.regions.filter((r) => have.has(r)),
    ...(kept.sight ? { sight: kept.sight } : {}),
  };
}
