import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fft } from '../src/fft.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { TAPE_COLOR_LATENCY, TAPE_ZERO_VU, tapeColorResponse, tapeHarmonics } from '../src/tapecolor.ts';

// Tape Color: what it adds grows with the level, Drive changes the color and not the loudness, and at
// Amount 0 what comes out is what went in.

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
const CLEAR = 0;
const FULL = 1;
const DARK = 3;
const BLOOM = 4;

function make(params: Record<string, number> = {}, h: Host = host): Effect {
  const fx = createEffect('tapecolor', h);
  if (!fx) throw new Error('tapecolor');
  fx.setParams({ ...defaultParams('tapecolor'), ...params });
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
/** A sine's level (dBFS peak) over the last half of a run. */
const levelDb = (x: Float32Array) => {
  let sum = 0;
  const from = Math.floor(x.length / 2);
  for (let i = from; i < x.length; i++) sum += (x[i] as number) ** 2;
  return 10 * Math.log10((2 * sum) / (x.length - from));
};
const thd = (h: number[]) => 10 * Math.log10(h.reduce((s, d) => s + 10 ** (d / 10), 0));

/** The loudest tone in the band 20 Hz–20 kHz that isn't `f` or one of its harmonics, against `f` (dB). */
function worstAlias(x: Float32Array, f: number): number {
  const N = 32768;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const o = x.length - N;
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / N;
    const w = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
    re[i] = (x[o + i] as number) * w;
  }
  fft(re, im);
  const p = (k: number) => (re[k] as number) ** 2 + (im[k] as number) ** 2;
  const bin = (hz: number) => Math.round((hz * N) / SR);
  let tone = 0;
  for (let k = bin(f) - 4; k <= bin(f) + 4; k++) tone += p(k);
  const harmonics = new Set<number>();
  for (let h = 1; h * f < SR / 2; h++) for (let k = bin(h * f) - 6; k <= bin(h * f) + 6; k++) harmonics.add(k);
  let worst = 0;
  for (let k = bin(20); k < bin(20000); k++) if (!harmonics.has(k)) worst = Math.max(worst, p(k));
  return 10 * Math.log10(worst / tone);
}

describe('Tape Color', () => {
  it('at Amount 0 gives back what went in, sample for sample (late by its latency; in Low Latency Mode not late, near enough)', () => {
    const x = Float32Array.from({ length: SR / 2 }, (_, i) => 0.6 * Math.sin(i * 0.05) + 0.3 * Math.sin(i * 0.31));
    const l = x.slice();
    const r = x.slice();
    const fx = make({ amount: 0, character: DARK, drive: 12 });
    expect(fx.latency).toBe(TAPE_COLOR_LATENCY);
    run(fx, l, r);
    for (let i = TAPE_COLOR_LATENCY; i < x.length; i++)
      if (l[i] !== x[i - TAPE_COLOR_LATENCY]) throw new Error(`frame ${i}`);
    const now = make({ amount: 0, character: DARK, drive: 12 }, live);
    expect(now.latency).toBe(0);
    const l2 = x.slice();
    run(now, l2, x.slice());
    // (through the all-pass oversampler's filters: a couple of samples late, its level the same)
    let a = 0;
    let b = 0;
    for (let i = 1000; i < x.length; i++) {
      a += (x[i] as number) ** 2;
      b += (l2[i] as number) ** 2;
    }
    expect(Math.abs(10 * Math.log10(b / a))).toBeLessThan(0.05);
  });

  it('gives a quiet sound back at its level, however hard Drive pushes the tape', () => {
    for (const character of [CLEAR, FULL, DARK]) {
      for (const drive of [-12, 0, 12]) {
        const x = sine(1000, -50, 0.5);
        const l = x.slice();
        run(make({ character, drive, amount: 100, tone: 1 }), l, l.slice());
        expect(Math.abs(levelDb(l) + 50), `character ${character} drive ${drive}`).toBeLessThan(0.15);
      }
    }
  });

  it('adds more, and higher, harmonics the harder the tape is hit', () => {
    const at = (vu: number, character = CLEAR) =>
      tapeHarmonics({ ...defaultParams('tapecolor'), character, amount: 100 }, vu, SR);
    // 0 VU on Clear: clean (about −55 dB); 12 VU over it, about 3 % (−30 dB), the third first
    expect(thd(at(0))).toBeLessThan(-50);
    expect(thd(at(12))).toBeGreaterThan(-34);
    expect(thd(at(12))).toBeLessThan(-28);
    const loud = at(12);
    expect(loud[1]).toBeGreaterThan((loud[3] as number) + 15);
    // the third rises about two dB for each dB more
    expect((at(12)[1] as number) - (at(6)[1] as number)).toBeGreaterThan(9);
    // Full leans: a second harmonic Clear doesn't make
    expect(at(6, FULL)[0]).toBeGreaterThan((at(6, CLEAR)[0] as number) + 60);
  });

  it('changes the color with Drive, not the loudness', () => {
    const a = sine(220, -18, 1);
    const b = sine(220, -18, 1);
    run(make({ character: FULL, drive: 0, amount: 100 }), a, a.slice());
    run(make({ character: FULL, drive: 12, amount: 100 }), b, b.slice());
    expect(Math.abs(levelDb(a) - levelDb(b))).toBeLessThan(1);
    const soft = tapeHarmonics({ ...defaultParams('tapecolor'), character: FULL, amount: 100, drive: 0 }, 0, SR);
    const hard = tapeHarmonics({ ...defaultParams('tapecolor'), character: FULL, amount: 100, drive: 12 }, 0, SR);
    expect(thd(hard)).toBeGreaterThan(thd(soft) + 10);
  });

  it('on Dark, holds loud highs back more than loud lows', () => {
    const squash = (f: number, character: number) => {
      const x = sine(f, -6, 0.5);
      run(make({ character, amount: 100, drive: 6, tone: 1 }), x, x.slice());
      return levelDb(x) + 6;
    };
    const low = squash(400, DARK);
    const high = squash(8000, DARK);
    expect(high).toBeLessThan(low - 2);
    // and more than Clear holds them
    expect(high).toBeLessThan(squash(8000, CLEAR) - 2);
  });

  it('on Bloom, starts gentler than Full and ends up more driven', () => {
    const h = (character: number, amount: number) =>
      thd(tapeHarmonics({ ...defaultParams('tapecolor'), character, amount }, 6, SR));
    expect(h(BLOOM, 15)).toBeLessThan(h(FULL, 15) - 6);
    expect(h(BLOOM, 100)).toBeGreaterThan(h(FULL, 100) + 2);
  });

  it('draws the response it plays, for a quiet sound', () => {
    const freqs = [50, 70, 200, 1000, 6000, 12000];
    const settings: Record<string, number>[] = [
      { character: FULL, tone: 2, amount: 100 },
      { character: DARK, tone: 0, amount: 60 },
      { character: BLOOM, tone: 1, amount: 30, output: -3 },
    ];
    for (const params of settings) {
      const drawn = tapeColorResponse({ ...defaultParams('tapecolor'), ...params }, freqs, SR);
      freqs.forEach((f, i) => {
        const x = sine(f, -60, 1);
        run(make(params), x, x.slice());
        expect(Math.abs(levelDb(x) + 60 - (drawn[i] as number)), `${JSON.stringify(params)} at ${f} Hz`).toBeLessThan(
          0.1,
        );
      });
    }
  });

  it('keeps the overtones that would fold back down far below the tone, oversampled', () => {
    const tone = (character: number, dbfs: number, h: Host) => {
      const x = sine(9000, dbfs, 1);
      run(make({ character, amount: 100 }, h), x, x.slice());
      return worstAlias(x, 9000);
    };
    // a 9 kHz tone at −12 dBFS (a loud cymbal's worth)
    for (const character of [0, 1, 2, 3, 4]) expect(tone(character, -12, host), `${character}`).toBeLessThan(-85);
    // pushed hard on Dark: still well down, in Low Latency Mode too (by the all-pass oversampler)
    expect(tone(DARK, -6, host)).toBeLessThan(-50);
    expect(tone(DARK, -6, live)).toBeLessThan(-45);
  });

  it('reads the level hitting the tape against 0 VU, and how far it holds the peaks down', () => {
    const fx = make({ character: CLEAR, amount: 100 });
    const rms = TAPE_ZERO_VU;
    const x = sine(1000, rms + 3.01, 1);
    run(fx, x, x.slice());
    expect(Math.abs((fx.scope?.[0] ?? 99) - 0)).toBeLessThan(0.3);
    expect(fx.gr).toBeGreaterThan(-0.2);
    const pushed = make({ character: CLEAR, amount: 100, drive: 12 });
    const y = sine(1000, rms + 3.01, 1);
    const gr = run(pushed, y, y.slice());
    expect(Math.abs((pushed.scope?.[0] ?? 99) - 12)).toBeLessThan(0.3);
    expect(gr).toBeLessThan(-0.5);
  });

  it('glides when Amount jumps, instead of clicking', () => {
    const fx = make({ character: DARK, amount: 0, drive: 12 });
    const x = sine(100, -6, 0.2);
    const l = x.slice();
    const half = 4800;
    run(fx, l.subarray(0, half), l.slice(0, half));
    fx.setParams({ ...defaultParams('tapecolor'), character: DARK, amount: 100, drive: 12 });
    run(fx, l.subarray(half), l.slice(half));
    let jump = 0;
    for (let i = half; i < half + 256; i++) jump = Math.max(jump, Math.abs((l[i] as number) - (l[i - 1] as number)));
    // a 100 Hz sine at −6 dBFS moves at most 0.0066 a frame
    expect(jump).toBeLessThan(0.02);
  });
});
