import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { COLOR_STYLES, colorCurve, colorLift, colorReduction, colorThreshold } from '../src/colorbox.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';

// Color Box: each stage off at 0 passes the sound untouched; the saturation adds even and odd
// harmonics and Headroom says when; Compression holds a level down by its character; Density lifts
// quiet parts and leaves loud ones; Auto Gain keeps the level; the whole Mix lines up.

const SR = 48000;
const LATE = 31;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};
const OFF = { saturation: 0, compression: 0, density: 0 };
function make(params: Record<string, number> = {}, live = false): Effect {
  const fx = createEffect('colorbox', { ...host, lowLatency: live });
  if (!fx) throw new Error('colorbox');
  fx.setParams({ ...defaultParams('colorbox'), ...params });
  return fx;
}
function run(fx: Effect, x: Float32Array, y: Float32Array = x): [Float32Array, Float32Array] {
  const l = x.slice();
  const r = y.slice();
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return [l, r];
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
const rmsDb = (x: Float32Array, from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return 10 * Math.log10(s / (to - from) + 1e-24);
};
/** A harmonic's level (dB) against the fundamental, by correlation over whole cycles. */
const harmonic = (x: Float32Array, f: number, k: number, from: number, to: number) => {
  const at = (h: number) => {
    let c = 0;
    let s = 0;
    for (let i = from; i < to; i++) {
      const w = (2 * Math.PI * f * h * i) / SR;
      c += (x[i] as number) * Math.cos(w);
      s += (x[i] as number) * Math.sin(w);
    }
    return Math.hypot(c, s);
  };
  return 20 * Math.log10(at(k) / at(1) + 1e-12);
};

describe('Color Box', () => {
  it('passes the sound untouched, only late by its latency, with every stage at 0', () => {
    const x = sine(440, -12, 0.25);
    const fx = make(OFF);
    expect(fx.latency).toBe(LATE);
    const [out] = run(fx, x);
    let worst = 0;
    for (let i = 2000; i < x.length; i++)
      worst = Math.max(worst, Math.abs((out[i] as number) - (x[i - LATE] as number)));
    expect(worst).toBeLessThan(1e-3);
    // and in Low Latency Mode, nothing late at all
    expect(make(OFF, true).latency).toBe(0);
  });

  it('saturates with even and odd harmonics, more with less headroom', () => {
    const x = sine(500, -12, 0.5);
    const from = 4800;
    const to = 4800 + 9600 * 2;
    const third = (headroom: number) =>
      harmonic(run(make({ ...OFF, saturation: 8, headroom }), x)[0], 500, 3, from, to);
    const second = harmonic(run(make({ ...OFF, saturation: 8, headroom: 4 }), x)[0], 500, 2, from, to);
    expect(second).toBeGreaterThan(-50);
    expect(third(4)).toBeGreaterThan(third(20) + 12);
    // the curve's slope is 1 at the middle and it's lopsided
    expect(colorCurve(1e-4) / 1e-4).toBeCloseTo(1, 3);
    expect(colorCurve(1.5)).not.toBeCloseTo(-colorCurve(-1.5), 2);
  });

  it('keeps the level with Auto Gain as Saturation pushes', () => {
    // (a sound at the level its body is taken to sit at, −18 dBFS)
    const x = sine(300, -18, 0.5);
    const level = (autoGain: number) =>
      rmsDb(run(make({ ...OFF, saturation: 10, headroom: 0, autoGain }), x)[0], 4800, 24000);
    expect(Math.abs(level(1) - -21)).toBeLessThan(0.5);
    expect(level(0)).toBeLessThan(level(1) - 1);
  });

  it('holds a level down by its character, and brings it back with Auto Gain', () => {
    for (const [style, s] of COLOR_STYLES.entries()) {
      const x = sine(400, -6, 1.5);
      const [out] = run(make({ ...OFF, compression: 6, style, autoGain: 0 }), x);
      const over = -6 - colorThreshold(6);
      const want = colorReduction(over, s.ratio, s.knee);
      const got = -6 - 3 - rmsDb(out, SR, SR + 9600);
      expect(got, s.name).toBeGreaterThan(want - 1.5);
      expect(got, s.name).toBeLessThan(want + 1.5);
    }
    const x = sine(400, -14, 1);
    const made = rmsDb(run(make({ ...OFF, compression: 6, style: 2 }), x)[0], SR / 2, SR);
    const plain = rmsDb(run(make({ ...OFF, compression: 6, style: 2, autoGain: 0 }), x)[0], SR / 2, SR);
    expect(made).toBeGreaterThan(plain + 2);
  });

  it('lets go in a straight line with Pump, and Glue lets go slower after a long squeeze', () => {
    const burst = (loud: number) => {
      const a = sine(300, -3, loud);
      const b = sine(300, -40, 1);
      const x = new Float32Array(a.length + b.length);
      x.set(a);
      x.set(b, a.length);
      return [x, a.length] as const;
    };
    // Pump: the reduction falls by equal steps of dB
    const [x, end] = burst(0.5);
    const [out] = run(make({ ...OFF, compression: 10, style: 3, autoGain: 0 }), x);
    const at = (ms: number) => rmsDb(out, end + (ms * SR) / 1000, end + ((ms + 10) * SR) / 1000) + 43;
    const d1 = at(60) - at(30);
    const d2 = at(120) - at(90);
    expect(d1).toBeGreaterThan(0.5);
    expect(Math.abs(d1 - d2)).toBeLessThan(0.6);
    // Glue: after 3 s held down, still lower a quarter of a second later than after 0.1 s
    const glue = (loud: number) => {
      const [y, e] = burst(loud);
      const [o] = run(make({ ...OFF, compression: 10, style: 2, autoGain: 0 }), y);
      return rmsDb(o, e + SR / 4, e + SR / 4 + 4800) + 43;
    };
    expect(glue(3)).toBeLessThan(glue(0.1) - 1);
  });

  it("doesn't let the low end drive it with the low cut", () => {
    const x = sine(50, -6, 1);
    const held = (compHp: number) =>
      -6 - 3 - rmsDb(run(make({ ...OFF, compression: 6, style: 1, compHp, autoGain: 0 }), x)[0], SR / 2, SR);
    expect(held(300)).toBeLessThan(held(20) - 4);
  });

  it('holds each side on its own in Dual Mono, both as one Linked', () => {
    const loud = sine(400, -6, 1);
    const quiet = sine(400, -30, 1);
    const right = (link: number) =>
      rmsDb(run(make({ ...OFF, compression: 8, style: 0, link, autoGain: 0 }), loud, quiet)[1], SR / 2, SR) + 33;
    expect(right(1)).toBeGreaterThan(-0.5);
    expect(right(0)).toBeLessThan(-6);
  });

  it('lifts quiet parts with Density and leaves loud ones', () => {
    const lift = (dbfs: number, focus: number, f = 1000) => {
      const x = sine(f, dbfs, 1);
      return rmsDb(run(make({ ...OFF, density: 10, focus }), x)[0], SR / 2, SR) - (dbfs - 3);
    };
    expect(lift(-60, 0)).toBeCloseTo(12, 0);
    expect(lift(-12, 0)).toBeCloseTo(0, 1);
    expect(colorLift(-40, 12)).toBeCloseTo(6, 5);
    // a hit after a quiet part isn't lifted: the lift is gone within a couple of milliseconds
    const quiet = sine(1000, -60, 0.5);
    const hit = sine(1000, -6, 0.1);
    const both = new Float32Array(quiet.length + hit.length);
    both.set(quiet);
    both.set(hit, quiet.length);
    const [o] = run(make({ ...OFF, density: 10 }), both);
    const front = quiet.length + LATE + 96;
    expect(rmsDb(o, front, front + 480)).toBeLessThan(-6 - 3 + 1);
    // the top: a quiet high lifted, a quiet low left
    expect(lift(-60, 2, 10000)).toBeGreaterThan(9);
    expect(lift(-60, 2, 100)).toBeLessThan(1);
    // the mids: around 1.2 kHz
    expect(lift(-60, 1, 1200)).toBeGreaterThan(10);
    expect(lift(-60, 1, 60)).toBeLessThan(2);
  });

  it('mixes with the sound as it came, lined up (no comb)', () => {
    const x = sine(6000, -60, 0.5);
    const [out] = run(make({ ...OFF, density: 10, mix: 50 }), x);
    // half way to the lift (12 dB, ×4) on the same phase: ×2.5, +7.9 dB, never a cancellation
    const got = rmsDb(out, SR / 4, SR / 2) - (-60 - 3);
    expect(got).toBeGreaterThan(7.4);
    expect(got).toBeLessThan(8.4);
  });

  it('reads how hard each stage works', () => {
    const fx = make({ saturation: 6, compression: 8, density: 6 });
    run(fx, sine(300, -6, 1));
    const s = fx.scope as Float32Array;
    expect(s[0]).toBeGreaterThan(-12);
    expect(s[1]).toBeLessThan(-3);
    expect(fx.gr).toBeLessThan(-3);
    const quiet = make({ saturation: 6, compression: 8, density: 6 });
    run(quiet, sine(300, -60, 1));
    expect((quiet.scope as Float32Array)[2]).toBeGreaterThan(5);
  });

  it('stays clean of DC under heavy drive', () => {
    const x = sine(100, 0, 2);
    const [out] = run(make({ ...OFF, saturation: 10, headroom: 0 }), x);
    let sum = 0;
    for (let i = SR; i < 2 * SR; i++) sum += out[i] as number;
    expect(Math.abs(sum / SR)).toBeLessThan(0.002);
  });

  it('plays the same live, without the latency', () => {
    const x = sine(500, -10, 0.5);
    const p = { saturation: 6, compression: 5, density: 4 };
    const a = rmsDb(run(make(p), x)[0], SR / 4, SR / 2);
    const b = rmsDb(run(make(p, true), x)[0], SR / 4, SR / 2);
    expect(Math.abs(a - b)).toBeLessThan(0.3);
  });
});
