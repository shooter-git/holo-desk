/**
 * `pnpm packs check`: an installed pack played as an agent plays it. A pack made here (one note's
 * sample, and one that is silent) stands in for a real one, since a checkout has no packs.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeWav } from '@holo/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { checkPacks } from '../src/pack-check.ts';

const SR = 48000;
const dir = mkdtempSync(join(tmpdir(), 'holo-pack-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const tone = (level: number) =>
  Float32Array.from({ length: SR }, (_, i) => level * Math.sin((2 * Math.PI * 261.63 * i) / SR) * Math.exp(-i / 20000));

function pack(id: string, samples: Record<string, Float32Array>, extra: Record<string, unknown> = {}) {
  const root = join(dir, 'packs', id, 'samples');
  mkdirSync(root, { recursive: true });
  for (const [file, x] of Object.entries(samples)) writeFileSync(join(root, file), encodeWav([x], SR));
  const zone = (file: string) => ({
    file,
    lovel: 1,
    hivel: 127,
    root: 60,
    lo: 48,
    hi: 72,
    start: 0,
    end: SR,
    loopStart: 0,
    loopEnd: 0,
    rate: SR,
    gain: 0,
  });
  const map = {
    format: 'holo-pack',
    version: 1,
    id,
    name: id,
    root: 'samples',
    instruments: Object.keys(samples).map((file) => ({
      name: file.replace('.wav', ''),
      title: file.replace('.wav', ''),
      category: 'Keys',
      pitched: true,
      attack: 0,
      release: 0.2,
      velocityRange: 30,
      zones: [zone(file)],
    })),
    ...extra,
  };
  writeFileSync(join(dir, 'packs', id, 'holo-pack.json'), JSON.stringify(map));
}

pack('test-keys', { tone: tone(0.5) });
pack('test-broken', { quiet: new Float32Array(SR), loud: tone(0.5) });

describe('pnpm packs check', () => {
  it('plays each instrument through the agent’s tools and the engine, and says which is silent', async () => {
    const lines: string[] = [];
    const results = await checkPacks(dir, [], (l) => lines.push(l));
    expect(results.map((r) => r.id)).toEqual(['test-broken', 'test-keys']);
    expect(results.find((r) => r.id === 'test-keys')).toMatchObject({ played: 1, problems: [] });
    expect(results.find((r) => r.id === 'test-broken')?.problems).toEqual(['instrument quiet: no sound']);
    expect(lines).toContain('✓ test-keys: 1 played');
  }, 60_000);

  it('checks only the packs named', async () => {
    const results = await checkPacks(dir, ['test-keys']);
    expect(results.map((r) => r.id)).toEqual(['test-keys']);
  }, 60_000);
});
