import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fft } from '../src/fft.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import {
  KILN_LATENCY,
  KILN_SCOPE_WAVE,
  KILN_STYLE_DEFS,
  KILN_STYLES,
  KILN_WAVE,
  kilnAutoGain,
  kilnCurve,
  kilnWave,
} from '../src/kiln.ts';

// Kiln: five styles of analog saturation at eight times the rate. Quiet sounds come through clean and
// level, louder ones bend (each style its own way), Auto Gain keeps the level as Drive rises, the dry
// lines up for a flat blend, nothing folds back down, and nothing blows up or clicks.

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};
function make(params: Record<string, number> = {}, live = false): Effect {
  const fx = createEffect('kiln', { ...host, lowLatency: live });
  if (!fx) throw new Error('kiln');
  fx.setParams({ ...defaultParams('kiln'), ...params });
  return fx;
}
function run(fx: Effect, x: Float32Array, y: Float32Array = x, block = 128): [Float32Array, Float32Array] {
  const l = x.slice();
  const r = y.slice();
  for (let at = 0; at < l.length; at += block) {
    const n = Math.min(block, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return [l, r];
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
const rms = (x: Float32Array, from = 0) => {
  let s = 0;
  for (let i = from; i < x.length; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / (x.length - from));
};
const db = (g: number) => 20 * Math.log10(g);

/** The power spectrum (Blackman-Harris) of the last N samples. */
function spectrum(x: Float32Array, N = 16384): Float64Array {
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const from = x.length - N;
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / N;
    const w = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
    re[i] = (x[from + i] as number) * w;
  }
  fft(re, im);
  const p = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) p[k] = (re[k] as number) ** 2 + (im[k] as number) ** 2;
  return p;
}
const near = (p: Float64Array, k: number) => {
  let s = 0;
  for (let j = k - 4; j <= k + 4; j++) if (j > 0 && j < p.length) s += p[j] as number;
  return s;
};

describe('Kiln', () => {
  it('has five styles and reports its latency', () => {
    expect(KILN_STYLES).toHaveLength(5);
    expect(KILN_STYLE_DEFS).toHaveLength(5);
    expect(Number.isInteger(KILN_LATENCY)).toBe(true);
    expect(make().latency).toBe(KILN_LATENCY);
    expect(make({}, true).latency).toBe(0);
  });

  it("each style's curve is 1 for 1 when quiet, centered, and bounded", () => {
    for (const s of KILN_STYLE_DEFS) {
      expect(kilnCurve(0, s)).toBeCloseTo(0, 12);
      expect(kilnCurve(1e-4, s) / 1e-4).toBeCloseTo(1, 3);
      for (const u of [-1e6, -100, -10, 10, 100, 1e6]) {
        const y = kilnCurve(u, s);
        expect(Number.isFinite(y)).toBe(true);
        expect(Math.abs(y)).toBeLessThan(5);
      }
    }
  });

  it('passes a quiet sound at its level, lined up with the dry (a blend stays flat)', () => {
    for (let style = 0; style < 5; style++) {
      for (const f of [100, 1000, 8000]) {
        const x = sine(f, -50, 0.5);
        const [wet] = run(make({ style, drive: 0, mix: 100, autoGain: 0 }), x);
        const [half] = run(make({ style, drive: 0, mix: 50, autoGain: 0 }), x);
        const wetDb = db(rms(wet, 12000) / rms(x, 12000));
        const halfDb = db(rms(half, 12000) / rms(x, 12000));
        // (the voicing tilts it a little: within a few dB, and the half blend no comb, close to its mean)
        expect(Math.abs(wetDb)).toBeLessThan(4.5);
        expect(halfDb).toBeGreaterThan(Math.min(0, wetDb) - 1.2);
      }
    }
  });

  it('at Mix 0 gives the dry back exactly, held back by its latency', () => {
    const x = sine(440, -6, 0.2);
    const [y] = run(make({ style: 4, drive: 30, punish: 1, mix: 0 }), x);
    for (let i = KILN_LATENCY; i < x.length; i += 7) expect(y[i]).toBeCloseTo(x[i - KILN_LATENCY] as number, 6);
  });

  it('adds harmonics as Drive rises; Triode leans even, Pentode adds more upper harmonics than Tape', () => {
    const N = 16384;
    const bin = 512;
    const f = (bin * SR) / N;
    const x = sine(f, -12, 1);
    const harmonics = (params: Record<string, number>) => {
      const [y] = run(make({ mix: 100, ...params }), x);
      const p = spectrum(y, N);
      const tone = near(p, bin);
      return [2, 3, 4, 5, 6, 7].map((h) => 10 * Math.log10(near(p, h * bin) / tone));
    };
    const thd = (h: number[]) => 10 * Math.log10(h.reduce((s, d) => s + 10 ** (d / 10), 0));
    for (let style = 0; style < 5; style++) {
      // (quiet at no drive: a light color; much more as it rises)
      const light = thd(harmonics({ style, drive: 0 }));
      const heavy = thd(harmonics({ style, drive: 24 }));
      expect(light).toBeLessThan(-26);
      expect(heavy).toBeGreaterThan(light + 15);
    }
    const triode = harmonics({ style: 3, drive: 12 });
    expect(triode[0]).toBeGreaterThan(triode[1] as number);
    const tape = harmonics({ style: 0, drive: 12 });
    expect(tape[0]).toBeGreaterThan(-45);
    const pentode = harmonics({ style: 4, drive: 12 });
    expect(thd(pentode.slice(2))).toBeGreaterThan(thd(tape.slice(2)));
  });

  it('Auto Gain keeps the level within a few dB from no drive to all of it', () => {
    for (let style = 0; style < 5; style++) {
      const x = sine(1000, -16, 0.5);
      const levels = [0, 10, 20, 30].map((drive) => db(rms(run(make({ style, drive }), x)[0], 12000) / rms(x, 12000)));
      for (const l of levels) expect(Math.abs(l)).toBeLessThan(4);
      expect(kilnAutoGain(KILN_STYLE_DEFS[style] as (typeof KILN_STYLE_DEFS)[number], 1)).toBeGreaterThan(0.5);
    }
  });

  it('stays finite, bounded and free of denormals at extreme settings', () => {
    const loud = Float32Array.from({ length: SR }, (_, i) => (i % 97 < 48 ? 4 : -4) * Math.sin(i * 0.37));
    for (let style = 0; style < 5; style++) {
      const extremes: Record<string, number>[] = [
        { drive: 30, punish: 1, autoGain: 0, output: 12, thump: 100, lowCut: 1000, tone: 100 },
        { drive: 30, punish: 1, autoGain: 1, tone: -100, highCut: 1000, slope: 2 },
      ];
      for (const extra of extremes) {
        const fx = make({ style, ...extra });
        const [y] = run(fx, loud);
        let peak = 0;
        for (const v of y) {
          expect(Number.isFinite(v)).toBe(true);
          peak = Math.max(peak, Math.abs(v));
        }
        expect(peak).toBeLessThan(40);
        // then silence: it rings down to true zeros, never to denormals
        const [tail] = run(fx, new Float32Array(SR * 4));
        for (let i = tail.length - 1000; i < tail.length; i++) {
          const v = Math.abs(tail[i] as number);
          expect(v === 0 || v > 1e-30).toBe(true);
        }
        expect(Math.abs(tail[tail.length - 1] as number)).toBeLessThan(1e-6);
      }
    }
  }, 30_000);

  it('keeps what it makes above hearing from folding back down (aliasing)', () => {
    // a high tone driven hard: everything in the band between its harmonics' places is folded-back sound
    const N = 16384;
    const worstAlias = (bin: number, dbfs: number, params: Record<string, number>) => {
      const f = (bin * SR) / N;
      const [y] = run(make({ mix: 100, ...params }), sine(f, dbfs, 0.6));
      const p = spectrum(y, N);
      const tone = near(p, bin);
      let worst = 0;
      for (let k = 20; k < (18000 * N) / SR; k++) {
        let harmonic = false;
        for (let h = 1; h * bin < N / 2; h++) if (Math.abs(k - h * bin) < 12) harmonic = true;
        if (!harmonic) worst = Math.max(worst, p[k] as number);
      }
      return 10 * Math.log10(worst / tone);
    };
    for (let style = 0; style < 5; style++) {
      // 5 kHz near full scale, driven 18 dB
      expect(worstAlias(1707, -6, { style, drive: 18 })).toBeLessThan(-60);
      // 10 kHz driven 24 dB
      expect(worstAlias(3413, -6, { style, drive: 24 })).toBeLessThan(-40);
    }
  });

  it("doesn't click as its knobs move, nor as its style and slope change", () => {
    const x = sine(220, -10, 2);
    const fx = make({ style: 0, drive: 6 });
    const l = x.slice();
    const r = x.slice();
    const moves: Record<string, number>[] = [
      { drive: 12 },
      { tone: 60 },
      { mix: 40 },
      { output: -4 },
      { style: 3 },
      { lowCut: 80, thump: 40 },
      { highCut: 6000 },
      { slope: 2 },
      { punish: 1 },
      { style: 1, punish: 0 },
      { autoGain: 0, drive: 4 },
    ];
    let params = { ...defaultParams('kiln'), style: 0, drive: 6 };
    for (let at = 0, b = 0; at < l.length; at += 128, b++) {
      if (b % 60 === 30) {
        params = { ...params, ...(moves[(b / 60) | 0] ?? {}) };
        fx.setParams(params);
      }
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    // a sine's next sample never moves by more than its slope allows (with room for the curve's bend)
    let jump = 0;
    let peak = 0;
    for (let i = 2000; i < l.length; i++) {
      jump = Math.max(jump, Math.abs((l[i] as number) - (l[i - 1] as number)));
      peak = Math.max(peak, Math.abs(l[i] as number));
    }
    expect(jump).toBeLessThan(peak * 0.25);
  });

  it('captures the wave for its display', () => {
    const fx = make({ drive: 12 });
    run(fx, sine(200, -12, 0.3));
    const scope = fx.scope as Float32Array;
    expect(scope[3]).toBeGreaterThan(0);
    let some = 0;
    for (let i = 0; i < KILN_WAVE; i++) some += Math.abs(scope[KILN_SCOPE_WAVE + i] as number);
    expect(some).toBeGreaterThan(0);
    const { input, output } = kilnWave({ ...defaultParams('kiln'), drive: 24 }, 64);
    let bent = 0;
    for (let i = 0; i < 64; i++) bent = Math.max(bent, Math.abs((input[i] as number) - (output[i] as number)));
    expect(bent).toBeGreaterThan(0.5);
  });

  it('in Low Latency Mode still sounds, finite', () => {
    const x = sine(1000, -12, 0.3);
    const [y] = run(make({ drive: 12 }, true), x);
    expect(rms(y, 4000)).toBeGreaterThan(0.05);
    for (const v of y) expect(Number.isFinite(v)).toBe(true);
  });
});
