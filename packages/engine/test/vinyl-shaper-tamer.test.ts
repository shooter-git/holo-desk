import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { SHAPER_LATENCY, shaperCurve, shapeSample } from '../src/curveshaper.ts';
import { fft } from '../src/fft.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { TAMER_CUT, TAMER_FREQS, TAMER_POINTS, tamerLatency, tamerListen } from '../src/tamer.ts';
import { VINYL_COLOR_LATENCY, vinylHeadroom } from '../src/vinylcolor.ts';

// Vinyl Color, Curve Shaper and Resonance Tamer: each leaves a sound exactly as it is when set to do
// nothing, and does what it says when it isn't, measured.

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

function make(type: string, params: Record<string, number> = {}, h: Host = host): Effect {
  const fx = createEffect(type, h);
  if (!fx) throw new Error(type);
  fx.setParams({ ...defaultParams(type), ...params });
  return fx;
}
function run(fx: Effect, l: Float32Array, r: Float32Array): number {
  let gr = 0;
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
    gr = Math.min(gr, fx.gr);
  }
  return gr;
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
let seed = 11;
const noise = (amp: number, seconds: number) =>
  Float32Array.from({ length: Math.round(SR * seconds) }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return amp * ((seed / 2 ** 32) * 2 - 1);
  });
/** The last 16384 frames' spectrum: the power within `w` bins of `f` (dB). */
function spectrum(x: Float32Array, end = x.length) {
  const N = 16384;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = (x[end - N + i] as number) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  fft(re, im);
  return (f: number, w = 3) => {
    const b = Math.round((f * N) / SR);
    let s = 0;
    for (let k = Math.max(1, b - w); k <= b + w; k++) s += (re[k] as number) ** 2 + (im[k] as number) ** 2;
    return 10 * Math.log10(s + 1e-30);
  };
}
const mixed = () => Float32Array.from({ length: SR }, (_, i) => 0.5 * Math.sin(i * 0.05) + 0.3 * Math.sin(i * 0.31));
/** True if `out` is `x` held back `late` frames, sample for sample. */
function exactly(out: Float32Array, x: Float32Array, late: number): boolean {
  for (let i = late; i < x.length; i++) if (out[i] !== x[i - late]) return false;
  return true;
}

describe('Vinyl Color', () => {
  it('with Harmonics and Motion at 0, gives back what went in, sample for sample', () => {
    const x = mixed();
    const l = x.slice();
    const fx = make('vinylcolor', { color: 4, harmonics: 0, motion: 0 });
    expect(fx.latency).toBe(VINYL_COLOR_LATENCY);
    run(fx, l, x.slice());
    expect(exactly(l, x, VINYL_COLOR_LATENCY)).toBe(true);
    expect(make('vinylcolor', {}, live).latency).toBe(0);
  });

  it('holds loud highs back, leaves loud middles and quiet highs nearly alone', () => {
    const through = (f: number, dbfs: number, color: number) => {
      const x = sine(f, dbfs, 0.6);
      run(make('vinylcolor', { color, harmonics: 50, motion: 0 }), x, x.slice());
      return spectrum(x)(f) - spectrum(sine(f, dbfs, 0.6))(f);
    };
    expect(through(10000, -6, 1)).toBeLessThan(-3);
    expect(Math.abs(through(1000, -18, 1))).toBeLessThan(0.3);
    expect(Math.abs(through(10000, -36, 1))).toBeLessThan(0.3);
    // Heavy gives sooner than Light
    expect(through(10000, -18, 4)).toBeLessThan(through(10000, -18, 0) - 1);
  });

  it('draws where the groove gives as the recording curve has it: about 14 dB sooner at 10 kHz than at 1 kHz', () => {
    const [at1k, at10k] = vinylHeadroom({ ...defaultParams('vinylcolor'), color: 1 }, [1000, 10000], SR) as unknown as [
      number,
      number,
    ];
    expect(at1k).toBeCloseTo(-6, 1);
    expect(at1k - at10k).toBeGreaterThan(12);
    expect(at1k - at10k).toBeLessThan(16);
  });

  it('adds a second harmonic, more as the color deepens, and the stylus’s more as the tone rises', () => {
    const second = (f: number, params: Record<string, number>) => {
      const x = sine(f, -12, 0.6);
      run(make('vinylcolor', params), x, x.slice());
      const s = spectrum(x);
      return s(2 * f) - s(f);
    };
    expect(second(500, { color: 4, harmonics: 60 })).toBeGreaterThan(second(500, { color: 0, harmonics: 60 }) + 10);
    const stylus = { color: 0, harmonics: 0, motion: 100 };
    expect(second(6000, stylus)).toBeGreaterThan(second(600, stylus) + 15);
  });
});

describe('Curve Shaper', () => {
  it('with Detail, Peaks, Top and Bottom at 0, gives back what went in (but for Drive and Output)', () => {
    const x = mixed();
    const l = x.slice();
    const fx = make('shaper', { hardness: 80 });
    expect(fx.latency).toBe(SHAPER_LATENCY);
    run(fx, l, x.slice());
    expect(exactly(l, x, SHAPER_LATENCY)).toBe(true);
    const loud = mixed();
    run(make('shaper', { drive: 6, output: -6 }), loud, loud.slice());
    for (let i = SHAPER_LATENCY; i < x.length; i += 97)
      expect(loud[i]).toBeCloseTo((x[i - SHAPER_LATENCY] as number) * 10 ** (6 / 20) * 10 ** (-6 / 20), 5);
  });

  it('lifts the quiet parts with Detail, and rounds the loud ones toward the ceiling Hardness sets', () => {
    const c = (p: Record<string, number>) => shaperCurve({ ...defaultParams('shaper'), ...p });
    const quiet = 10 ** (-40 / 20);
    expect(20 * Math.log10(shapeSample(quiet, c({ detail: 100 })) / quiet)).toBeGreaterThan(5.5);
    expect(shapeSample(1, c({ detail: 100 }))).toBeLessThan(1.02);
    // soft: about −3 dBFS at most; hard: about −10
    expect(20 * Math.log10(shapeSample(4, c({ peaks: 100, hardness: 0 })))).toBeLessThan(-2.9);
    expect(20 * Math.log10(shapeSample(4, c({ peaks: 100, hardness: 100 })))).toBeLessThan(-9.9);
    expect(shapeSample(0.05, c({ peaks: 100, hardness: 100 }))).toBe(0.05);
  });

  it('makes even harmonics with Top alone, and cancels them back to odd with Top and Bottom alike', () => {
    const harm = (p: Record<string, number>) => {
      const x = sine(1000, -6, 0.6);
      run(make('shaper', p), x, x.slice());
      const s = spectrum(x);
      return { second: s(2000) - s(1000), third: s(3000) - s(1000) };
    };
    const top = harm({ top: 60 });
    expect(top.second).toBeGreaterThan(-40);
    const both = harm({ top: 60, bottom: 60 });
    expect(both.second).toBeLessThan(-90);
    expect(both.third).toBeGreaterThan(-45);
  });
});

describe('Resonance Tamer', () => {
  const lat = tamerLatency(SR);
  const resonant = () => {
    const a = noise(0.05, 2);
    const s = sine(3000, -14, 2);
    return a.map((v, i) => v + (s[i] as number));
  };

  it('with nothing to cut, gives back what went in, sample for sample, late by its window', () => {
    const x = mixed();
    const l = x.slice();
    const fx = make('tamer', { amount: 0 });
    expect(fx.latency).toBe(lat);
    run(fx, l, x.slice());
    expect(exactly(l, x, lat)).toBe(true);
    const now = make('tamer', { amount: 0 }, live);
    expect(now.latency).toBe(0);
    const y = x.slice();
    run(now, y, x.slice());
    expect(Array.from(y)).toEqual(Array.from(x));
  });

  it('in Low Latency Mode, cuts with notches on the sound as it plays: no delay, the peak still down', () => {
    const x = resonant();
    const l = x.slice();
    run(make('tamer', { amount: 40, maxCut: -12 }, live), l, x.slice());
    const before = spectrum(x);
    const after = spectrum(l);
    expect(after(3000) - before(3000)).toBeLessThan(-6);
    expect(Math.abs(after(1000, 60) - before(1000, 60))).toBeLessThan(0.5);
    expect(Math.abs(after(7000, 60) - before(7000, 60))).toBeLessThan(0.5);
  });

  it('turns a peak that sticks out down, and leaves the rest of the sound as it was', () => {
    const x = resonant();
    const l = x.slice();
    run(make('tamer', { amount: 40, maxCut: -12 }), l, x.slice());
    const before = spectrum(x, x.length - lat);
    const after = spectrum(l);
    expect(after(3000) - before(3000)).toBeLessThan(-9);
    expect(after(3000) - before(3000)).toBeGreaterThan(-12.5);
    expect(Math.abs(after(1000, 60) - before(1000, 60))).toBeLessThan(0.3);
    expect(Math.abs(after(7000, 60) - before(7000, 60))).toBeLessThan(0.3);
  });

  it('leaves plain noise alone at a moderate Amount', () => {
    const x = noise(0.1, 2);
    const l = x.slice();
    const gr = run(make('tamer', { amount: 40 }), l, x.slice());
    expect(gr).toBeGreaterThan(-0.5);
  });

  it('only listens where it’s asked: a peak outside Listen From/To is left alone', () => {
    const x = resonant();
    const l = x.slice();
    run(make('tamer', { amount: 40, from: 6000, to: 12000 }), l, x.slice());
    expect(Math.abs(spectrum(l)(3000) - spectrum(x, x.length - lat)(3000))).toBeLessThan(1);
    const curve = tamerListen({ ...defaultParams('tamer'), from: 6000, to: 12000 }, [3000, 8000, 24000]);
    expect(curve[0]).toBeCloseTo(-48, 1);
    expect(curve[1]).toBe(0);
    expect(curve[2]).toBeCloseTo(-48, 1);
  });

  it('plays exactly what it takes out with Delta: with the cut sound, the sound again', () => {
    const x = resonant();
    const wet = x.slice();
    run(make('tamer', { amount: 60 }), wet, x.slice());
    const taken = x.slice();
    run(make('tamer', { amount: 60, delta: 1 }), taken, x.slice());
    let worst = 0;
    for (let i = lat; i < x.length; i++)
      worst = Math.max(worst, Math.abs((wet[i] as number) + (taken[i] as number) - (x[i - lat] as number)));
    expect(worst).toBeLessThan(1e-6);
  });

  it('cuts this track by what another plays, with a side chain', () => {
    const x = noise(0.05, 2);
    const key = resonant();
    const fx = make('tamer', { amount: 50 }) as Effect & {
      listen: (l: Float32Array | null, r: Float32Array | null) => void;
    };
    const kl = new Float32Array(128);
    const kr = new Float32Array(128);
    fx.listen(kl, kr);
    const l = x.slice();
    const r = x.slice();
    for (let at = 0; at < l.length; at += 128) {
      kl.set(key.subarray(at, at + 128));
      kr.set(key.subarray(at, at + 128));
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    // the noise loses what's at 3 kHz, where the key's peak is
    expect(spectrum(l)(3000, 6) - spectrum(x, x.length - lat)(3000, 6)).toBeLessThan(-6);
  });

  it('reads its cuts for the window where they are', () => {
    const x = resonant();
    const fx = make('tamer', { amount: 40 });
    run(fx, x, x.slice());
    let at = 0;
    for (let p = 1; p < TAMER_POINTS; p++)
      if ((fx.scope?.[TAMER_CUT + p] ?? 0) < (fx.scope?.[TAMER_CUT + at] ?? 0)) at = p;
    expect(Math.abs(Math.log2((TAMER_FREQS[at] as number) / 3000))).toBeLessThan(0.15);
  });
});
