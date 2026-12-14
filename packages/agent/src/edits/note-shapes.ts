/**
 * Shaping a played part's notes: the Piano Roll's Legato and Shape menus, the agent's `note_shape`
 * tool and `holo shape` all run these. Each is a pure function of the notes it's given (and of its
 * seed, where it has a random part): the same notes and the same command give the same result.
 * (Not NOTE_TOOLS: that's the audio Notes view's.)
 */
import {
  type MeterPoint,
  type Note,
  type Op,
  PPQ,
  type Region,
  secondsToTick,
  type TempoPoint,
  type Track,
  tickToSeconds,
} from '@holo/session';

/** What a shape works with besides the notes: the song's time, the grid, the instrument's legato gap. */
export interface ShapeContext {
  tempo: readonly TempoPoint[];
  meter: readonly MeterPoint[];
  /** The grid's step, in ticks. */
  grid: number;
  /** A Performance instrument slurs a note into the next when it starts within this (seconds) of the end. */
  legatoGap: number;
}

export interface ShapeArg {
  name: string;
  describe: string;
  default: number;
  min: number;
  max: number;
}

/** A note a shape gives back: its place in the song (`t` in song ticks), and the note given it came from. */
export interface ShapedNote {
  note: Note;
  from: number;
}

export interface NoteShape {
  id: string;
  /** Its name in the menus, and the undo step's. */
  name: string;
  /** The menu it's in: Legato (how a Performance instrument hands notes over) or Shape. */
  group: 'legato' | 'shape';
  describe: string;
  args: readonly ShapeArg[];
  /** `notes` in song ticks, in order of where they start (then pitch). */
  run(notes: readonly Note[], args: Readonly<Record<string, number>>, ctx: ShapeContext): ShapedNote[];
}

/** The same notes, each from itself. */
const same = (notes: readonly Note[], f: (n: Note, i: number) => Note): ShapedNote[] =>
  notes.map((n, i) => ({ note: f(n, i), from: i }));

/** Where the next notes start after each note's start (none after the last onset). */
function nextOnsets(notes: readonly Note[]): (number | null)[] {
  const starts = [...new Set(notes.map((n) => n.t))].sort((a, b) => a - b);
  return notes.map((n) => {
    const i = starts.indexOf(n.t);
    return i >= 0 && i + 1 < starts.length ? (starts[i + 1] as number) : null;
  });
}

const withX = (n: Note, x: Record<string, unknown>): Note => ({ ...n, x: { ...(n.x ?? {}), ...x } });

export const MIDI_NOTE_EDITS: readonly NoteShape[] = [
  {
    id: 'slur',
    name: 'Slur these',
    group: 'legato',
    describe:
      'Slur the notes into each other (a Performance instrument hands each over legato, as one bow or breath): each lasts until the next starts, and each after the first is marked legato.',
    args: [],
    run(notes) {
      const next = nextOnsets(notes);
      const first = notes[0]?.t;
      return same(notes, (n, i) => {
        const to = next[i];
        const d = to !== null && to !== undefined && to > n.t + n.d ? to - n.t : n.d;
        const shaped = d === n.d ? n : { ...n, d };
        return n.t === first ? shaped : withX(shaped, { legato: true });
      });
    },
  },
  {
    id: 'separate',
    name: 'Separate bows',
    group: 'legato',
    describe:
      'Play each note with a bow (or breath) of its own: a Performance instrument starts each afresh, even where the notes touch.',
    args: [],
    run(notes) {
      return same(notes, (n) => withX(n, { legato: false }));
    },
  },
];

export const noteShape = (id: string): NoteShape | undefined =>
  MIDI_NOTE_EDITS.find((s) => s.id === id || s.name.toLowerCase() === id.toLowerCase());

/** The arguments a shape takes, its defaults filled in and each held to its range. */
export function shapeArgs(
  shape: NoteShape,
  given: Readonly<Record<string, number | undefined>> = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of shape.args) {
    const v = given[a.name];
    out[a.name] = typeof v === 'number' && Number.isFinite(v) ? Math.max(a.min, Math.min(a.max, v)) : a.default;
  }
  return out;
}

/** The legato gap a track's instrument slurs within (seconds): its Performance setting, or the usual 0.06. */
export const legatoGapOf = (track: Track): number =>
  track.instrument.type === 'performance' ? (track.instrument.play?.legatoGap ?? 0.06) : 0.06;

/**
 * Whether a Performance instrument hands `a` over into `b` legato, by the notes alone (its voices
 * aside): `b` starts within the gap of `a`'s end, and isn't marked to start a bow of its own.
 */
export function slursInto(a: Note, b: Note, tempo: readonly TempoPoint[], gap: number, offset = 0): boolean {
  if (b.x?.legato === false || b.t <= a.t) return false;
  const end = tickToSeconds(tempo, offset + a.t + a.d);
  const start = tickToSeconds(tempo, offset + b.t);
  return start - end <= gap && start >= tickToSeconds(tempo, offset + a.t) + 1e-6;
}

/**
 * A shape run on some of a track's notes (`pick`): the ops that put what it gives back (one undo
 * step), and each note as it was and as it is now. A note goes back into the region it came from,
 * which grows to hold it (whole grid steps, never before the song's start).
 */
export function shapeOps(
  track: Track,
  pick: (n: Note, r: Region) => boolean,
  shape: NoteShape,
  args: Readonly<Record<string, number>>,
  ctx: ShapeContext,
): { ops: Op[]; changed: Map<Note, Note>; count: number } {
  const picked: { note: Note; region: Region }[] = [];
  for (const r of track.regions)
    if (!r.audio) for (const n of r.notes) if (pick(n, r)) picked.push({ note: n, region: r });
  picked.sort((a, b) => a.region.start + a.note.t - (b.region.start + b.note.t) || a.note.p - b.note.p);
  const changed = new Map<Note, Note>();
  if (!picked.length) return { ops: [], changed, count: 0 };
  const inSong = picked.map((x) => ({ ...x.note, t: x.region.start + x.note.t }));
  const out = shape.run(inSong, args, ctx);
  // each region's notes: the ones not picked as they are, then what came back from its own
  const byRegion = new Map<string, { region: Region; notes: Note[]; start: number; end: number }>();
  const gone = new Set(picked.map((x) => x.note));
  for (const { region } of picked)
    if (!byRegion.has(region.id))
      byRegion.set(region.id, {
        region,
        notes: region.notes.filter((n) => !gone.has(n)),
        start: region.start,
        end: region.start + region.length,
      });
  const placed: { at: number; note: Note; region: string; from: Note }[] = [];
  for (const s of out) {
    const src = picked[s.from];
    if (!src) continue;
    const g = byRegion.get(src.region.id);
    if (!g) continue;
    const at = Math.max(0, Math.round(s.note.t));
    g.start = Math.min(g.start, at);
    g.end = Math.max(g.end, at + s.note.d);
    placed.push({ at, note: s.note, region: src.region.id, from: src.note });
  }
  const ops: Op[] = [];
  let count = 0;
  for (const g of byRegion.values()) {
    const step = Math.max(1, ctx.grid || PPQ / 4);
    const start = g.start < g.region.start ? Math.max(0, Math.floor(g.start / step) * step) : g.region.start;
    const end = Math.max(g.region.start + g.region.length, Math.ceil(g.end / step) * step);
    const shift = g.region.start - start;
    const notes = g.notes.map((n) => (shift ? { ...n, t: n.t + shift } : n));
    for (const p of placed) {
      if (p.region !== g.region.id) continue;
      const note = { ...p.note, t: p.at - start };
      notes.push(note);
      if (!changed.has(p.from)) changed.set(p.from, note);
      count++;
    }
    notes.sort((a, b) => a.t - b.t || a.p - b.p);
    if (start !== g.region.start || end !== g.region.start + g.region.length)
      ops.push({ op: 'updateRegion', track: track.id, region: g.region.id, patch: { start, length: end - start } });
    ops.push({ op: 'setNotes', track: track.id, region: g.region.id, notes });
  }
  return { ops, changed, count };
}

/** Seconds to ticks at a place in the song (a shape's ms and seconds). */
export const ticksFor = (tempo: readonly TempoPoint[], at: number, seconds: number): number =>
  secondsToTick(tempo, tickToSeconds(tempo, at) + seconds) - at;
