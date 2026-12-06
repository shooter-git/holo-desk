/**
 * What each of an instrument's samples holds in a page's memory once loaded, read from its file's
 * header: what a phone adds up before it loads a song (apps/web/src/audio/phone-budget.ts).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav } from '@holo/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { sampleHeldBytes } from '../src/pack-import.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-pack-held-'));
  made.push(dir);
  return dir;
};

/** A 16-bit PCM WAV of `frames` frames. */
function wav16(frames: number, channels: number, rate = 48000): Buffer {
  const data = frames * channels * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  return b;
}

describe('what a sample holds once loaded', () => {
  it('is 2 bytes a frame a channel for a 16-bit WAV, 4 for anything else, from start to end', () => {
    const dir = scratch();
    const at = (name: string, bytes: Uint8Array) => {
      const path = join(dir, name);
      writeFileSync(path, bytes);
      return path;
    };
    const sixteen = at('a.wav', wav16(1000, 2));
    expect(sampleHeldBytes(sixteen, 0, 0)).toBe(1000 * 2 * 2);
    // trimmed to its start and end
    expect(sampleHeldBytes(sixteen, 100, 600)).toBe(500 * 2 * 2);
    // (an end past the file is the file's end)
    expect(sampleHeldBytes(sixteen, 0, 5000)).toBe(1000 * 2 * 2);
    const tone = [new Float32Array(800)];
    expect(sampleHeldBytes(at('b.wav', encodeWav(tone, 48000, 'pcm24')), 0, 0)).toBe(800 * 4);
    expect(
      sampleHeldBytes(at('c.wav', encodeWav([tone[0] as Float32Array, tone[0] as Float32Array], 44100)), 0, 0),
    ).toBe(800 * 2 * 4);
    expect(sampleHeldBytes(at('d.txt', Buffer.from('not audio')), 0, 0)).toBeNull();
  });

  it('comes with an instrument’s map, a size a zone', async () => {
    const root = scratch();
    const dataDir = join(root, 'data');
    const dir = join(dataDir, 'packs', 'held-x');
    mkdirSync(join(dir, 'samples', 'Keys'), { recursive: true });
    writeFileSync(join(dir, 'samples', 'Keys', 'k.wav'), wav16(4800, 1));
    const zone = (start: number, end: number) => ({
      file: 'Keys/k.wav',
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
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({
        format: 'holo-pack',
        version: 1,
        id: 'held-x',
        uid: createHash('sha256').update('held-x').digest('hex').slice(0, 32),
        name: 'X',
        license: '',
        credit: '',
        source: { kind: 'imported', from: 'x' },
        root: 'samples',
        instruments: [
          {
            name: 'keys',
            title: 'Keys',
            category: 'Keys',
            release: 0.3,
            attack: 0,
            oneShot: false,
            velocityRange: 1,
            zones: [zone(0, 0), zone(0, 2400)],
          },
        ],
      }),
    );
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
      const res = await app.inject({ method: 'GET', url: '/api/packs/held-x/instruments/keys' });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { held: number[] }).held).toEqual([4800 * 2, 2400 * 2]);
    } finally {
      await app.close();
    }
  });
});
