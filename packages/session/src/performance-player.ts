/**
 * The Performance player, as a track is put on it: a pack instrument played as phrases (each note
 * handed on to the next, re-bowed, on the recording that fits how hard it's played) instead of a note
 * at a time. A track is on it when its instrument's type is `performance`, off it when it's `sampler`;
 * the pack's instrument, the notes and their articulations are the same either way.
 *
 * Its dynamics are a lane of the track like any other (automation.ts: "dynamics"), kept where the part
 * reads them: the instrument's `play.dyn`. This is the one place that turns the one into the other, so
 * the studio, the agent, the command line and the engine all mean the same curve.
 */
import { articulationKind } from './articulations.ts';
import type { AutomationLane, AutomationMode, Channel, Instrument, PerformancePlay, Track } from './types.ts';

/** The Dynamics lane's param: how hard a Performance part is played, 0 to 1. */
export const DYNAMICS = 'dynamics';

type PerformanceInstrument = Extract<Instrument, { type: 'performance' }>;
type PackInstrumentRef = Extract<Instrument, { type: 'sampler' | 'performance' }>;

/** What the packs say of an instrument, for the switch: its Performance data's kind ("sus" a sustain), and its family. */
export interface PerformancePacks {
  id: string;
  instruments: readonly { name: string; category?: string; performance?: string | boolean }[];
}

const fromPack = (i: Instrument | null | undefined): i is PackInstrumentRef =>
  i?.type === 'sampler' || i?.type === 'performance';

/** Whether a track is on the Performance player. */
export const onPerformance = (t: Pick<Track, 'instrument'>): boolean => t.instrument.type === 'performance';

const infoOf = (i: Pick<PackInstrumentRef, 'pack' | 'name'>, packs: readonly PerformancePacks[]) =>
  packs.find((p) => p.id === i.pack)?.instruments.find((x) => x.name === i.name);

/** Whether an instrument's pack has what the Performance player needs to play it. */
export function canPerform(i: Instrument | null | undefined, packs: readonly PerformancePacks[]): boolean {
  return fromPack(i) && !!infoOf(i, packs)?.performance;
}

/**
 * Whether the player makes phrases of an instrument: one that sustains, so a note can run into the next
 * and swell. A piano, a harp or a drum may have the data too, and has nothing to join.
 */
export function phrases(i: Instrument | null | undefined, packs: readonly PerformancePacks[]): boolean {
  return fromPack(i) && infoOf(i, packs)?.performance === 'sus';
}

/**
 * Whether the studio shows a track the switch: its instrument can be on the player and makes phrases
 * there, or is on it already (an imported song's piano).
 */
export function offersPerformance(t: Pick<Track, 'instrument'>, packs: readonly PerformancePacks[]): boolean {
  return canPerform(t.instrument, packs) && (onPerformance(t) || phrases(t.instrument, packs));
}

/** Whether a track's Dynamics lane moves anything: it has one, and its pack (where it's here) says it sustains. */
export function playsDynamics(
  t: Pick<Track, 'instrument'> | null | undefined,
  packs: readonly PerformancePacks[],
): boolean {
  if (!t || !hasDynamics(t) || t.instrument.type !== 'performance') return false;
  const info = infoOf(t.instrument, packs);
  return !info || info.performance === 'sus';
}

/**
 * Whether a new track of this instrument starts on the Performance player: bowed strings that sustain.
 * Their notes run into each other, so a note at a time is what makes them sound like an organ. Winds,
 * brass, short strings and the rest start off it, and can be put on.
 */
export function startsOnPerformance(i: Instrument, packs: readonly PerformancePacks[]): boolean {
  if (!fromPack(i) || articulationKind(i.name)) return false;
  const info = infoOf(i, packs);
  return info?.performance === 'sus' && /\bstrings?\b/i.test(info.category ?? '');
}

/** A pack instrument on the Performance player, or off it: its settings for both are kept (`play`, `params`). */
export function withPerformance(i: PackInstrumentRef, on: boolean): PackInstrumentRef {
  if ((i.type === 'performance') === on) return i;
  const kept = {
    pack: i.pack,
    name: i.name,
    ...(i.params ? { params: i.params } : {}),
    ...(i.play ? { play: i.play } : {}),
  };
  return on ? { type: 'performance', ...kept } : { type: 'sampler', ...kept };
}

/**
 * An instrument as a track takes it: `current` is what the track plays now (null: a new track). One on
 * the Performance player stays on it where the new instrument can be, one whose instrument could be and
 * isn't stays off, and otherwise the instrument starts as a new track's does. `on` says it outright.
 */
export function chosenInstrument(
  next: Instrument,
  current: Instrument | null,
  packs: readonly PerformancePacks[],
  on?: boolean,
): Instrument {
  // (given as a Performance instrument, with its settings: as it is)
  if (!fromPack(next) || (next.type === 'performance' && on === undefined)) return next;
  if (!canPerform(next, packs)) return on === true ? next : withPerformance(next, false);
  const start = current?.type === 'performance' || (!phrases(current, packs) && startsOnPerformance(next, packs));
  return withPerformance(next, on ?? start);
}

/** What putting a track on the Performance player (or off it) changes, or why it can't be. */
export type PerformanceSwitch = { patch: Pick<Track, 'instrument' | 'articulations'> } | { reason: string };

/**
 * A track put on the Performance player, or off it: its instrument, and its articulations' with it.
 * Its notes, its `play` settings and its knobs stay. Refused where the pack has no data for it, and
 * where notes are on an articulation that has none (they'd be played on the main instrument).
 */
export function performanceSwitch(
  t: Pick<Track, 'name' | 'instrument' | 'articulations' | 'regions'>,
  on: boolean,
  packs: readonly PerformancePacks[],
): PerformanceSwitch {
  const i = t.instrument;
  if (!fromPack(i))
    return { reason: `${t.name} plays no sample-pack instrument: only those have a Performance player` };
  if (on && !canPerform(i, packs)) return { reason: `${i.pack}/${i.name} has no Performance data in its pack` };
  if (on) {
    const used = new Set(t.regions.flatMap((r) => r.notes.flatMap((n) => (n.art ? [n.art] : []))));
    const missing = t.articulations.filter(
      (a) => used.has(a.id) && fromPack(a.instrument) && !canPerform(a.instrument, packs),
    );
    if (missing.length)
      return {
        reason: `${t.name} has notes on ${missing.map((a) => a.name).join(' and ')}, which its pack has no Performance data for: they'd be played as the instrument itself`,
      };
  }
  return {
    patch: {
      instrument: withPerformance(i, on),
      articulations: t.articulations.map((a) =>
        fromPack(a.instrument) && (!on || canPerform(a.instrument, packs))
          ? { ...a, instrument: withPerformance(a.instrument, on) }
          : a,
      ),
    },
  };
}

// ---- the Dynamics lane ----

/** Whether a track has a Dynamics lane: it's on the Performance player, on an instrument that sustains. */
export function hasDynamics(t: Pick<Track, 'instrument'> | null | undefined): boolean {
  return t?.instrument.type === 'performance' && !articulationKind(t.instrument.name)?.short;
}

const lanes = new WeakMap<PerformancePlay, AutomationLane | null>();

/** A track's dynamics as a lane (null: it has none drawn, or no such lane). The same object while they're the same. */
export function dynamicsLane(t: Pick<Track, 'instrument'>): AutomationLane | null {
  if (t.instrument.type !== 'performance' || !hasDynamics(t)) return null;
  const play = t.instrument.play;
  if (!play?.dyn?.length) return null;
  let lane = lanes.get(play);
  if (lane === undefined) {
    // (eased between its points: how a part has always read them)
    lane = { param: DYNAMICS, points: play.dyn, mode: play.dynMode ?? 'read', curve: 'smooth' };
    lanes.set(play, lane);
  }
  return lane;
}

/** Every lane a track has: its channel's, then its dynamics. */
export function trackLanes(t: Pick<Track, 'instrument' | 'channel'>): readonly AutomationLane[] {
  const dyn = dynamicsLane(t);
  const own = t.channel.automation ?? [];
  return dyn ? [...own, dyn] : own;
}

/** A track's lane for a setting, its dynamics too. */
export function trackLane(t: Pick<Track, 'instrument' | 'channel'>, param: string): AutomationLane | undefined {
  return param === DYNAMICS ? (dynamicsLane(t) ?? undefined) : t.channel.automation?.find((a) => a.param === param);
}

/**
 * A track's channel with its dynamics among its lanes, for what reads lanes off a channel (never kept
 * in a song: the dynamics are the instrument's). The channel itself where there are none.
 */
export function laneChannel(t: Pick<Track, 'instrument' | 'channel'>): Channel {
  return dynamicsLane(t) ? { ...t.channel, automation: [...trackLanes(t)] } : t.channel;
}

/** An instrument with its dynamics drawn (no points: none, each note as hard as its velocity). */
export function withDynamics(
  i: PerformanceInstrument,
  points: readonly [number, number][],
  mode?: AutomationMode,
): PerformanceInstrument {
  const { dyn: _dyn, dynMode: was, ...rest } = i.play ?? {};
  const to = mode ?? was ?? 'read';
  const play: PerformancePlay = points.length
    ? {
        ...rest,
        dyn: points
          .map(([t, v]): [number, number] => [t, Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4])
          .sort((a, b) => a[0] - b[0]),
        ...(to === 'read' ? {} : { dynMode: to }),
      }
    : rest;
  const { play: _play, ...inst } = i;
  return Object.keys(play).length ? { ...inst, play } : inst;
}

/**
 * How hard a part is played on the whole, 0 to 1, as a Dynamics lane would say it: what an empty lane
 * starts from. With a curve, a note's velocity moves it 0.3 of its distance from 0.6; so the level that
 * plays a part of this mean velocity as it was is 0.7 of it and 0.18.
 */
export function playedDynamics(t: Pick<Track, 'regions'>): number {
  const had = means.get(t.regions);
  if (had !== undefined) return had;
  let sum = 0;
  let n = 0;
  for (const r of t.regions)
    for (const x of r.notes) {
      sum += x.v;
      n++;
    }
  const mean = n ? sum / n / 127 : 0.6;
  const out = Math.round((0.7 * mean + 0.18) * 1000) / 1000;
  means.set(t.regions, out);
  return out;
}
const means = new WeakMap<Track['regions'], number>();

/**
 * An instrument as it sounds: its dynamics' mode is only how the studio records over them (Touch,
 * Latch and Write play as Read), and off, they aren't played. The same object where that's nothing.
 */
export function soundingInstrument(i: Instrument): Instrument {
  if (i.type !== 'performance' || !i.play?.dynMode) return i;
  const { dynMode, dyn, ...rest } = i.play;
  const play: PerformancePlay = dynMode === 'off' || !dyn ? rest : { ...rest, dyn };
  const { play: _play, ...inst } = i;
  return Object.keys(play).length ? { ...inst, play } : inst;
}
