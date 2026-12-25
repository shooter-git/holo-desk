import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fft } from '../src/fft.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { HEARTH_LATENCY, HEARTH_SWEET, hearthStage1, hearthStage2 } from '../src/hearth.ts';

// Hearth, the valve mixer-preamp: what it adds grows with Drive and level, it stays finite and bounded
// however it's set, its overtones don't fold back down, and nothing it moves clicks.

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
  const fx = createEffect('hearth', h);
  if (!fx) throw new Error('hearth');
  fx.setParams({ ...defaultParams('hearth'), ...params });
  return fx;
}
function run(fx: Effect, l: Float32Array, r: Float32Array, block = 128): void {
  for (let at = 0; at < l.length; at += block) {
    const n = Math.min(block, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
const levelDb = (x: Float32Array) => {
  let sum = 0;
  const from = Math.floor(x.length / 2);
  for (let i = from; i < x.length; i++) sum += (x[i] as number) ** 2;
  return 10 * Math.log10((2 * sum) / (x.length - from));
};

/** Power spectrum of the last 32768 samples (Blackman-Harris), and a bin's index for a frequency. */
function spectrum(x: Float32Array): { p: (k: number) => number; bin: (hz: number) => number } {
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
  return { p: (k) => (re[k] as number) ** 2 + (im[k] as number) ** 2, bin: (hz) => Math.round((hz * N) / SR) };
}
/** A harmonic's level against the tone (dB). */
function harmonic(x: Float32Array, f: number, h: number): number {
  const { p, bin } = spectrum(x);
  const band = (c: number) => {
    let s = 0;
    for (let k = bin(c) - 4; k <= bin(c) + 4; k++) s += p(k);
    return s;
  };
  return 10 * Math.log10(band(h * f) / band(f) + 1e-30);
}
/** The loudest tone in 20 Hz–20 kHz that isn't `f` or one of its harmonics, against `f` (dB). */
function worstAlias(x: Float32Array, f: number): number {
  const { p, bin } = spectrum(x);
  let tone = 0;
  for (let k = bin(f) - 4; k <= bin(f) + 4; k++) tone += p(k);
  const harmonics = new Set<number>();
  for (let h = 1; h * f < SR / 2; h++) for (let k = bin(h * f) - 6; k <= bin(h * f) + 6; k++) harmonics.add(k);
  let worst = 0;
  for (let k = bin(20); k < bin(20000); k++) if (!harmonics.has(k)) worst = Math.max(worst, p(k));
  return 10 * Math.log10(worst / tone);
}
/** Loud, busy music-like material: a chord over a kick-like thump, with a burst of noise. */
function music(seconds: number, gain = 1): [Float32Array, Float32Array] {
  const n = Math.round(SR * seconds);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const t = i / SR;
    const kick = Math.exp(-((t % 0.5) * 18)) * Math.sin(2 * Math.PI * 55 * t);
    const chord =
      0.3 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t));
    const hiss = ((seed / 2 ** 32) * 2 - 1) * (t % 1 < 0.1 ? 0.5 : 0.02);
    l[i] = gain * (0.6 * kick + chord + hiss);
    r[i] = gain * (0.5 * kick + 0.9 * chord - hiss);
  }
  return [l, r];
}

describe('Hearth', () => {
  it('has curves of slope 1 at silence, leaning (even harmonics) one way and then the other', () => {
    const d = 1e-5;
    expect((hearthStage1(d) - hearthStage1(-d)) / (2 * d)).toBeCloseTo(1, 6);
    expect((hearthStage2(d, 0.45) - hearthStage2(-d, 0.45)) / (2 * d)).toBeCloseTo(1, 6);
    expect(hearthStage1(0)).toBe(0);
    // the first gives sooner on one side than the other; the second the other way round
    expect(Math.abs(hearthStage1(1.5))).toBeLessThan(Math.abs(hearthStage1(-1.5)));
    expect(Math.abs(hearthStage2(1.5, 1))).toBeGreaterThan(Math.abs(hearthStage2(-1.5, 1)));
  });

  it('at Mix 0 gives back what went in, at its level at every frequency, late by its latency', () => {
    expect(make().latency).toBe(HEARTH_LATENCY);
    expect(make({}, live).latency).toBe(0);
    for (const h of [host, live])
      for (const f of [50, 1000, 10000, 18000]) {
        const l = sine(f, -6, 0.5);
        run(make({ mix: 0, drive: 10, hot: 1, bass: 10 }, h), l, l.slice());
        expect(Math.abs(levelDb(l) + 6), `${f} Hz`).toBeLessThan(0.05);
      }
    // (a low tone comes out as it went in, HEARTH_LATENCY frames late: the all-pass's part of the
    // trip is within a fraction of a frame of it down there)
    const x = sine(100, -6, 0.5);
    const l = x.slice();
    run(make({ mix: 0 }), l, x.slice());
    let worst = 0;
    for (let i = SR / 4; i < x.length; i++)
      worst = Math.max(worst, Math.abs((l[i] as number) - (x[i - HEARTH_LATENCY] as number)));
    expect(worst).toBeLessThan(0.003);
  });

  it('at Mix 50 is as flat as at Mix 100 (the dry and the valves line up)', () => {
    for (const f of [1000, 10000, 16000]) {
      const at = (mix: number) => {
        const l = sine(f, -50, 0.5);
        run(make({ drive: 0, mix }), l, l.slice());
        return levelDb(l) + 50;
      };
      // (the valves' sound is a touch softer at the top: the blend sits between the two)
      expect(at(50), `${f} Hz`).toBeGreaterThan(at(100) - 0.05);
    }
  });

  it('with Auto gain keeps a sound at its level, however hard Drive is (a quiet one at the default too)', () => {
    for (const drive of [0, 2.5, 5, 7.5, 10])
      for (const hot of [0, 1]) {
        const l = sine(1000, -8, 0.5);
        run(make({ drive, hot }), l, l.slice());
        expect(Math.abs(levelDb(l) + 8), `drive ${drive} hot ${hot}`).toBeLessThan(1.5);
      }
    const q = sine(1000, -50, 0.5);
    run(make(), q, q.slice());
    expect(Math.abs(levelDb(q) + 50)).toBeLessThan(1);
    // without it, Drive is louder, as the hardware's is (the default as it came)
    const loud = sine(1000, -30, 0.5);
    run(make({ drive: 8, autoGain: 0 }), loud, loud.slice());
    expect(levelDb(loud) + 30).toBeGreaterThan(8);
  });

  it('adds more the harder it is driven: the 2nd harmonic first, and more again in Hot', () => {
    const h = (params: Record<string, number>, h2: number) => {
      const l = sine(500, -12, 1);
      run(make(params), l, l.slice());
      return harmonic(l, 500, h2);
    };
    const low = h({ drive: 2 }, 2);
    const mid = h({ drive: 5 }, 2);
    const high = h({ drive: 9 }, 3);
    expect(mid).toBeGreaterThan(low + 6);
    expect(high).toBeGreaterThan(h({ drive: 5 }, 3) + 6);
    // at the default, warm: the 2nd above the 3rd, and both well under the tone
    expect(mid).toBeGreaterThan(h({ drive: 5 }, 3));
    expect(mid).toBeLessThan(-20);
    expect(h({ drive: 9, hot: 1 }, 3)).toBeGreaterThan(h({ drive: 9 }, 3) + 6);
  });

  it('squeezes the loud parts a little as it is driven (soft compression)', () => {
    const squeeze = (drive: number) => {
      const fx = make({ drive });
      const l = sine(200, -6, 1);
      run(fx, l, l.slice());
      return fx.gr;
    };
    // in the sweet spot a few dB, more past it
    expect(squeeze(5)).toBeLessThan(-1);
    expect(squeeze(5)).toBeGreaterThan(-6);
    expect(squeeze(8)).toBeLessThan(squeeze(5) - 3);
    const soft = make({ drive: 1 });
    const q = sine(200, -30, 0.5);
    run(soft, q, q.slice());
    expect(soft.gr).toBeGreaterThan(-0.2);
  });

  it('shelves the bass and the treble broadly, ±10 dB', () => {
    const at = (f: number, params: Record<string, number>) => {
      const l = sine(f, -50, 0.6);
      run(make({ drive: 0, ...params }), l, l.slice());
      return levelDb(l) + 50;
    };
    expect(at(40, { bass: 10 })).toBeGreaterThan(7);
    expect(at(40, { bass: -10 })).toBeLessThan(-7);
    expect(Math.abs(at(1000, { bass: 10 }))).toBeLessThan(1.5);
    expect(at(16000, { treble: 10 })).toBeGreaterThan(6);
    expect(at(16000, { treble: -10 })).toBeLessThan(-7);
  });

  it("keeps its overtones from folding back down (four times the rate), however hard it's pushed", () => {
    const cases: [Record<string, number>, number][] = [
      [{ drive: 5 }, -75],
      [{ drive: 8 }, -70],
      [{ drive: 10 }, -70],
      [{ drive: 10, hot: 1 }, -70],
    ];
    for (const [params, most] of cases) {
      const l = sine(7919, -6, 1);
      run(make(params), l, l.slice());
      expect(worstAlias(l, 7919), JSON.stringify(params)).toBeLessThan(most);
    }
  });

  it('stays finite and bounded at its extremes, in both modes, with no smallest numbers left after', () => {
    for (const h of [host, live]) {
      const extremes: Record<string, number>[] = [
        { drive: 10, hot: 1, bass: 10, treble: 10, output: 18, noise: 3, autoGain: 0 },
        { drive: 0, bass: -10, treble: -10, output: -18 },
        { drive: 10, hot: 1, autoGain: 1 },
      ];
      for (const params of extremes) {
        const fx = make(params, h);
        const [l, r] = music(2, 4);
        // a DC step and a full-scale square on top: nothing breaks it
        for (let i = SR; i < SR + 4800; i++) l[i] = (i >> 6) % 2 ? 8 : -8;
        run(fx, l, r);
        let peak = 0;
        for (const x of [l, r])
          for (const v of x) {
            if (!Number.isFinite(v)) throw new Error('not a number');
            peak = Math.max(peak, Math.abs(v));
          }
        const ceiling = (params.autoGain === 0 ? 64 : 16) * 10 ** ((params.output ?? 0) / 20);
        expect(peak, JSON.stringify(params)).toBeLessThan(ceiling);
        // then silence: it comes to rest with nothing tiny left ringing on
        // (its noise, where it has it, fades a second and a half after the sound stops)
        const z = new Float32Array(2 * SR);
        const zr = new Float32Array(2 * SR);
        run(fx, z, zr);
        for (let i = SR / 2; i < 2 * SR; i++) {
          const v = z[i] as number;
          if (v !== 0 && Math.abs(v) < 1e-30) throw new Error('a denormal');
        }
        expect(z[2 * SR - 1]).toBe(0);
      }
    }
  }, 30000);

  it('moves every setting while it plays without a click', () => {
    const settings: Record<string, number>[] = [
      { drive: 10 },
      { drive: 0 },
      { output: 12 },
      { mix: 0 },
      { bass: 10 },
      { treble: -10 },
      { hot: 1, drive: 7 },
    ];
    for (const change of settings) {
      const fx = make({ drive: 5 });
      const l = sine(110, -12, 1);
      const before = l.slice(0, SR / 2);
      run(fx, before, before.slice());
      fx.setParams({ ...defaultParams('hearth'), drive: 5, ...change });
      const after = l.slice(SR / 2);
      run(fx, after, after.slice());
      const all = new Float32Array(SR);
      all.set(before);
      all.set(after, SR / 2);
      // the largest step from one sample to the next around the change, against a steady stretch's
      // (before it or long after, whichever's larger)
      let steady = 0;
      for (let i = SR / 4; i < SR / 2 - 64; i++)
        steady = Math.max(steady, Math.abs((all[i] as number) - (all[i - 1] as number)));
      for (let i = (3 * SR) / 4; i < SR; i++)
        steady = Math.max(steady, Math.abs((all[i] as number) - (all[i - 1] as number)));
      let jump = 0;
      for (let i = SR / 2 - 64; i < SR / 2 + 4800; i++)
        jump = Math.max(jump, Math.abs((all[i] as number) - (all[i - 1] as number)));
      // (a jump of Drive swells for a moment, as the valves' sag catches up: never a click's spike)
      expect(jump, JSON.stringify(change)).toBeLessThan(steady * 1.4);
    }
  });

  it('hisses only when asked, while there is sound, fading a second or so after it stops', () => {
    const quietAfter = (params: Record<string, number>) => {
      const fx = make(params);
      const l = sine(440, -20, 0.5);
      run(fx, l, l.slice());
      const z = new Float32Array(SR * 2);
      run(fx, z, z.slice());
      // (after the tone's own last few frames, and the valves' settling)
      let soon = 0;
      for (let i = Math.round(0.4 * SR); i < Math.round(0.9 * SR); i++) soon = Math.max(soon, Math.abs(z[i] as number));
      let late = 0;
      for (let i = Math.round(1.6 * SR); i < 2 * SR; i++) late = Math.max(late, Math.abs(z[i] as number));
      return { soon, late };
    };
    const off = quietAfter({});
    expect(off.soon).toBeLessThan(1e-4);
    const on = quietAfter({ noise: 2 });
    expect(on.soon).toBeGreaterThan(1e-5);
    expect(on.soon).toBeLessThan(0.01);
    expect(on.late).toBe(0);
  });

  it("reads Heat at the first valve's knee as 0 dB, and in its sweet spot at the default for a -6 dBFS tone", () => {
    const fx = make({ drive: 5 });
    const l = sine(1000, -6, 1);
    run(fx, l, l.slice());
    const heat = (fx.scope as Float32Array)[0] as number;
    expect(heat).toBeGreaterThan(HEARTH_SWEET.from);
    expect(heat).toBeLessThan(HEARTH_SWEET.to);
    expect(Math.abs(heat)).toBeLessThan(1);
  });

  it('reads as cold until it has had something to warm: its window’s needle would stand at 0 dB on zeros', () => {
    const fx = make();
    const silence = new Float32Array(SR / 10);
    const cold = [-120, 0, -120];
    expect([...(fx.scope ?? [])]).toEqual(cold);
    run(fx, silence, new Float32Array(silence));
    expect([...(fx.scope ?? [])]).toEqual(cold);
    run(fx, sine(220, -12, 0.5), sine(220, -12, 0.5));
    expect(fx.scope?.[0]).toBeGreaterThan(-20);
  });
});
