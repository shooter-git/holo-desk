/**
 * The song's tempo and meter changes, as the control bar, the Score, the agent and the `holo` command
 * make them. Every change of tempo is made here: the written points are kept in order, and the steps
 * a gradual change (rit., accel.) or a fermata plays as (`gen` points, `bakeTempo`) are made afresh in
 * the same change. Everything that plays tempo steps (playback, bounces, the clock, bar numbers, HO[LO]
 * Remote) then plays them as written, and a song with no ramps and no fermatas gets no such steps.
 */
import { bakeTempo, rampOf, writtenTempo } from '@holo/score/bake';
import {
  bpmAt,
  describeProject,
  formatBarBeat,
  type MeterPoint,
  meterAt,
  type Op,
  onBarLine,
  type Project,
  type TempoPoint,
  ticksPerBar,
  tickToBarBeat,
} from '@holo/session';
import { keepRecordingsOps } from './refit.ts';

export { rampOf, writtenTempo };

/** The tempos the studio's controls take, in quarter notes a minute. */
export const BPM_MIN = 20;
export const BPM_MAX = 400;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Written points as they're kept: in order, one per tick (the later given wins), a ramp only where it
 * ends after its point, and no later than the next one (cut there, at the tempo it had reached).
 */
export function cleanTempo(points: readonly TempoPoint[]): TempoPoint[] {
  const byTick = new Map<number, TempoPoint>();
  for (const p of points) if (!p.gen) byTick.set(p.tick, p);
  const list = [...byTick.values()].sort((a, b) => a.tick - b.tick);
  if (!list.length) list.push({ tick: 0, bpm: 120 });
  return list.map((p, i) => {
    const next = list[i + 1];
    if (p.ramp === undefined || p.ramp <= p.tick) {
      if (p.ramp === undefined && p.to === undefined) return p;
      const { ramp: _, to: __, ...step } = p;
      return step;
    }
    const to = p.to ?? p.bpm;
    if (!next || next.tick >= p.ramp) return p.to === undefined ? { ...p, to } : p;
    return { ...p, ramp: next.tick, to: round2(p.bpm + ((to - p.bpm) * (next.tick - p.tick)) / (p.ramp - p.tick)) };
  });
}

/** The song's tempo as it plays: the written points given (its own by default), with fresh steps for its ramps and fermatas. */
export function bakedTempo(
  project: Pick<Project, 'tempo' | 'tracks'>,
  written: readonly TempoPoint[] = project.tempo,
): TempoPoint[] {
  return bakeTempo({ tempo: cleanTempo(written), tracks: project.tracks });
}

/** Meter points as they're kept: in order, one per tick (the later given wins), a pickup only on the first while it fits in its bar. */
export function cleanMeter(meter: readonly MeterPoint[]): MeterPoint[] {
  const byTick = new Map<number, MeterPoint>();
  for (const m of meter) byTick.set(m.tick, m);
  const list = [...byTick.values()].sort((a, b) => a.tick - b.tick);
  if (!list.length) list.push({ tick: 0, num: 4, den: 4 });
  return list.map((m, i) => {
    if (m.pickup === undefined || (i === 0 && m.pickup > 0 && m.pickup < ticksPerBar(m))) return m;
    const { pickup: _, ...rest } = m;
    return rest;
  });
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The change that brings a song's tempo and meter up to date (the steps of its ramps and fermatas
 * made afresh, its points in order), or null when they are. The studio adds it to any change that
 * leaves them out of date (notes given a fermata, raw operations), and makes it quietly as a song
 * opens. A song with no ramps or fermatas, its points in order, never needs it.
 */
export function tempoUpToDate(project: Pick<Project, 'tempo' | 'meter' | 'tracks'>): Op | null {
  const tempo = bakedTempo(project);
  const meter = cleanMeter(project.meter);
  const patch: { tempo?: TempoPoint[]; meter?: MeterPoint[] } = {};
  if (!sameList(tempo, project.tempo)) patch.tempo = tempo;
  if (!sameList(meter, project.meter)) patch.meter = meter;
  return patch.tempo || patch.meter ? { op: 'setProject', patch } : null;
}

/** The song with its tempo and meter brought up to date (the same song when they are). */
export function withTempoUpToDate<P extends Project>(project: P): P {
  const op = tempoUpToDate(project);
  if (op?.op !== 'setProject') return project;
  return { ...project, ...op.patch };
}

/** Whether recordings stay where they sound (`keep`) or move with the bars, as before. */
export type RecordingsFollow = 'keep' | 'move';

/**
 * The change that gives the song these written tempo points: the points kept in order, the steps of
 * their ramps (and of the song's fermatas) made afresh, and with `recordings: 'keep'` each audio
 * region (stretch 1) keeping its time in seconds, all in one change.
 */
export function tempoOps(
  project: Project,
  written: readonly TempoPoint[],
  { recordings = 'move' }: { recordings?: RecordingsFollow } = {},
): Op[] {
  const tempo = bakedTempo(project, written);
  const ops: Op[] = [{ op: 'setProject', patch: { tempo } }];
  if (recordings === 'keep') ops.push(...keepRecordingsOps(project, bakedTempo(project), tempo));
  return ops;
}

/** The written point in force at a tick (the last at or before it), and its place among them. */
export function tempoPointAt(project: Pick<Project, 'tempo'>, tick: number): { point: TempoPoint; index: number } {
  const written = cleanTempo(project.tempo);
  let index = 0;
  written.forEach((p, i) => {
    if (p.tick <= tick) index = i;
  });
  return { point: written[index] as TempoPoint, index };
}

/** What a written point says: its tempo, words, metronome mark and gradual change (null takes one away). */
export interface TempoMark {
  bpm?: number;
  /** "Allegro", "rit.", "a tempo"; null or "" takes them away. */
  text?: string | null;
  /** Show the metronome mark (♩ = 120) on the score. */
  mm?: boolean;
  /** A gradual change to `to` bpm, ending at the tick `end`; null makes it a step. */
  ramp?: { end: number; to: number } | null;
}

/**
 * The written points with one set at a tick: the one there changed (what isn't said kept), or a new
 * one added (at the tempo playing there, unless said).
 */
export function withTempoAt(project: Pick<Project, 'tempo'>, tick: number, mark: TempoMark): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  const at = Math.max(0, Math.round(tick));
  const was = written.find((p) => p.tick === at);
  // (a new one at the tempo playing there, a ramp's step included)
  const playing = [...project.tempo].sort((a, b) => a.tick - b.tick);
  const point: TempoPoint = was ? { ...was } : { tick: at, bpm: bpmAt(playing, at) };
  if (mark.bpm !== undefined) point.bpm = round2(mark.bpm);
  if (mark.text !== undefined) {
    const words = mark.text?.trim();
    if (words) point.text = words.slice(0, 60);
    else delete point.text;
  }
  if (mark.mm !== undefined) {
    if (mark.mm) point.mm = true;
    else delete point.mm;
  }
  if (mark.ramp === null) {
    delete point.ramp;
    delete point.to;
  } else if (mark.ramp) {
    point.ramp = Math.round(mark.ramp.end);
    point.to = round2(mark.ramp.to);
  }
  return cleanTempo([...written.filter((p) => p.tick !== at), point]);
}

/** The written points without the one at a tick (the first stays: a song always has a tempo). */
export function withoutTempoAt(project: Pick<Project, 'tempo'>, tick: number): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  if (tick <= 0) return written;
  return written.filter((p) => p.tick !== tick);
}

/**
 * The written points with the one at `from` moved to `to` (its gradual change moved with it, the
 * same length). The first point stays at the start of the song; a point moved onto another replaces
 * it.
 */
export function withTempoMoved(project: Pick<Project, 'tempo'>, from: number, to: number): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  const was = written.find((p) => p.tick === from);
  if (!was || from === 0) return written;
  const at = Math.max(1, Math.round(to));
  const moved: TempoPoint = { ...was, tick: at };
  if (was.ramp !== undefined) moved.ramp = at + (was.ramp - was.tick);
  return cleanTempo([...written.filter((p) => p.tick !== from && p.tick !== at), moved]);
}

/** The gradual change a tick is inside, if any: the written point it starts at, where it ends and what it reaches. */
export function rampAt(
  project: Pick<Project, 'tempo'>,
  tick: number,
): { point: TempoPoint; end: number; to: number; slower: boolean } | null {
  const written = writtenTempo(project.tempo);
  for (let i = written.length - 1; i >= 0; i--) {
    const p = written[i] as TempoPoint;
    if (p.tick > tick) continue;
    const ramp = rampOf(written, i);
    if (!ramp || tick >= ramp.end) return null;
    return { point: p, ...ramp, slower: ramp.to < p.bpm };
  }
  return null;
}

/** A song's gradual changes: where each starts and ends, and the tempos it goes between. */
export function rampsOf(
  project: Pick<Project, 'tempo'>,
): { from: number; end: number; bpm: number; to: number; text?: string }[] {
  const written = writtenTempo(project.tempo);
  const out: { from: number; end: number; bpm: number; to: number; text?: string }[] = [];
  written.forEach((p, i) => {
    const ramp = rampOf(written, i);
    if (ramp) out.push({ from: p.tick, end: ramp.end, bpm: p.bpm, to: ramp.to, ...(p.text ? { text: p.text } : {}) });
  });
  return out;
}

/** The tempo playing just before a written point: where the one before it stays, or arrives. */
function tempoBefore(written: readonly TempoPoint[], i: number): number | null {
  const before = written[i - 1];
  if (!before) return null;
  return rampOf(written, i - 1)?.to ?? before.bpm;
}

/**
 * The written points with the change at `tick` made gradual, arriving where it was going at `end`
 * (the next change at the latest), from the tempo playing before it: what dragging the handle at a
 * change's right end does. At its own tick or before, it's a step again, at the tempo it arrived at.
 */
export function withRampTo(project: Pick<Project, 'tempo'>, tick: number, end: number): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  const i = written.findIndex((p) => p.tick === tick);
  const p = written[i];
  if (!p) return written;
  const ramp = rampOf(written, i);
  const target = ramp ? ramp.to : p.bpm;
  const next = written[i + 1];
  const until = Math.round(next ? Math.min(end, next.tick) : end);
  if (until <= tick) return ramp ? withTempoAt(project, tick, { bpm: target, ramp: null }) : written;
  const from = ramp ? p.bpm : (tempoBefore(written, i) ?? p.bpm);
  return withTempoAt(project, tick, { bpm: from, ramp: { end: until, to: target } });
}

/** Tempo words and the tempo each usually means, as the Score's palette writes them. */
export const TEMPO_WORDS: readonly (readonly [string, number])[] = [
  ['Largo', 50],
  ['Adagio', 70],
  ['Andante', 92],
  ['Moderato', 112],
  ['Allegro', 132],
  ['Vivace', 160],
  ['Presto', 180],
];

/**
 * A rit. (or accel.) written at a tick: a gradual change from the tempo playing there to three
 * quarters of it (five quarters for an accel.), over two bars or as far as the next change.
 */
export function withRampWords(
  project: Pick<Project, 'tempo' | 'meter'>,
  tick: number,
  words: 'rit.' | 'accel.',
): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  const playing = bpmAt(
    [...project.tempo].sort((a, b) => a.tick - b.tick),
    tick,
  );
  const next = written.find((p) => p.tick > tick);
  const twoBars = tick + 2 * ticksPerBar(meterAt(project.meter, tick));
  const end = next ? Math.min(next.tick, twoBars) : twoBars;
  const to = Math.max(BPM_MIN, Math.min(BPM_MAX, playing * (words === 'rit.' ? 0.75 : 1.25)));
  return withTempoAt(project, tick, { bpm: playing, text: words, ramp: { end, to: Math.round(to) } });
}

/** "a tempo" written at a tick: back to the tempo before the last gradual change before it. */
export function withATempo(project: Pick<Project, 'tempo'>, tick: number): TempoPoint[] {
  const written = cleanTempo(project.tempo);
  let back = written[0]?.bpm ?? 120;
  written.forEach((p, i) => {
    if (p.tick < tick && rampOf(written, i)) back = tempoBefore(written, i) ?? p.bpm;
  });
  return withTempoAt(project, tick, { bpm: back, text: 'a tempo', ramp: null });
}

// ---- meter ----

/** A time signature as people write it: "3/4", "7/8 (2+2+3)". */
export const meterText = (m: Pick<MeterPoint, 'num' | 'den' | 'groups'>): string =>
  `${m.num}/${m.den}${m.groups?.length ? ` (${m.groups.join('+')})` : ''}`;

/** A time signature as people write it ("3/4", "6/8", "7/8 2+2+3", "7/8 (2+2+3)"), or why it isn't one. */
export function parseMeter(text: string): Pick<MeterPoint, 'num' | 'den' | 'groups'> {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*(?:\(?\s*(\d+(?:\s*\+\s*\d+)+)\s*\)?)?\s*$/.exec(text);
  const said = { num: Number(m?.[1]), den: Number(m?.[2]) };
  if (!m || meterProblem(said))
    throw new Error(`"${text}" isn't a time signature: use e.g. "3/4", "6/8" or "7/8 2+2+3"`);
  if (!m[3]) return said;
  const out = { ...said, groups: m[3].split('+').map((g) => Number(g.trim())) };
  const problem = meterProblem(out);
  if (problem) throw new Error(problem);
  return out;
}

/** What's wrong with a time signature (its grouping in eighths adding up to the bar), or null. */
export function meterProblem(m: Pick<MeterPoint, 'num' | 'den' | 'groups'>): string | null {
  if (!Number.isInteger(m.num) || m.num < 1 || m.num > 32) return 'A bar has 1 to 32 beats';
  if (![1, 2, 4, 8, 16, 32].includes(m.den)) return 'The beat is a 1, 2, 4, 8, 16 or 32';
  if (m.groups?.length) {
    const eighths = (m.num * 8) / m.den;
    if (m.groups.some((g) => !Number.isInteger(g) || g < 1) || m.groups.reduce((a, b) => a + b, 0) !== eighths)
      return `The groups of ${m.num}/${m.den} are eighth notes and add up to ${eighths}`;
  }
  return null;
}

/**
 * The meter points with a time signature from a bar line on: the one there changed, or a new one
 * added. The first keeps its pickup while it still fits in the bar. A tick off a bar line is refused.
 */
export function withMeterAt(
  project: Pick<Project, 'meter'>,
  tick: number,
  m: Pick<MeterPoint, 'num' | 'den' | 'groups'>,
): MeterPoint[] {
  const problem = meterProblem(m);
  if (problem) throw new Error(problem);
  const meter = cleanMeter(project.meter);
  if (!onBarLine(meter, tick)) {
    const bar = tickToBarBeat(meter, tick).bar;
    throw new Error(`A time signature changes on a bar line: bar ${bar} or ${bar + 1}`);
  }
  const was = meter.find((x) => x.tick === tick);
  const point: MeterPoint = { tick, num: m.num, den: m.den, ...(m.groups?.length ? { groups: [...m.groups] } : {}) };
  if (tick === 0 && was?.pickup) point.pickup = was.pickup;
  return cleanMeter([...meter.filter((x) => x.tick !== tick), point]);
}

/** The meter points without the change at a tick (the first stays). */
export function withoutMeterAt(project: Pick<Project, 'meter'>, tick: number): MeterPoint[] {
  const meter = cleanMeter(project.meter);
  return tick <= 0 ? meter : meter.filter((m) => m.tick !== tick);
}

/** The change that gives the song these meter points, kept in order. */
export function meterOps(meter: readonly MeterPoint[]): Op[] {
  return [{ op: 'setProject', patch: { meter: cleanMeter(meter) } }];
}

// ---- the song as text ----

/** Where a change is, as a bar ("31") or, off a bar line, a bar and beat ("31.3"). */
function barText(meter: readonly MeterPoint[], tick: number): string {
  const p = tickToBarBeat(meter, tick);
  return p.beat === 1 && p.div === 1 && p.tick === 0 ? String(p.bar) : `${p.bar}.${p.beat}`;
}

/** A song's gradual changes and time signature changes, a line each: "rit. from bar 31 to 33, 96 → 72". */
export function tempoChangeLines(project: Pick<Project, 'tempo' | 'meter'>): string[] {
  const lines = rampsOf(project).map(
    (r) =>
      `${r.text ?? (r.to < r.bpm ? 'rit.' : 'accel.')} from bar ${barText(project.meter, r.from)} to ${barText(project.meter, r.end)}, ${r.bpm} → ${r.to}`,
  );
  const meters = project.meter.filter((m) => m.tick > 0);
  if (meters.length)
    lines.push(
      `time signature changes: ${meters.map((m) => `${meterText(m)} at bar ${barText(project.meter, m.tick)}`).join(', ')}`,
    );
  return lines;
}

/**
 * The song as text (`describeProject`), its tempo as written: the steps of its ramps and fermatas left
 * out of the list of tempos, then a line for each gradual change and one for the time signature
 * changes, with their bars. The same text as before for a song with none of them.
 */
export function describeSong(project: Project): string {
  const text = describeProject(project);
  const extra = tempoChangeLines(project);
  const steps = project.tempo.some((p) => p.gen);
  if (!steps && !extra.length) return text;
  const lines = text.split('\n');
  const list = (points: readonly TempoPoint[]) =>
    points.map((t) => `${t.bpm} bpm at ${formatBarBeat(project.meter, t.tick)}`).join(', ');
  if (steps && lines[1] !== undefined)
    lines[1] = lines[1].replace(`  ${list(project.tempo)}; `, `  ${list(writtenTempo(project.tempo))}; `);
  lines.splice(2, 0, ...extra.map((l) => `  ${l}`));
  return lines.join('\n');
}
