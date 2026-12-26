/// <reference lib="webworker" />
/** Time-stretching off the page's thread: the screen and live MIDI never wait for it. */
import { stretchAudio } from '@holo/engine';
import { answers } from './asked-worker.ts';

export interface StretchJob {
  channels: Float32Array[];
  ratio: number;
  sr: number;
}

answers(({ channels, ratio, sr }: StretchJob & { id: number }) => {
  const out = stretchAudio(channels, ratio, sr);
  return { answer: out, transfer: out.map((c) => c.buffer as ArrayBuffer) };
});
