/**
 * The bars of the timeline, each in its own time signature: where the editors draw their grid and
 * ruler, and what a drag snaps to. A 2/4 bar has two beats in the tracks, the Piano Roll, the Audio
 * Editor, the Notes view and the lanes alike.
 *
 * Most songs keep one time signature throughout: their bars are all the same, and the grid is a plain
 * step from the song's start, as it always was (`evenBars`).
 */
import { type MeterPoint, meterAt, quantize, ticksPerBar, ticksPerBeat, tickToBarBeat } from '@holo/session';
import { gridStep } from './view.ts';

const FOUR: MeterPoint = { tick: 0, num: 4, den: 4 };

/** Whether every bar is the same length, each change of time signature on one of its bar lines (most songs). */
export function evenBars(meter: readonly MeterPoint[]): boolean {
  const first = meter[0] ?? FOUR;
  const bar = ticksPerBar(first);
  return meter.every((m) => m.num === first.num && m.den === first.den && m.tick % bar === 0);
}

/** A bar: where it starts, how long it is, its beat, and its place from the song's start (0 for the first). */
export interface Bar {
  tick: number;
  length: number;
  beat: number;
  index: number;
}

/** The bar a tick is in (the bars before the song's start counted back in its first time signature). */
export function barAt(meter: readonly MeterPoint[], tick: number): Bar {
  const m = meterAt(meter, tick);
  const length = ticksPerBar(m);
  const into = Math.floor((tick - m.tick) / length);
  const start = m.tick + into * length;
  const bb = tickToBarBeat(meter, Math.max(0, start));
  const first = meter[0]?.pickup ? 0 : 1;
  const index = start < 0 ? into : bb.bar - first;
  return { tick: start, length, beat: ticksPerBeat(m), index };
}

/** The bars from the one at `from` to the one `to` is in. */
export function barsIn(meter: readonly MeterPoint[], from: number, to: number): Bar[] {
  const out: Bar[] = [];
  let b = barAt(meter, from);
  while (b.tick < to && out.length < 100_000) {
    out.push(b);
    const next = b.tick + b.length;
    // (a change of time signature inside a bar cuts it short: the next one starts there)
    const change = meter.find((m) => m.tick > b.tick && m.tick < next);
    b = barAt(meter, change ? change.tick : next);
    if (b.tick <= (out.at(-1) as Bar).tick) break;
  }
  return out;
}

/** A line of the grid: on a bar line, a beat, or between. */
export interface GridLine {
  tick: number;
  kind: 'bar' | 'beat' | 'sub';
  /** Its bar's place from the song's start (0 for the first). */
  index: number;
}

/**
 * The grid's lines from `from` to `to` at a zoom: a line every so much of a beat, a beat, or a bar
 * (gridStep's, at least `minPx` apart and `least` ticks), and where that's more than a bar, only on
 * every second, fourth… bar. Each bar has its own beats.
 */
export function gridLines(
  meter: readonly MeterPoint[],
  from: number,
  to: number,
  pxPerTick: number,
  minPx: number,
  least = 0,
): GridLine[] {
  const out: GridLine[] = [];
  if (evenBars(meter)) {
    // (as it always was: a plain step from the song's start)
    const m = meter[0] ?? FOUR;
    const beat = ticksPerBeat(m);
    const bar = ticksPerBar(m);
    const step = Math.max(least, gridStep(pxPerTick, minPx, beat, bar));
    for (let t = Math.floor(from / step) * step; t < to; t += step)
      out.push({ tick: t, kind: t % bar === 0 ? 'bar' : t % beat === 0 ? 'beat' : 'sub', index: Math.floor(t / bar) });
    return out;
  }
  for (const b of barsIn(meter, Math.max(0, from), to)) {
    const step = Math.max(least, gridStep(pxPerTick, minPx, b.beat, b.length));
    if (step >= b.length) {
      const every = Math.max(1, Math.round(step / b.length));
      if (b.index % every === 0 && b.tick >= from) out.push({ tick: b.tick, kind: 'bar', index: b.index });
      continue;
    }
    for (let t = 0; t < b.length; t += step) {
      const tick = b.tick + t;
      if (tick < from || tick >= to) continue;
      out.push({ tick, kind: t === 0 ? 'bar' : t % b.beat === 0 ? 'beat' : 'sub', index: b.index });
    }
  }
  return out;
}

/** How many bars apart the ruler's bar numbers go at a zoom (at least `minPx` apart). */
export function barNumberEvery(meter: readonly MeterPoint[], at: number, pxPerTick: number, minPx: number): number {
  const bar = ticksPerBar(meterAt(meter, Math.max(0, at)));
  return Math.max(1, Math.round(gridStep(pxPerTick, minPx, bar, bar) / bar));
}

/** What a drag snaps to: bar lines, beats (each bar's own), or a note value in ticks. */
export type Snap = 'bar' | 'beat' | number;

/** A snap's length where a tick is: its bar, its beat, or the note value. */
export function snapLength(meter: readonly MeterPoint[], tick: number, snap: Snap): number {
  if (typeof snap === 'number') return snap;
  const m = meterAt(meter, Math.max(0, tick));
  return snap === 'bar' ? ticksPerBar(m) : ticksPerBeat(m);
}

/** What the grid at a zoom snaps to: its step, or bar lines where that's a bar or more (in a song whose bars differ). */
export function zoomSnap(meter: readonly MeterPoint[], at: number, pxPerTick: number, minPx: number): Snap {
  const m = meterAt(meter, Math.max(0, at));
  const step = gridStep(pxPerTick, minPx, ticksPerBeat(m), ticksPerBar(m));
  return !evenBars(meter) && step >= ticksPerBar(m) ? 'bar' : step;
}

/** The nearest place on the grid to a tick: a bar line, a beat of its bar, or a step from its bar line. */
export function snapTick(meter: readonly MeterPoint[], tick: number, snap: Snap): number {
  if (evenBars(meter)) return quantize(tick, snapLength(meter, 0, snap));
  const b = barAt(meter, Math.max(0, tick));
  const next = b.tick + b.length;
  if (snap === 'bar') return tick - b.tick < next - tick ? b.tick : next;
  const step = snap === 'beat' ? b.beat : snap;
  return Math.min(next, b.tick + Math.round((tick - b.tick) / step) * step);
}

/**
 * How far a move by `delta` goes, snapped: in a song whose bars are all the same, by whole steps, as
 * always; else so that what starts at `from` lands as far from the grid as it was.
 */
export function snapMove(meter: readonly MeterPoint[], from: number, delta: number, snap: Snap): number {
  if (evenBars(meter)) return quantize(delta, snapLength(meter, 0, snap));
  const off = from - snapTick(meter, from, snap);
  return snapTick(meter, from + delta - off, snap) + off - from;
}

/** A length from `start`, snapped: whole steps in a song whose bars are all the same; else to end on the grid. At least one step. */
export function snapSpan(meter: readonly MeterPoint[], start: number, length: number, snap: Snap): number {
  const least = snapLength(meter, start, snap);
  if (evenBars(meter)) return Math.max(least, quantize(length, least));
  return Math.max(least, snapTick(meter, start + length, snap) - start);
}
