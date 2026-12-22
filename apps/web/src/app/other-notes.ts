/**
 * The other tracks' notes the Piano Roll shows faintly behind the ones being edited: which tracks'
 * (those selected along with this one, or all), their notes ready to draw, and the way to a track
 * from one of its notes. View's "Other tracks' notes" turns them off and on; the roll's chip, a
 * phone's ⋯ and the command bar set the same choice. It's this device's view, never the song's.
 */
import type { Note, Project, Region, Track } from '@holo/session';
import { refreshRouting, selectTrack } from './actions.ts';
import { isKitNow } from './note-view.ts';
import { type AppState, store } from './store.ts';
import { selectedTracks } from './track-selection.ts';

export type OthersMode = 'off' | AppState['rollOthers'];

/** The choices, as every menu names them. */
export const OTHERS_MODES: readonly [OthersMode, string][] = [
  ['off', 'Off'],
  ['selected', 'Selected tracks'],
  ['all', 'All tracks'],
];

export const othersMode = (s: Pick<AppState, 'show' | 'rollOthers'>): OthersMode =>
  s.show.otherNotes ? s.rollOthers : 'off';

/** The choice as the store keeps it: View's switch, and which tracks (kept while it's off, for when it's on again). */
export function othersPatch(mode: OthersMode, show: AppState['show']): Partial<AppState> {
  return mode === 'off'
    ? { show: { ...show, otherNotes: false } }
    : { show: { ...show, otherNotes: true }, rollOthers: mode };
}

/** A track's notes in the song's time, by where they start, a column each: nothing is looked up as they're drawn. */
export interface GatheredNotes {
  start: Float64Array;
  end: Float64Array;
  pitch: Float32Array;
  /** 1 for a note in a muted region. */
  muted: Uint8Array;
  /** Any note in a muted region, and any in one that isn't. */
  someMuted: boolean;
  someHeard: boolean;
  /** The longest note: how far left of a view one may start and still reach into it. */
  longest: number;
}

const gathered = new WeakMap<Region[], GatheredNotes>();

/** A track's notes, gone through once for each change of its regions (a fader moved keeps the same ones). */
export function gatherNotes(regions: Region[]): GatheredNotes {
  const had = gathered.get(regions);
  if (had) return had;
  const all: { at: number; note: Note; muted: boolean }[] = [];
  for (const r of regions) for (const note of r.notes) all.push({ at: r.start + note.t, note, muted: r.muted });
  all.sort((a, b) => a.at - b.at);
  const out: GatheredNotes = {
    start: new Float64Array(all.length),
    end: new Float64Array(all.length),
    pitch: new Float32Array(all.length),
    muted: new Uint8Array(all.length),
    someMuted: false,
    someHeard: false,
    longest: 0,
  };
  all.forEach(({ at, note, muted }, i) => {
    out.start[i] = at;
    out.end[i] = at + note.d;
    out.pitch[i] = note.p;
    out.muted[i] = muted ? 1 : 0;
    if (muted) out.someMuted = true;
    else out.someHeard = true;
    out.longest = Math.max(out.longest, note.d);
  });
  gathered.set(regions, out);
  return out;
}

/** The notes that can reach into a stretch of the song: from the first that may to the first that can't. */
export function reaching(n: GatheredNotes, from: number, to: number): [number, number] {
  let lo = 0;
  let hi = n.start.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((n.start[mid] as number) < from - n.longest) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < n.start.length && (n.start[end] as number) <= to) end++;
  return [lo, end];
}

export interface OtherTrack {
  id: string;
  name: string;
  color: string;
  muted: boolean;
  notes: GatheredNotes;
}

/**
 * The tracks shown behind the one being edited, in the song's order: those selected with it, or all,
 * that are on and have notes. A kit's keys are pads, not pitches, so kits are shown only behind a kit.
 */
export function otherTracks(
  project: Project | null,
  editing: string | null,
  more: readonly string[],
  mode: OthersMode,
  isKit: (t: Track) => boolean = isKitNow,
): OtherTrack[] {
  if (!project || mode === 'off' || (mode === 'selected' && !more.length)) return [];
  const here = project.tracks.find((t) => t.id === editing);
  if (!here) return [];
  const kits = isKit(here);
  return project.tracks
    .filter(
      (t) =>
        t !== here &&
        !t.inactive &&
        (mode === 'all' || more.includes(t.id)) &&
        t.regions.some((r) => r.notes.length) &&
        (kits || !isKit(t)),
    )
    .map((t) => ({ id: t.id, name: t.name, color: t.color, muted: t.channel.mute, notes: gatherNotes(t.regions) }));
}

/** Whether two lists would be drawn the same: a fader moved makes a new song, and the roll isn't redrawn for it. */
export function sameOthers(a: readonly OtherTrack[], b: readonly OtherTrack[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i] as OtherTrack;
      return x.id === y.id && x.name === y.name && x.color === y.color && x.muted === y.muted && x.notes === y.notes;
    })
  );
}

/** How strongly they're drawn, and in a muted track or region. */
export const FAINT = 0.25;
export const FAINTER = 0.12;

/** The part of the roll they're drawn in. */
export interface RollSpace {
  width: number;
  height: number;
  keyHeight: number;
  pxPerTick: number;
  tickToX(tick: number): number;
  xToTick(x: number): number;
  yOf(pitch: number): number;
}

/** Draw them: plain blocks in their track's color, a color at a time, nothing worked out per note but its place. */
export function drawOthers(ctx: CanvasRenderingContext2D, others: readonly OtherTrack[], v: RollSpace): void {
  if (!others.length) return;
  const from = v.xToTick(0);
  const to = v.xToTick(v.width);
  const h = v.keyHeight - 2;
  const x0 = v.tickToX(0);
  const y0 = v.yOf(0);
  for (const t of others) {
    const n = t.notes;
    const [lo, end] = reaching(n, from, to);
    if (lo === end) continue;
    ctx.fillStyle = t.color;
    for (const muted of [0, 1]) {
      if (!(muted ? n.someMuted : n.someHeard)) continue;
      ctx.globalAlpha = muted || t.muted ? FAINTER : FAINT;
      for (let i = lo; i < end; i++) {
        if (n.muted[i] !== muted) continue;
        const x = x0 + (n.start[i] as number) * v.pxPerTick;
        const w = Math.max(3, ((n.end[i] as number) - (n.start[i] as number)) * v.pxPerTick - 1);
        const y = y0 - (n.pitch[i] as number) * v.keyHeight + 1;
        if (x + w < 0 || y > v.height || y + h < 0) continue;
        ctx.fillRect(x, y, w, h);
      }
    }
  }
  ctx.globalAlpha = 1;
}

/** The track whose note is at a spot, the one drawn on top first; `slack`: how far beside a note still counts, in ticks. */
export function otherAt(others: readonly OtherTrack[], tick: number, pitch: number, slack = 0): OtherTrack | null {
  for (let k = others.length - 1; k >= 0; k--) {
    const t = others[k] as OtherTrack;
    const n = t.notes;
    const [lo, end] = reaching(n, tick - slack, tick + slack);
    for (let i = lo; i < end; i++)
      if (Math.round(n.pitch[i] as number) === pitch && (n.end[i] as number) >= tick - slack) return t;
  }
  return null;
}

/** Whether any of a track's notes is in what the roll shows now. */
export function inView(t: OtherTrack, from: number, to: number, low: number, high: number): boolean {
  const n = t.notes;
  const [lo, end] = reaching(n, from, to);
  for (let i = lo; i < end; i++)
    if ((n.end[i] as number) > from && (n.pitch[i] as number) >= low && (n.pitch[i] as number) <= high) return true;
  return false;
}

/** Edit one of them: the tracks selected together stay so, and the one left is among the faint ones. */
export function editOther(id: string): void {
  const s = store.get();
  if (!s.moreTracks.includes(id)) {
    selectTrack(id);
    return;
  }
  store.set({ selectedTrack: id, moreTracks: selectedTracks(s).filter((x) => x !== id), selectedNotes: [] });
  refreshRouting();
}
