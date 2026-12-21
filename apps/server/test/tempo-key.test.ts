/** A recording's tempo, bars, key and tuning, read from sounds made here, so the answers are known exactly. */
import type { TempoReading } from '@holo/agent/edits';
import { renderSession } from '@holo/engine';
import { newProject, newRegion, newTrack, PPQ, parseKey } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { readTempoKey } from '../src/agent/measure/analysis/tempo-key.ts';

const RATE = 22_050;
/** The same noise every time. */
function noise(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}
/** A hit at `t` s: a decaying tone and a click of noise. */
function hit(x: Float32Array, t: number, hz: number, amp: number, decay: number, rnd: () => number): void {
  const a = Math.round(t * RATE);
  for (let i = 0; i < RATE * decay * 5 && a + i < x.length; i++) {
    const e = Math.exp(-i / (RATE * decay));
    const click = Math.exp(-i / (RATE * 0.004)) * (rnd() * 2 - 1) * 0.5;
    x[a + i] = (x[a + i] ?? 0) + amp * (e * (hz ? Math.sin((2 * Math.PI * hz * i) / RATE) : rnd() * 2 - 1) + click);
  }
}
const at = (r: TempoReading, bpm: number) => r.alternatives.find((a) => Math.abs(a.bpm / bpm - 1) < 0.002);

describe('the tempo and the bars', () => {
  for (const bpm of [60, 92.5, 120, 140, 174])
    it(`reads ${bpm} BPM and its first downbeat from an accented click`, () => {
      const x = new Float32Array(RATE * 30);
      const rnd = noise();
      for (let i = 0; 0.43 + (i * 60) / bpm < 30; i++)
        hit(x, 0.43 + (i * 60) / bpm, i % 4 ? 1500 : 80, 0.6, i % 4 ? 0.01 : 0.06, rnd);
      const r = readTempoKey([x], RATE, 4);
      expect(r.steady).toBe(true);
      // (a fast one may be heard at half: it's among the choices, with its own bars)
      const way = at(r, bpm);
      expect(way?.bpm).toBeCloseTo(bpm, 1);
      expect(Math.abs((way?.firstDownbeat ?? 9) - 0.43)).toBeLessThan(0.01);
      expect(r.key).toBeNull();
    });

  it('keeps the beat through swung eighths and a silent bar in four', () => {
    const x = new Float32Array(RATE * 40);
    const rnd = noise();
    for (let i = 0; i * 0.5 < 39; i++) {
      if (Math.floor(i / 4) % 4 === 3) continue;
      hit(x, 0.2 + i * 0.5, i % 2 ? 0 : 70, 0.6, 0.06, rnd);
      hit(x, 0.2 + i * 0.5 + 0.33, 0, 0.12, 0.01, rnd);
    }
    const r = readTempoKey([x], RATE, 4);
    expect(r.steady).toBe(true);
    expect(r.bpm).toBeCloseTo(120, 1);
  });

  it('says free playing is free, with the tempos it moves between, and a held chord has no tempo', () => {
    const x = new Float32Array(RATE * 40);
    const rnd = noise();
    for (let i = 0; i * 0.6 < 39; i++) hit(x, 0.3 + i * 0.6 + (rnd() * 2 - 1) * 0.06, 0, 0.5, 0.02, rnd);
    const r = readTempoKey([x], RATE, 4);
    expect(r.steady).toBe(false);
    expect(r.range?.[0]).toBeGreaterThan(90);
    expect(r.range?.[1]).toBeLessThan(112);
  });
});

/** Sines and their overtones, held. */
function chord(x: Float32Array, from: number, to: number, notes: readonly number[], cents = 0): void {
  for (const n of notes)
    for (let h = 1; h <= 5; h++) {
      const w = (2 * Math.PI * 440 * 2 ** ((n - 69 + cents / 100) / 12) * h) / RATE;
      for (let i = Math.round(from * RATE); i < to * RATE; i++) x[i] = (x[i] ?? 0) + (0.1 / h) * Math.sin(w * i);
    }
}

describe('the key and the tuning', () => {
  it('reads all 24 keys from a cadence, or for one or two the key beside it', () => {
    const wrong: string[] = [];
    for (const mode of ['major', 'minor'] as const)
      for (let k = 0; k < 12; k++) {
        const tonic = 48 + k;
        const third = mode === 'major' ? 4 : 3;
        const x = new Float32Array(RATE * 8);
        const degrees = [0, 5, 7, 0];
        for (let b = 0; b < 4; b++) {
          const root = tonic + (degrees[b % 4] as number);
          chord(x, b * 2, b * 2 + 1.9, [root - 12, root, root + third, root + 7]);
        }
        const key = readTempoKey([x], RATE, 4).key;
        const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
        const want = parseKey(`${names[k]} ${mode}`);
        const same = key && want && key.mode === mode && (key.fifths - want.fifths) % 12 === 0;
        if (!same) wrong.push(`${names[k]} ${mode}: ${key?.text}`);
      }
    expect(wrong.length, wrong.join(', ')).toBeLessThanOrEqual(2);
  }, 60_000);

  it('reads how far from A = 440 it’s tuned', () => {
    for (const cents of [-30, 0, 20]) {
      const x = new Float32Array(RATE * 8);
      chord(x, 0, 8, [57, 60, 64], cents);
      const r = readTempoKey([x], RATE, 4);
      expect(Math.abs((r.tuningCents ?? 99) - cents)).toBeLessThanOrEqual(3);
      expect(r.key?.text).toBe('A minor');
      expect(r.bpm).toBeNull();
    }
  });

  it('gives hits alone no key, and silence nothing at all', () => {
    const x = new Float32Array(RATE * 20);
    const rnd = noise();
    for (let i = 0; i * 0.25 < 20; i++) hit(x, i * 0.25, 0, 0.5, 0.03, rnd);
    expect(readTempoKey([x], RATE, 4).key).toBeNull();
    for (const quiet of [new Float32Array(RATE * 5), new Float32Array(0)]) {
      const r = readTempoKey([quiet], RATE, 4);
      expect([r.bpm, r.key, r.tuningCents]).toEqual([null, null, null]);
    }
  });
});

it('reads a rendered band: its tempo, its bars and its key, drums and all', async () => {
  const p = newProject('Band');
  p.tempo = [{ tick: 0, bpm: 97 }];
  const track = (name: string, preset: string, notes: [beat: number, beats: number, pitch: number, vel: number][]) => {
    const t = newTrack(name, { type: 'synth', preset });
    const one = notes.map(([b, d, n, v]) => ({ t: Math.round(b * PPQ), d: Math.round(d * PPQ), p: n, v }));
    t.regions = [{ ...newRegion(0, PPQ * 48), notes: one }];
    return t;
  };
  const bars = Array.from({ length: 12 }, (_, b) => ({ s: b * 4, root: [50, 55, 57, 50][b % 4] as number }));
  p.tracks = [
    track(
      'Keys',
      'Electric Piano',
      bars.flatMap(({ s, root }) => [0, 3, 7].map((n) => [s, 3.8, root + n, 80] as [number, number, number, number])),
    ),
    track(
      'Bass',
      'Solid Bass',
      bars.flatMap(({ s, root }) =>
        [0, 1.5, 2.5].map((b) => [s + b, 0.6, root - 12, 95] as [number, number, number, number]),
      ),
    ),
    track(
      'Drums',
      'Drum Synth',
      bars.flatMap(
        ({ s }) =>
          [
            [s, 0.1, 36, 112],
            [s + 2.5, 0.1, 36, 95],
            [s + 1, 0.1, 38, 100],
            [s + 3, 0.1, 38, 100],
            ...Array.from({ length: 8 }, (_, i) => [s + i / 2, 0.1, 42, 70]),
          ] as [number, number, number, number][],
      ),
    ),
  ];
  const none = {
    audio: async () => null,
    sample: async () => null,
    manifest: async () => null,
    impulse: async () => null,
  };
  const made = await renderSession(p, none as unknown as Parameters<typeof renderSession>[1], {
    sampleRate: 44_100,
    tail: 0,
    finish: false,
  });
  const r = readTempoKey(made.channels, 44_100, 4);
  expect(r.bpm).toBe(97);
  expect(r.steady).toBe(true);
  expect(r.firstDownbeat).toBeLessThan(0.02);
  expect(r.key?.text).toBe('D minor');
}, 60_000);
