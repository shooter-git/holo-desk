/**
 * The stereo picture the agent measures (analysis/stereo.ts): synthetic channels only, mono, unrelated,
 * out of phase, panned, wide only in the highs, out of phase only in the lows for a while.
 */
import { describe, expect, it } from 'vitest';
import { BALANCE_MAX, measureStereo } from '../src/agent/measure/analysis/stereo.ts';
import { SR, tone } from './measure-fakes.ts';

/** Seeded white noise. */
function noise(seconds: number, seed: number, amp = 0.2): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let s = seed >>> 0 || 1;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = amp * ((s / 2 ** 32) * 2 - 1);
  }
  return out;
}

/** A one-pole low-pass or (high) the rest, for a band-limited noise. */
function split(x: Float32Array, hz: number, high: boolean): Float32Array {
  const a = Math.exp((-2 * Math.PI * hz) / SR);
  const out = new Float32Array(x.length);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y = (1 - a) * (x[i] as number) + a * y;
    out[i] = high ? (x[i] as number) - y : y;
  }
  return out;
}

const scale = (x: Float32Array, g: number) => x.map((v) => v * g);
const add = (a: Float32Array, b: Float32Array) => a.map((v, i) => v + (b[i] as number));

describe('the stereo picture', () => {
  it('reads the same signal on both sides as mono: correlation 1, no side, nothing lost', () => {
    const x = noise(4, 1);
    const s = measureStereo([x, x.slice()], SR);
    expect(s?.correlation).toBe(1);
    expect(s?.side).toBeNull();
    expect(s?.monoLoss).toBeCloseTo(0, 1);
    expect(s?.balance).toBe(0);
    for (const b of s?.octaves.slice(2) ?? []) {
      expect(b.correlation).toBe(1);
      expect(b.mono).toBeCloseTo(0, 1);
    }
  });

  it('reads unrelated sides as correlation about 0, the side as loud as the middle, 3 dB lost in mono', () => {
    const s = measureStereo([noise(6, 1), noise(6, 2)], SR);
    expect(Math.abs(s?.correlation ?? 1)).toBeLessThan(0.05);
    expect(Math.abs(s?.side ?? 9)).toBeLessThan(0.3);
    expect(s?.monoLoss).toBeCloseTo(-3, 0);
    const mid = s?.octaves[6];
    expect(Math.abs(mid?.correlation ?? 1)).toBeLessThan(0.05);
    expect(mid?.mono).toBeCloseTo(-3, 0);
  });

  it('reads one side the other turned over as -1: everything cancels in mono', () => {
    const x = noise(4, 3);
    const s = measureStereo([x, scale(x, -1)], SR);
    expect(s?.correlation).toBe(-1);
    expect(s?.monoLoss).toBeLessThan(-40);
    expect(s?.octaves[6]?.correlation).toBe(-1);
  });

  it('reads a part panned right as the right louder, still fully alike', () => {
    const x = noise(4, 4);
    const s = measureStereo([scale(x, 0.5), x], SR);
    expect(s?.balance).toBeCloseTo(6, 0);
    expect(s?.correlation).toBe(1);
    expect(s?.side).toBeCloseTo(-9.5, 0);
  });

  it('reads a part with nothing on one side as all on the other, as far as the balance goes', () => {
    const x = noise(4, 5);
    expect(measureStereo([new Float32Array(x.length), x], SR)?.balance).toBe(BALANCE_MAX);
    expect(measureStereo([x, new Float32Array(x.length)], SR)?.balance).toBe(-BALANCE_MAX);
    expect(measureStereo([x, scale(x, 1e-4)], SR)?.balance).toBe(-BALANCE_MAX);
  });

  it('tells wide highs from mono lows, band by band', () => {
    const lows = split(noise(6, 5, 0.3), 150, false);
    const highsL = split(noise(6, 6), 3000, true);
    const highsR = split(noise(6, 7), 3000, true);
    const s = measureStereo([add(lows, highsL), add(lows, highsR)], SR);
    expect(s?.octaves[1]?.correlation).toBeGreaterThan(0.95);
    expect(s?.octaves[1]?.side ?? 0).toBeLessThan(-15);
    expect(Math.abs(s?.octaves[8]?.correlation ?? 1)).toBeLessThan(0.1);
  });

  it('finds where the lows turn out of phase', () => {
    const seconds = 12;
    const bass = tone(36, seconds, 0.4);
    const right = bass.slice();
    // seconds 6 to 9: the right side's bass turned over
    for (let i = 6 * SR; i < 9 * SR; i++) right[i] = -(right[i] as number);
    const s = measureStereo([bass, right], SR);
    expect(s?.lowWorst?.correlation).toBeLessThan(-0.9);
    expect(s?.lowWorst?.at).toBeGreaterThan(5);
    expect(s?.lowWorst?.at).toBeLessThan(7);
  });

  it('has nothing to say of one channel, or of silence', () => {
    expect(measureStereo([noise(2, 1)], SR)).toBeNull();
    expect(measureStereo([new Float32Array(SR), new Float32Array(SR)], SR)).toBeNull();
  });
});
