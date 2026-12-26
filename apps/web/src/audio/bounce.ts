/**
 * Bouncing: the song rendered to a WAV or FLAC file by the same engine that plays it live, with the
 * same samples, instruments, plugins, automation and mix, as fast as the computer allows. It runs the
 * shared renderer (@holo/engine) in a worker, so a bounce is exactly what a headless render of the
 * same song gives; a FLAC is encoded there too, by the host's own encoder (@holo/music/flac-encode).
 *
 * A song with installed plugins on this computer is bounced by its HO[LO] Engine instead (only a
 * plugin host loads a plugin), and encoded here as the worker would.
 */
import { encodeWav } from '@holo/engine';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import { type Project, tickToSeconds } from '@holo/session';
import { engineRender, rendersInEngine } from './engine-render.ts';
import { packImpulses } from './pack-files.ts';
import RenderWorker from './render.worker.ts?worker';

export interface BounceOptions {
  /** Ticks. */
  from: number;
  to: number;
  /** The whole song: `to` is its written end (RenderOptions.whole). */
  whole?: boolean;
  /** Seconds after the end for reverb and ringing notes. */
  tail: number;
  sampleRate?: number;
  /** A 24-bit WAV (the default), a 32-bit float one, or a 24-bit FLAC of the 24-bit WAV's samples. */
  format?: 'pcm24' | 'float32' | 'flac';
  /** A FLAC's tags. */
  tags?: FlacTags;
  onProgress?: (text: string) => void;
}

/** The file a bounce makes (`file`, a WAV or a FLAC as asked), and how long it is. */
export function bounce(project: Project, opts: BounceOptions): Promise<{ file: Blob; seconds: number }> {
  if (rendersInEngine(project)) return bounceInEngine(project, opts);
  const worker = new RenderWorker();
  return new Promise((resolve, reject) => {
    worker.onmessage = (
      e: MessageEvent<
        | { type: 'progress'; text: string }
        | { type: 'done'; parts: Uint8Array[]; seconds: number; errors: string[] }
        | { type: 'failed'; message: string }
      >,
    ) => {
      const m = e.data;
      if (m.type === 'progress') opts.onProgress?.(m.text);
      else {
        worker.terminate();
        if (m.type === 'failed') reject(new Error(m.message));
        else if (m.errors.length) reject(new Error(`The engine stopped: ${m.errors[0]}`));
        else
          resolve({
            file: new Blob(m.parts as BlobPart[], { type: opts.format === 'flac' ? 'audio/flac' : 'audio/wav' }),
            seconds: m.seconds,
          });
      }
    };
    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message));
    };
    worker.postMessage({
      project,
      sampleRate: opts.sampleRate ?? project.sampleRate ?? 48000,
      from: opts.from,
      to: opts.to,
      whole: opts.whole === true,
      tail: opts.tail,
      format: opts.format ?? 'pcm24',
      ...(opts.tags ? { tags: opts.tags } : {}),
      // each pack's spaces' sha256, as the library lists them
      ...packImpulses(),
    });
  });
}

async function bounceInEngine(project: Project, opts: BounceOptions): Promise<{ file: Blob; seconds: number }> {
  // (at the rate asked for: the Engine renders at the song's, and its plugins run at it)
  const song = opts.sampleRate ? { ...project, sampleRate: opts.sampleRate } : project;
  const { channels, sampleRate } = await engineRender(song, {
    from: opts.from,
    to: opts.to,
    whole: opts.whole === true,
    tail: opts.tail,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  }).done;
  const format = opts.format ?? 'pcm24';
  const parts =
    format === 'flac'
      ? encodeFlacParts(channels, sampleRate, opts.tags ? { tags: opts.tags } : {})
      : [encodeWav(channels, sampleRate, format)];
  return {
    file: new Blob(parts as BlobPart[], { type: format === 'flac' ? 'audio/flac' : 'audio/wav' }),
    seconds: (channels[0]?.length ?? 0) / sampleRate,
  };
}

/** The range a bounce covers: the cycle when it's on, else the whole song. */
export function bounceRange(
  project: Project,
  end: number,
): { from: number; to: number; whole: boolean; seconds: number } {
  const from = project.cycle.on ? project.cycle.start : 0;
  const to = project.cycle.on ? project.cycle.end : end;
  return {
    from,
    to,
    whole: !project.cycle.on,
    seconds: tickToSeconds(project.tempo, to) - tickToSeconds(project.tempo, from),
  };
}
