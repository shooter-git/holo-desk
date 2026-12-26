/** Measuring a recording off the main thread: its length, its loudest point, a tempo, and its notes when it's one line. */
import { answers } from './asked-worker.ts';
import { measure } from './pitch.ts';

export interface PitchRequest {
  samples: Float32Array;
  sampleRate: number;
}

answers(({ samples, sampleRate }: PitchRequest & { id: number }) => ({ answer: measure(samples, sampleRate) }));
