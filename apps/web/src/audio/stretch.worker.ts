/// <reference lib="webworker" />
/** Time-stretching off the page's thread: the screen and live MIDI never wait for it. */
import { stretchAudio } from '@holo/engine';

interface Job {
  id: number;
  channels: Float32Array[];
  ratio: number;
  sr: number;
  shared?: boolean;
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, channels, ratio, sr, shared = false } = e.data;
  try {
    const useShared = shared && typeof SharedArrayBuffer !== 'undefined';
    const out = stretchAudio(channels, ratio, sr, useShared);
    const transfer = useShared ? [] : out.map((c) => c.buffer as ArrayBuffer);
    (self as unknown as Worker).postMessage({ id, channels: out }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
