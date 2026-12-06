/**
 * Which recordings are played from the device's storage (store.ts) instead of held: Settings ›
 * Audio's choice, what this device can do, and what each clip is.
 */
import { aheadHasRoom } from '@holo/engine';

/** Settings › Audio, "Play recordings from": as the device suits (Automatic), memory, or this device's storage. */
export type StreamChoice = 'auto' | 'memory' | 'storage';
export const STREAM_CHOICES: readonly StreamChoice[] = ['auto', 'memory', 'storage'];

export function isStreamChoice(x: unknown): x is StreamChoice {
  return typeof x === 'string' && (STREAM_CHOICES as readonly string[]).includes(x);
}

/**
 * Whether this device plays recordings from its storage. It takes rendering ahead (shared memory and
 * a worker: the workers wait for a page, the audio thread never does), the browser's storage read
 * from a worker (the probe), and the browser's own audio (HO[LO] Engine holds what it plays). On
 * Automatic, a phone's or a tablet's storage (where memory is short), and a computer's memory.
 */
export function streamsOnDevice(o: {
  choice: StreamChoice;
  touch: boolean;
  shared: boolean;
  workers: number;
  probed: boolean;
  remote: boolean;
}): boolean {
  if (o.choice === 'memory' || (o.choice === 'auto' && !o.touch)) return false;
  return o.shared && o.workers > 0 && o.probed && !o.remote;
}

/**
 * Whether a clip is played from the storage, the device streaming: a plain recording (not a plugin's
 * data, read as numbers, nor one whose notes are edited: its patches are rendered from it held), on
 * tracks a worker plays (the audio thread waits for nothing: one numbered past the workers' room it
 * plays itself, and anything it plays holds).
 */
export function streamsClip(o: {
  device: boolean;
  pluginData: boolean;
  patchBase: boolean;
  /** The numbers of the tracks that play it, and who plays each (a worker's index; -1 the audio thread). */
  tracks: readonly number[];
  owners: readonly number[];
}): boolean {
  if (!o.device || o.pluginData || o.patchBase || !o.tracks.length) return false;
  return o.tracks.every((num) => aheadHasRoom(num) && (o.owners[num] ?? 0) >= 0);
}

/**
 * The slots each engine reads pages through, and how far ahead a worker asks for them: about 48 MB
 * in all (a few of the audio thread's, for auditions), a worker's never fewer than 128 (8 MB), and
 * two seconds ahead.
 */
export function streamShares(workers: number, rate: number): { audio: number; worker: number; ahead: number } {
  const audio = 64;
  const total = 768;
  return {
    audio,
    worker: Math.max(128, Math.floor((total - audio) / Math.max(1, workers))),
    ahead: Math.round(2 * rate),
  };
}
