/**
 * How long a pack's samples are, read from the first few kilobytes of each file (further into a WAV only
 * when its sound starts later), and a large instrument's read a little at a time ahead of its answer, so
 * the server goes on answering everyone else.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { sampleHeldBytes, sampleLength } from '../src/pack-import.ts';
import { Packs } from '../src/packs.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-pack-lengths-'));
  made.push(dir);
  return dir;
};

/** A chunk of a WAV: its name, its size and its bytes, and one more after an odd number of them. */
function chunk(id: string, data: Buffer, size = data.length): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(size, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
}
const riff = (...chunks: Buffer[]) => {
  const body = Buffer.concat([Buffer.from('WAVE'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
/** A WAV's format: 1 PCM, 3 float, 0xfffe extensible (22 bytes more). */
function fmt(channels: number, bits: number, format = 1): Buffer {
  const b = Buffer.alloc(format === 0xfffe ? 40 : 16);
  b.writeUInt16LE(format, 0);
  b.writeUInt16LE(channels, 2);
  b.writeUInt32LE(48000, 4);
  b.writeUInt32LE(48000 * channels * (bits / 8), 8);
  b.writeUInt16LE(channels * (bits / 8), 12);
  b.writeUInt16LE(bits, 14);
  return chunk('fmt ', b);
}
const wav = (frames: number, channels = 1) =>
  riff(fmt(channels, 16), chunk('data', Buffer.alloc(frames * channels * 2)));
/** A FLAC's header (its frames, channels, a 16-bit 48 kHz file), and some more after it. */
function flac(frames: number, channels: number): Buffer {
  const b = Buffer.alloc(9000);
  b.write('fLaC', 0, 'latin1');
  b.writeUInt32BE(34, 4);
  b.writeUInt8(48000 >> 12, 18);
  b.writeUInt8((48000 >> 4) & 0xff, 19);
  b.writeUInt8(((48000 & 0xf) << 4) | ((channels - 1) << 1), 20);
  b.writeUInt8(0xf0, 21);
  b.writeUInt32BE(frames, 22);
  return b;
}
/** An AIFF's first chunk (its length isn't read: it's known once it's loaded). */
function aiff(): Buffer {
  const b = Buffer.alloc(9000);
  b.write('FORM', 0, 'latin1');
  b.writeUInt32BE(b.length - 8, 4);
  b.write('AIFFCOMM', 8, 'latin1');
  b.writeUInt32BE(18, 16);
  b.writeUInt16BE(2, 20);
  b.writeUInt32BE(1000, 22);
  return b;
}

describe('how long a sample is, from its header', () => {
  const cases: [string, Buffer, ReturnType<typeof sampleLength>][] = [
    ['a WAV', wav(5000, 2), { frames: 5000, channels: 2, bytes: 2 }],
    ['one smaller than what is read first', wav(100), { frames: 100, channels: 1, bytes: 2 }],
    [
      'its sound behind 10 KB of tags',
      riff(fmt(1, 16), chunk('LIST', Buffer.alloc(10_000)), chunk('data', Buffer.alloc(6000))),
      { frames: 3000, channels: 1, bytes: 2 },
    ],
    [
      'its sound’s own chunk cut by the end of what is read first',
      riff(fmt(1, 24), chunk('LIST', Buffer.alloc(4096 - 12 - 24 - 8 - 4)), chunk('data', Buffer.alloc(6000))),
      { frames: 2000, channels: 1, bytes: 4 },
    ],
    [
      'its format cut there',
      riff(chunk('JUNK', Buffer.alloc(4096 - 12 - 8 - 12)), fmt(2, 24), chunk('data', Buffer.alloc(6000))),
      { frames: 1000, channels: 2, bytes: 4 },
    ],
    // (as before: a WAV's sound is looked for in its first 64 KB)
    [
      'its sound behind 100 KB of tags',
      riff(fmt(1, 16), chunk('LIST', Buffer.alloc(100_000)), chunk('data', Buffer.alloc(6000))),
      null,
    ],
    [
      'a chunk of an odd size before its sound',
      riff(fmt(1, 16), chunk('LIST', Buffer.alloc(4999)), chunk('data', Buffer.alloc(6000))),
      { frames: 3000, channels: 1, bytes: 2 },
    ],
    [
      'an extensible 16-bit WAV',
      riff(fmt(2, 16, 0xfffe), chunk('data', Buffer.alloc(8000))),
      { frames: 2000, channels: 2, bytes: 2 },
    ],
    ['a float WAV', riff(fmt(1, 32, 3), chunk('data', Buffer.alloc(8000))), { frames: 2000, channels: 1, bytes: 4 }],
    [
      'a WAV cut short (what is there of it)',
      riff(fmt(1, 16), chunk('data', Buffer.alloc(6000), 60_000)),
      { frames: 3000, channels: 1, bytes: 2 },
    ],
    ['a WAV cut short in its header', wav(5000).subarray(0, 30), null],
    ['an empty file', Buffer.alloc(0), null],
    ['a FLAC', flac(123_456, 2), { frames: 123_456, channels: 2, bytes: 4 }],
    ['a FLAC that doesn’t say', flac(0, 2), null],
    ['an AIFF', aiff(), null],
    ['a file of something else', Buffer.alloc(9000, 'not audio '), null],
  ];
  it.each(cases)('%s', (_name, bytes, length) => {
    const path = join(scratch(), 'a.wav');
    writeFileSync(path, bytes);
    expect(sampleLength(path)).toEqual(length);
    expect(sampleHeldBytes(path, 0, 0)).toBe(length && length.frames * length.channels * length.bytes);
  });
});

const zone = (file: string, start = 0, end = 0) => ({
  file,
  root: 60,
  lo: 0,
  hi: 127,
  lovel: 1,
  hivel: 127,
  gain: 0,
  start,
  end,
  loopStart: 0,
  loopEnd: 0,
  rate: 48000,
  rr: 0,
});

/** A pack in the data folder with these files, and an instrument for each list of zones. */
function pack(dataDir: string, files: Record<string, Buffer>, instruments: Record<string, ReturnType<typeof zone>[]>) {
  const dir = join(dataDir, 'packs', 'mine-x');
  mkdirSync(join(dir, 'samples'), { recursive: true });
  for (const [f, bytes] of Object.entries(files)) writeFileSync(join(dir, 'samples', f), bytes);
  writeFileSync(
    join(dir, 'holo-pack.json'),
    JSON.stringify({
      format: 'holo-pack',
      version: 1,
      id: 'mine-x',
      uid: 'a'.repeat(32),
      name: 'X',
      license: '',
      credit: '',
      source: { kind: 'imported', from: 'x' },
      root: 'samples',
      instruments: Object.entries(instruments).map(([name, zones]) => ({
        name,
        title: name,
        category: 'Keys',
        release: 0.3,
        attack: 0,
        oneShot: false,
        velocityRange: 1,
        zones,
      })),
    }),
  );
  return dir;
}
const library = (dataDir: string) => new Packs(join(dataDir, 'packs'), { hashAfterMs: 3_600_000 });
const heldBy = (lib: Packs, name: string) =>
  (JSON.parse(String(lib.instrumentAnswer('mine-x', name)?.body)) as { held?: (number | null)[] }).held;
const tick = () => new Promise((ok) => setImmediate(ok));
/** The clock 10 ms on each time it's asked: each file read takes a turn of its own. */
const slowClock = () => {
  let at = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (at += 10));
};

describe('an instrument’s files, read ahead of its answer', () => {
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.wav`, wav(100 + i)]));
  const all = Object.keys(many).map((f) => zone(f));

  it('says the same as an answer made without: a file missing, outside the pack or shared by zones too', async () => {
    const dataDir = scratch();
    writeFileSync(join(dataDir, 'outside.wav'), wav(100));
    const zones = [
      zone('a.wav'),
      zone('a.wav', 100, 600),
      zone('gone.wav'),
      zone('../../../outside.wav'),
      zone('b.wav', 0, 9000),
    ];
    pack(dataDir, { 'a.wav': wav(1000), 'b.wav': wav(500, 2) }, { keys: zones, none: [] });
    const held = [2000, 1000, null, null, 2000];
    const plain = library(dataDir);
    expect(heldBy(plain, 'keys')).toEqual(held);
    expect(heldBy(plain, 'none')).toBeUndefined();
    const ahead = library(dataDir);
    await ahead.prepareHeld('mine-x', 'keys');
    expect(ahead.instrumentAnswer('mine-x', 'keys')).toEqual(plain.instrumentAnswer('mine-x', 'keys'));
    // (no such pack or instrument, or one with no files: nothing to read)
    await ahead.prepareHeld('mine-y', 'keys');
    await ahead.prepareHeld('mine-x', 'nothing');
    await ahead.prepareHeld('mine-x', 'none');
    plain.close();
    ahead.close();
  });

  it('lets the server answer in between, once a turn however many are asked for together', async () => {
    const dataDir = scratch();
    pack(dataDir, many, { one: all.slice(0, 10), two: all.slice(10) });
    const lib = library(dataDir);
    slowClock();
    let turns = 0;
    let reading = true;
    const others = (async () => {
      while (reading) {
        await tick();
        turns++;
      }
    })();
    // (the same one asked for twice reads each file once)
    await Promise.all(['one', 'two', 'one'].map((name) => lib.prepareHeld('mine-x', name)));
    reading = false;
    await others;
    expect(turns).toBeGreaterThanOrEqual(20);
    expect(heldBy(lib, 'two')).toEqual(Array.from({ length: 10 }, (_, i) => (110 + i) * 2));
    lib.close();
  });

  it('is as the packs are now, when they’re read again meanwhile', async () => {
    const dataDir = scratch();
    const dir = pack(dataDir, many, { keys: all });
    const lib = library(dataDir);
    slowClock();
    const ahead = lib.prepareHeld('mine-x', 'keys');
    await tick();
    await tick();
    writeFileSync(join(dir, 'samples', '0.wav'), wav(7));
    rmSync(join(dir, 'samples', '19.wav'));
    lib.scan();
    await ahead;
    expect(heldBy(lib, 'keys')).toEqual([14, ...Array.from({ length: 18 }, (_, i) => (101 + i) * 2), null]);
    lib.close();
  });

  it('answers two devices asking at once alike', async () => {
    const root = scratch();
    const dataDir = join(root, 'data');
    pack(dataDir, many, { keys: all });
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      creationsDir: null,
      webDir: join(root, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    });
    try {
      const get = () => app.inject({ method: 'GET', url: '/api/packs/mine-x/instruments/keys' });
      const [a, b] = await Promise.all([get(), get()]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect((a.json() as { held: number[] }).held).toEqual(Array.from({ length: 20 }, (_, i) => (100 + i) * 2));
      expect(b.body).toBe(a.body);
      expect(b.headers.etag).toBe(a.headers.etag);
    } finally {
      await app.close();
    }
  });
});
