/**
 * Speech to text set up on HO[LO]'s computer (speech/install.ts, download.ts), against a local server
 * standing in for PyPI and Hugging Face: small stand-in wheels and model files, pinned as the real ones
 * are. Downloads that stop and carry on, a server that won't send a range, a file that isn't the one
 * pinned, a disk too full, computers it can't run on, two installs at once, a cancel, a program that
 * won't run, and an older version left behind.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  installSpeech,
  type Machine,
  removeSpeech,
  SpeechError,
  type SpeechPins,
  speechFiles,
  speechPlatform,
  speechState,
} from '../src/speech/index.ts';

/** A zip of these files, deflated, as a wheel is. */
function zipOf(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const packed = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    centrals.push(central, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// the stand-in files, as the server serves them
const BIN = zipOf({
  'sherpa_onnx_bin-9.9.9.data/data/bin/sherpa-onnx-vad-with-offline-asr': '#!/bin/sh\necho Usage:\n',
  'sherpa_onnx_bin-9.9.9.data/data/bin/other-program': 'not taken',
});
const CORE = zipOf({ 'sherpa_onnx/lib/libonnxruntime.so': Buffer.alloc(3000, 7) });
const ENCODER = Buffer.alloc(200_000, 1);
const MODEL: Record<string, Buffer> = {
  'encoder.int8.onnx': ENCODER,
  'decoder.int8.onnx': Buffer.alloc(5000, 2),
  'joiner.int8.onnx': Buffer.alloc(4000, 3),
  'tokens.txt': Buffer.from('<blk> 0\n▁a 1\n'),
  'silero_vad.onnx': Buffer.alloc(2000, 4),
};
const FILES: Record<string, Buffer> = { 'bin.whl': BIN, 'core.whl': CORE, ...MODEL };

interface Asked {
  path: string;
  range: string | undefined;
}
/** What the server does: everything (`'ok'`), cut a file off part way the first time, or send no ranges. */
let mode: 'ok' | 'cut-encoder' | 'no-ranges' = 'ok';
let asked: Asked[] = [];
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '').slice(1);
    asked.push({ path, range: req.headers.range });
    const body = FILES[path];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    if (range && mode !== 'no-ranges') {
      const from = Number(range[1]);
      if (from >= body.length) {
        res.writeHead(416).end();
        return;
      }
      res.writeHead(206, { 'content-length': body.length - from });
      res.end(body.subarray(from));
      return;
    }
    if (mode === 'cut-encoder' && path === 'encoder.int8.onnx') {
      // half of it, then the connection drops
      mode = 'ok';
      res.writeHead(200, { 'content-length': body.length });
      // (closed, not reset: what was sent arrives, and then the connection ends short)
      res.write(body.subarray(0, 80_000), () => res.socket?.end());
      return;
    }
    res.writeHead(200, { 'content-length': body.length });
    res.end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

const pinned = (name: string, b: Buffer) => ({ url: `${base}/${name}`, size: b.length, sha256: sha(b) });

/** Pins for the stand-in files (on Linux x64 only: the rest point nowhere). */
function pins(over: Partial<Record<string, Buffer>> = {}): SpeechPins {
  const wheels = [
    {
      ...pinned('bin.whl', BIN),
      take: [
        {
          from: 'sherpa_onnx_bin-9.9.9.data/data/bin/sherpa-onnx-vad-with-offline-asr',
          to: 'bin/sherpa-onnx-vad-with-offline-asr',
        },
      ],
    },
    {
      ...pinned('core.whl', CORE),
      take: [{ from: 'sherpa_onnx/lib/libonnxruntime.so', to: 'lib/libonnxruntime.so' }],
    },
  ];
  return {
    engine: {
      name: 'sherpa-onnx',
      version: '9.9.9',
      command: 'sherpa-onnx-vad-with-offline-asr',
      platforms: {
        'linux-x64': wheels,
        'linux-arm64': [],
        'darwin-x64': [],
        'darwin-arm64': [],
        'win32-x64': [],
        'win32-arm64': [],
      },
    },
    model: {
      id: 'test-model',
      name: 'Test model',
      files: Object.entries(MODEL).map(([to, b]) => ({ ...pinned(to, over[to] ?? b), to })),
    },
  };
}

const LINUX: Machine = { platform: 'linux', arch: 'x64', glibc: '2.39' };
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-speech-test-'));
  made.push(d);
  return join(d, 'speech');
};
const ok = () => ({ ok: true, said: 'Usage:' });
const roomy = () => 10 * 1024 ** 3;

describe('setting up speech to text', () => {
  it('downloads the engine and model, takes the program and runtime out of the wheels, and says it’s ready', async () => {
    asked = [];
    const dir = folder();
    const steps: [number, number, string][] = [];
    const files = await installSpeech(dir, {
      pins: pins(),
      machine: LINUX,
      free: roomy,
      tryProgram: ok,
      onProgress: (done, total, line) => steps.push([done, total, line]),
    });
    const engine = join(dir, 'engine-9.9.9');
    expect(files.program).toBe(join(engine, 'bin', 'sherpa-onnx-vad-with-offline-asr'));
    expect(readFileSync(files.program, 'utf8')).toBe('#!/bin/sh\necho Usage:\n');
    expect(statSync(files.program).mode & 0o111).not.toBe(0);
    expect(readFileSync(join(engine, 'lib', 'libonnxruntime.so'))).toEqual(Buffer.alloc(3000, 7));
    // only what it runs is taken out of the wheels, and the wheels go
    expect(existsSync(join(engine, 'bin', 'other-program'))).toBe(false);
    expect(existsSync(join(dir, '.download'))).toBe(false);
    expect(existsSync(join(dir, '.installing'))).toBe(false);
    expect(files.model['encoder.int8.onnx']).toBe(join(dir, 'test-model', 'encoder.int8.onnx'));
    expect(readFileSync(files.model['silero_vad.onnx'] as string)).toEqual(MODEL['silero_vad.onnx']);
    expect(JSON.parse(readFileSync(join(dir, 'ready.json'), 'utf8'))).toMatchObject({
      engine: '9.9.9',
      platform: 'linux-x64',
      model: 'test-model',
    });
    const total = BIN.length + CORE.length + Object.values(MODEL).reduce((n, b) => n + b.length, 0);
    expect(steps.at(-1)).toEqual([total, total, 'Speech to text is ready']);
    expect(steps.some(([, , l]) => l.startsWith('Downloading the speech engine'))).toBe(true);
    expect(steps.some(([, , l]) => l.startsWith('Downloading the speech model, Test model'))).toBe(true);
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'ready' });
    expect(speechFiles(dir, pins(), LINUX)).toEqual(files);
    // every file once, in full
    expect(asked.map((a) => a.path).sort()).toEqual(Object.keys(FILES).sort());
    expect(asked.every((a) => a.range === undefined)).toBe(true);
    // asked again: nothing to download
    asked = [];
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    expect(asked).toEqual([]);
  });

  it('carries on a download that stopped part way, from where it stopped', async () => {
    asked = [];
    mode = 'cut-encoder';
    const dir = folder();
    const first = await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok }).catch(
      (err: unknown) => err,
    );
    expect(first).toBeInstanceOf(SpeechError);
    expect((first as SpeechError).reason).toBe('download');
    const part = join(dir, 'test-model', 'encoder.int8.onnx.part');
    expect(statSync(part).size).toBe(80_000);
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'absent' });
    asked = [];
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    expect(asked.find((a) => a.path === 'encoder.int8.onnx')?.range).toBe('bytes=80000-');
    // the engine, done the first time, isn't fetched again
    expect(asked.some((a) => a.path.endsWith('.whl'))).toBe(false);
    expect(readFileSync(join(dir, 'test-model', 'encoder.int8.onnx'))).toEqual(ENCODER);
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'ready' });
  });

  it('starts a file again where the server won’t send a range', async () => {
    const dir = folder();
    mkdirSync(join(dir, 'test-model'), { recursive: true });
    writeFileSync(join(dir, 'test-model', 'encoder.int8.onnx.part'), ENCODER.subarray(0, 50_000));
    mode = 'no-ranges';
    try {
      await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    } finally {
      mode = 'ok';
    }
    expect(readFileSync(join(dir, 'test-model', 'encoder.int8.onnx'))).toEqual(ENCODER);
  });

  it('keeps nothing of a file that isn’t the one pinned', async () => {
    const dir = folder();
    // pinned as something else: the server's encoder isn't it
    const wrong = await installSpeech(dir, {
      pins: pins({ 'encoder.int8.onnx': Buffer.alloc(ENCODER.length, 9) }),
      machine: LINUX,
      free: roomy,
      tryProgram: ok,
    }).catch((err: unknown) => err);
    expect(wrong).toBeInstanceOf(SpeechError);
    expect((wrong as Error).message).toBe(
      "encoder.int8.onnx isn't the file HO[LO] expects (its SHA-256 differs): nothing of it was kept",
    );
    expect(existsSync(join(dir, 'test-model', 'encoder.int8.onnx'))).toBe(false);
    expect(existsSync(join(dir, 'test-model', 'encoder.int8.onnx.part'))).toBe(false);
    expect(existsSync(join(dir, 'ready.json'))).toBe(false);
  });

  it('refuses before downloading anything when the disk is too full', async () => {
    asked = [];
    const dir = folder();
    const full = await installSpeech(dir, {
      pins: pins(),
      machine: LINUX,
      free: () => 150_000_000,
      tryProgram: ok,
    }).catch((err: unknown) => err);
    expect(full).toBeInstanceOf(SpeechError);
    expect((full as SpeechError).reason).toBe('disk');
    expect((full as Error).message).toMatch(
      /^Speech to text needs about 200 MB free on this computer’s disk, and has 150 MB/,
    );
    expect(asked).toEqual([]);
  });

  it('says which computers it can’t run on, and installs nothing there', async () => {
    const musl: Machine = { platform: 'linux', arch: 'x64', glibc: null };
    expect(speechPlatform(musl)).toEqual({
      why: 'The speech engine needs a Linux with glibc: this one has another C library (as Alpine’s, in Docker). Run the runner on a Linux like Ubuntu or Debian, or use a key',
    });
    expect(speechPlatform({ platform: 'freebsd', arch: 'x64', glibc: null })).toEqual({
      why: 'The speech engine has no build for this computer (freebsd on x64)',
    });
    expect(speechPlatform({ platform: 'win32', arch: 'arm64', glibc: null })).toEqual({ platform: 'win32-arm64' });
    expect(speechPlatform({ platform: 'darwin', arch: 'arm64', glibc: null })).toEqual({ platform: 'darwin-arm64' });
    const dir = folder();
    expect(speechState(dir, pins(), musl)).toMatchObject({ state: 'unsupported' });
    const refused = await installSpeech(dir, { pins: pins(), machine: musl, free: roomy, tryProgram: ok }).catch(
      (err: unknown) => err,
    );
    expect((refused as SpeechError).reason).toBe('unsupported');
    expect(existsSync(dir)).toBe(false);
  });

  it('runs one install at a time, taking over from one whose process has gone', async () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    // the test runner's parent: alive, and not this process
    writeFileSync(join(dir, '.installing'), JSON.stringify({ pid: process.ppid }));
    const busy = await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok }).catch(
      (err: unknown) => err,
    );
    expect((busy as SpeechError).reason).toBe('busy');
    expect(() => removeSpeech(dir)).toThrow('Speech to text is being installed: stop that first');
    // one long gone
    writeFileSync(join(dir, '.installing'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'ready' });
    removeSpeech(dir);
    expect(existsSync(dir)).toBe(false);
    expect(speechState(dir, pins(), LINUX)).toEqual({ state: 'absent', bytes: 0 });
  });

  it('stops when asked, keeping what came for next time', async () => {
    const dir = folder();
    const stop = new AbortController();
    const stopped = await installSpeech(dir, {
      pins: pins(),
      machine: LINUX,
      free: roomy,
      tryProgram: ok,
      signal: stop.signal,
      onProgress: (_done, _total, line) => {
        if (line.startsWith('Downloading the speech model')) stop.abort();
      },
    }).catch((err: unknown) => err);
    expect((stopped as Error).message).toBe('The install was stopped: it carries on from there next time');
    expect(existsSync(join(dir, 'engine-9.9.9', 'bin', 'sherpa-onnx-vad-with-offline-asr'))).toBe(true);
    expect(existsSync(join(dir, '.installing'))).toBe(false);
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'absent' });
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'ready' });
  });

  it('isn’t ready when the program won’t run here, and says what it said', async () => {
    const dir = folder();
    const broken = await installSpeech(dir, {
      pins: pins(),
      machine: LINUX,
      free: roomy,
      tryProgram: () => ({ ok: false, said: 'error while loading shared libraries: libstdc++.so.6' }),
    }).catch((err: unknown) => err);
    expect((broken as SpeechError).reason).toBe('broken');
    expect((broken as Error).message).toBe(
      'The speech engine won’t run on this computer: error while loading shared libraries: libstdc++.so.6',
    );
    expect(existsSync(join(dir, 'ready.json'))).toBe(false);
  });

  it('removes another version’s engine and model once the new one is ready', async () => {
    const dir = folder();
    mkdirSync(join(dir, 'engine-1.0.0', 'bin'), { recursive: true });
    mkdirSync(join(dir, 'old-model'), { recursive: true });
    writeFileSync(join(dir, 'old-model', 'encoder.onnx'), 'old');
    writeFileSync(
      join(dir, 'ready.json'),
      JSON.stringify({ engine: '1.0.0', platform: 'linux-x64', model: 'old-model' }),
    );
    // what's ready is another version: not this one
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'absent' });
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    expect(existsSync(join(dir, 'engine-1.0.0'))).toBe(false);
    expect(existsSync(join(dir, 'old-model'))).toBe(false);
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'ready' });
  });

  it('isn’t ready when a model file has gone or changed size', async () => {
    const dir = folder();
    await installSpeech(dir, { pins: pins(), machine: LINUX, free: roomy, tryProgram: ok });
    writeFileSync(join(dir, 'test-model', 'joiner.int8.onnx'), 'short');
    expect(speechFiles(dir, pins(), LINUX)).toBeNull();
    expect(speechState(dir, pins(), LINUX)).toMatchObject({ state: 'absent' });
  });
});
