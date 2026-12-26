/**
 * Renders through HO[LO] Engine: a song whose installed plugins play on this computer (a track's
 * freeze, a bounce) rendered there, offline, by fresh instances of its plugins loaded from the song's
 * states. What else it plays (instruments' samples, the song's audio, spaces) the Engine asks this
 * page for, which finds them as its own bounce does (render-source.ts).
 */
import type { Project } from '@holo/session';
import { companion } from './companion.ts';
import { hosted } from './hosted.ts';
import { packImpulses } from './pack-files.ts';
import { renderSource } from './render-source.ts';

export interface EngineRenderOptions {
  /** Ticks. */
  from: number;
  to: number;
  /** The whole song: `to` is its written end (RenderOptions.whole). */
  whole?: boolean;
  /** Seconds past `to`. */
  tail: number;
  /** false: without the song's finish (a freeze). */
  finish?: boolean;
  /** false: from..to as it plays, even when the song is a loop. */
  loop?: boolean;
  /** Strips whose sound before their fader comes back apart too (a freeze's plugin's other outputs). */
  taps?: string[];
  onProgress?: (line: string) => void;
}

/** Whether a song has installed plugins this computer's HO[LO] Engine plays (a render of it goes there). */
export function rendersInEngine(project: Project): boolean {
  return companion.snapshot().host !== null && hosted.renderable(project);
}

export function engineRender(
  project: Project,
  opts: EngineRenderOptions,
): {
  done: Promise<{ channels: Float32Array[]; sampleRate: number; taps?: Record<string, Float32Array[]> }>;
  stop(): void;
} {
  let stopped = false;
  let running: { stop(): void } | null = null;
  const done = (async () => {
    opts.onProgress?.('Loading its plugins');
    const instances = await hosted.renderSpecs(project);
    if (stopped) throw new Error('Stopped');
    const source = renderSource(project.id, packImpulses());
    const r = companion.render(
      {
        project,
        instances,
        from: opts.from,
        to: opts.to,
        ...(opts.whole ? { whole: true } : {}),
        tail: opts.tail,
        ...(opts.finish !== undefined ? { finish: opts.finish } : {}),
        ...(opts.loop !== undefined ? { loop: opts.loop } : {}),
        ...(opts.taps?.length ? { taps: opts.taps } : {}),
      },
      async (ask) => {
        if (ask.kind === 'instrument') return { json: await source.instrument(ask.pack ?? '', ask.name) };
        if (ask.kind === 'sample') return { bytes: await source.sample(ask.pack ?? '', ask.name) };
        if (ask.kind === 'impulse') return { bytes: await source.impulse(ask.pack ?? '', ask.name) };
        return { bytes: await source.audio(ask.name) };
      },
      (line) => opts.onProgress?.(line),
    );
    running = r;
    return r.done;
  })();
  return {
    done,
    stop: () => {
      stopped = true;
      running?.stop();
    },
  };
}
