/**
 * Shaping a played part's notes: the Piano Roll's Legato and Shape menus (and its ← and →), the
 * agent's `regions` shape action and `holo shape` all run these. Each is a pure function of the notes it's given (and of its
 * seed, where it has a random part): the same notes and the same command give the same result.
 * (Not NOTE_TOOLS: that's the audio Notes view's.)
 */
import {
  barToTick,
  type MeterPoint,
  meterAt,
  type Note,
  type Op,
  PPQ,
  type Region,
  secondsToTick,
  type TempoPoint,
  type Track,
  ticksPerBeat,
  tickToBarBeat,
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
  /** The menu it's in: Legato (how a Performance instrument hands notes over) or Shape; or the keys (← →). */
  group: 'legato' | 'shape' | 'keys';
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

const clampV = (v: number) => Math.max(1, Math.min(127, Math.round(v)));

/** A seed's random numbers in [0, 1), one stream per seed and purpose (mulberry32 over the two). */
function random(seed: number, salt: string): () => number {
  let h = 2166136261 ^ Math.round(seed);
  for (let i = 0; i < salt.length; i++) h = Math.imul(h ^ salt.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED: ShapeArg = { name: 'seed', describe: 'another seed, for another take', default: 1, min: 0, max: 1_000_000 };
const STRUM_MS: ShapeArg = {
  name: 'ms',
  describe: 'between one string and the next, in milliseconds',
  default: 15,
  min: 1,
  max: 200,
};
const DEPTH: ShapeArg = {
  name: 'depth',
  describe: 'how much softer at the quiet end, % of each velocity',
  default: 50,
  min: 0,
  max: 95,
};

/** A chord's notes (those that start together) spread, low to high (`dir` 1) or high to low, each ending where it did. */
function strum(notes: readonly Note[], ms: number, ctx: ShapeContext, dir: 1 | -1): ShapedNote[] {
  const byStart = new Map<number, number[]>();
  notes.forEach((n, i) => {
    byStart.set(n.t, [...(byStart.get(n.t) ?? []), i]);
  });
  const out = notes.map((note, from) => ({ note, from }));
  for (const [t, idx] of byStart) {
    if (idx.length < 2) continue;
    const order = idx.slice().sort((a, b) => ((notes[a] as Note).p - (notes[b] as Note).p) * dir || a - b);
    const step = ticksFor(ctx.tempo, t, ms / 1000);
    order.forEach((i, k) => {
      const n = notes[i] as Note;
      const late = Math.min(Math.round(step * k), n.d - 1);
      out[i] = { note: { ...n, t: n.t + late, d: n.d - late }, from: i };
    });
  }
  return out;
}

/** Velocities scaled along the notes' span: from (1 − depth) up to as they were (`up`), or down to it. */
function ramp(notes: readonly Note[], depth: number, up: boolean): ShapedNote[] {
  const first = Math.min(...notes.map((n) => n.t));
  const last = Math.max(...notes.map((n) => n.t));
  const span = Math.max(1, last - first);
  const k = Math.max(0, Math.min(0.95, depth / 100));
  return same(notes, (n) => {
    const u = last > first ? (n.t - first) / span : 1;
    const f = up ? 1 - k * (1 - u) : 1 - k * u;
    return { ...n, v: clampV(n.v * f) };
  });
}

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
  {
    id: 'length-to-next',
    name: 'Legato (length to next)',
    group: 'shape',
    describe: 'Each note lasts until the next note starts (a chord’s notes until the next chord).',
    args: [],
    run(notes) {
      const next = nextOnsets(notes);
      return same(notes, (n, i) => {
        const to = next[i];
        return to !== null && to !== undefined ? { ...n, d: to - n.t } : n;
      });
    },
  },
  {
    id: 'staccato',
    name: 'Staccato',
    group: 'shape',
    describe: 'Each note half as long (as the score plays a staccato).',
    args: [],
    run(notes) {
      return same(notes, (n) => ({ ...n, d: Math.max(1, Math.round(n.d * 0.5)) }));
    },
  },
  {
    id: 'set-length',
    name: 'Set length',
    group: 'shape',
    describe: 'Each note the same length: the grid’s step, or a length given.',
    args: [
      {
        name: 'ticks',
        describe: 'the length in ticks (960 a quarter; 0: the grid’s step)',
        default: 0,
        min: 0,
        max: PPQ * 16,
      },
    ],
    run(notes, args, ctx) {
      const d = Math.max(1, Math.round((args.ticks ?? 0) || ctx.grid || PPQ / 4));
      return same(notes, (n) => ({ ...n, d }));
    },
  },
  {
    id: 'humanize-timing',
    name: 'Humanize timing',
    group: 'shape',
    describe:
      'Starts moved a little either way, at random, the same each time for a seed; notes on the beat moved half as far.',
    args: [{ name: 'ms', describe: 'how far at most, in milliseconds', default: 10, min: 0, max: 100 }, SEED],
    run(notes, args, ctx) {
      const r = random(args.seed ?? 1, 'timing');
      return same(notes, (n) => {
        const beat = ticksPerBeat(meterAt(ctx.meter, n.t));
        const onBeat = (n.t - barToTick(ctx.meter, tickToBarBeat(ctx.meter, n.t).bar)) % beat === 0;
        const ms = (r() * 2 - 1) * (args.ms ?? 0) * (onBeat ? 0.5 : 1);
        const t = Math.max(0, n.t + Math.round(ticksFor(ctx.tempo, n.t, ms / 1000)));
        return { ...n, t };
      });
    },
  },
  {
    id: 'humanize-velocity',
    name: 'Humanize velocity',
    group: 'shape',
    describe: 'Velocities moved a little either way, at random, the same each time for a seed.',
    args: [{ name: 'by', describe: 'how far at most, in velocity steps', default: 8, min: 0, max: 64 }, SEED],
    run(notes, args) {
      const r = random(args.seed ?? 1, 'velocity');
      return same(notes, (n) => ({ ...n, v: clampV(n.v + Math.round((r() * 2 - 1) * (args.by ?? 0))) }));
    },
  },
  {
    id: 'strum-up',
    name: 'Strum up',
    group: 'shape',
    describe:
      'A chord’s notes spread from the lowest up (guitars, harps, pizzicato chords), each still ending where it did.',
    args: [STRUM_MS],
    run: (notes, args, ctx) => strum(notes, args.ms ?? 0, ctx, 1),
  },
  {
    id: 'strum-down',
    name: 'Strum down',
    group: 'shape',
    describe: 'A chord’s notes spread from the highest down, each still ending where it did.',
    args: [STRUM_MS],
    run: (notes, args, ctx) => strum(notes, args.ms ?? 0, ctx, -1),
  },
  {
    id: 'flam',
    name: 'Flam',
    group: 'shape',
    describe: 'A soft grace hit just before each note (drums).',
    args: [{ name: 'ms', describe: 'how long before the note, in milliseconds', default: 30, min: 5, max: 120 }],
    run(notes, args, ctx) {
      const out: ShapedNote[] = [];
      notes.forEach((n, i) => {
        const lead = Math.max(1, Math.round(ticksFor(ctx.tempo, Math.max(0, n.t - 1), (args.ms ?? 0) / 1000)));
        const t = Math.max(0, n.t - lead);
        if (t < n.t)
          out.push({ note: { t, d: Math.max(1, Math.min(n.d, n.t - t)), p: n.p, v: clampV(n.v * 0.55) }, from: i });
        out.push({ note: n, from: i });
      });
      return out;
    },
  },
  {
    id: 'swell',
    name: 'Swell',
    group: 'shape',
    describe: 'Velocities rise across the notes (a crescendo): the first this much softer, the last as it was.',
    args: [DEPTH],
    run: (notes, args) => ramp(notes, args.depth ?? 0, true),
  },
  {
    id: 'fade',
    name: 'Fade',
    group: 'shape',
    describe: 'Velocities fall across the notes (a diminuendo): the first as it was, the last this much softer.',
    args: [DEPTH],
    run: (notes, args) => ramp(notes, args.depth ?? 0, false),
  },
  {
    id: 'remove-overlaps',
    name: 'Remove overlaps',
    group: 'shape',
    describe: 'A note that runs into the next of the same pitch ends where that one starts.',
    args: [],
    run(notes) {
      const nextSame = notes.map((n, i) => notes.slice(i + 1).find((m) => m.p === n.p && m.t > n.t)?.t ?? null);
      return same(notes, (n, i) => {
        const to = nextSame[i];
        return to !== null && to !== undefined && n.t + n.d > to ? { ...n, d: Math.max(1, to - n.t) } : n;
      });
    },
  },
  {
    id: 'join',
    name: 'Join',
    group: 'shape',
    describe: 'Notes of the same pitch that touch (or run into each other) become one.',
    args: [],
    run(notes) {
      const out: ShapedNote[] = [];
      const open = new Map<number, ShapedNote>();
      notes.forEach((n, i) => {
        const held = open.get(n.p);
        if (held && n.t <= held.note.t + held.note.d) {
          held.note = { ...held.note, d: Math.max(held.note.d, n.t + n.d - held.note.t) };
          return;
        }
        const s = { note: n, from: i };
        open.set(n.p, s);
        out.push(s);
      });
      return out;
    },
  },
  {
    id: 'nudge',
    name: 'Nudge',
    group: 'keys',
    describe: 'The notes moved later (or earlier, less than 0) by a number of ticks (the Piano Roll’s ← and →).',
    args: [
      {
        name: 'ticks',
        describe: 'how far, in ticks (960 a quarter; less than 0 earlier)',
        default: 0,
        min: -PPQ * 64,
        max: PPQ * 64,
      },
    ],
    run(notes, args, ctx) {
      const by = Math.round((args.ticks ?? 0) || ctx.grid || 0);
      const first = Math.min(...notes.map((n) => n.t));
      const shift = Math.max(-first, by);
      return same(notes, (n) => ({ ...n, t: n.t + shift }));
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
