/**
 * Speech to text (docs/agent.md, "Speech to text"): the server runs no commands, so the runner on HO[LO]'s
 * computer sets the engine up and writes out a recording's words (@holo/agent/speech), by the engine or by
 * a service on the user's own key; this relays to it, keeps what it last said, and hands it each recording.
 *
 *   GET    /api/speech                  where it stands (the runner asked for a fresh look, briefly waited for)
 *   PUT    /api/speech/engine           {engine}: what writes words out (`host`, `openai`, `elevenlabs`)
 *   POST   /api/speech/install          set the engine up (about 700 MB downloaded on HO[LO]'s computer)
 *   POST   /api/speech/cancel           stop an install (what's downloaded is kept for next time)
 *   POST   /api/speech/remove           remove it
 *   PUT    /api/speech/keys/:service    {key}: a service's key, kept by the runner on its computer
 *   DELETE /api/speech/keys/:service    forget it
 *   POST   /api/speech/transcribe       a recording's words: WAV, FLAC or AIFF as application/x-holo-audio
 *   GET    /api/speech/audio/:token     the recording, for the runner: once, within a minute
 *
 * All but the last are for a device allowed to use the agent, or the runner key (the command line on this
 * computer); a key is taken only from an allowed device's page on https or this computer (`secureOrigin`,
 * as the agent's keys are), for a runner that reaches the server where it can't be read on the way. The
 * choice of engine is HO[LO]'s (`data/speech.json`); the keys are the runner's, never kept here.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  engineWav,
  SPEECH_SERVICES,
  type SpeechReport,
  type SpeechService,
  type SpokenSegment,
  type SpokenWord,
  speechTimeout,
} from '@holo/agent/speech';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { secureOrigin } from './guard.ts';
import type { Live, LiveClient } from './live.ts';

/** The most a recording sent to be written out may be (bytes): two minutes of 24-bit stereo, and room over. */
export const MAX_SPEECH_AUDIO = 64 * 1024 * 1024;
/** How long the runner has to fetch a recording handed to it (ms). */
const AUDIO_MS = 60_000;
/** Time past the engine's own limit for the fetch and the answer (ms). */
const SLACK_MS = 30_000;
/** A service's requests are given this long past the recording's length (ms): one per stretch, each up to 2 min. */
const SERVICE_MS = 150_000;

/** What writes a recording's words out: HO[LO]'s own engine, or a service on the user's key. */
export type SpeechEngine = 'host' | SpeechService;
const ENGINES: readonly SpeechEngine[] = ['host', ...SPEECH_SERVICES];

/** Where speech to text stands, as the routes say it. */
export interface SpeechView {
  /** What writes words out, as chosen (`host` until another is). */
  engine: SpeechEngine;
  /** No runner here with the key; one older than speech to text; or one that has it. */
  runner: 'none' | 'old' | 'here';
  state: SpeechReport['state'] | null;
  error?: string;
  engineInfo?: SpeechReport['engine'];
  model?: SpeechReport['model'];
  sizes?: SpeechReport['sizes'];
  memory?: number;
  platform?: string;
  /** The services a key is kept for on the runner's computer, by its last four characters. */
  keys: Partial<Record<SpeechService, { ends: string }>>;
  keyError?: string;
  /** Whether a key may be handed to the runner from here (it reaches the server securely). */
  keysWelcome: boolean;
}

/** Something refused, with its HTTP status and a reason a page can act on. */
export class SpeechRefusal extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, message: string, reason: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** A recording's words, as the routes and voice requests get them. */
export interface SpeechWords {
  segments: SpokenSegment[];
  /** How much of where the words are is known: each word's, each stretch's, or none but the stretches asked. */
  timing: 'words' | 'stretches' | 'none';
  words?: SpokenWord[];
  sounds?: SpokenWord[];
  /** What wrote them out. */
  engine: SpeechEngine;
  /** How long writing them out took on the runner (ms). */
  ms: number;
  /** How long the recording is (s). */
  seconds: number;
}

export interface TranscribeAsk {
  /** Another engine than the one chosen. */
  engine?: SpeechEngine;
  /** Stretches to write out each on its own (OpenAI keeps their order this way), [start, end] s. */
  stretches?: [number, number][];
  /** Words it may hear (OpenAI's `keywords[]`). */
  keywords?: string[];
}

export interface SpeechOptions {
  live: Live;
  /** The device an Authorization header names, if it's one allowed to use the agent. */
  device: (authorization: string | undefined) => string | null;
  /** HO[LO]'s data folder: the choice of engine is kept in it. */
  dataDir: string;
  /** How long a look is waited for (ms). */
  answerMs?: number;
}

export interface Speech {
  /** A recording's words (WAV, FLAC or AIFF), written out by the runner. Throws a SpeechRefusal. */
  transcribe(bytes: Uint8Array, ask?: TranscribeAsk): Promise<SpeechWords>;
  /** Where it stands now (the runner asked for a fresh look). */
  view(): Promise<SpeechView>;
  /** What's chosen to write words out. */
  engine(): SpeechEngine;
  close(): void;
}

const ID = /^sp_[a-f0-9]{12}$/;
const isService = (v: unknown): v is SpeechService => (SPEECH_SERVICES as readonly unknown[]).includes(v);
const isEngine = (v: unknown): v is SpeechEngine => (ENGINES as readonly unknown[]).includes(v);

/** Spans a runner sent, checked (anything else it said left out). */
function spansOf(v: unknown, max = 5000): SpokenWord[] {
  if (!Array.isArray(v)) return [];
  const out: SpokenWord[] = [];
  for (const s of v.slice(0, max)) {
    if (typeof s !== 'object' || s === null) continue;
    const { start, end, text } = s as Record<string, unknown>;
    if (typeof start !== 'number' || typeof end !== 'number' || typeof text !== 'string') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    out.push({ start, end, text: text.slice(0, 2000) });
  }
  return out;
}

/** What a runner said of where it stands, checked. */
function reportOf(msg: Record<string, unknown>): Omit<SpeechView, 'runner' | 'engine' | 'keysWelcome'> | null {
  const s = msg.state as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const line = (v: unknown, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');
  let state: SpeechReport['state'];
  switch (s.state) {
    case 'absent':
    case 'ready':
      state = { state: s.state, bytes: num(s.bytes) };
      break;
    case 'installing':
      state = { state: 'installing', done: num(s.done), total: num(s.total), line: line(s.line) };
      break;
    case 'unsupported':
      state = { state: 'unsupported', why: line(s.why, 500) };
      break;
    default:
      return null;
  }
  const pair = (v: unknown, a: string, b: string) => {
    const o = v as Record<string, unknown> | undefined;
    return o && typeof o[a] === 'string' && typeof o[b] === 'string'
      ? { [a]: (o[a] as string).slice(0, 80), [b]: (o[b] as string).slice(0, 80) }
      : undefined;
  };
  const engineInfo = pair(msg.engine, 'name', 'version') as SpeechReport['engine'] | undefined;
  const model = pair(msg.model, 'id', 'name') as SpeechReport['model'] | undefined;
  const sizes = msg.sizes as Record<string, unknown> | undefined;
  const keys: SpeechView['keys'] = {};
  const said = (msg.keys ?? {}) as Record<string, unknown>;
  for (const service of SPEECH_SERVICES) {
    const ends = (said[service] as { ends?: unknown } | undefined)?.ends;
    if (typeof ends === 'string' && /^[\x21-\x7e]{1,4}$/.test(ends)) keys[service] = { ends };
  }
  return {
    state,
    ...(typeof msg.error === 'string' ? { error: msg.error.slice(0, 500) } : {}),
    ...(engineInfo ? { engineInfo } : {}),
    ...(model ? { model } : {}),
    ...(sizes && typeof sizes === 'object' ? { sizes: { download: num(sizes.download), disk: num(sizes.disk) } } : {}),
    ...(typeof msg.memory === 'number' ? { memory: num(msg.memory) } : {}),
    ...(typeof msg.platform === 'string' ? { platform: msg.platform.slice(0, 40) } : {}),
    keys,
    ...(typeof msg.keyError === 'string' ? { keyError: msg.keyError.slice(0, 300) } : {}),
  };
}

/** A request's body, read to its end: refused past `max` bytes. */
async function bodyBytes(req: FastifyRequest, max: number): Promise<Uint8Array> {
  const stream = req.body as Readable | undefined;
  if (!stream || typeof (stream as Readable).on !== 'function')
    throw new SpeechRefusal(415, 'A recording is sent as application/x-holo-audio', 'not-audio');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > max) {
      stream.destroy();
      throw new SpeechRefusal(
        413,
        `A recording to write out is at most ${Math.round(max / 1024 / 1024)} MB`,
        'too-big',
      );
    }
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const NAMES: Record<SpeechService, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs' };
/** A service's refusal, as the routes say it: its key refused, out of credit, busy, too long. */
const SERVICE_REASONS: Record<string, string> = {
  key: 'key-refused',
  credit: 'no-credit',
  busy: 'busy',
  'too-big': 'too-big',
};

export function speechRoutes(app: FastifyInstance, o: SpeechOptions): Speech {
  const { live } = o;
  const answerMs = o.answerMs ?? 1500;
  const choiceFile = join(o.dataDir, 'speech.json');
  let last: (Omit<SpeechView, 'runner' | 'engine' | 'keysWelcome'> & { from: LiveClient }) | null = null;
  /** Looks waiting for their answer, by id. */
  const looks = new Map<string, () => void>();
  /** Recordings handed to the runner, by token: once fetched, or a minute on, gone. */
  const audio = new Map<string, { wav: Uint8Array; timer: NodeJS.Timeout }>();
  /** Recordings being written out, by id. */
  const runs = new Map<
    string,
    {
      client: LiveClient;
      seconds: number;
      engine: SpeechEngine;
      timer: NodeJS.Timeout;
      done: (w: SpeechWords) => void;
      fail: (err: SpeechRefusal) => void;
    }
  >();

  /** The engine chosen (`host` until another is). */
  const chosen = (): SpeechEngine => {
    try {
      const v = existsSync(choiceFile)
        ? (JSON.parse(readFileSync(choiceFile, 'utf8')) as { engine?: unknown }).engine
        : null;
      return isEngine(v) ? v : 'host';
    } catch {
      return 'host';
    }
  };
  const choose = (engine: SpeechEngine) => {
    const part = `${choiceFile}.${process.pid}.tmp`;
    writeFileSync(part, `${JSON.stringify({ engine })}\n`);
    renameSync(part, choiceFile);
  };

  live.speech = {
    message(client, msg) {
      if (msg.type === 'speech-state') {
        const r = reportOf(msg);
        if (!r) return;
        last = { ...r, from: client };
        const answered = typeof msg.answers === 'string' ? looks.get(msg.answers) : undefined;
        answered?.();
        return;
      }
      const id = typeof msg.id === 'string' && ID.test(msg.id) ? msg.id : null;
      const run = id ? runs.get(id) : undefined;
      if (!id || !run || run.client !== client) return;
      runs.delete(id);
      clearTimeout(run.timer);
      if (msg.type === 'speech-done') {
        const timing = msg.timing === 'words' || msg.timing === 'none' ? msg.timing : 'stretches';
        const words = spansOf(msg.words);
        const sounds = spansOf(msg.sounds, 500);
        run.done({
          segments: spansOf(msg.segments, 2000),
          timing,
          ...(words.length ? { words } : {}),
          ...(sounds.length ? { sounds } : {}),
          engine: run.engine,
          ms: typeof msg.ms === 'number' ? msg.ms : 0,
          seconds: run.seconds,
        });
      } else
        run.fail(
          new SpeechRefusal(
            409,
            typeof msg.error === 'string' ? msg.error.slice(0, 500) : 'The words couldn’t be written out',
            SERVICE_REASONS[String(msg.reason)] ?? 'failed',
          ),
        );
    },
    gone(client) {
      if (last?.from === client) last = null;
      for (const [id, run] of runs) {
        if (run.client !== client) continue;
        runs.delete(id);
        clearTimeout(run.timer);
        run.fail(new SpeechRefusal(409, 'The runner went away before it wrote out the words', 'runner-gone'));
      }
    },
  };

  const runnerNow = (): { runner: SpeechView['runner']; client: LiveClient | null } => {
    const client = live.speechRunner();
    if (client) return { runner: 'here', client };
    return { runner: live.keyedRunners().length ? 'old' : 'none', client: null };
  };

  const view = async (): Promise<SpeechView> => {
    const engine = chosen();
    const { runner, client } = runnerNow();
    if (!client) return { engine, runner, state: null, keys: {}, keysWelcome: false };
    const id = randomBytes(6).toString('hex');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, answerMs);
      looks.set(id, () => {
        clearTimeout(timer);
        resolve();
      });
      live.sendTo(client, { type: 'speech-look', id });
    });
    looks.delete(id);
    const keysWelcome = client.caps?.speechKeys === true;
    if (!last || last.from !== client) return { engine, runner, state: null, keys: {}, keysWelcome };
    const { from: _, ...said } = last;
    return { engine, runner, ...said, keysWelcome };
  };

  const needRunner = (): LiveClient => {
    const { runner, client } = runnerNow();
    if (client) return client;
    throw runner === 'old'
      ? new SpeechRefusal(409, 'The runner on HO[LO]’s computer is older than speech to text: restart it', 'old-runner')
      : new SpeechRefusal(409, 'The runner on HO[LO]’s computer isn’t connected: start it (holo runner)', 'no-runner');
  };

  const transcribe = async (bytes: Uint8Array, ask: TranscribeAsk = {}): Promise<SpeechWords> => {
    const client = needRunner();
    const engine = ask.engine ?? chosen();
    const known = last?.from === client ? last : null;
    if (engine === 'host' && known?.state && known.state.state !== 'ready') {
      const s = known.state;
      throw s.state === 'unsupported'
        ? new SpeechRefusal(409, s.why, 'unsupported')
        : s.state === 'installing'
          ? new SpeechRefusal(409, 'Speech to text is still being installed', 'installing')
          : new SpeechRefusal(
              409,
              'Speech to text isn’t set up: Settings › Agent › Voice, or holo speech install on HO[LO]’s computer',
              'not-set-up',
            );
    }
    if (engine !== 'host' && known && !known.keys[engine])
      throw new SpeechRefusal(
        409,
        `No ${NAMES[engine]} key is kept on HO[LO]’s computer: add one in Settings › Agent › Voice, or holo speech key set ${engine}`,
        'no-key',
      );
    let made: { wav: Uint8Array; seconds: number };
    try {
      made = engineWav(bytes);
    } catch (err) {
      throw new SpeechRefusal(
        400,
        `That isn’t a recording HO[LO] reads (WAV, FLAC or AIFF): ${err instanceof Error ? err.message : err}`,
        'not-audio',
      );
    }
    const token = randomBytes(16).toString('hex');
    const id = `sp_${randomBytes(6).toString('hex')}`;
    audio.set(token, { wav: made.wav, timer: setTimeout(() => audio.delete(token), AUDIO_MS) });
    return new Promise<SpeechWords>((done, fail) => {
      const limit =
        engine === 'host'
          ? speechTimeout(made.seconds) + SLACK_MS
          : SERVICE_MS * Math.max(1, ask.stretches?.length ?? 1) + made.seconds * 1000;
      const timer = setTimeout(() => {
        runs.delete(id);
        fail(
          new SpeechRefusal(504, `The runner didn’t write out the words within ${Math.round(limit / 1000)} s`, 'quiet'),
        );
      }, limit);
      runs.set(id, { client, seconds: made.seconds, engine, timer, done, fail });
      live.sendTo(client, {
        type: 'speech-run',
        id,
        token,
        seconds: Math.round(made.seconds * 1000) / 1000,
        via: engine,
        ...(ask.stretches?.length ? { stretches: ask.stretches } : {}),
        ...(ask.keywords?.length ? { keywords: ask.keywords } : {}),
      });
    }).finally(() => {
      const kept = audio.get(token);
      if (kept) clearTimeout(kept.timer);
      audio.delete(token);
    });
  };

  const deviceOf = (req: FastifyRequest) => o.device(req.headers.authorization);
  const allowed = (req: FastifyRequest) => deviceOf(req) !== null || live.isRunnerKey(req.headers['x-holo-runner-key']);
  const route =
    (handler: (req: FastifyRequest) => Promise<unknown>, who = allowed) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!who(req))
        return reply.code(401).send({ error: 'Only a device allowed to use the agent, or the runner key, may' });
      try {
        return await handler(req);
      } catch (err) {
        if (err instanceof SpeechRefusal)
          return reply.code(err.status).send({ error: err.message, reason: err.reason });
        throw err;
      }
    };
  /** An ask relayed to the runner as it is; where things stand is the answer. */
  const relay = (type: 'speech-install' | 'speech-cancel' | 'speech-remove') =>
    route(async () => {
      const client = needRunner();
      if (type === 'speech-install' && last?.from === client && last.state?.state === 'unsupported')
        throw new SpeechRefusal(409, last.state.why, 'unsupported');
      live.sendTo(client, { type });
      return view();
    });
  const serviceOf = (req: FastifyRequest): SpeechService => {
    const service = (req.params as { service?: string }).service;
    if (!isService(service)) throw new SpeechRefusal(404, 'The services are openai and elevenlabs', 'no-service');
    return service;
  };
  /** The runner a key may go to: one that takes keys, reaching the server where it can't be read on the way. */
  const keyRunner = (): LiveClient => {
    const client = needRunner();
    if (client.caps?.speechKeys !== true)
      throw new SpeechRefusal(
        409,
        'The runner reaches HO[LO] where a key could be read on the way: add it on HO[LO]’s computer instead (holo speech key set)',
        'not-secure',
      );
    return client;
  };

  app.get('/api/speech', route(view));
  app.put(
    '/api/speech/engine',
    route(async (req) => {
      const engine = (req.body as { engine?: unknown } | undefined)?.engine;
      if (!isEngine(engine)) throw new SpeechRefusal(400, 'engine is host, openai or elevenlabs', 'bad-engine');
      choose(engine);
      return view();
    }),
  );
  app.post('/api/speech/install', relay('speech-install'));
  app.post('/api/speech/cancel', relay('speech-cancel'));
  app.post('/api/speech/remove', relay('speech-remove'));
  // a key, from an allowed device's page on https or this computer only (the command line writes its own)
  app.put(
    '/api/speech/keys/:service',
    route(
      async (req) => {
        if (!secureOrigin(req.headers.origin))
          throw new SpeechRefusal(
            403,
            'Add a key from the computer HO[LO] runs on, or over Tailscale: here it could be read on the way',
            'not-secure',
          );
        const service = serviceOf(req);
        const key = (req.body as { key?: unknown } | undefined)?.key;
        // (its shape is the runner's to check: here only that it's one line of what a key is made of)
        if (typeof key !== 'string' || !/^[\x21-\x7e]{8,400}$/.test(key.trim()))
          throw new SpeechRefusal(400, 'key is the API key, as its service gave it', 'bad-key');
        live.sendTo(keyRunner(), { type: 'speech-key', service, key: key.trim() });
        return { ok: true };
      },
      (req) => deviceOf(req) !== null,
    ),
  );
  app.delete(
    '/api/speech/keys/:service',
    route(async (req) => {
      const service = serviceOf(req);
      live.sendTo(needRunner(), { type: 'speech-key', service, key: null });
      return { ok: true };
    }),
  );
  app.post(
    '/api/speech/transcribe',
    route(async (req) => {
      const via = (req.query as { engine?: unknown } | undefined)?.engine;
      if (via !== undefined && !isEngine(via))
        throw new SpeechRefusal(400, 'engine is host, openai or elevenlabs', 'bad-engine');
      return transcribe(await bodyBytes(req, MAX_SPEECH_AUDIO), via ? { engine: via } : {});
    }),
  );
  // the runner's fetch: the token is the whole of its right to it (good once, for a minute)
  app.get('/api/speech/audio/:token', async (req, reply) => {
    const token = (req.params as { token?: string }).token ?? '';
    const kept = /^[a-f0-9]{32}$/.test(token) ? audio.get(token) : undefined;
    if (!kept) return reply.code(404).send({ error: 'No such recording (it may have been fetched already)' });
    audio.delete(token);
    clearTimeout(kept.timer);
    return reply.header('content-type', 'audio/wav').header('cache-control', 'no-store').send(Buffer.from(kept.wav));
  });

  return {
    transcribe,
    view,
    engine: chosen,
    close() {
      for (const { timer } of audio.values()) clearTimeout(timer);
      audio.clear();
      for (const [id, run] of runs) {
        clearTimeout(run.timer);
        runs.delete(id);
        run.fail(new SpeechRefusal(503, 'HO[LO] is stopping', 'stopping'));
      }
    },
  };
}
