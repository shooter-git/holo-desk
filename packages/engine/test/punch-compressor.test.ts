import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { PUNCH_THRESHOLD, punchReduction, punchSaturate } from '../src/punchcomp.ts';

// Punch Compressor: Input drives it, its ratios hold down as they say, Snap lets a hit's front through,
// a cell lets go slower after a long squeeze, the saturation leans even when light, and the detector's
// band makes it hear (and hold down) a range more.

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
  const fx = createEffect('punchcomp', host);
  if (!fx) throw new Error('punchcomp');
  fx.setParams({ ...defaultParams('punchcomp'), ...params });
  return fx;
}
function run(fx: Effect, x: Float32Array): Float32Array {
  const l = x.slice();
  const r = x.slice();
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return l;
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
const peakDb = (x: Float32Array, from: number, to: number) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i] as number));
  return 20 * Math.log10(p + 1e-12);
};

describe('Punch Compressor', () => {
  it('holds a level down by its ratio as Input drives it over', () => {
    for (const [ratio, r] of [
      [2, 2],
      [7, 10],
      [8, 20],
    ] as const) {
      const out = run(make({ input: 24, ratio, attack: 1, release: 100, snap: 0, saturation: 0 }), sine(500, -10, 1));
      const over = -10 + 24 - PUNCH_THRESHOLD;
      expect(peakDb(out, 24000, 48000) - (-10 + 24), `ratio ${r}`).toBeCloseTo(-punchReduction(over, r), 0);
    }
    // 1:1 holds nothing down
    expect(punchReduction(30, 1)).toBe(0);
  });

  it('lets the first moment of a hit through with Snap', () => {
    const hit = new Float32Array(SR / 2);
    for (let i = 4800; i < hit.length; i++) hit[i] = 0.5 * Math.sin((2 * Math.PI * 200 * i) / SR);
    const front = (snap: number) => {
      const out = run(make({ input: 24, ratio: 7, attack: 0.1, snap, saturation: 0 }), hit);
      // the first 2 ms of the hit, late by the latency
      return peakDb(out, 4800 + 31, 4800 + 31 + 96);
    };
    expect(front(10)).toBeGreaterThan(front(0) + 6);
  });

  it('with a cell, lets go slower after a long squeeze than after a short one', () => {
    const recovery = (seconds: number) => {
      const loud = sine(300, -6, seconds);
      const quiet = sine(300, -40, 1);
      const x = new Float32Array(loud.length + quiet.length);
      x.set(loud);
      x.set(quiet, loud.length);
      const out = run(make({ input: 20, ratio: 6, opto: 1, saturation: 0, snap: 0 }), x);
      const at = loud.length + Math.round(0.3 * SR);
      return peakDb(out, at, at + 4800) - (-40 + 20);
    };
    expect(recovery(5)).toBeLessThan(recovery(0.3) - 1);
  });

  it('saturates with the second harmonic when light, more odd ones when pushed', () => {
    const N = 4096;
    const harm = (amp: number, amount: number) => {
      let h2re = 0;
      let h2im = 0;
      let h3re = 0;
      let h3im = 0;
      for (let i = 0; i < N; i++) {
        const t = (2 * Math.PI * 8 * i) / N;
        const y = punchSaturate(amp * Math.sin(t), amount);
        h2re += y * Math.cos(2 * t);
        h2im += y * Math.sin(2 * t);
        h3re += y * Math.cos(3 * t);
        h3im += y * Math.sin(3 * t);
      }
      return { h2: Math.hypot(h2re, h2im), h3: Math.hypot(h3re, h3im) };
    };
    const light = harm(0.1, 5);
    const pushed = harm(1, 10);
    expect(light.h2).toBeGreaterThan(light.h3);
    expect(pushed.h3).toBeGreaterThan(pushed.h2);
    expect(punchSaturate(0.3, 0)).toBe(0.3);
  });

  it('holds down a range more when its detector band lifts it', () => {
    const esses = sine(6000, -14, 0.6);
    const plain = run(make({ input: 12, ratio: 3, saturation: 0, snap: 0 }), esses);
    const keyed = run(
      make({ input: 12, ratio: 3, saturation: 0, snap: 0, detGain: 12, detFreq: 6000, detWidth: 1 }),
      esses,
    );
    expect(peakDb(keyed, 14400, 28800)).toBeLessThan(peakDb(plain, 14400, 28800) - 3);
  });
});

/** A side chain played alongside: the key's blocks given to the plugin before each of its own. */
function runKeyed(fx: Effect, x: Float32Array, key: Float32Array): Float32Array {
  const keyed = fx as Effect & { listen: (a: Float32Array | null, b: Float32Array | null) => void };
  const kl = new Float32Array(128);
  const kr = new Float32Array(128);
  keyed.listen(kl, kr);
  const l = x.slice();
  const r = x.slice();
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    for (let i = 0; i < n; i++) kl[i] = kr[i] = key[at + i] ?? 0;
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return l;
}

describe('Punch Compressor with a side chain', () => {
  const settings = { input: 18, ratio: 5, attack: 1, release: 60, snap: 0, saturation: 0 };

  it('holds its own sound down while the key is loud, and lets it be while the key is quiet', () => {
    // a quiet pad under a loud kick-like key for the first half second, silence after
    const pad = sine(220, -30, 1);
    const key = Float32Array.from({ length: SR }, (_, i) =>
      i < SR / 2 ? 0.8 * Math.sin((2 * Math.PI * 60 * i) / SR) : 0,
    );
    const out = runKeyed(make(settings), pad, key);
    const ducked = peakDb(out, SR / 4, SR / 2);
    const free = peakDb(out, (3 * SR) / 4, SR);
    expect(free - ducked).toBeGreaterThan(10);
  });

  it('hears its own sound again without one', () => {
    const pad = sine(220, -30, 1);
    const fx = make(settings) as Effect & { listen: (a: Float32Array | null, b: Float32Array | null) => void };
    fx.listen(null, null);
    const own = run(fx, pad);
    const plain = run(make(settings), pad);
    expect(peakDb(own, SR / 2, SR)).toBeCloseTo(peakDb(plain, SR / 2, SR), 3);
  });
});

describe('Multiband Compressor with a side chain', () => {
  function multiband(params: Record<string, number>): Effect {
    const fx = createEffect('multiband', host);
    if (!fx) throw new Error('multiband');
    fx.setParams({ ...defaultParams('multiband'), ...params });
    return fx;
  }
  // every band on and set hard, so what each one hears decides it
  const hard = Object.fromEntries(
    [1, 2, 3, 4].flatMap((b) => [
      [`on${b}`, 1],
      [`t${b}`, -40],
      [`r${b}`, 8],
      [`a${b}`, 1],
      [`l${b}`, 50],
    ]),
  );

  it('ducks only the band the key has: a low key turns down the lows, not the highs', () => {
    const x = Float32Array.from(
      { length: SR },
      (_, i) => 0.03 * Math.sin((2 * Math.PI * 70 * i) / SR) + 0.03 * Math.sin((2 * Math.PI * 6000 * i) / SR),
    );
    const key = sine(60, -6, 1);
    const plain = runKeyed(multiband(hard), x, new Float32Array(SR));
    const keyed = runKeyed(multiband(hard), x, key);
    // (each band's level read through a narrow band of the output: the lows below 120 Hz, the highs over 5 kHz)
    const energy = (y: Float32Array, f: number) => {
      let re = 0;
      let im = 0;
      for (let i = SR / 2; i < SR; i++) {
        re += (y[i] as number) * Math.cos((2 * Math.PI * f * i) / SR);
        im += (y[i] as number) * Math.sin((2 * Math.PI * f * i) / SR);
      }
      return 20 * Math.log10(Math.hypot(re, im) + 1e-12);
    };
    expect(energy(plain, 70) - energy(keyed, 70)).toBeGreaterThan(10);
    expect(Math.abs(energy(plain, 6000) - energy(keyed, 6000))).toBeLessThan(1);
  });
});
