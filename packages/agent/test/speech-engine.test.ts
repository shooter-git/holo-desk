/**
 * A recording's words written out (speech/engine.ts, wav.ts) and the runner's part (speech/runner.ts): the
 * program's lines read as it prints them (taken from a real run), its arguments, its time limit, a program
 * that fails, a recording made mono 16-bit first; and the runner's messages, with a stand-in program,
 * install and server.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CloudSpeechError,
  engineWav,
  type Machine,
  SpeechError,
  type SpeechFiles,
  type SpeechPins,
  segmentsOf,
  speechArgs,
  speechRunner,
  speechThreads,
  speechTimeout,
  transcribe,
} from '../src/speech/index.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-speech-engine-'));
  made.push(d);
  return d;
};

// what the program printed for a take of speech, singing, then speech (its first line on its error stream)
const PRINTED = `0.358 -- 4.108: Ask not what your country can do for you. Ask what you can do for your country.
12.934 -- 15.936: Alles hat ein Ende, nur die Wurst hat zwei.
`;

const FILES: SpeechFiles = {
  program: '/speech/engine-2.0.3/bin/sherpa-onnx-vad-with-offline-asr',
  model: {
    'encoder.int8.onnx': '/speech/m/encoder.int8.onnx',
    'decoder.int8.onnx': '/speech/m/decoder.int8.onnx',
    'joiner.int8.onnx': '/speech/m/joiner.int8.onnx',
    'tokens.txt': '/speech/m/tokens.txt',
    'silero_vad.onnx': '/speech/m/silero_vad.onnx',
  },
};

/** A stand-in program: a Node script, run in the program's place, doing what `body` says. */
function standIn(body: string) {
  const dir = scratch();
  const script = join(dir, 'program.mjs');
  writeFileSync(script, body);
  const seen: string[][] = [];
  return {
    seen,
    spawn: (_command: string, args: string[]) => {
      seen.push(args);
      return spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    },
  };
}

describe('the speech engine', () => {
  it('reads each stretch of speech from the lines it prints, and nothing else', () => {
    expect(segmentsOf(`Started\n${PRINTED}Done!\n\nElapsed seconds: 0.278 s\n0.1 -- 0.4: \n`)).toEqual([
      {
        start: 0.358,
        end: 4.108,
        text: 'Ask not what your country can do for you. Ask what you can do for your country.',
      },
      { start: 12.934, end: 15.936, text: 'Alles hat ein Ende, nur die Wurst hat zwei.' },
    ]);
    expect(segmentsOf('')).toEqual([]);
  });

  it('runs on one fewer thread than the computer has, at most four, and gets more time for a longer take', () => {
    expect([1, 2, 3, 5, 16].map((n) => speechThreads(n))).toEqual([1, 1, 2, 4, 4]);
    expect(speechTimeout(0)).toBe(60_000);
    expect(speechTimeout(120)).toBe(180_000);
    expect(speechTimeout(3600)).toBe(600_000);
    expect(speechArgs(FILES, '/tmp/take.wav', 3)).toEqual([
      '--print-args=false',
      '--silero-vad-model=/speech/m/silero_vad.onnx',
      '--tokens=/speech/m/tokens.txt',
      '--encoder=/speech/m/encoder.int8.onnx',
      '--decoder=/speech/m/decoder.int8.onnx',
      '--joiner=/speech/m/joiner.int8.onnx',
      '--model-type=nemo_transducer',
      '--num-threads=3',
      '/tmp/take.wav',
    ]);
  });

  it('gives back the words the program prints for a recording', async () => {
    const p = standIn(
      `process.stderr.write('Started\\n'); process.stdout.write(${JSON.stringify(PRINTED)}); process.stderr.write('Elapsed seconds: 2.7 s\\n');`,
    );
    const heard = await transcribe(FILES, '/tmp/take.wav', { threads: 2, spawn: p.spawn });
    expect(heard.segments.map((s) => s.text)).toEqual([
      'Ask not what your country can do for you. Ask what you can do for your country.',
      'Alles hat ein Ende, nur die Wurst hat zwei.',
    ]);
    expect(heard.ms).toBeGreaterThanOrEqual(0);
    expect(p.seen[0]?.at(-1)).toBe('/tmp/take.wav');
    expect(p.seen[0]).toContain('--num-threads=2');
  });

  it('fails plainly: a recording it can’t read, a program that stops, one that takes too long, a stop', async () => {
    const unread = standIn(`process.stderr.write("Failed to read '/tmp/take.wav'\\n");`);
    await expect(transcribe(FILES, '/tmp/take.wav', { spawn: unread.spawn })).rejects.toThrow(
      'The speech engine couldn’t read the recording',
    );
    const stops = standIn(`process.stderr.write('Some ONNX error\\n'); process.exit(3);`);
    await expect(transcribe(FILES, '/tmp/take.wav', { spawn: stops.spawn })).rejects.toThrow(
      'The speech engine stopped (exit 3): Some ONNX error',
    );
    const slow = standIn('setTimeout(() => {}, 60_000);');
    const late = await transcribe(FILES, '/tmp/take.wav', { spawn: slow.spawn, timeoutMs: 300 }).catch(
      (e: unknown) => e,
    );
    expect(late).toBeInstanceOf(SpeechError);
    expect((late as Error).message).toBe('Writing out the words took longer than 0 s');
    const stop = new AbortController();
    const asked = transcribe(FILES, '/tmp/take.wav', {
      spawn: standIn('setTimeout(() => {}, 60_000);').spawn,
      signal: stop.signal,
    });
    setTimeout(() => stop.abort(), 100);
    await expect(asked).rejects.toThrow('Stopped');
    await expect(
      transcribe({ ...FILES, program: '/nowhere/at/all' }, '/tmp/take.wav', {
        spawn: (c, a) => spawn(c, a),
      }),
    ).rejects.toThrow(/^The speech engine couldn’t start/);
  });

  it('makes a recording one channel at 16 bits for it, at its own rate', () => {
    // 24-bit stereo at 22.05 kHz: left 0.5, right −0.25 for 0.1 s
    const frames = 2205;
    const data = Buffer.alloc(frames * 6);
    for (let i = 0; i < frames; i++) {
      data.writeIntLE(Math.round(0.5 * 2 ** 23), i * 6, 3);
      data.writeIntLE(Math.round(-0.25 * 2 ** 23), i * 6 + 3, 3);
    }
    const head = Buffer.alloc(44);
    head.write('RIFF', 0);
    head.writeUInt32LE(36 + data.length, 4);
    head.write('WAVEfmt ', 8);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(2, 22);
    head.writeUInt32LE(22050, 24);
    head.writeUInt32LE(22050 * 6, 28);
    head.writeUInt16LE(6, 32);
    head.writeUInt16LE(24, 34);
    head.write('data', 36);
    head.writeUInt32LE(data.length, 40);
    const { wav, seconds } = engineWav(new Uint8Array(Buffer.concat([head, data])));
    expect(seconds).toBeCloseTo(0.1, 5);
    const out = Buffer.from(wav);
    expect(out.toString('ascii', 0, 4)).toBe('RIFF');
    expect(out.readUInt16LE(22)).toBe(1);
    expect(out.readUInt32LE(24)).toBe(22050);
    expect(out.readUInt16LE(34)).toBe(16);
    expect(out.readUInt32LE(40)).toBe(frames * 2);
    // the two channels' mean, 0.125
    expect(out.readInt16LE(44)).toBe(Math.round(0.125 * 32767));
    expect(() => engineWav(new Uint8Array(Buffer.from('not a recording')))).toThrow();
  });
});

describe('the runner’s speech to text', () => {
  const LINUX: Machine = { platform: 'linux', arch: 'x64', glibc: '2.39' };
  const PINS_ANY = {
    engine: {
      name: 'sherpa-onnx',
      version: '9.9.9',
      command: 'x',
      platforms: {
        'linux-x64': [],
        'linux-arm64': [],
        'darwin-x64': [],
        'darwin-arm64': [],
        'win32-x64': [],
        'win32-arm64': [],
      },
    },
    model: { id: 'm', name: 'Model', files: [] },
  } satisfies SpeechPins;
  let server: Server;
  let base = '';
  const fetched: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      fetched.push(req.url ?? '');
      if (req.url?.includes('dddd')) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'audio/wav' }).end('RIFF-stand-in');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

  /** A runner over an install that's ready (ready.json and nothing else is checked by a stand-in transcribe). */
  function runner(o: Partial<Parameters<typeof speechRunner>[0]> = {}) {
    const sent: Record<string, unknown>[] = [];
    const home = scratch();
    const dir = join(home, 'speech');
    const keysFile = join(home, 'agent-keys.json');
    const r = speechRunner({
      base,
      send: (m) => sent.push(m),
      log: () => undefined,
      dir,
      machine: LINUX,
      pins: PINS_ANY,
      keysFile,
      ...o,
    });
    return { r, sent, dir, keysFile };
  }
  const ready = (dir: string) => {
    // a ready install of the stand-in pins: no engine files, no model files
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ready.json'), JSON.stringify({ engine: '9.9.9', platform: 'linux-x64', model: 'm' }));
  };

  it('says where it stands when asked, answering the look by its id', () => {
    const { r, sent } = runner();
    // (on this computer, keys may come to it)
    expect(r.caps).toEqual({ speech: true, speechKeys: true });
    expect(runner({ base: 'http://192.168.1.20:47800' }).r.caps).toEqual({ speech: true });
    expect(r.handle({ type: 'speech-look', id: 'look1' })).toBe(true);
    expect(r.handle({ type: 'something-else' })).toBe(false);
    expect(sent[0]).toMatchObject({
      type: 'speech-state',
      answers: 'look1',
      state: { state: 'absent', bytes: 0 },
      engine: { name: 'sherpa-onnx', version: '9.9.9' },
      model: { id: 'm', name: 'Model' },
      platform: 'linux-x64',
      keys: {},
    });
    expect(typeof sent[0]?.memory).toBe('number');
  });

  it('installs when asked, saying how it goes, and says why it failed', async () => {
    let calls = 0;
    const { r, sent } = runner({
      progressMs: 0,
      install: async (_dir, o) => {
        calls++;
        o?.onProgress?.(10, 100, 'Downloading the speech engine (32 MB)');
        o?.onProgress?.(60, 100, 'Downloading the speech model, Model (642 MB)');
        throw new SpeechError('The download from huggingface.co was cut off', 'download');
      },
    });
    r.handle({ type: 'speech-install' });
    // (asked again while it installs: one install)
    r.handle({ type: 'speech-install' });
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ state: { state: 'absent' } }));
    expect(calls).toBe(1);
    const states = sent.map((m) => m.state as Record<string, unknown>);
    expect(states[0]).toMatchObject({ state: 'installing', line: 'Starting' });
    expect(states).toContainEqual({
      state: 'installing',
      done: 60,
      total: 100,
      line: 'Downloading the speech model, Model (642 MB)',
    });
    expect(sent.at(-1)).toMatchObject({
      state: { state: 'absent' },
      error: 'The download from huggingface.co was cut off',
    });
  });

  it('stops an install when asked', async () => {
    let stopped = false;
    const { r, sent } = runner({
      install: (_dir, o) =>
        new Promise((_ok, fail) =>
          o?.signal?.addEventListener('abort', () => {
            stopped = true;
            fail(new SpeechError('The install was stopped: it carries on from there next time', 'failed'));
          }),
        ),
    });
    r.handle({ type: 'speech-install' });
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ state: { state: 'installing' } }));
    r.handle({ type: 'speech-cancel' });
    await vi.waitFor(() => expect(stopped).toBe(true));
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ state: { state: 'absent' } }));
    expect(sent.at(-1)).toMatchObject({
      state: { state: 'absent' },
      error: 'The install was stopped: it carries on from there next time',
    });
  });

  it('writes out a recording fetched by its token, one at a time, and says so when it can’t', async () => {
    const order: string[] = [];
    let release = () => {};
    const { r, sent, dir } = runner({
      transcribe: async (_files, wav, seconds) => {
        order.push(`${wav.endsWith('take.wav')}:${seconds}`);
        if (order.length === 1) await new Promise<void>((ok) => (release = ok));
        return {
          segments: [{ start: 0.5, end: 1.5, text: `Take ${order.length}` }],
          timing: 'stretches' as const,
          ms: 12,
        };
      },
    });
    // not set up yet
    r.handle({ type: 'speech-run', id: 'sp_000000000001', token: 'a'.repeat(32), seconds: 4 });
    await vi.waitFor(() => expect(sent.at(-1)?.id).toBe('sp_000000000001'));
    expect(sent.at(-1)).toEqual({
      type: 'speech-failed',
      id: 'sp_000000000001',
      error: 'Speech to text isn’t set up on HO[LO]’s computer',
    });
    ready(dir);
    const token = 'b'.repeat(32);
    r.handle({ type: 'speech-run', id: 'sp_000000000002', token, seconds: 4 });
    r.handle({ type: 'speech-run', id: 'sp_000000000003', token, seconds: 6 });
    r.handle({ type: 'speech-run', id: 'sp_000000000004', token, seconds: 1 });
    r.handle({ type: 'speech-run', id: 'sp_000000000005', token, seconds: 1 });
    // a fifth while one runs and three wait: refused
    r.handle({ type: 'speech-run', id: 'sp_000000000006', token, seconds: 1 });
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ type: 'speech-failed', id: 'sp_000000000006', error: /busy/ }),
    );
    // (let go only once the first is writing out: its recording fetched, which a busy machine takes a while
    // over; let go before, it would wait for ever, and the three behind it with it)
    await vi.waitFor(() => expect(order).toHaveLength(1), { timeout: 10_000 });
    release();
    await vi.waitFor(() => expect(sent.filter((m) => m.type === 'speech-done')).toHaveLength(4), { timeout: 10_000 });
    expect(order).toEqual(['true:4', 'true:6', 'true:1', 'true:1']);
    expect(sent.filter((m) => m.type === 'speech-done').map((m) => m.id)).toEqual([
      'sp_000000000002',
      'sp_000000000003',
      'sp_000000000004',
      'sp_000000000005',
    ]);
    expect(sent.find((m) => m.id === 'sp_000000000002')).toEqual({
      type: 'speech-done',
      id: 'sp_000000000002',
      segments: [{ start: 0.5, end: 1.5, text: 'Take 1' }],
      timing: 'stretches',
      ms: 12,
    });
    expect(fetched).toContain(`/api/speech/audio/${token}`);
    // a token that's gone, and none at all
    r.handle({ type: 'speech-run', id: 'sp_000000000007', token: 'd'.repeat(32), seconds: 1 });
    r.handle({ type: 'speech-run', id: 'sp_000000000008' });
    await vi.waitFor(
      () => expect(sent.filter((m) => m.id === 'sp_000000000007' || m.id === 'sp_000000000008')).toHaveLength(2),
      { timeout: 10_000 },
    );
    expect(sent.find((m) => m.id === 'sp_000000000007')).toEqual({
      type: 'speech-failed',
      id: 'sp_000000000007',
      error: 'The recording couldn’t be fetched from HO[LO] (404)',
    });
    expect(sent.find((m) => m.id === 'sp_000000000008')).toEqual({
      type: 'speech-failed',
      id: 'sp_000000000008',
      error: 'The runner refused it: no token',
    });
  });

  it('keeps a service’s key when it may come here, says only its last four characters, and forgets it', () => {
    const { r, sent, keysFile } = runner();
    r.handle({ type: 'speech-key', service: 'elevenlabs', key: `sk_${'a1'.repeat(24)}` });
    expect(sent.at(-1)).toMatchObject({ keys: { elevenlabs: { ends: 'a1a1' } } });
    expect(JSON.stringify(sent)).not.toContain('a1'.repeat(24));
    expect(JSON.parse(readFileSync(keysFile, 'utf8'))).toEqual({ 'speech-elevenlabs': `sk_${'a1'.repeat(24)}` });
    // the wrong shape: not kept, and said why
    r.handle({ type: 'speech-key', service: 'elevenlabs', key: `sk-proj-${'b'.repeat(40)}` });
    expect(sent.at(-1)).toMatchObject({
      keys: { elevenlabs: { ends: 'a1a1' } },
      keyError: 'That looks like an OpenAI key: an ElevenLabs key starts with sk_ (an underscore)',
    });
    r.handle({ type: 'speech-key', service: 'openai', key: `sk-proj-${'c'.repeat(40)}` });
    expect(sent.at(-1)).toMatchObject({ keys: { elevenlabs: { ends: 'a1a1' }, openai: { ends: 'cccc' } } });
    expect(sent.at(-1)?.keyError).toBeUndefined();
    r.handle({ type: 'speech-key', service: 'elevenlabs', key: null });
    expect(sent.at(-1)).toMatchObject({ keys: { openai: { ends: 'cccc' } } });
    // over plain http across a network, none is taken
    const far = runner({ base: 'http://192.168.1.20:47800' });
    far.r.handle({ type: 'speech-key', service: 'openai', key: `sk-proj-${'c'.repeat(40)}` });
    expect(far.sent).toEqual([]);
  });

  it('writes out a recording by a service on the key kept here, with the stretches and words asked for', async () => {
    const seen: unknown[] = [];
    const { r, sent, keysFile } = runner({
      cloud: async (service, wav, key, opts) => {
        seen.push({ service, bytes: wav.length, key, stretches: opts?.stretches, keywords: opts?.keywords });
        return { segments: [{ start: 0, end: 2, text: 'Add a vocal track' }], timing: 'none', ms: 300 };
      },
    });
    const token = 'e'.repeat(32);
    // no key kept yet
    r.handle({ type: 'speech-run', id: 'sp_00000000000a', token, seconds: 4, via: 'openai' });
    await vi.waitFor(() => expect(sent.at(-1)?.id).toBe('sp_00000000000a'), { timeout: 10_000 });
    expect(sent.at(-1)).toEqual({
      type: 'speech-failed',
      id: 'sp_00000000000a',
      error: 'No OpenAI key is kept on HO[LO]’s computer: add one in Settings › Agent, or holo speech key set openai',
    });
    writeFileSync(keysFile, JSON.stringify({ 'speech-openai': `sk-proj-${'k'.repeat(40)}` }));
    r.handle({
      type: 'speech-run',
      id: 'sp_00000000000b',
      token,
      seconds: 4,
      via: 'openai',
      stretches: [[0, 2], [5, 1], 'x', [3.5, 6]],
      keywords: ['Verse 2', 7],
    });
    await vi.waitFor(() => expect(sent.at(-1)?.id).toBe('sp_00000000000b'), { timeout: 10_000 });
    expect(seen).toEqual([
      {
        service: 'openai',
        bytes: 'RIFF-stand-in'.length,
        key: `sk-proj-${'k'.repeat(40)}`,
        stretches: [
          [0, 2],
          [3.5, 6],
        ],
        keywords: ['Verse 2'],
      },
    ]);
    // a service's refusal says why
    const {
      r: r2,
      sent: sent2,
      keysFile: kf2,
    } = runner({
      cloud: async () => {
        throw new CloudSpeechError('OpenAI refused the key kept for it: check it, or add another', 'key');
      },
    });
    writeFileSync(kf2, JSON.stringify({ 'speech-openai': `sk-proj-${'k'.repeat(40)}` }));
    r2.handle({ type: 'speech-run', id: 'sp_00000000000c', token, seconds: 4, via: 'openai' });
    await vi.waitFor(() => expect(sent2.at(-1)?.id).toBe('sp_00000000000c'), { timeout: 10_000 });
    expect(sent2.at(-1)).toEqual({
      type: 'speech-failed',
      id: 'sp_00000000000c',
      error: 'OpenAI refused the key kept for it: check it, or add another',
      reason: 'key',
    });
    expect(sent.at(-1)).toEqual({
      type: 'speech-done',
      id: 'sp_00000000000b',
      segments: [{ start: 0, end: 2, text: 'Add a vocal track' }],
      timing: 'none',
      ms: 300,
    });
  });

  it('removes what’s installed when asked', async () => {
    const { r, sent, dir } = runner();
    ready(dir);
    r.handle({ type: 'speech-look' });
    expect(sent.at(-1)).toMatchObject({ state: { state: 'ready' } });
    r.handle({ type: 'speech-remove' });
    expect(sent.at(-1)).toMatchObject({ state: { state: 'absent', bytes: 0 } });
  });
});
