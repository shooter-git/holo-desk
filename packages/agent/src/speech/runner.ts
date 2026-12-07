/**
 * The runner's part in speech to text (docs/agent.md, "Speech to text"): the server runs no commands, so
 * the runner, on HO[LO]'s computer, sets the engine up when asked and writes out a recording's words, with
 * the engine or a service on the user's own key.
 *
 * What the server says, and what the runner answers:
 *
 *   speech-look {id?}               → speech-state {answers?, …}: where it stands
 *   speech-install                  → speech-state as it goes (installing, at most a few times a second),
 *                                     then ready, or absent with `error`
 *   speech-cancel                   → the install stops (what's downloaded is kept for next time)
 *   speech-remove                   → speech-state absent (refused while installing)
 *   speech-key {service, key|null}  → speech-state: a service's key kept (or forgotten) on this computer
 *   speech-run {id, token, seconds, via?, stretches?, keywords?}
 *                                   → speech-done {id, segments, timing, words?, sounds?, ms}
 *                                     | speech-failed {id, error, reason?}
 *
 * `via` is HO[LO]'s own engine (`host`, the default) or a service on the key kept for it (`openai`,
 * `elevenlabs`: cloud.ts). A key comes from the server only while the runner reaches it securely (https,
 * or this computer: `keysReachable`, as the agent's keys do), and is written to the keys file here; what
 * the runner says of one is its last four characters.
 *
 * A recording comes from the server (`GET /api/speech/audio/:token`, its token good once), already a mono
 * 16-bit WAV; for the engine it's written to a scratch folder, its words written out, and the folder
 * removed. One at a time: a few more wait their turn; past that they're refused, as are any for the engine
 * while it installs.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyEnds, keysPath, keysReachable, readKeys, writeKey } from '../harness/keys.ts';
import { CloudSpeechError, cloudTranscribe, SERVICE_NAMES, SPEECH_SERVICES, type SpeechService } from './cloud.ts';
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
  /** The services a key is kept for here, by its last four characters. */
  keys: Partial<Record<SpeechService, { ends: string }>>;
  /** Why the last key handed over wasn't kept (its shape), until another comes. */
  keyError?: string;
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
  /** For tests: the keys file, and a service in place of the real ones. */
  keysFile?: string;
  cloud?: typeof cloudTranscribe;
}

/** How many recordings wait their turn behind the one being written out. */
const WAITING = 3;
const ID = /^[a-z0-9_-]{1,64}$/i;
const isService = (v: unknown): v is SpeechService => (SPEECH_SERVICES as readonly unknown[]).includes(v);

/** What a run asks for besides its recording. */
interface Run {
  id: string;
  token: string;
  seconds: number;
  via: 'host' | SpeechService;
  stretches?: [number, number][];
  keywords?: string[];
}

/** The stretches a run asks for, checked: each a span within the recording (at most 200). */
function stretchesOf(v: unknown): [number, number][] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: [number, number][] = [];
  for (const s of v.slice(0, 200)) {
    if (!Array.isArray(s) || s.length !== 2) continue;
    const [a, b] = s as unknown[];
    if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) && b > a && a >= 0)
      out.push([a, b]);
  }
  return out.length ? out : undefined;
}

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
  const keysFile = o.keysFile ?? keysPath();
  // a key goes from the server to the runner only over a link where it can't be read on the way
  const keysAllowed = keysReachable(o.base);
  const cloud = o.cloud ?? cloudTranscribe;
  let keyError: string | undefined;
  let installing: { stop: AbortController; done: number; total: number; line: string } | null = null;
  let error: string | undefined;
  const queue: Run[] = [];
  let running: AbortController | null = null;
  let closed = false;

  /** The services a key is kept for here, by its last four characters. */
  const keysKept = (): SpeechReport['keys'] => {
    const kept = readKeys(keysFile);
    const out: SpeechReport['keys'] = {};
    for (const s of SPEECH_SERVICES) {
      const key = kept[`speech-${s}`];
      if (key) out[s] = { ends: keyEnds(key) };
    }
    return out;
  };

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
      keys: keysKept(),
      ...(keyError ? { keyError } : {}),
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

  const run = async (job: Run) => {
    const stop = new AbortController();
    running = stop;
    const scratch = mkdtempSync(join(tmpdir(), 'holo-speech-'));
    try {
      const service = job.via === 'host' ? null : job.via;
      const files = service ? null : speechFiles(dir, pins, machine);
      const key = service ? readKeys(keysFile)[`speech-${service}`] : undefined;
      if (!service && !files)
        throw new SpeechError('Speech to text isn’t set up on HO[LO]’s computer', 'not-installed');
      if (service && !key)
        throw new Error(
          `No ${SERVICE_NAMES[service]} key is kept on HO[LO]’s computer: add one in Settings › Agent, or holo speech key set ${service}`,
        );
      const res = await (o.fetch ?? fetch)(`${o.base}/api/speech/audio/${encodeURIComponent(job.token)}`, {
        signal: stop.signal,
      });
      if (!res.ok) throw new Error(`The recording couldn’t be fetched from HO[LO] (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      let heard: Heard;
      if (service && key)
        heard = await cloud(service, bytes, key, {
          signal: stop.signal,
          ...(job.stretches ? { stretches: job.stretches } : {}),
          ...(job.keywords ? { keywords: job.keywords } : {}),
          ...(o.fetch ? { fetch: o.fetch } : {}),
        });
      else {
        const wav = join(scratch, 'take.wav');
        writeFileSync(wav, bytes);
        heard = await words(files as SpeechFiles, wav, job.seconds, stop.signal);
      }
      const { ms, ...said } = heard;
      o.send({ type: 'speech-done', id: job.id, ...said, ms });
    } catch (err) {
      // (a service's refusal says what to put right: its key, its credit, a moment's wait)
      const reason = err instanceof CloudSpeechError && err.reason !== 'failed' ? err.reason : undefined;
      o.send({
        type: 'speech-failed',
        id: job.id,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        ...(reason ? { reason } : {}),
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      running = null;
      const next = queue.shift();
      if (next && !closed) void run(next);
    }
  };

  return {
    /** What the runner's hello adds to its caps: speech to text, and keys for its services where they can come. */
    caps: { speech: true, ...(keysAllowed ? { speechKeys: true } : {}) } as { speech: true; speechKeys?: true },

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
        case 'speech-key': {
          if (!keysAllowed || !isService(msg.service)) return true;
          const key = msg.key === null ? null : typeof msg.key === 'string' ? msg.key.trim() : undefined;
          if (key === undefined) return true;
          try {
            writeKey(keysFile, `speech-${msg.service}`, key);
            keyError = undefined;
            log(`${key ? 'Kept' : 'Forgot'} the ${SERVICE_NAMES[msg.service]} key for speech to text`);
          } catch (err) {
            keyError = err instanceof Error ? err.message : String(err);
          }
          report();
          return true;
        }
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
          const via = isService(msg.via) ? msg.via : 'host';
          const stretches = stretchesOf(msg.stretches);
          const keywords = Array.isArray(msg.keywords)
            ? msg.keywords.filter((k): k is string => typeof k === 'string' && k.length <= 100).slice(0, 100)
            : undefined;
          const job: Run = {
            id,
            token,
            seconds,
            via,
            ...(stretches ? { stretches } : {}),
            ...(keywords?.length ? { keywords } : {}),
          };
          // (an install takes the engine away; a service needs none of it)
          if (installing && via === 'host')
            o.send({ type: 'speech-failed', id, error: 'Speech to text is still being installed' });
          else if (!running) void run(job);
          else if (queue.length < WAITING) queue.push(job);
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
