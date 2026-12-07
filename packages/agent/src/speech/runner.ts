/**
 * The runner's part in speech to text (docs/agent.md, "Speech to text"): the server runs no commands, so
 * the runner, on HO[LO]'s computer, sets the engine up when asked and writes out a recording's words.
 *
 * What the server says, and what the runner answers:
 *
 *   speech-look {id?}               → speech-state {answers?, …}: where it stands
 *   speech-install                  → speech-state as it goes (installing, at most a few times a second),
 *                                     then ready, or absent with `error`
 *   speech-cancel                   → the install stops (what's downloaded is kept for next time)
 *   speech-remove                   → speech-state absent (refused while installing)
 *   speech-run {id, token, seconds} → speech-done {id, segments, ms} | speech-failed {id, error}
 *
 * A recording comes from the server (`GET /api/speech/audio/:token`, its token good once), already a mono
 * WAV; it's written to a scratch folder, its words written out, and the folder removed. One at a time:
 * a few more wait their turn; past that they're refused, as are any while it installs.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribe } from './engine.ts';
import {
  installSpeech,
  type Machine,
  memoryOf,
  removeSpeech,
  SpeechError,
  type SpeechFiles,
  speechDir,
  speechFiles,
  speechSizes,
  speechState,
  thisMachine,
} from './install.ts';
import { PINS } from './pins.ts';
import type { Heard, SpeechPins, SpeechState } from './types.ts';

/** What the runner says of speech to text. */
export interface SpeechReport {
  type: 'speech-state';
  /** The look (its `id`) this answers, if any. */
  answers?: string;
  state: SpeechState;
  /** The last install's failure, until another starts. */
  error?: string;
  engine: { name: string; version: string };
  model: { id: string; name: string };
  /** What it downloads and keeps on disk (bytes). */
  sizes: { download: number; disk: number };
  /** This computer's memory (bytes): the engine holds about 1 GB while it listens. */
  memory: number;
  platform: string;
}

export interface SpeechRunnerOptions {
  /** The HO[LO] server the runner is connected to. */
  base: string;
  send: (msg: Record<string, unknown>) => void;
  log?: (line: string) => void;
  /** For tests: another folder, machine, pins, fetch, install or engine. */
  dir?: string;
  machine?: Machine;
  pins?: SpeechPins;
  fetch?: typeof fetch;
  install?: typeof installSpeech;
  transcribe?: (files: SpeechFiles, wav: string, seconds: number, signal: AbortSignal) => Promise<Heard>;
  /** How often an install's progress is said, at most (ms). */
  progressMs?: number;
}

/** How many recordings wait their turn behind the one being written out. */
const WAITING = 3;
const ID = /^[a-z0-9_-]{1,64}$/i;

export function speechRunner(o: SpeechRunnerOptions) {
  const dir = o.dir ?? speechDir();
  const machine = o.machine ?? thisMachine();
  const pins = o.pins ?? PINS;
  const log = o.log ?? ((line: string) => console.log(line));
  const install = o.install ?? installSpeech;
  const words =
    o.transcribe ??
    ((files: SpeechFiles, wav: string, seconds: number, signal: AbortSignal) =>
      transcribe(files, wav, { seconds, signal }));
  const progressMs = o.progressMs ?? 400;
  let installing: { stop: AbortController; done: number; total: number; line: string } | null = null;
  let error: string | undefined;
  const queue: { id: string; token: string; seconds: number }[] = [];
  let running: AbortController | null = null;
  let closed = false;

  const report = (answers?: string) => {
    const state: SpeechState = installing
      ? { state: 'installing', done: installing.done, total: installing.total, line: installing.line }
      : speechState(dir, pins, machine);
    const msg: SpeechReport = {
      type: 'speech-state',
      ...(answers ? { answers } : {}),
      state,
      ...(error ? { error } : {}),
      engine: { name: pins.engine.name, version: pins.engine.version },
      model: { id: pins.model.id, name: pins.model.name },
      sizes: speechSizes(pins, machine),
      memory: memoryOf(),
      platform: `${machine.platform}-${machine.arch}`,
    };
    o.send(msg as unknown as Record<string, unknown>);
  };

  const startInstall = async () => {
    if (installing || closed) return report();
    const stop = new AbortController();
    const now = { stop, done: 0, total: 0, line: 'Starting' };
    installing = now;
    error = undefined;
    log('Installing speech to text (asked from Settings › Agent)…');
    report();
    let last = 0;
    try {
      await install(dir, {
        signal: stop.signal,
        pins,
        machine,
        ...(o.fetch ? { fetch: o.fetch } : {}),
        onProgress: (done, total, line) => {
          now.done = done;
          now.total = total;
          const changed = line !== now.line;
          now.line = line;
          const t = Date.now();
          if (changed || t - last >= progressMs) {
            last = t;
            report();
          }
        },
      });
      log('Speech to text is ready');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      log(`Speech to text wasn’t installed: ${error}`);
    } finally {
      installing = null;
      report();
    }
  };

  const run = async (job: { id: string; token: string; seconds: number }) => {
    const stop = new AbortController();
    running = stop;
    const scratch = mkdtempSync(join(tmpdir(), 'holo-speech-'));
    try {
      const files = speechFiles(dir, pins, machine);
      if (!files) throw new SpeechError('Speech to text isn’t set up on HO[LO]’s computer', 'not-installed');
      const res = await (o.fetch ?? fetch)(`${o.base}/api/speech/audio/${encodeURIComponent(job.token)}`, {
        signal: stop.signal,
      });
      if (!res.ok) throw new Error(`The recording couldn’t be fetched from HO[LO] (${res.status})`);
      const wav = join(scratch, 'take.wav');
      writeFileSync(wav, new Uint8Array(await res.arrayBuffer()));
      const heard = await words(files, wav, job.seconds, stop.signal);
      o.send({ type: 'speech-done', id: job.id, segments: heard.segments, ms: heard.ms });
    } catch (err) {
      o.send({
        type: 'speech-failed',
        id: job.id,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      running = null;
      const next = queue.shift();
      if (next && !closed) void run(next);
    }
  };

  return {
    /** What the runner's hello adds to its caps. */
    caps: { speech: true } as const,

    /** Connected (again): where it stands, said at once. */
    connected(): void {
      report();
    },

    /** Whether `msg` was for it (it's then handled). */
    handle(msg: Record<string, unknown>): boolean {
      switch (msg.type) {
        case 'speech-look':
          report(typeof msg.id === 'string' && ID.test(msg.id) ? msg.id : undefined);
          return true;
        case 'speech-install':
          void startInstall();
          return true;
        case 'speech-cancel':
          installing?.stop.abort();
          if (!installing) report();
          return true;
        case 'speech-remove':
          if (!installing)
            try {
              removeSpeech(dir);
              error = undefined;
              log('Speech to text was removed');
            } catch (err) {
              error = err instanceof Error ? err.message : String(err);
            }
          report();
          return true;
        case 'speech-run': {
          const id = typeof msg.id === 'string' && ID.test(msg.id) ? msg.id : null;
          const token = typeof msg.token === 'string' && /^[a-f0-9]{32,64}$/.test(msg.token) ? msg.token : null;
          if (!id) return true;
          if (!token) {
            o.send({ type: 'speech-failed', id, error: 'The runner refused it: no token' });
            return true;
          }
          const seconds =
            typeof msg.seconds === 'number' && Number.isFinite(msg.seconds) ? Math.max(0, msg.seconds) : 120;
          if (installing) o.send({ type: 'speech-failed', id, error: 'Speech to text is still being installed' });
          else if (!running) void run({ id, token, seconds });
          else if (queue.length < WAITING) queue.push({ id, token, seconds });
          else
            o.send({
              type: 'speech-failed',
              id,
              error: 'Speech to text is busy with other recordings: try again shortly',
            });
          return true;
        }
        default:
          return false;
      }
    },

    /** The runner is stopping: an install stops (it carries on next time), and so does a recording. */
    stop(): void {
      closed = true;
      installing?.stop.abort();
      running?.abort();
      queue.length = 0;
    },
  };
}
