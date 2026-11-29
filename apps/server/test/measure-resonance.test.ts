/**
 * Resonances, esses and plosives (analysis/resonance.ts, analysis/bursts.ts), on made-up sounds: noise
 * with a ringing band, notes that move over it, a voice-like band with bursts of hiss and thumps.
 */
import { Biquad } from '@holo/engine/dsp';
import { describe, expect, it } from 'vitest';
import { findBursts } from '../src/agent/measure/analysis/bursts.ts';
import { findResonances } from '../src/agent/measure/analysis/resonance.ts';
import { SR, tone } from './measure-fakes.ts';

function noise(seconds: number, seed: number, amp = 0.1): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let s = seed >>> 0 || 1;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = amp * ((s / 2 ** 32) * 2 - 1);
  }
  return out;
}

/** A sound through one biquad (a copy). */
function through(x: Float32Array, kind: 'peak' | 'bandpass' | 'lowpass' | 'highpass', hz: number, q: number, gain = 0) {
  const a = x.slice();
  const b = x.slice();
  const f = new Biquad();
  f.set(kind, hz, q, gain, SR);
  f.process(a, b, a.length);
  return a;
}

const mix = (...xs: Float32Array[]) => {
  const out = new Float32Array(Math.max(...xs.map((x) => x.length)));
  for (const x of xs) for (let i = 0; i < x.length; i++) out[i] = (out[i] as number) + (x[i] as number);
  return out;
};

describe('resonances', () => {
  it('finds a band that rings in a sound, about where and how narrow', () => {
    const x = through(noise(6, 1), 'peak', 400, 8, 12);
    const found = findResonances([x, x], SR);
    expect(found.length).toBeGreaterThan(0);
    const r = found[0];
    expect(Math.abs(1200 * Math.log2((r?.hz ?? 1) / 400))).toBeLessThan(60);
    expect(r?.height ?? 0).toBeGreaterThan(5);
    expect(r?.q ?? 0).toBeGreaterThan(3);
    expect(r?.share ?? 0).toBeGreaterThan(0.8);
  });

  it('finds none in plain noise, nor in notes that move', () => {
    expect(findResonances([noise(6, 2)], SR)).toEqual([]);
    const melody = new Float32Array(SR * 6);
    for (const [k, p] of [57, 60, 64, 67, 62, 65].entries()) melody.set(tone(p, 1, 0.2), k * SR);
    const found = findResonances([mix(melody, noise(6, 3, 0.02))], SR);
    expect(found.filter((r) => r.share > 0.5)).toEqual([]);
  });

  it('says when a peak is a harmonic of a note the part plays a lot', () => {
    const held = mix(tone(50, 6, 0.2), noise(6, 4, 0.02));
    const found = findResonances([held], SR, new Map([[50, 6]]));
    expect(found[0]?.harmonicOf).toBe(50);
  });
});

describe('esses and plosives', () => {
  it('finds bursts of hiss over a voice’s body, and thumps under it, where they are', () => {
    const seconds = 6;
    const body = through(noise(seconds, 5, 0.3), 'bandpass', 900, 0.6);
    const hiss = new Float32Array(body.length);
    for (const at of [1, 2.5, 4]) {
      const s = through(noise(0.1, Math.round(at * 10), 0.6), 'bandpass', 7000, 1.5);
      hiss.set(s, Math.round(at * SR));
    }
    const thumps = new Float32Array(body.length);
    for (const at of [1.7, 3.3]) thumps.set(tone(31, 0.04, 0.9), Math.round(at * SR));
    const b = findBursts([mix(body, hiss, thumps)], SR);
    expect(b.esses.map((e) => Math.round(e.at * 2) / 2)).toEqual([1, 2.5, 4]);
    expect(b.esses.every((e) => e.over > -6)).toBe(true);
    expect(b.essLevel).not.toBeNull();
    expect(b.plosives.map((p) => Math.round(p.at * 10) / 10)).toEqual([1.7, 3.3]);
  });

  it('finds none in a steady voice-like band', () => {
    const b = findBursts([through(noise(4, 6, 0.3), 'bandpass', 900, 0.6)], SR);
    expect(b.esses).toEqual([]);
    expect(b.plosives).toEqual([]);
  });
});
