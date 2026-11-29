import { describe, expect, it } from 'vitest';
import { LoudnessMeter } from '../src/analysis/loudness.ts';
import { MixMeter } from '../src/mixmeter.ts';

// The mix's loudness as it plays: what the studio's A/B and streaming level go by.

const SR = 48000;

function swell(seconds: number, seed: number): [Float32Array, Float32Array] {
  const n = SR * seconds;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    // a quiet start the gate leaves out, then louder and quieter in turn
    const level = i < SR * 4 ? 0.003 : 0.25 * (1 + 0.8 * Math.sin(i / 30000));
    l[i] = level * ((s / 2 ** 32) * 2 - 1);
    r[i] = (l[i] as number) * 0.8 + level * 0.2 * Math.sin(i * 0.02);
  }
  return [l, r];
}

const feed = (m: MixMeter, l: Float32Array, r: Float32Array) => {
  for (let at = 0; at < l.length; at += 128) m.push(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
};

describe('the mix meter', () => {
  it('reads the integrated loudness the full meter reads, gating and all, as it goes', () => {
    const [l, r] = swell(30, 7);
    const m = new MixMeter(SR);
    feed(m, l, r);
    const full = new LoudnessMeter([l, r], SR).integrated() as number;
    // (its histogram's bins are a tenth of a LU)
    expect(Math.abs(m.integrated() - full)).toBeLessThan(0.15);
    const last3 = new LoudnessMeter([l.subarray(l.length - SR * 3), r.subarray(r.length - SR * 3)], SR);
    expect(Math.abs(m.shortTerm() - (last3.integrated() as number))).toBeLessThan(1);
    let peak = 0;
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i] as number), Math.abs(r[i] as number));
    expect(m.peak).toBe(peak);
  });

  it('starts again from nothing when play starts again', () => {
    const [l, r] = swell(10, 3);
    const m = new MixMeter(SR);
    feed(m, l, r);
    m.reset();
    expect(Number.isNaN(m.integrated())).toBe(true);
    expect(Number.isNaN(m.shortTerm())).toBe(true);
    expect(m.peak).toBe(0);
  });
});
