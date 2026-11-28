/**
 * The Sampler instrument: one of the song's own audio files (a recording, a file dropped in) played
 * from the keys. Classic plays it across the keyboard, at its own pitch on its root key; One-shot
 * the same but to its end whatever the key does; Slices cuts it at its slice points and puts each
 * piece on a key of its own, from First Key up, each at its own pitch (a drum loop on the pads).
 *
 * Its settings are numbers, as a synth's are (`params`: the ones left out keep their defaults); its
 * slice points are seconds into the file (`slices`), kept in order.
 */
import type { ParamDef } from './plugins.ts';

export interface SampleInstrument {
  type: 'sample';
  /** An id in the project's files. */
  file: string;
  params?: Record<string, number>;
  /** Where the file is cut for Slices: seconds from its start, in order. */
  slices?: number[];
}

export const SAMPLE_MODES = ['Classic', 'One-shot', 'Slices'];
export const SAMPLE_FILTERS = ['Off', 'Low-pass', 'High-pass'];
export const SAMPLE_SLICE_PLAYS = ['One-shot', 'Gated'];
/** The most pieces a file is cut into (a key each). */
export const SAMPLE_SLICES_MAX = 64;

const onOff = (id: string, name: string): ParamDef => ({
  id,
  name,
  min: 0,
  max: 1,
  default: 0,
  step: 1,
  options: ['Off', 'On'],
});
const choice = (id: string, name: string, options: string[], def = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: options.length - 1,
  default: def,
  step: 1,
  options,
});

export const SAMPLE_PARAMS: ParamDef[] = [
  choice('mode', 'Mode', SAMPLE_MODES),
  { id: 'root', name: 'Root Key', min: 0, max: 127, default: 60, step: 1 },
  { id: 'tune', name: 'Tune', min: -24, max: 24, default: 0, step: 1, unit: 'st' },
  { id: 'fine', name: 'Fine', min: -100, max: 100, default: 0, unit: 'ct' },
  { id: 'start', name: 'Start', min: 0, max: 100, default: 0, unit: '%' },
  { id: 'end', name: 'End', min: 0, max: 100, default: 100, unit: '%' },
  onOff('loop', 'Loop'),
  { id: 'loopStart', name: 'Loop Start', min: 0, max: 100, default: 25, unit: '%' },
  { id: 'loopEnd', name: 'Loop End', min: 0, max: 100, default: 75, unit: '%' },
  onOff('reverse', 'Reverse'),
  { id: 'attack', name: 'Attack', min: 0, max: 2000, default: 1, unit: 'ms' },
  { id: 'release', name: 'Release', min: 1, max: 5000, default: 80, unit: 'ms', scale: 'log' },
  { id: 'gain', name: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' },
  { id: 'velocity', name: 'Velocity', min: 0, max: 100, default: 60, unit: '%' },
  choice('filter', 'Filter', SAMPLE_FILTERS),
  { id: 'cutoff', name: 'Cutoff', min: 20, max: 20000, default: 8000, unit: 'Hz', scale: 'log' },
  { id: 'resonance', name: 'Resonance', min: 0, max: 100, default: 0, unit: '%' },
  { id: 'drive', name: 'Drive', min: 0, max: 100, default: 0, unit: '%' },
  { id: 'voices', name: 'Voices', min: 1, max: 32, default: 16, step: 1 },
  { id: 'firstKey', name: 'First Key', min: 0, max: 96, default: 36, step: 1 },
  choice('slicePlay', 'Slices Play', SAMPLE_SLICE_PLAYS),
];

const BY_ID = new Map(SAMPLE_PARAMS.map((p) => [p.id, p]));

export const sampleParam = (id: string): ParamDef | undefined => BY_ID.get(id);

/** A Sampler's setting, within its range (its default where the instrument has none). */
export function sampleValue(inst: Pick<SampleInstrument, 'params'>, id: string): number {
  const def = BY_ID.get(id);
  if (!def) return 0;
  const v = inst.params?.[id];
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(def.max, Math.max(def.min, v)) : def.default;
}

/** A Sampler's slice points as they're played: in order, each once, at most SAMPLE_SLICES_MAX - 1 of them. */
export function sampleSlices(inst: Pick<SampleInstrument, 'slices'>): number[] {
  const out: number[] = [];
  for (const s of [...(inst.slices ?? [])].sort((a, b) => a - b)) {
    if (!Number.isFinite(s) || s <= 0) continue;
    if (out.length && s - (out[out.length - 1] as number) < 0.002) continue;
    out.push(Math.round(s * 1e5) / 1e5);
    if (out.length >= SAMPLE_SLICES_MAX - 1) break;
  }
  return out;
}

/** What an engine's sampler keys begin with when they're a Sampler instrument's (never a pack's id). */
export const SAMPLE_KEY = ':sample';

/**
 * The key an engine knows a Sampler instrument's sound by: its file and everything that shapes what
 * its keys play, so a setting moved makes it a new sound (built again from the same audio).
 */
export function sampleKey(inst: SampleInstrument): string {
  const text = JSON.stringify([SAMPLE_PARAMS.map((p) => sampleValue(inst, p.id)), sampleSlices(inst)]);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return `${SAMPLE_KEY}/${inst.file}/${(h >>> 0).toString(36)}`;
}

/** The file a Sampler key plays, or null when the key isn't one. */
export function sampleKeyFile(key: string): string | null {
  if (!key.startsWith(`${SAMPLE_KEY}/`)) return null;
  return key.split('/')[1] ?? null;
}

/** Slice points that cut a stretch of a file (seconds) into `count` equal pieces. */
export function evenSlices(from: number, to: number, count: number): number[] {
  const n = Math.max(1, Math.min(SAMPLE_SLICES_MAX, Math.round(count)));
  return Array.from({ length: n - 1 }, (_, i) => from + ((to - from) * (i + 1)) / n);
}
