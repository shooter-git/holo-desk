/** The light integrated-loudness meter (analysis/loudness.ts) against the full one, and the Listen stand-ins streamed. */
import { hearAs } from '@holo/engine';
import { LoudnessMeter } from '@holo/engine/analysis';
import { describe, expect, it } from 'vitest';
import { heardThrough, integratedLufs } from '../src/agent/measure/analysis/loudness.ts';
import { SR, tone } from './measure-fakes.ts';

function noise(seconds: number, seed: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    // louder and quieter in turn, with a quiet stretch the gate leaves out
    const swell = i < SR * 3 ? 0.002 : 0.3 * (1 + Math.sin(i / 20000));
    out[i] = swell * ((s / 2 ** 32) * 2 - 1);
  }
  return out;
}

describe('integrated loudness, streamed', () => {
  it('reads what the full meter reads, gating and all', () => {
    const l = noise(20, 1);
    const r = noise(20, 2);
    const full = new LoudnessMeter([l, r], SR).integrated() as number;
    expect(integratedLufs([l, r], SR)).toBeCloseTo(full, 2);
    // a one-channel sound counts as both sides
    const t = tone(57, 5, 0.25);
    expect(integratedLufs([t], SR)).toBeCloseTo(new LoudnessMeter([t, t], SR).integrated() as number, 2);
    expect(integratedLufs([new Float32Array(SR), new Float32Array(SR)], SR)).toBeNull();
  });

  it('hears a sound through a stand-in as the whole copy would be heard', () => {
    const l = noise(8, 3);
    const r = noise(8, 4);
    for (const mode of ['off', 'phone', 'car', 'mono'] as const) {
      const copy = hearAs([l, r], SR, mode);
      expect(heardThrough([l, r], SR, mode).lufs).toBeCloseTo(integratedLufs(copy, SR) as number, 2);
    }
    // a phone keeps far less of the lows than the sound has
    const low = tone(40, 4, 0.3);
    expect((heardThrough([low], SR, 'phone').lows ?? 0) - (heardThrough([low], SR, 'off').lows ?? 0)).toBeLessThan(-30);
  });
});
