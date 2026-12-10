import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { LINEAR_TWICE_LATENCY } from '../src/oversample.ts';
import { PLACE_SIDE, precisionCurve } from '../src/precision-shapes.ts';
import { autoGainOf, linearSize, PRECISION_MOVED } from '../src/precisioneq.ts';

// Precision EQ: what it plays is the curve it draws, on the sides it's asked to, its dynamic bands
// moving with the sound, and nothing at all when it has no bands.

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};
const live: Host = { ...host, lowLatency: true };

function make(params: Record<string, number> = {}, h: Host = host): Effect {
  const fx = createEffect('precisioneq', h);
  if (!fx) throw new Error('precisioneq');
  fx.setParams({ ...defaultParams('precisioneq'), ...params });
  return fx;
}
function run(fx: Effect, l: Float32Array, r: Float32Array): void {
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
/** A sine's level (dB against its own) over the last half. */
const gainDb = (out: Float32Array, dbfs: number) => {
  let sum = 0;
  const from = Math.floor(out.length / 2);
  for (let i = from; i < out.length; i++) sum += (out[i] as number) ** 2;
  return 10 * Math.log10((2 * sum) / (out.length - from)) - dbfs;
};
/** The gain at `f` the EQ plays, side by side with the curve it draws. */
function played(params: Record<string, number>, f: number, h: Host = host, dbfs = -30): number {
  const x = sine(f, dbfs, 0.4);
  const l = x.slice();
  run(make(params, h), l, x.slice());
  return gainDb(l, dbfs);
}

describe('Precision EQ', () => {
  it('with no bands, gives back what went in, sample for sample', () => {
    const x = Float32Array.from({ length: SR / 2 }, (_, i) => 0.5 * Math.sin(i * 0.05) + 0.3 * Math.sin(i * 0.31));
    const l = x.slice();
    const fx = make();
    expect(fx.latency).toBe(0);
    run(fx, l, x.slice());
    expect(Array.from(l)).toEqual(Array.from(x));
  });

  it('plays the curve it draws, to the top of the band, in Zero Latency and closer still in Natural Phase', () => {
    const settings: Record<string, number>[] = [
      { t1: 1, f1: 1000, g1: 9, q1: 1.2 },
      { t1: 1, f1: 12000, g1: -8, q1: 2 },
      { t1: 4, f1: 8000, g1: 6, q1: 0.7, s1: 3 },
      { t1: 3, f1: 120, q1: 0.7, s1: 3, t2: 5, f2: 14000, q2: 0.7, s2: 1 },
      { t1: 8, f1: 1000, g1: 6 },
      { t1: 9, f1: 1000, g1: 10 },
    ];
    for (const params of settings) {
      const full = { ...defaultParams('precisioneq'), ...params };
      for (const f of [60, 500, 1000, 4000, 10000, 15000, 18000]) {
        const drawn = precisionCurve(full, [f])[0] as number;
        expect(Math.abs(played(params, f) - drawn), `${JSON.stringify(params)} at ${f} Hz, zero latency`).toBeLessThan(
          0.7,
        );
        expect(
          Math.abs(played({ ...params, mode: 1 }, f) - drawn),
          `${JSON.stringify(params)} at ${f} Hz, natural`,
        ).toBeLessThan(0.2);
      }
    }
  });

  it('runs Natural Phase 31 frames late, and as Zero Latency in Low Latency Mode', () => {
    expect(make({ mode: 1 }).latency).toBe(LINEAR_TWICE_LATENCY);
    expect(make({ mode: 1 }, live).latency).toBe(0);
    expect(Math.abs(played({ mode: 1, t1: 1, f1: 1000, g1: 6 }, 1000, live) - 6)).toBeLessThan(0.1);
  });

  it('works on the side it is asked to: the left alone, or the side alone', () => {
    const x = sine(1000, -20, 0.4);
    const l = x.slice();
    const r = x.slice();
    run(make({ t1: 1, f1: 1000, g1: -12, q1: 1, w1: 1 }), l, r);
    expect(gainDb(l, -20)).toBeCloseTo(-12, 0);
    expect(Math.abs(gainDb(r, -20))).toBeLessThan(0.05);
    // the same sound in both: no side, so a side band does nothing; the side alone (opposite sides) is cut
    const m = x.slice();
    run(make({ t1: 1, f1: 1000, g1: -12, w1: 4 }), m, x.slice());
    expect(Math.abs(gainDb(m, -20))).toBeLessThan(0.05);
    const a = x.slice();
    const b = x.map((v) => -v);
    run(make({ t1: 1, f1: 1000, g1: -12, w1: 4 }), a, b);
    expect(gainDb(a, -20)).toBeCloseTo(-12, 0);
    const side = precisionCurve(
      { ...defaultParams('precisioneq'), t1: 1, f1: 1000, g1: -12, w1: 4 },
      [1000],
      PLACE_SIDE,
    );
    expect(side[0]).toBeCloseTo(-12, 1);
  });

  it('moves a dynamic band with the sound: a loud tone in its band is cut, a quiet one is not', () => {
    const params = { t1: 1, f1: 2000, g1: 0, q1: 2, d1: -9, h1: -30 };
    const loud = played(params, 2000, host, -10);
    expect(loud).toBeLessThan(-6);
    expect(loud).toBeGreaterThan(-9.5);
    const x = sine(2000, -45, 0.4);
    const l = x.slice();
    const fx = make(params);
    run(fx, l, x.slice());
    expect(Math.abs(gainDb(l, -45))).toBeLessThan(0.2);
    expect(Math.abs(fx.scope?.[PRECISION_MOVED] ?? 1)).toBeLessThan(0.05);
    // and upward: a positive range lifts it as it gets loud
    expect(played({ ...params, d1: 6 }, 2000, host, -10)).toBeGreaterThan(4);
  });

  it('scales every gain with Gain Scale, and takes the curve’s average back with Auto Gain', () => {
    expect(played({ t1: 1, f1: 1000, g1: 10, gainScale: 50 }, 1000)).toBeCloseTo(5, 0);
    expect(played({ t1: 1, f1: 1000, g1: 10, gainScale: -100 }, 1000)).toBeCloseTo(-10, 0);
    const shelf = { ...defaultParams('precisioneq'), t1: 4, f1: 2000, g1: 9, q1: 0.7 };
    expect(autoGainOf(shelf)).toBeLessThan(-2);
    expect(played({ t1: 4, f1: 2000, g1: 9, autoGain: 1 }, 200)).toBeLessThan(-2);
  });

  it('in Linear Phase, plays the curve with no phase change at all: late by exactly half its filter', () => {
    const params = {
      mode: 2,
      resolution: 2,
      t1: 1,
      f1: 1000,
      g1: 9,
      q1: 1.2,
      t2: 3,
      f2: 80,
      s2: 3,
      t3: 4,
      f3: 8000,
      g3: -4,
    };
    const fx = make(params);
    const late = linearSize(SR, 2) / 2;
    expect(fx.latency).toBe(late);
    const full = { ...defaultParams('precisioneq'), ...params };
    for (const f of [60, 200, 1000, 5000, 12000]) {
      const drawn = precisionCurve(full, [f])[0] as number;
      expect(Math.abs(played(params, f) - drawn), `${f} Hz`).toBeLessThan(0.3);
    }
    // an impulse comes out symmetric about its middle: no phase
    const imp = new Float32Array(late * 4);
    imp[0] = 1;
    const out = imp.slice();
    run(make(params), out, imp.slice());
    for (const k of [1, 5, 20, 100]) expect(out[late + k]).toBeCloseTo(out[late - k] as number, 5);
  });

  it('in Linear Phase, works on the middle or the side alone too', () => {
    const x = sine(1000, -20, 0.6);
    const a = x.slice();
    const b = x.map((v) => -v);
    run(make({ mode: 2, resolution: 1, t1: 1, f1: 1000, g1: -12, w1: 4 }), a, b);
    expect(gainDb(a, -20)).toBeCloseTo(-12, 0);
    const m = x.slice();
    run(make({ mode: 2, resolution: 1, t1: 1, f1: 1000, g1: -12, w1: 4 }), m, x.slice());
    expect(Math.abs(gainDb(m, -20))).toBeLessThan(0.1);
  });

  it('in Linear Phase, takes up a change without a click: the new filter fades in', () => {
    const fx = make({ mode: 2, resolution: 0, t1: 1, f1: 1000, g1: 0 });
    const x = sine(1000, -6, 1);
    const l = x.slice();
    // (the engine gives whole blocks: the change falls between two)
    const half = 188 * 128;
    run(fx, l.subarray(0, half), l.slice(0, half));
    fx.setParams({ ...defaultParams('precisioneq'), mode: 2, resolution: 0, t1: 1, f1: 1000, g1: -12 });
    run(fx, l.subarray(half), l.slice(half));
    let jump = 0;
    for (let i = half; i < l.length; i++) jump = Math.max(jump, Math.abs((l[i] as number) - (l[i - 1] as number)));
    // a 1 kHz sine at −6 dBFS moves at most 0.066 a frame
    expect(jump).toBeLessThan(0.07);
    // and it got there (the new filter made, heard in, and faded to within a fraction of a second)
    expect(gainDb(l.subarray(l.length - 12000), -6)).toBeCloseTo(-12, 0);
  });
});
