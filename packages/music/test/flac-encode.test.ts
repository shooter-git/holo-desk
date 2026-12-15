/**
 * The FLAC encoder: what it writes decodes to exactly the integers of the 24-bit WAV of the same
 * floats, and is FLAC as RFC 9639 lays it out (its CRCs, frame numbers, stream information and tags),
 * as this repository's decoder reads it and, where they're installed, as flac and ffmpeg do.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeWav } from '@holo/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { decodeFlac } from '../src/flac.ts';
import {
  encodeFlac,
  encodeFlacParts,
  FLAC_BLOCK,
  FLAC_VENDOR,
  type FlacOptions,
  flacStats,
  Md5,
} from '../src/flac-encode.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-flac-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A repeatable noise, -1 to 1. */
function noise(length: number, seed = 1, level = 1): Float32Array {
  let s = seed >>> 0;
  return Float32Array.from({ length }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 2 ** 31 - 1) * level;
  });
}

const sine = (length: number, period: number, level = 0.5, phase = 0) =>
  Float32Array.from({ length }, (_, i) => Math.sin(phase + (2 * Math.PI * i) / period) * level);

/** The 24-bit WAV's samples as integers, and its data bytes (what a FLAC's MD5 is of). */
function wavInts(channels: Float32Array[]): { ints: Int32Array[]; data: Uint8Array } {
  const wav = encodeWav(channels, 48000, 'pcm24');
  const data = wav.subarray(44);
  const count = channels.length;
  const frames = data.length / 3 / count;
  const ints = Array.from({ length: count }, () => new Int32Array(frames));
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < count; c++) {
      const p = (i * count + c) * 3;
      (ints[c] as Int32Array)[i] =
        (((data[p] as number) | ((data[p + 1] as number) << 8) | ((data[p + 2] as number) << 16)) << 8) >> 8;
    }
  return { ints, data };
}

/** Its decode is exactly the WAV's integers (the decoder checks every CRC and the MD5 on the way). */
function roundTrip(channels: Float32Array[], opts: FlacOptions = {}): Uint8Array {
  const flac = encodeFlac(channels, 48000, opts);
  const decoded = decodeFlac(flac);
  const { ints, data } = wavInts(channels);
  expect(decoded.rate).toBe(48000);
  expect(decoded.bits).toBe(24);
  expect(decoded.channels).toHaveLength(channels.length);
  for (const [c, ch] of decoded.channels.entries())
    expect(Buffer.from(ch.buffer).equals(Buffer.from(ints[c]?.buffer as ArrayBuffer))).toBe(true);
  // the MD5 in its stream information is of exactly the WAV's sample bytes
  expect(Buffer.from(flac.subarray(26, 42)).equals(createHash('md5').update(data).digest())).toBe(true);
  return flac;
}

/** The blocks after the metadata: each frame's start and length (found by its sync code, its CRC-16 checked). */
function frames(flac: Uint8Array): { at: number; length: number }[] {
  let at = 4;
  for (let last = false; !last; ) {
    last = ((flac[at] as number) & 0x80) !== 0;
    at += 4 + (((flac[at + 1] as number) << 16) | ((flac[at + 2] as number) << 8) | (flac[at + 3] as number));
  }
  const out: { at: number; length: number }[] = [];
  while (at < flac.length) {
    let end = at + 2;
    // the next frame's sync code, where the bytes before it close this one with its CRC-16
    for (; end < flac.length; end++)
      if (flac[end] === 0xff && flac[end + 1] === 0xf8 && crc(flac, at, end, 16) === 0) break;
    out.push({ at, length: end - at });
    at = end;
  }
  return out;
}

/** CRC-8 or CRC-16 as FLAC has them, worked out bit by bit (not the encoder's tables). */
function crc(bytes: Uint8Array, from: number, to: number, bits: 8 | 16): number {
  const poly = bits === 8 ? 0x07 : 0x8005;
  const top = 1 << (bits - 1);
  const mask = (1 << bits) - 1;
  let c = 0;
  for (let i = from; i < to; i++) {
    c ^= (bytes[i] as number) << (bits - 8);
    for (let k = 0; k < 8; k++) c = c & top ? ((c << 1) ^ poly) & mask : (c << 1) & mask;
  }
  return c;
}

/** A frame's number, read as the UTF-8 its header codes it in. */
function frameNumber(flac: Uint8Array, at: number): { number: number; bytes: number } {
  const first = flac[at + 4] as number;
  if (first < 0x80) return { number: first, bytes: 1 };
  const more = first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : 1;
  let v = first & (0x3f >> more);
  for (let i = 1; i <= more; i++) {
    const b = flac[at + 4 + i] as number;
    expect(b & 0xc0).toBe(0x80);
    v = v * 64 + (b & 0x3f);
  }
  return { number: v, bytes: more + 1 };
}

describe('a FLAC file', () => {
  it('decodes to exactly the 24-bit WAV’s samples: silence, clipped squares, noise, a sine, mono, alike sides', () => {
    const n = 3 * FLAC_BLOCK + 100;
    const square = Float32Array.from({ length: n }, (_, i) => (i % 300 < 150 ? 1.7 : -3));
    const cases: Record<string, Float32Array[]> = {
      silence: [new Float32Array(n), new Float32Array(n)],
      // past full scale both ways: clamped as the WAV clamps
      squares: [square, square.map((v) => -v)],
      noise: [noise(n, 1), noise(n, 2)],
      sine: [sine(n, 109), sine(n, 110, 0.4, 1)],
      mono: [sine(n, 37, 0.9)],
      'the same both sides': [sine(n, 51, 0.7), sine(n, 51, 0.7)],
    };
    const sizes: Record<string, number> = {};
    for (const [name, channels] of Object.entries(cases)) sizes[name] = roundTrip(channels).length;
    const wav = n * 6;
    // silence is next to nothing; noise as big as its samples, and never much more
    expect(sizes.silence).toBeLessThan(500);
    expect(sizes.noise).toBeGreaterThan(wav);
    expect(sizes.noise).toBeLessThan(wav * 1.002);
    expect(sizes.sine).toBeLessThan(wav * 0.5);
  });

  it('stores noise as it is, silence as one value, alike sides as one channel and its silent side', () => {
    const n = 2 * FLAC_BLOCK;
    const count = (channels: Float32Array[]) => {
      const stats = flacStats();
      roundTrip(channels, { stats });
      return stats;
    };
    expect(count([noise(n, 3), noise(n, 4)])).toMatchObject({
      frames: 2,
      verbatim: 4,
      constant: 0,
      stereo: [2, 0, 0, 0],
    });
    expect(count([new Float32Array(n), new Float32Array(n)])).toMatchObject({ constant: 4, verbatim: 0 });
    const same = count([sine(n, 40), sine(n, 40)]);
    expect(same.constant).toBe(2);
    expect(same.stereo[0]).toBe(0);
  });

  it('is whole for one sample, and for a block and one more', () => {
    roundTrip([new Float32Array([0.25]), new Float32Array([-0.5])]);
    roundTrip([new Float32Array([-1])]);
    for (const n of [FLAC_BLOCK + 1, 4 * FLAC_BLOCK + 1, FLAC_BLOCK - 1, 5, 4, 2]) {
      const flac = roundTrip([sine(n, 33), noise(n, n, 0.01)]);
      const found = frames(flac);
      expect(found).toHaveLength(Math.ceil(n / FLAC_BLOCK));
    }
  });

  it('writes NaN and minus zero as the WAV does (0), and leaves out low bits that are zero in every sample', () => {
    roundTrip([new Float32Array([Number.NaN, -0, 1, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.5, 0])]);
    // a 16-bit source below zero: its 24-bit samples' low 8 bits are all zero
    const coarse = Float32Array.from(
      { length: FLAC_BLOCK },
      (_, i) => -Math.round(Math.abs(Math.sin(i / 30)) * 32767) / 32768,
    );
    const stats = flacStats();
    roundTrip([coarse], { stats });
    expect(stats.wasted).toBe(1);
  });

  it('codes a loud residual with 5-bit Rice parameters, and a silent stretch raw in no bits', () => {
    const n = FLAC_BLOCK;
    // a crackle under a tone (most of it small, now and then much bigger, as a residual usually is):
    // too big for a 4-bit parameter, and better Rice-coded than raw
    const crackle = noise(n, 9).map((v) => Math.sign(v) * -Math.log(Math.abs(v) + 1e-9) * 0.004);
    const loud = crackle.map((v, i) => v + Math.sin(i / 50) * 0.7);
    const stats = flacStats();
    roundTrip([loud], { stats });
    expect(stats.methods[1]).toBe(1);
    // half a block is silent, then it sounds: the silent partitions' residuals are all zero
    const half = sine(n, 60, 0.8).map((v, i) => (i < n / 2 ? 0 : v));
    const quiet = flacStats();
    roundTrip([half], { stats: quiet });
    expect(quiet.escaped).toBeGreaterThan(0);
  });

  it('numbers its frames past 2^7 and 2^11 as UTF-8 codes them, each header’s CRC-8 and each frame’s CRC-16 right', () => {
    // mostly silence (quick to code), with something in the frames whose numbers take more bytes
    const count = 2 ** 11 + 3;
    const x = new Float32Array(count * FLAC_BLOCK);
    for (const f of [0, 127, 128, 2047, 2048, count - 1]) x.set(sine(FLAC_BLOCK, 50, 0.3), f * FLAC_BLOCK);
    const flac = roundTrip([x]);
    const found = frames(flac);
    expect(found).toHaveLength(count);
    let least = Number.POSITIVE_INFINITY;
    let most = 0;
    for (const [i, f] of found.entries()) {
      const { number, bytes } = frameNumber(flac, f.at);
      expect(number).toBe(i);
      expect(bytes).toBe(i < 128 ? 1 : i < 2048 ? 2 : 3);
      // the header: sync, codes, the number, then its CRC-8 (a 4096-sample block needs no size of its own)
      const header = 4 + bytes;
      expect(flac[f.at + header]).toBe(crc(flac, f.at, f.at + header, 8));
      expect(crc(flac, f.at, f.at + f.length, 16)).toBe(0);
      least = Math.min(least, f.length);
      most = Math.max(most, f.length);
    }
    // the stream information's frame sizes are the frames'
    const info = Buffer.from(flac.subarray(8, 42));
    expect(info.readUInt16BE(0)).toBe(FLAC_BLOCK);
    expect(info.readUInt16BE(2)).toBe(FLAC_BLOCK);
    expect(info.readUIntBE(4, 3)).toBe(least);
    expect(info.readUIntBE(7, 3)).toBe(most);
    expect(least).toBeLessThan(most);
  });

  it('carries its tags and vendor, and none of either when told', () => {
    const tagsOf = (flac: Uint8Array) => {
      const b = Buffer.from(flac);
      // STREAMINFO (not last), then the VORBIS_COMMENT block, the last
      expect(b[4]).toBe(0);
      expect(b[42]).toBe(0x84);
      let at = 46;
      const vendorLength = b.readUInt32LE(at);
      const vendor = b.toString('utf8', at + 4, at + 4 + vendorLength);
      at += 4 + vendorLength;
      const list: string[] = [];
      for (let n = b.readUInt32LE(at), i = 0, p = at + 4; i < n; i++) {
        const length = b.readUInt32LE(p);
        list.push(b.toString('utf8', p + 4, p + 4 + length));
        p += 4 + length;
      }
      return { vendor, list };
    };
    const x = [sine(1000, 40)];
    expect(
      tagsOf(
        roundTrip(x, {
          tags: {
            title: 'Lantern Sketch (cycle)',
            artist: 'Ünder Glass',
            album: 'Rooms',
            encoder: 'HO[LO] Desk 1.2.3',
          },
        }),
      ),
    ).toEqual({
      vendor: FLAC_VENDOR,
      list: ['TITLE=Lantern Sketch (cycle)', 'ARTIST=Ünder Glass', 'ALBUM=Rooms', 'ENCODER=HO[LO] Desk 1.2.3'],
    });
    expect(tagsOf(roundTrip(x, { tags: { title: 'Only', artist: ' ' }, vendor: '' }))).toEqual({
      vendor: '',
      list: ['TITLE=Only'],
    });
  });

  it('is the same bytes in parts as whole, and the same every time', () => {
    const x = [sine(300_000, 77), noise(300_000, 5, 0.2)];
    const whole = encodeFlac(x, 44100, { tags: { title: 'Again' } });
    const parts = encodeFlacParts(x, 44100, { tags: { title: 'Again' } });
    expect(parts.length).toBeGreaterThan(2);
    expect(Buffer.concat(parts).equals(Buffer.from(whole))).toBe(true);
    expect(Buffer.from(encodeFlac(x, 44100, { tags: { title: 'Again' } })).equals(Buffer.from(whole))).toBe(true);
    expect(decodeFlac(whole).rate).toBe(44100);
  });

  it('holds the rates frames name by a code, and others', () => {
    for (const rate of [44100, 48000, 96000, 22050, 11025, 37800, 50000, 200000, 705600]) {
      const x = [sine(5000, 25)];
      expect(decodeFlac(encodeFlac(x, rate)).rate).toBe(rate);
    }
  });

  it('refuses what FLAC can’t hold', () => {
    expect(() => encodeFlac([], 48000)).toThrow(/1 to 8 channels/);
    expect(() => encodeFlac([new Float32Array(2), new Float32Array(3)], 48000)).toThrow(/different lengths/);
    expect(() => encodeFlac([new Float32Array(2)], 0)).toThrow(/Hz/);
  });
});

describe('its MD5', () => {
  it('is RFC 1321’s, a piece at a time or all at once', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100_003]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 131 + (i >> 7)) & 0xff);
      const whole = new Md5();
      whole.update(bytes);
      const pieces = new Md5();
      for (let at = 0; at < length; at += 37) pieces.update(bytes.subarray(at, at + 37));
      const want = createHash('md5').update(bytes).digest();
      expect(Buffer.from(whole.digest()).equals(want)).toBe(true);
      expect(Buffer.from(pieces.digest()).equals(want)).toBe(true);
    }
  });
});

describe('other decoders', () => {
  const have = (tool: string, arg: string) => spawnSync(tool, [arg], { stdio: 'ignore' }).status === 0;
  const flac = have('flac', '--version');
  const ffmpeg = have('ffmpeg', '-version');
  const write = (name: string) => {
    const x = [sine(70_000, 91), noise(70_000, 11, 0.05).map((v, i) => v + Math.sin(i / 17) * 0.3)];
    const file = join(work, `${name}.flac`);
    const bytes = encodeFlac(x, 48000, { tags: { title: name } });
    writeFileSync(file, bytes);
    return { file, data: Buffer.from(wavInts(x).data) };
  };

  it.skipIf(!flac)('flac tests it and decodes the same samples', () => {
    const { file, data } = write('flac');
    expect(spawnSync('flac', ['--test', '--silent', file]).status).toBe(0);
    const raw = spawnSync('flac', ['-d', '-s', '-c', '--force-raw-format', '--endian=little', '--sign=signed', file], {
      maxBuffer: 64 << 20,
    });
    expect(raw.status).toBe(0);
    expect(raw.stdout.equals(data)).toBe(true);
  });

  it.skipIf(!ffmpeg)('ffmpeg decodes the same samples', () => {
    const { file, data } = write('ffmpeg');
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's24le', '-'], { maxBuffer: 64 << 20 });
    expect(raw.status).toBe(0);
    expect(raw.stdout.equals(data)).toBe(true);
    expect(readFileSync(file).subarray(0, 4).toString('latin1')).toBe('fLaC');
  });
});

describe('the module', () => {
  it('imports nothing, so a browser runs it as the host does', () => {
    const source = readFileSync(join(import.meta.dirname, '../src/flac-encode.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s|\bimport\(|\brequire\(/m);
    // and no floating-point function an engine may round its own way (`**` is Math.pow)
    expect(source).not.toMatch(/Math\.(log|log2|log10|exp|pow|sin|cos|sqrt|cbrt|hypot)\(/);
    expect(source).not.toMatch(/[\w)\]]\s*\*\*\s*[\w(]/);
  });
});
