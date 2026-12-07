/**
 * Speech to text through the server (speech.ts): only for a device allowed to use the agent or the runner
 * key; where it stands, asked of the runner; the engine chosen and kept; a service's key handed on only
 * from a secure page to a runner that may take it; an install relayed; and a recording handed to the
 * runner under a token good once, made mono 16-bit first, with the engine to use, its words relayed back. A
 * stand-in runner on a stand-in live channel answers as @holo/agent/speech's does.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Live, LiveClient } from '../src/live.ts';
import { speechRoutes } from '../src/speech.ts';

const KEY = 'runner-key-for-tests';
const DEVICE = 'Bearer device-token';
const SECURE = { authorization: DEVICE, origin: 'https://holo.example.ts.net' };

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
  keys: {},
};

interface World {
  app: ReturnType<typeof Fastify>;
  live: Live;
  sent: Record<string, unknown>[];
  runner: LiveClient;
  dataDir: string;
  /** What the stand-in runner does with what it's sent. */
  answer: (msg: Record<string, unknown>) => void;
}
let closing: (() => Promise<void>) | null = null;
const made: string[] = [];
afterEach(async () => {
  await closing?.();
  closing = null;
});
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** The routes over a live channel with a runner: one that has speech to text (taking keys or not), an older one, or none. */
function world(kind: 'speech' | 'old' | 'none' = 'speech', speechKeys = true): World {
  const app = Fastify();
  app.addContentTypeParser('application/x-holo-audio', (_req, payload, done) => done(null, payload));
  const dataDir = mkdtempSync(join(tmpdir(), 'holo-speech-routes-'));
  made.push(dataDir);
  const runner = {
    role: 'runner',
    keyed: true,
    name: 'host',
    caps: { speech: kind === 'speech', speechKeys: kind === 'speech' && speechKeys },
  } as unknown as LiveClient;
  const sent: Record<string, unknown>[] = [];
  const w = { app, sent, runner, dataDir, answer: (_msg: Record<string, unknown>) => undefined } as unknown as World;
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
  const speech = speechRoutes(app, { live, dataDir, device: (h) => (h === DEVICE ? 'dev_1' : null), answerMs: 200 });
  closing = async () => {
    speech.close();
    await app.close();
  };
  return w;
}

const say = (w: World, msg: Record<string, unknown>) => w.live.speech?.message(w.runner, msg);
const looked = (w: World, extra: Record<string, unknown> = {}) => {
  w.answer = (m) => m.type === 'speech-look' && say(w, { ...READY, ...extra, answers: m.id });
};
const post = (w: World, payload: Buffer, query = '') =>
  w.app.inject({
    method: 'POST',
    url: `/api/speech/transcribe${query}`,
    headers: { 'x-holo-runner-key': KEY, 'content-type': 'application/x-holo-audio' },
    payload,
  });

describe('speech to text through the server', () => {
  it('is only for a device allowed to use the agent, or the runner key', async () => {
    const w = world();
    looked(w);
    expect((await w.app.inject({ url: '/api/speech' })).statusCode).toBe(401);
    expect((await w.app.inject({ url: '/api/speech', headers: { authorization: 'Bearer other' } })).statusCode).toBe(
      401,
    );
    expect((await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).statusCode).toBe(200);
    const byKey = await w.app.inject({ url: '/api/speech', headers: { 'x-holo-runner-key': KEY } });
    expect(byKey.json()).toEqual({
      engine: 'host',
      runner: 'here',
      state: READY.state,
      engineInfo: READY.engine,
      model: READY.model,
      sizes: READY.sizes,
      memory: READY.memory,
      platform: READY.platform,
      keys: {},
      keysWelcome: true,
    });
    const anon = await w.app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { 'content-type': 'application/x-holo-audio' },
      payload: wavOf(1),
    });
    expect(anon.statusCode).toBe(401);
  });

  it('says where it stands: no runner, an older runner, or what the runner says (asked afresh)', async () => {
    const none = world('none');
    expect((await none.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json()).toEqual({
      engine: 'host',
      runner: 'none',
      state: null,
      keys: {},
      keysWelcome: false,
    });
    await closing?.();
    const old = world('old');
    expect((await old.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json()).toMatchObject({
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
    looked(w, { state: { state: 'installing', done: 5, total: 10, line: 'Downloading' } });
    const view = (await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json();
    expect(view.state).toEqual({ state: 'installing', done: 5, total: 10, line: 'Downloading' });
    expect(w.sent.filter((m) => m.type === 'speech-look')).toHaveLength(1);
    // what it said that isn't a state is left out
    say(w, { type: 'speech-state', state: { state: 'flying' } });
    w.answer = () => undefined;
    const kept = (await w.app.inject({ url: '/api/speech', headers: { authorization: DEVICE } })).json();
    expect(kept.state.state).toBe('installing');
  });

  it('keeps the engine chosen, in its data folder', async () => {
    const w = world();
    looked(w);
    const put = (engine: unknown) =>
      w.app.inject({
        method: 'PUT',
        url: '/api/speech/engine',
        headers: { authorization: DEVICE },
        payload: { engine },
      });
    expect((await put('elevenlabs')).json().engine).toBe('elevenlabs');
    expect(JSON.parse(readFileSync(join(w.dataDir, 'speech.json'), 'utf8'))).toEqual({ engine: 'elevenlabs' });
    expect((await w.app.inject({ url: '/api/speech', headers: { 'x-holo-runner-key': KEY } })).json().engine).toBe(
      'elevenlabs',
    );
    const bad = await put('whisper');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().reason).toBe('bad-engine');
  });

  it('hands a service’s key to the runner only from a secure page, and forgets one when asked', async () => {
    const w = world();
    const put = (headers: Record<string, string>, service = 'elevenlabs', key: unknown = `sk_${'a1'.repeat(24)}`) =>
      w.app.inject({ method: 'PUT', url: `/api/speech/keys/${service}`, headers, payload: { key } });
    expect((await put(SECURE)).json()).toEqual({ ok: true });
    expect(w.sent.at(-1)).toEqual({ type: 'speech-key', service: 'elevenlabs', key: `sk_${'a1'.repeat(24)}` });
    // from a page on plain http across a network: refused, nothing sent
    const before = w.sent.length;
    const plain = await put({ authorization: DEVICE, origin: 'http://192.168.1.20:47800' });
    expect(plain.statusCode).toBe(403);
    expect(plain.json().reason).toBe('not-secure');
    // the runner key can't hand one over (the command line writes its own), nor can no one
    expect((await put({ 'x-holo-runner-key': KEY, origin: 'http://localhost:47800' })).statusCode).toBe(401);
    expect((await put(SECURE, 'whisper')).statusCode).toBe(404);
    expect((await put(SECURE, 'openai', 'short')).json().reason).toBe('bad-key');
    expect(w.sent.length).toBe(before);
    const forget = await w.app.inject({
      method: 'DELETE',
      url: '/api/speech/keys/openai',
      headers: { 'x-holo-runner-key': KEY },
    });
    expect(forget.json()).toEqual({ ok: true });
    expect(w.sent.at(-1)).toEqual({ type: 'speech-key', service: 'openai', key: null });
    await closing?.();
    // a runner that reaches the server where a key could be read takes none
    const far = world('speech', false);
    const refused = await far.app.inject({
      method: 'PUT',
      url: '/api/speech/keys/openai',
      headers: SECURE,
      payload: { key: `sk-proj-${'x'.repeat(40)}` },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().reason).toBe('not-secure');
    expect(far.sent).toEqual([]);
  });

  it('relays an install, a cancel and a removal, but not an install that can’t run there', async () => {
    const w = world();
    looked(w);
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
      expect(m.via).toBe('host');
      say(w, {
        type: 'speech-done',
        id: m.id,
        segments: [
          { start: 0.4, end: 1.6, text: 'Add a vocal track to the second verse' },
          { start: 'bad', end: 2, text: 'left out' },
        ],
        timing: 'stretches',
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
      timing: 'stretches',
      engine: 'host',
      ms: 2500,
      seconds: 2,
    });
    // one channel, 16 bits, 2 s at 8 kHz; and the token was good once
    expect(fetched).toEqual({ status: 200, type: 'audio/wav', size: 44 + 16000 * 2, again: 404 });
    const run = w.sent.find((m) => m.type === 'speech-run');
    expect((await w.app.inject({ url: `/api/speech/audio/${run?.token}` })).statusCode).toBe(404);
  });

  it('writes out a recording by the service chosen, on its key, with each word’s time where it gives them', async () => {
    const w = world();
    const withKey = { ...READY, keys: { elevenlabs: { ends: 'a1a1' } } };
    looked(w, { keys: { elevenlabs: { ends: 'a1a1' } } });
    await w.app.inject({
      method: 'PUT',
      url: '/api/speech/engine',
      headers: { authorization: DEVICE },
      payload: { engine: 'elevenlabs' },
    });
    // (HO[LO]'s own engine needn't be set up for a service)
    say(w, { ...withKey, state: { state: 'absent', bytes: 0 } });
    w.answer = (m) =>
      m.type === 'speech-run' &&
      say(w, {
        type: 'speech-done',
        id: m.id,
        segments: [{ start: 0.4, end: 1.5, text: 'Add a vocal track' }],
        timing: 'words',
        words: [{ start: 0.4, end: 0.6, text: 'Add' }],
        sounds: [{ start: 1.8, end: 6.2, text: '(humming)' }],
        ms: 900,
      });
    const r = await post(w, wavOf(1));
    expect(r.statusCode, r.body).toBe(200);
    expect(w.sent.find((m) => m.type === 'speech-run')?.via).toBe('elevenlabs');
    expect(r.json()).toEqual({
      segments: [{ start: 0.4, end: 1.5, text: 'Add a vocal track' }],
      timing: 'words',
      words: [{ start: 0.4, end: 0.6, text: 'Add' }],
      sounds: [{ start: 1.8, end: 6.2, text: '(humming)' }],
      engine: 'elevenlabs',
      ms: 900,
      seconds: 1,
    });
    // asked for OpenAI, with no key kept for it: refused before anything goes
    const runs = w.sent.length;
    const nokey = await post(w, wavOf(1), '?engine=openai');
    expect(nokey.statusCode).toBe(409);
    expect(nokey.json()).toEqual({
      error:
        'No OpenAI key is kept on HO[LO]’s computer: add one in Settings › Agent › Voice, or holo speech key set openai',
      reason: 'no-key',
    });
    expect(w.sent.length).toBe(runs);
    expect((await post(w, wavOf(1), '?engine=whisper')).json().reason).toBe('bad-engine');
  });

  it('refuses plainly: not set up, not a recording, the runner gone, the runner failing, no runner', async () => {
    const w = world();
    say(w, { ...READY, state: { state: 'absent', bytes: 0 } });
    const absent = await post(w, wavOf(1));
    expect(absent.statusCode).toBe(409);
    expect(absent.json().reason).toBe('not-set-up');
    say(w, READY);
    const junk = await post(w, Buffer.from('not a recording'));
    expect(junk.statusCode).toBe(400);
    expect(junk.json().reason).toBe('not-audio');
    w.answer = (m) => m.type === 'speech-run' && w.live.speech?.gone(w.runner);
    const gone = await post(w, wavOf(1));
    expect(gone.json()).toEqual({ error: 'The runner went away before it wrote out the words', reason: 'runner-gone' });
    say(w, READY);
    w.answer = (m) =>
      m.type === 'speech-run' &&
      say(w, { type: 'speech-failed', id: m.id, error: 'The speech engine stopped (exit 3)' });
    const failed = await post(w, wavOf(1));
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toEqual({ error: 'The speech engine stopped (exit 3)', reason: 'failed' });
    // a service's refusal keeps what to put right
    w.answer = (m) =>
      m.type === 'speech-run' &&
      say(w, { type: 'speech-failed', id: m.id, error: 'The ElevenLabs account is out of credit', reason: 'credit' });
    expect((await post(w, wavOf(1))).json().reason).toBe('no-credit');
    // an answer from another runner, or for no such run, is left unheard
    w.answer = (m) => {
      if (m.type !== 'speech-run') return;
      w.live.speech?.message({ ...w.runner } as LiveClient, { type: 'speech-done', id: m.id, segments: [] });
      say(w, { type: 'speech-done', id: 'sp_ffffffffffff', segments: [] });
      say(w, { type: 'speech-done', id: m.id, segments: [{ start: 0, end: 1, text: 'Mine' }], ms: 1 });
    };
    expect((await post(w, wavOf(1))).json().segments).toEqual([{ start: 0, end: 1, text: 'Mine' }]);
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
