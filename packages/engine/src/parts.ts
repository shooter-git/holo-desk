/**
 * Planned parts: tracks whose instrument plays a whole part at once (a Performance instrument, Glass),
 * planned where the song is compiled and handed to the audio thread as voices to start at their frames.
 */
import {
  type Articulation,
  type Note,
  type PerformancePlay,
  type Project,
  soundingInstrument,
  type Track,
} from '@holo/session';
import { cutGlassLine, type GlassLinePlan, type GlassPlan, planGlass, planGlassLine } from './glass.ts';
import { type NotePlan, type PerfCurve, type PerfInstrument, type PerfNote, planPart } from './performance.ts';
import type { TempoSegment } from './protocol.ts';

/** A pack's Performance data (in its instrument manifest): the instrument and its samples' files. */
export interface PerformanceManifest extends Omit<PerfInstrument, 'name' | 'rows'> {
  rows: PerfInstrument['rows'];
  /** The files the rows' `sample` indexes name (relative to the pack's samples). */
  files: string[];
}

export type PartPlans =
  | { kind: 'performance'; key: string; notes: NotePlan[] }
  | { kind: 'glass'; glass: GlassPlan[]; lines: GlassLinePlan[] };

/** What of a track its part is planned from. */
type PartOf = Pick<Track, 'instrument' | 'regions' | 'articulations'>;

export function isPlanned(t: Pick<Track, 'instrument'>): boolean {
  return t.instrument.type === 'performance' || t.instrument.type === 'glass';
}

/**
 * How a note was performed when its creation made it: its start and length in seconds, its
 * velocity (0–1), its pitch as the creation names it, and its place in the creation's list. Kept on
 * the note (`x.perf`) for as long as the note is where the creation put it (`tick`, `len`, `vel`).
 */
interface Performed {
  t: number;
  d: number;
  v: number;
  p?: number;
  i?: number;
  tick: number;
  len: number;
  vel: number;
}

/**
 * The furthest off its written place a note counts as played there (seconds): a player's timing. Further
 * off (the song's tempo has changed since), its place is where it's played.
 */
const OFF_BEAT = 0.1;

function performed(n: Note, tick: number): Performed | null {
  const x = n.x?.perf as Performed | undefined;
  if (!x || typeof x !== 'object') return null;
  if (x.tick !== tick || x.len !== n.d || x.vel !== n.v) return null;
  return x;
}

/** The part's notes in seconds, as performed where a creation says, in the creation's order. */
export function partNotes(track: PartOf, segments: readonly TempoSegment[], sr: number): PerfNote[] {
  return partItems(track, segments, sr).map((o) => o.n);
}

/** The part's notes (partNotes), each with the articulation it names. */
function partItems(track: PartOf, segments: readonly TempoSegment[], sr: number): { n: PerfNote; art?: string }[] {
  const sec = (tick: number) => tickToFrameOf(segments, tick) / sr;
  const out: { n: PerfNote; i: number; art?: string }[] = [];
  let k = 0;
  for (const r of track.regions) {
    if (r.muted) continue;
    const end = r.start + r.length;
    for (const n of r.notes) {
      const tick = r.start + n.t;
      if (tick >= end) continue;
      const perf = performed(n, tick);
      const { perf: _, ...extras } = n.x ?? {};
      const note: PerfNote = perf
        ? {
            t: perf.t,
            ...(Math.abs(perf.t - sec(tick)) < OFF_BEAT ? { on: sec(tick) } : {}),
            d: perf.d,
            p: perf.p ?? n.p,
            v: perf.v,
            x: extras,
          }
        : {
            t: sec(tick),
            d: sec(Math.min(end, tick + n.d)) - sec(tick),
            p: n.p,
            v: Math.min(1, Math.max(0, n.v / 127)),
            x: extras,
          };
      out.push(n.art ? { n: note, i: perf?.i ?? 1e9 + k, art: n.art } : { n: note, i: perf?.i ?? 1e9 + k });
      k++;
    }
  }
  return out.sort((a, b) => a.i - b.i);
}

/**
 * The articulations a Performance part's notes play on: those of the track's list that a note names
 * (in a region that plays) and that are Performance instruments themselves. A note on any other
 * plays on the track's own instrument, as on any track.
 */
export function partArticulations(track: PartOf): Articulation[] {
  if (track.instrument.type !== 'performance' || !track.articulations.length) return [];
  const named = new Set<string>();
  for (const r of track.regions) if (!r.muted) for (const n of r.notes) if (n.art) named.add(n.art);
  return track.articulations.filter((a) => named.has(a.id) && a.instrument.type === 'performance');
}

/**
 * Notes split by articulation, each played as a part of its own: where the articulation changes, the
 * note after it starts with a fresh attack (legato is never handed over across a change). A note
 * whose articulation follows notes on another since its own articulation's last note is that one.
 */
function freshAfterChanges(groups: PerfNote[][]): PerfNote[][] {
  const onsets: { t: number; g: number; i: number }[] = [];
  groups.forEach((notes, g) => {
    notes.forEach((n, i) => {
      onsets.push({ t: round3(n.t), g, i });
    });
  });
  onsets.sort((a, b) => a.t - b.t);
  const last = groups.map(() => Number.NEGATIVE_INFINITY);
  const fresh = groups.map((notes) => new Array<boolean>(notes.length).fill(false));
  for (let k = 0; k < onsets.length; ) {
    // notes that start together are a chord: none of them is a change for another
    let end = k;
    while (end < onsets.length && (onsets[end] as { t: number }).t === (onsets[k] as { t: number }).t) end++;
    for (let j = k; j < end; j++) {
      const o = onsets[j] as { t: number; g: number; i: number };
      const mine = last[o.g] as number;
      let other = Number.NEGATIVE_INFINITY;
      for (let h = 0; h < last.length; h++) if (h !== o.g) other = Math.max(other, last[h] as number);
      if (mine > Number.NEGATIVE_INFINITY && other > mine) (fresh[o.g] as boolean[])[o.i] = true;
    }
    for (let j = k; j < end; j++) {
      const o = onsets[j] as { t: number; g: number };
      last[o.g] = o.t;
    }
    k = end;
  }
  return groups.map((notes, g) =>
    notes.map((n, i) => ((fresh[g] as boolean[])[i] ? { ...n, x: { ...(n.x ?? {}), legato: false } } : n)),
  );
}

const round3 = (t: number) => Math.round(t * 1000) / 1000;

function tickToFrameOf(segments: readonly TempoSegment[], tick: number): number {
  let seg = segments[0] as TempoSegment;
  for (const s of segments) {
    if (s.tick > tick) break;
    seg = s;
  }
  return seg.frame + (tick - seg.tick) * seg.framesPerTick;
}

/**
 * Plan a track's part, or null when its instrument isn't planned (or its data isn't at hand). A
 * Performance part's notes on its articulations (partArticulations) play as parts of their own, on
 * each articulation's instrument, when `arts` has its data (by articulation id); without, on the
 * track's own.
 */
export function planTrack(
  track: PartOf,
  project: Pick<Project, 'performance'>,
  segments: readonly TempoSegment[],
  sr: number,
  perf?: PerformanceManifest,
  arts?: ReadonlyMap<string, PerformanceManifest>,
): PartPlans | null {
  // (dynamics switched off aren't played: each note is as hard as its velocity)
  const inst = soundingInstrument(track.instrument);
  const items = partItems(track, segments, sr);
  const notes = items.map((o) => o.n);
  if (inst.type === 'glass') {
    const o = inst.options ?? {};
    return inst.line
      ? { kind: 'glass', glass: [], lines: planGlassLine(notes, o, sr) }
      : { kind: 'glass', glass: planGlass(notes, o, sr), lines: [] };
  }
  if (inst.type !== 'performance' || !perf) return null;
  const play = inst.play ?? {};
  const sec = (tick: number) => tickToFrameOf(segments, tick) / sr;
  const dyn: PerfCurve | undefined = play.dyn?.length
    ? { t: play.dyn.map(([t]) => sec(t)), v: play.dyn.map(([, v]) => v) }
    : undefined;
  const key = `${inst.pack}/${inst.name}`;
  const plan = (data: PerformanceManifest, name: string, part: PerfNote[], extra?: PerformancePlay): NotePlan[] => {
    // unpitched instruments take no pitch (the creation plays them as pitch 0)
    const pitched = data.rows.some((r) => r.midi !== null);
    return planPart(
      { ...data, name },
      pitched ? part : part.map((n) => ({ ...n, p: 0 })),
      { ...play, ...extra, seed: extra?.seed ?? play.seed ?? 0, dyn },
      sr,
      project.performance?.kernelCuts,
    );
  };
  // the articulations its notes play on, with their data at hand
  const playing = partArticulations(track).filter((a) => arts?.has(a.id));
  const index = new Map(playing.map((a, i) => [a.id, i + 1]));
  const groups: PerfNote[][] = [[], ...playing.map(() => [])];
  for (const o of items) (groups[(o.art && index.get(o.art)) || 0] as PerfNote[]).push(o.n);
  if (groups.every((g, i) => i === 0 || !g.length))
    return { kind: 'performance', key, notes: plan(perf, inst.name, notes) };
  const parts = freshAfterChanges(groups);
  const out = plan(perf, inst.name, parts[0] as PerfNote[]);
  playing.forEach((a, i) => {
    const part = parts[i + 1] as PerfNote[];
    const ai = a.instrument;
    const data = arts?.get(a.id);
    if (!part.length || !data || ai.type !== 'performance') return;
    const artKey = `${ai.pack}/${ai.name}`;
    for (const p of plan(data, ai.name, part, ai.play)) out.push(artKey === key ? p : { ...p, key: artKey });
  });
  return { kind: 'performance', key, notes: out };
}

/**
 * What of a part's plans is written from one frame of the song to before another: a render's notes (the
 * later bows of a long one with it, wherever they start), and no others. `around`: a loop's, as a cycle
 * plays it live: each bow by where it starts, and those of a note written in the loop that is held over its
 * end, which go on into its start for up to a turn. Both frames are rounded, and a note's own: one apart is
 * the same place.
 */
export function partWithin(plans: PartPlans, start: number, end: number, sr: number, around = false): PartPlans {
  const within = (on: number) => on >= start - 1 && on < end - 1;
  if (plans.kind === 'performance')
    return {
      ...plans,
      notes: plans.notes.filter((p) => {
        const on = p.on ?? p.at;
        if (!around || p.bowOf === undefined) return within(p.bowOf ?? on);
        return within(on) || (within(p.bowOf) && on < p.bowOf + (end - start) - 1);
      }),
    };
  return {
    ...plans,
    glass: plans.glass.filter((p) => within(p.on ?? p.at)),
    lines: plans.lines.flatMap((p) => cutGlassLine(p, sr, within) ?? []),
  };
}

/** A loop's plans: anything that starts before the loop (an early attack) comes around at its end. */
export function wrapPlans(plans: PartPlans, start: number, end: number): PartPlans {
  const turn = end - start;
  const wrap = <T extends { at: number }>(p: T): T =>
    p.at >= start && p.at < end ? p : { ...p, at: start + ((((p.at - start) % turn) + turn) % turn) };
  if (plans.kind === 'performance') return { ...plans, notes: plans.notes.map(wrap) };
  return { ...plans, glass: plans.glass.map(wrap), lines: plans.lines.map(wrap) };
}

/** Where the part's last voice ends (frames). */
export function partReach(plans: PartPlans): number {
  let end = 0;
  if (plans.kind === 'performance') for (const p of plans.notes) end = Math.max(end, p.at + p.length);
  else {
    for (const p of plans.glass) end = Math.max(end, p.at + p.n);
    for (const p of plans.lines) end = Math.max(end, p.at + p.n);
  }
  return end;
}

/**
 * How many of the part's voices sound at once for a good part of the song (`length` frames): as many
 * as sound together for at least a quarter of it. A part busy throughout counts its usual chord; one
 * that only now and then plays a run, next to none.
 */
export function partVoices(plans: PartPlans, length: number, share = 0.25): number {
  const spans: [number, number][] =
    plans.kind === 'performance'
      ? plans.notes.map((p) => [p.at, p.length])
      : [
          ...plans.glass.map((p): [number, number] => [p.at, p.n]),
          ...plans.lines.map((p): [number, number] => [p.at, p.n]),
        ];
  const edges: [number, number][] = [];
  for (const [at, n] of spans) if (n > 0) edges.push([at, 1], [at + n, -1]);
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // frames spent with each count of voices sounding
  const time = new Map<number, number>();
  let count = 0;
  let last = 0;
  for (const [at, d] of edges) {
    if (count > 0 && at > last) time.set(count, (time.get(count) ?? 0) + (at - last));
    count += d;
    last = at;
  }
  let left = Math.max(1, length) * share;
  for (const c of [...time.keys()].sort((a, b) => b - a)) {
    left -= time.get(c) as number;
    if (left <= 0) return c;
  }
  return 0;
}

/** The sample files a performance part's plans play of an instrument ("pack/name": the part's own by default). */
export function partSamples(plans: PartPlans, key?: string): number[] {
  if (plans.kind !== 'performance') return [];
  const of = key ?? plans.key;
  return [...new Set(plans.notes.filter((p) => (p.key ?? plans.key) === of).map((p) => p.row.sample))];
}

/** The instruments a performance part's plans play ("pack/name"): its own first, then its articulations'. */
export function partInstruments(plans: PartPlans): string[] {
  if (plans.kind !== 'performance') return [];
  return [...new Set([plans.key, ...plans.notes.map((p) => p.key ?? plans.key)])];
}
