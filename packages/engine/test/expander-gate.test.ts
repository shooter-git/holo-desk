import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { expanderGain } from '../src/expander.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';

// Expander Gate: shuts what's under the threshold by its range, opens for what's over, holds, looks
// ahead, ducks, lifts upward, and plays only what it takes away with Delta.

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};
function make(params: Record<string, number> = {}): Effect {
  const fx = createEffect('expander', host);
  if (!fx) throw new Error('expander');
  fx.setParams({ ...defaultParams('expander'), ...params });
  return fx;
}
function run(fx: Effect, l: Float32Array, r: Float32Array): void {
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}
const sine = (dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * 440 * i) / SR),
  );
const peakDb = (x: Float32Array, from: number, to: number) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i] as number));
  return 20 * Math.log10(p + 1e-12);
};

describe('Expander Gate', () => {
  it('shuts a quiet sound by its range and lets a loud one through untouched', () => {
    const quiet = sine(-60, 0.5);
    const q = quiet.slice();
    run(make({ threshold: -40, range: 40 }), q, quiet.slice());
    expect(peakDb(q, 12000, 24000)).toBeCloseTo(-100, 0);
    const loud = sine(-20, 0.5);
    const l = loud.slice();
    run(make({ threshold: -40 }), l, loud.slice());
    expect(Math.abs(peakDb(l, 12000, 24000) + 20)).toBeLessThan(0.05);
  });

  it('expands by its ratio under the threshold', () => {
    expect(expanderGain(-50, -40, 2, 0, 60, 0)).toBeCloseTo(-10, 5);
    expect(expanderGain(-50, -40, 4, 0, 60, 0)).toBeCloseTo(-30, 5);
    expect(expanderGain(-30, -40, 4, 0, 60, 0)).toBe(0);
    expect(expanderGain(-90, -40, 100, 0, 60, 0)).toBe(-60);
  });

  it('holds open after a hit, then closes at its release', () => {
    const x = new Float32Array(SR);
    x.set(sine(-10, 0.1));
    for (let i = 4800; i < x.length; i++) x[i] = 10 ** (-60 / 20) * Math.sin((2 * Math.PI * 440 * i) / SR);
    const l = x.slice();
    run(make({ threshold: -30, hold: 100, release: 50, range: 60 }), l, x.slice());
    // 50 ms after the hit: still held open; 400 ms after: closed
    expect(peakDb(l, 4800 + 2400, 4800 + 3000)).toBeGreaterThan(-62);
    expect(peakDb(l, 4800 + 19200, 4800 + 20000)).toBeLessThan(-110);
  });

  it('with lookahead, is open when a hit arrives, held back a fixed 10 ms', () => {
    const fx = make({ threshold: -30, lookahead: 5, attack: 2 });
    expect(fx.latency).toBe(480);
    const x = new Float32Array(SR / 2);
    for (let i = 12000; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
    const l = x.slice();
    run(fx, l, x.slice());
    // the first cycle of the hit (late by 480) comes out almost whole: the gate opened before it
    expect(peakDb(l, 12000 + 480, 12000 + 480 + 110)).toBeGreaterThan(-8);
  });

  it('ducks the other way: down while the key is over, back up when it isn’t', () => {
    const fx = make({ style: 5, threshold: -30, range: 12, release: 20 }) as Effect & {
      listen: (a: Float32Array | null, b: Float32Array | null) => void;
    };
    const kl = new Float32Array(128);
    const kr = new Float32Array(128);
    fx.listen(kl, kr);
    const x = sine(-10, 1);
    const l = x.slice();
    const r = x.slice();
    const key = (i: number) => (i < SR / 2 ? 0.5 * Math.sin(i * 0.1) : 0);
    for (let at = 0; at < l.length; at += 128) {
      for (let i = 0; i < 128; i++) {
        kl[i] = key(at + i);
        kr[i] = key(at + i);
      }
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    expect(peakDb(l, 12000, 20000)).toBeCloseTo(-22, 0);
    expect(peakDb(l, 40000, 48000)).toBeCloseTo(-10, 0);
  });

  it('lifts what’s over the threshold upward, never past its range', () => {
    expect(expanderGain(-10, -30, 100, 0, 6, 4)).toBeCloseTo(6, 5);
    expect(expanderGain(-28, -30, 100, 0, 60, 4)).toBeCloseTo(2, 5);
    expect(expanderGain(-40, -30, 100, 0, 60, 4)).toBe(0);
  });

  it('plays only what it takes away with Delta: with the gated sound, the sound again', () => {
    const x = Float32Array.from({ length: SR / 2 }, (_, i) => (i % 9600 < 2400 ? 0.5 : 0.003) * Math.sin(i * 0.07));
    const gated = x.slice();
    run(make({ threshold: -30, range: 40 }), gated, x.slice());
    const taken = x.slice();
    run(make({ threshold: -30, range: 40, delta: 1 }), taken, x.slice());
    let worst = 0;
    for (let i = 0; i < x.length; i++)
      worst = Math.max(worst, Math.abs((gated[i] as number) + (taken[i] as number) - (x[i] as number)));
    expect(worst).toBeLessThan(1e-6);
  });
});
