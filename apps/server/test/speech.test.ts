/**
 * Speech to text through the server (speech.ts): only for a device allowed to use the agent or the runner
 * key; where it stands, asked of the runner; an install relayed; and a recording handed to the runner under
 * a token good once, made mono 16-bit first, its words relayed back. A stand-in runner on a stand-in live
 * channel answers as @holo/agent/speech's does.
 */
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { Live, LiveClient } from '../src/live.ts';
import { speechRoutes } from '../src/speech.ts';

const KEY = 'runner-key-for-tests';
const DEVICE = 'Bearer device-token';

/** A WAV of 16-bit stereo silence, `seconds` long at 8 kHz. */
function wavOf(seconds: number): Buffer {
  const frames = Math.round(seconds * 8000);
  const b = Buffer.alloc(44 + frames * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + frames * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames * 4, 40);
  return b;
}

const READY = {
  type: 'speech-state',
  state: { state: 'ready', bytes: 702_000_000 },
  engine: { name: 'sherpa-onnx', version: '2.0.3' },
  model: { id: 'parakeet-tdt-0.6b-v3-int8', name: 'Parakeet TDT 0.6B v3' },
  sizes: { download: 704_566_128, disk: 704_566_128 },
  memory: 16 * 1024 ** 3,
  platform: 'linux-x64',
};

interface World {
  app: ReturnType<typeof Fastify>;
  live: Live;
  sent: Record<string, unknown>[];
  runner: LiveClient;
  /** What the stand-in runner does with what it's sent. */
  answer: (msg: Record<string, unknown>) => void;
}
let closing: (() => Promise<void>) | null = null;
afterEach(async () => {
  await closing?.();
  closing = null;
});

/** The routes over a live channel with a runner: one that has speech to text, an older one, or none. */
function world(kind: 'speech' | 'old' | 'none' = 'speech'): World {
  const app = Fastify();
  app.addContentTypeParser('application/x-holo-audio', (_req, payload, done) => done(null, payload));
  const runner = {
    role: 'runner',
    keyed: true,
    name: 'host',
    caps: { speech: kind === 'speech' },
  } as unknown as LiveClient;
  const sent: Record<string, unknown>[] = [];
  const w = { app, sent, runner, answer: (_msg: Record<string, unknown>) => undefined } as unknown as World;
  const live = {
    speech: null,
    speechRunner: () => (kind === 'speech' ? runner : null),
    keyedRunners: () => (kind === 'none' ? [] : [runner]),
    isRunnerKey: (k: unknown) => k === KEY,
    sendTo: (_c: LiveClient, msg: Record<string, unknown>) => {
      sent.push(msg);
      queueMicrotask(() => w.answer(msg));
    },
  } as unknown as Live;
  w.live = live;
  const speech = speechRoutes(app, { live, device: (h) => (h === DEVICE ? 'dev_1' : null), answerMs: 200 });
  closing = async () => {
    speech.close();
    await app.close();
  };
  return w;
}

const say = (w: World, msg: Record<string, unknown>) => w.live.speech?.message(w.runner, msg);

describe('speech to text through the server', () => {
  it('is only for a device allowed to use the agent, or the runner key', async () => {
    const w = world();
    w.answer = (m) => m.type === 'speech-look' && say(w, { ...READY, answers: m.id });
    expect((await w.app.inject({ url: '/api/speech' })).statusCode).toBe(401);
    expect((await w.app.inject({ url: '/api/speech', headers: { authorization: 'Bearer other' } })).statusCode).toBe(
      401,
    );
    const byDevice = await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } });
    expect(byDevice.statusCode).toBe(200);
    const byKey = await w.app.inject({ url: '/api/speech', headers: { 'x-holo-runner-key': KEY } });
    expect(byKey.json()).toEqual({ runner: 'here', ...READY, type: undefined });
    expect(
      (
        await w.app.inject({
          method: 'POST',
          url: '/api/speech/transcribe',
          headers: { 'content-type': 'application/x-holo-audio' },
          payload: wavOf(1),
        })
      ).statusCode,
    ).toBe(401);
  });

  it('says where it stands: no runner, an older runner, or what the runner says (asked afresh)', async () => {
    const none = world('none');
    expect((await none.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json()).toEqual({
      runner: 'none',
      state: null,
    });
    await closing?.();
    const old = world('old');
    expect((await old.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json()).toEqual({
      runner: 'old',
      state: null,
    });
    const refused = await old.app.inject({
      method: 'POST',
      url: '/api/speech/install',
      headers: { authorization: DEVICE },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      error: 'The runner on HO[LO]’s computer is older than speech to text: restart it',
      reason: 'old-runner',
    });
    await closing?.();
    const w = world();
    w.answer = (m) =>
      m.type === 'speech-look' &&
      say(w, { ...READY, answers: m.id, state: { state: 'installing', done: 5, total: 10, line: 'Downloading' } });
    const view = (await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json();
    expect(view.state).toEqual({ state: 'installing', done: 5, total: 10, line: 'Downloading' });
    expect(w.sent.filter((m) => m.type === 'speech-look')).toHaveLength(1);
    // what it said that isn't a state is left out
    say(w, { type: 'speech-state', state: { state: 'flying' } });
    w.answer = () => undefined;
    const kept = (await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json();
    expect(kept.state.state).toBe('installing');
  });

  it('relays an install, a cancel and a removal, but not an install that can’t run there', async () => {
    const w = world();
    w.answer = (m) => m.type === 'speech-look' && say(w, { ...READY, answers: m.id });
    for (const what of ['install', 'cancel', 'remove'])
      expect(
        (await w.app.inject({ method: 'POST', url: `/api/speech/${what}`, headers: { 'x-holo-runner-key': KEY } }))
          .statusCode,
      ).toBe(200);
    expect(w.sent.map((m) => m.type).filter((t) => t !== 'speech-look')).toEqual([
      'speech-install',
      'speech-cancel',
      'speech-remove',
    ]);
    say(w, { ...READY, state: { state: 'unsupported', why: 'The speech engine needs a Linux with glibc' } });
    const no = await w.app.inject({ method: 'POST', url: '/api/speech/install', headers: { authorization: DEVICE } });
    expect(no.statusCode).toBe(409);
    expect(no.json()).toEqual({ error: 'The speech engine needs a Linux with glibc', reason: 'unsupported' });
  });

  it('hands the runner a recording, mono 16-bit, under a token good once, and gives back its words', async () => {
    const w = world();
    say(w, READY);
    let fetched: { status: number; type: string | undefined; size: number; again: number } | null = null;
    w.answer = async (m) => {
      if (m.type !== 'speech-run') return;
      const first = await w.app.inject({ url: `/api/speech/audio/${m.token}` });
      const again = await w.app.inject({ url: `/api/speech/audio/${m.token}` });
      const body = first.rawPayload;
      fetched = {
        status: first.statusCode,
        type: first.headers['content-type'] as string | undefined,
        size: body.length,
        again: again.statusCode,
      };
      expect(body.readUInt16LE(22)).toBe(1);
      expect(body.readUInt16LE(34)).toBe(16);
      expect(m.seconds).toBe(2);
      say(w, {
        type: 'speech-done',
        id: m.id,
        segments: [
          { start: 0.4, end: 1.6, text: 'Add a vocal track to the second verse' },
          { start: 'bad', end: 2, text: 'left out' },
        ],
        ms: 2500,
      });
    };
    const r = await w.app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { authorization: DEVICE, 'content-type': 'application/x-holo-audio' },
      payload: wavOf(2),
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({
      segments: [{ start: 0.4, end: 1.6, text: 'Add a vocal track to the second verse' }],
      ms: 2500,
      seconds: 2,
    });
    // one channel, 16 bits, 2 s at 8 kHz; and the token was good once
    expect(fetched).toEqual({ status: 200, type: 'audio/wav', size: 44 + 16000 * 2, again: 404 });
    const run = w.sent.find((m) => m.type === 'speech-run');
    expect((await w.app.inject({ url: `/api/speech/audio/${run?.token}` })).statusCode).toBe(404);
  });

  it('refuses plainly: not set up, not a recording, the runner gone, the runner failing, no runner', async () => {
    const w = world();
    const post = (payload: Buffer) =>
      w.app.inject({
        method: 'POST',
        url: '/api/speech/transcribe',
        headers: { 'x-holo-runner-key': KEY, 'content-type': 'application/x-holo-audio' },
        payload,
      });
    say(w, { ...READY, state: { state: 'absent', bytes: 0 } });
    const absent = await post(wavOf(1));
    expect(absent.statusCode).toBe(409);
    expect(absent.json().reason).toBe('not-set-up');
    say(w, READY);
    const junk = await post(Buffer.from('not a recording'));
    expect(junk.statusCode).toBe(400);
    expect(junk.json().reason).toBe('not-audio');
    w.answer = (m) => m.type === 'speech-run' && w.live.speech?.gone(w.runner);
    const gone = await post(wavOf(1));
    expect(gone.json()).toEqual({ error: 'The runner went away before it wrote out the words', reason: 'runner-gone' });
    say(w, READY);
    w.answer = (m) =>
      m.type === 'speech-run' &&
      say(w, { type: 'speech-failed', id: m.id, error: 'The speech engine stopped (exit 3)' });
    const failed = await post(wavOf(1));
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toEqual({ error: 'The speech engine stopped (exit 3)', reason: 'failed' });
    // an answer from another runner, or for no such run, is left unheard
    w.answer = (m) => {
      if (m.type !== 'speech-run') return;
      w.live.speech?.message({ ...w.runner } as LiveClient, { type: 'speech-done', id: m.id, segments: [] });
      say(w, { type: 'speech-done', id: 'sp_ffffffffffff', segments: [] });
      say(w, { type: 'speech-done', id: m.id, segments: [{ start: 0, end: 1, text: 'Mine' }], ms: 1 });
    };
    expect((await post(wavOf(1))).json().segments).toEqual([{ start: 0, end: 1, text: 'Mine' }]);
    await closing?.();
    const none = world('none');
    const nobody = await none.app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { authorization: DEVICE, 'content-type': 'application/x-holo-audio' },
      payload: wavOf(1),
    });
    expect(nobody.json()).toEqual({
      error: 'The runner on HO[LO]’s computer isn’t connected: start it (holo runner)',
      reason: 'no-runner',
    });
  });
});
