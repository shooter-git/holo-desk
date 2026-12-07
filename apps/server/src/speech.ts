/**
 * Speech to text (docs/agent.md, "Speech to text"): the server runs no commands, so the runner on HO[LO]'s
 * computer sets the engine up and writes out a recording's words (@holo/agent/speech); this relays to it,
 * keeps what it last said, and hands it each recording.
 *
 *   GET  /api/speech                    where it stands (the runner asked for a fresh look, briefly waited for)
 *   POST /api/speech/install            set it up (about 700 MB downloaded on HO[LO]'s computer)
 *   POST /api/speech/cancel             stop an install (what's downloaded is kept for next time)
 *   POST /api/speech/remove             remove it
 *   POST /api/speech/transcribe         a recording's words: WAV, FLAC or AIFF as application/x-holo-audio
 *   GET  /api/speech/audio/:token       the recording, for the runner: once, within a minute
 *
 * All but the last are for a device allowed to use the agent, or the runner key (the command line on this
 * computer). A recording goes to the runner already one channel at 16 bits (`engineWav`), under a token
 * good for one fetch; its words come back as `speech-done`.
 */
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { engineWav, type SpeechReport, type SpokenSegment, speechTimeout } from '@holo/agent/speech';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Live, LiveClient } from './live.ts';

/** The most a recording sent to be written out may be (bytes): two minutes of 24-bit stereo, and room over. */
export const MAX_SPEECH_AUDIO = 64 * 1024 * 1024;
/** How long the runner has to fetch a recording handed to it (ms). */
const AUDIO_MS = 60_000;
/** Time past the engine's own limit for the fetch and the answer (ms). */
const SLACK_MS = 30_000;

/** Where speech to text stands, as the routes say it. */
export interface SpeechView {
  /** No runner here with the key; one older than speech to text; or one that has it. */
  runner: 'none' | 'old' | 'here';
  state: SpeechReport['state'] | null;
  error?: string;
  engine?: SpeechReport['engine'];
  model?: SpeechReport['model'];
  sizes?: SpeechReport['sizes'];
  memory?: number;
  platform?: string;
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
  /** How long writing them out took on the runner (ms). */
  ms: number;
  /** How long the recording is (s). */
  seconds: number;
}

export interface SpeechOptions {
  live: Live;
  /** The device an Authorization header names, if it's one allowed to use the agent. */
  device: (authorization: string | undefined) => string | null;
  /** How long a look is waited for (ms). */
  answerMs?: number;
}

export interface Speech {
  /** A recording's words (WAV, FLAC or AIFF), written out by the runner. Throws a SpeechRefusal. */
  transcribe(bytes: Uint8Array): Promise<SpeechWords>;
  /** Where it stands now (the runner asked for a fresh look). */
  view(): Promise<SpeechView>;
  close(): void;
}

const ID = /^sp_[a-f0-9]{12}$/;

/** The segments a runner sent, checked (anything else it said left out). */
function segmentsOf(v: unknown): SpokenSegment[] {
  if (!Array.isArray(v)) return [];
  const out: SpokenSegment[] = [];
  for (const s of v.slice(0, 2000)) {
    if (typeof s !== 'object' || s === null) continue;
    const { start, end, text } = s as Record<string, unknown>;
    if (typeof start !== 'number' || typeof end !== 'number' || typeof text !== 'string') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    out.push({ start, end, text: text.slice(0, 2000) });
  }
  return out;
}

/** What a runner said of where it stands, checked. */
function reportOf(msg: Record<string, unknown>): Omit<SpeechView, 'runner'> | null {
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
  const engine = pair(msg.engine, 'name', 'version') as SpeechReport['engine'] | undefined;
  const model = pair(msg.model, 'id', 'name') as SpeechReport['model'] | undefined;
  const sizes = msg.sizes as Record<string, unknown> | undefined;
  return {
    state,
    ...(typeof msg.error === 'string' ? { error: msg.error.slice(0, 500) } : {}),
    ...(engine ? { engine } : {}),
    ...(model ? { model } : {}),
    ...(sizes && typeof sizes === 'object' ? { sizes: { download: num(sizes.download), disk: num(sizes.disk) } } : {}),
    ...(typeof msg.memory === 'number' ? { memory: num(msg.memory) } : {}),
    ...(typeof msg.platform === 'string' ? { platform: msg.platform.slice(0, 40) } : {}),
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

export function speechRoutes(app: FastifyInstance, o: SpeechOptions): Speech {
  const { live } = o;
  const answerMs = o.answerMs ?? 1500;
  let last: (Omit<SpeechView, 'runner'> & { from: LiveClient }) | null = null;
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
      timer: NodeJS.Timeout;
      done: (w: SpeechWords) => void;
      fail: (err: SpeechRefusal) => void;
    }
  >();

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
      if (msg.type === 'speech-done')
        run.done({
          segments: segmentsOf(msg.segments),
          ms: typeof msg.ms === 'number' ? msg.ms : 0,
          seconds: run.seconds,
        });
      else
        run.fail(
          new SpeechRefusal(
            409,
            typeof msg.error === 'string' ? msg.error.slice(0, 500) : 'The words couldn’t be written out',
            'failed',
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
    const { runner, client } = runnerNow();
    if (!client) return { runner, state: null };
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
    if (!last || last.from !== client) return { runner, state: null };
    const { from: _, ...said } = last;
    return { runner, ...said };
  };

  const needRunner = (): LiveClient => {
    const { runner, client } = runnerNow();
    if (client) return client;
    throw runner === 'old'
      ? new SpeechRefusal(409, 'The runner on HO[LO]’s computer is older than speech to text: restart it', 'old-runner')
      : new SpeechRefusal(409, 'The runner on HO[LO]’s computer isn’t connected: start it (holo runner)', 'no-runner');
  };

  const transcribe = async (bytes: Uint8Array): Promise<SpeechWords> => {
    const client = needRunner();
    if (last?.from === client && last.state && last.state.state !== 'ready') {
      const s = last.state;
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
      const limit = speechTimeout(made.seconds) + SLACK_MS;
      const timer = setTimeout(() => {
        runs.delete(id);
        fail(
          new SpeechRefusal(504, `The runner didn’t write out the words within ${Math.round(limit / 1000)} s`, 'quiet'),
        );
      }, limit);
      runs.set(id, { client, seconds: made.seconds, timer, done, fail });
      live.sendTo(client, { type: 'speech-run', id, token, seconds: Math.round(made.seconds * 1000) / 1000 });
    }).finally(() => {
      const kept = audio.get(token);
      if (kept) clearTimeout(kept.timer);
      audio.delete(token);
    });
  };

  const allowed = (req: FastifyRequest) =>
    o.device(req.headers.authorization) !== null || live.isRunnerKey(req.headers['x-holo-runner-key']);
  const route =
    (handler: (req: FastifyRequest) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
      if (!allowed(req))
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

  app.get('/api/speech', route(view));
  app.post('/api/speech/install', relay('speech-install'));
  app.post('/api/speech/cancel', relay('speech-cancel'));
  app.post('/api/speech/remove', relay('speech-remove'));
  app.post(
    '/api/speech/transcribe',
    route(async (req) => transcribe(await bodyBytes(req, MAX_SPEECH_AUDIO))),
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
