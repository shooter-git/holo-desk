/**
 * Geode: a granular pitch echo. Splices of the sound are cut from an echo's memory, each played back
 * higher or lower (and, if asked, backwards) and sent round again, so every repeat climbs or falls once
 * more: a cascade of shifted, glittering fragments. Its settings, and the shape they make at a tempo
 * (worked out here once, for the engine and for the window alike).
 */
// (types only: plugins.ts takes Geode's definition from here, so nothing is read back from it at load)
import type { ParamDef, PluginDef, PluginPreset } from './plugins.ts';

/** Splice and delay lengths in time with the song, in quarter notes. */
export const GEODE_NOTES: { name: string; beats: number }[] = [
  { name: '1/2', beats: 2 },
  { name: '1/4.', beats: 1.5 },
  { name: '1/4', beats: 1 },
  { name: '1/4T', beats: 2 / 3 },
  { name: '1/8.', beats: 0.75 },
  { name: '1/8', beats: 0.5 },
  { name: '1/8T', beats: 1 / 3 },
  { name: '1/16.', beats: 0.375 },
  { name: '1/16', beats: 0.25 },
  { name: '1/16T', beats: 1 / 6 },
  { name: '1/32', beats: 0.125 },
];

/** The intervals a locked pitch may land on, as semitones within an octave. */
export const GEODE_LOCKS: { name: string; steps: number[] }[] = [
  { name: 'Free', steps: [] },
  { name: 'Octaves', steps: [0] },
  { name: 'Fifths', steps: [0, 7] },
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Pentatonic', steps: [0, 2, 4, 7, 9] },
];

/** The longest splice (seconds) and the longest delay. */
export const GEODE_MAX_SPLICE = 1;
export const GEODE_MAX_DELAY = 2;

/** Semitones moved onto the nearest interval of a lock (Free: as they are). */
export function lockPitch(semitones: number, lock: number): number {
  const steps = GEODE_LOCKS[lock]?.steps ?? [];
  if (!steps.length) return semitones;
  const octave = Math.floor(semitones / 12);
  const within = semitones - octave * 12;
  let best = 0;
  let gap = Number.POSITIVE_INFINITY;
  for (const s of [...steps, 12]) {
    const d = Math.abs(within - s);
    if (d < gap - 1e-9) {
      gap = d;
      best = s;
    }
  }
  return octave * 12 + best;
}

/** The settings as the engine and the window use them. */
export interface GeodeShape {
  /** Each voice's shift in semitones (locked, with the detune): left, and right. */
  pitchL: number;
  pitchR: number;
  /** A splice's length and the delay (seconds), as set. */
  splice: number;
  delay: number;
  /** Feedback (0–1), what's sent the other way (backwards), and how much of each splice is fade (0–1). */
  recycle: number;
  reverse: boolean;
  fade: number;
  tone: number;
  mix: number;
  /** Random pitch per splice (semitones either way) and random splice length (0–1). */
  pitchMod: number;
  spliceMod: number;
  lock: number;
  /** The detune (semitones), added to the left voice and taken from the right in Dual. */
  detune: number;
}

/** Geode's settings at a tempo (seconds a quarter note). */
export function geodeShape(params: Record<string, number>, beatSeconds: number): GeodeShape {
  const v = (id: string) => geodeValue(params, id);
  const sync = v('sync') >= 0.5;
  const note = (id: string) => (GEODE_NOTES[Math.round(v(id))]?.beats ?? 0.25) * beatSeconds;
  const lock = Math.round(v('lock'));
  const detune = v('detune') / 100;
  const pitch = lockPitch(v('pitch'), lock);
  const dual = v('dual') >= 0.5;
  return {
    pitchL: pitch + detune,
    pitchR: dual ? lockPitch(v('pitch2'), lock) - detune : pitch + detune,
    splice: Math.min(GEODE_MAX_SPLICE, Math.max(0.01, sync ? note('spliceNote') : v('splice') / 1000)),
    delay: Math.min(GEODE_MAX_DELAY, Math.max(0.001, sync ? note('delayNote') : v('delay') / 1000)),
    recycle: v('recycle') / 100,
    reverse: v('reverse') >= 0.5,
    fade: 0.04 + 0.96 * (v('smooth') / 100),
    tone: v('tone'),
    mix: v('mix') / 100,
    pitchMod: v('pitchMod'),
    spliceMod: v('spliceMod') / 100,
    lock,
    detune,
  };
}

/**
 * How far behind what's being written a splice starts reading (seconds, at its middle), so it never
 * reads what hasn't come yet: at least the delay; longer for a long splice shifted far, or one played
 * backwards (which has to have the whole splice behind it first).
 */
export function geodeLag(delay: number, splice: number, ratio: number, reverse: boolean): number {
  const least = reverse ? ((1 + ratio) * splice) / 2 : (Math.abs(ratio - 1) * splice) / 2;
  return Math.max(delay, least + 0.0005);
}

const choice = (id: string, name: string, options: string[], def = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: options.length - 1,
  default: def,
  step: 1,
  options,
});
const onOff = (id: string, name: string, on = 0): ParamDef => choice(id, name, ['Off', 'On'], on);
const notes = GEODE_NOTES.map((n) => n.name);
const at = (name: string) => notes.indexOf(name);
const lockAt = (name: string) => GEODE_LOCKS.findIndex((l) => l.name === name);

const PRESETS: PluginPreset[] = [
  {
    name: 'Rising Shimmer',
    params: { pitch: 12, splice: 140, delay: 280, recycle: 62, smooth: 85, tone: 8500 },
  },
  {
    name: 'Falling Octave Cascade',
    params: { pitch: -12, splice: 220, delay: 360, recycle: 72, smooth: 75, tone: 7000 },
  },
  {
    name: 'Reverse Dream',
    params: { pitch: 12, reverse: 1, splice: 420, delay: 480, recycle: 55, smooth: 92, tone: 6500, dual: 1, pitch2: 7 },
  },
  {
    name: 'Glitch Splices',
    params: {
      sync: 1,
      spliceNote: at('1/16'),
      delayNote: at('1/8'),
      pitch: 7,
      lock: lockAt('Fifths'),
      pitchMod: 12,
      spliceMod: 55,
      smooth: 12,
      recycle: 48,
      tone: 12000,
    },
  },
  {
    name: 'Subtle Doubling',
    params: { pitch: 0, detune: 9, dual: 1, pitch2: 0, splice: 70, delay: 16, recycle: 0, smooth: 100, tone: 14000 },
  },
  {
    name: 'Fifth Halo',
    params: { pitch: 7, dual: 1, pitch2: 12, splice: 180, delay: 320, recycle: 58, smooth: 88, tone: 8000 },
  },
  {
    name: 'Crystal Rain',
    params: {
      pitch: 12,
      lock: lockAt('Pentatonic'),
      pitchMod: 9,
      splice: 90,
      delay: 210,
      recycle: 55,
      smooth: 60,
      spliceMod: 30,
      tone: 10000,
    },
  },
  {
    name: 'Tape Underworld',
    params: { pitch: -5, reverse: 1, splice: 300, delay: 420, recycle: 66, smooth: 80, tone: 3500, detune: -12 },
  },
];

export const GEODE: PluginDef = {
  type: 'geode',
  name: 'Geode',
  kind: 'audio',
  category: 'Delay',
  description:
    'A granular pitch echo: splices of the sound are shifted up or down, played forwards or backwards, and sent round again, so each repeat climbs or falls once more into a cascade of glittering fragments. Pitch, Splice, Delay and Recycle up front; tempo sync, Smooth (the fade between splices), Dual (left and right at their own pitches), Tone and random pitch and splice behind.',
  params: [
    { id: 'pitch', name: 'Pitch', min: -24, max: 24, default: 12, step: 1, unit: 'st' },
    { id: 'detune', name: 'Detune', min: -50, max: 50, default: 0, unit: 'ct' },
    choice(
      'lock',
      'Lock',
      GEODE_LOCKS.map((l) => l.name),
    ),
    { id: 'splice', name: 'Splice', min: 10, max: 1000, default: 150, unit: 'ms', scale: 'log' },
    { id: 'delay', name: 'Delay', min: 1, max: 2000, default: 300, unit: 'ms', scale: 'log' },
    { id: 'recycle', name: 'Recycle', min: 0, max: 100, default: 55, unit: '%' },
    onOff('reverse', 'Reverse'),
    { id: 'mix', name: 'Mix', min: 0, max: 100, default: 35, unit: '%' },
    onOff('sync', 'Sync'),
    choice('spliceNote', 'Splice Note', notes, at('1/16')),
    choice('delayNote', 'Delay Note', notes, at('1/8.')),
    { id: 'smooth', name: 'Smooth', min: 0, max: 100, default: 80, unit: '%' },
    onOff('dual', 'Dual'),
    { id: 'pitch2', name: 'Right Pitch', min: -24, max: 24, default: 7, step: 1, unit: 'st' },
    { id: 'tone', name: 'Tone', min: 500, max: 20000, default: 9000, unit: 'Hz', scale: 'log' },
    { id: 'pitchMod', name: 'Pitch Scatter', min: 0, max: 12, default: 0, unit: 'st' },
    { id: 'spliceMod', name: 'Splice Scatter', min: 0, max: 100, default: 0, unit: '%' },
  ],
  presets: PRESETS,
};

const BY_ID = new Map(GEODE.params.map((p) => [p.id, p]));

/** A setting's value, from what's stored or its default, kept inside its range. */
export function geodeValue(params: Record<string, number>, id: string): number {
  const p = BY_ID.get(id);
  const v = params[id] ?? p?.default ?? 0;
  return p ? Math.min(p.max, Math.max(p.min, v)) : v;
}
