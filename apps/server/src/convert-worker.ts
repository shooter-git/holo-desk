/**
 * Reusable worker thread for offloading CPU-heavy FLAC/AIFF decoding and WAV writing off the HTTP event loop.
 */
import { parentPort } from 'node:worker_threads';
import { type AudioInfo, convertToWav } from './audio-files.ts';

export interface ConvertWorkerRequest {
  id: number;
  from: string;
  to: string;
}

export type ConvertWorkerResponse =
  | { id: number; ok: true; info: AudioInfo }
  | { id: number; ok: false; error: string };

parentPort?.on('message', (req: ConvertWorkerRequest) => {
  try {
    const info = convertToWav(req.from, req.to);
    parentPort?.postMessage({ id: req.id, ok: true, info } satisfies ConvertWorkerResponse);
  } catch (err) {
    parentPort?.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies ConvertWorkerResponse);
  }
});
