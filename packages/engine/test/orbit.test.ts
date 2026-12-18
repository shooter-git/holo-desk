import { defaultParams, pluginDef, presetParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { OrbitFilter, orbitResponse, swing } from '../src/orbit.ts';

// The Orbit Filter, measured: every circuit, response and slope stays finite and bounded; it sings at
// the top of its resonance without running away; it moves without clicks; its rhythm keeps time.

const SR = 48000;
const BLOCK = 128;
let frame = 0;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => frame,
  clip: () => undefined,
  beatAt: () => frame / (SR * 0.5),
};

function make(params: Record<string, number> = {}): Effect {
  const fx = createEffect('orbit', host);
  if (!(fx instanceof OrbitFilter)) throw new Error('orbit');
  fx.setParams({ ...defaultParams('orbit'), ...params });
  return fx;
}

/** Runs a mono signal through it in blocks (both sides the same); `each` may change it between blocks. */
function run(fx: Effect, x: Float32Array, each?: (block: number) => void): Float32Array {
  const l = x.slice();
  const r = x.slice();
  frame = 0;
  for (let at = 0, b = 0; at < x.length; at += BLOCK, b++) {
    each?.(b);
    const n = Math.min(BLOCK, x.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
    frame += n;
  }
  return l;
}

const noise = (seconds: number, level = 0.5): Float32Array => {
  let s = 12345;
  return Float32Array.from({ length: Math.round(SR * seconds) }, () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s / 0x7fffffff - 0.5) * 2 * level;
  });
};
const sine = (hz: number, seconds: number, level = 0.5): Float32Array =>
  Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));
const rms = (x: Float32Array, from = 0, to = x.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
};
const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const finite = (x: Float32Array): boolean => x.every(Number.isFinite);
/** No subnormal numbers: each sample zero or at least the smallest normal float. */
const normal = (x: Float32Array): boolean => x.every((v) => v === 0 || Math.abs(v) >= 1.1754943508222875e-38);

describe('Orbit Filter', () => {
  it('is in the plugin table with its presets', () => {
    const def = pluginDef('orbit');
    expect(def?.name).toBe('Orbit Filter');
    expect(def?.presets?.length).toBeGreaterThanOrEqual(10);
  });

  it('stays finite and bounded in every circuit, response, slope and mode, even at the top of its resonance and drive', () => {
    const x = noise(0.06, 0.9);
    for (let circuit = 0; circuit < 3; circuit++)
      for (let type = 0; type < 4; type++)
        for (let slope = 0; slope < 4; slope++)
          for (const mode of [0, 1, 2])
            for (const [resonance, drive] of [
              [0, 0],
              [100, 30],
            ] as const) {
              const what = `circuit ${circuit} type ${type} slope ${slope} mode ${mode} res ${resonance}`;
              const fx = make({
                circuit,
                type,
                slope,
                mode,
                type2: type,
                slope2: slope,
                resonance,
                resonance2: resonance,
                drive,
                link: 0,
                cutoff: 900,
                cutoff2: 3000,
                amount: 100,
                division: 9,
              });
              const y = run(fx, x);
              expect(finite(y), what).toBe(true);
              // (held under one and a half times full scale by its last stage, whatever it's asked)
              expect(peak(y), what).toBeLessThanOrEqual(1.5001);
            }
  }, 30000);

  it('sings at the top of its resonance, steadily, and stops when it is reset', () => {
    for (let circuit = 0; circuit < 3; circuit++) {
      const fx = make({
        circuit,
        type: 0,
        slope: circuit === 0 ? 3 : 1,
        cutoff: 1000,
        resonance: 100,
        motion: 0,
        drive: 0,
      });
      const kick = new Float32Array(SR);
      kick[10] = 0.5;
      const y = run(fx, kick);
      // (still ringing a second later, with nothing going in: a sine of its own, at a level it holds)
      const late = rms(y, SR * 0.7, SR);
      const later = rms(y, SR * 0.85, SR);
      expect(late, `circuit ${circuit}`).toBeGreaterThan(0.02);
      expect(Math.abs(20 * Math.log10(later / late)), `circuit ${circuit}`).toBeLessThan(1.5);
      expect(peak(y)).toBeLessThanOrEqual(1.5001);
      fx.reset();
      const quiet = run(fx, new Float32Array(SR / 10));
      expect(peak(quiet)).toBe(0);
    }
  });

  it('decays into true zeros, never denormals, after the sound stops', () => {
    for (let circuit = 0; circuit < 3; circuit++) {
      const fx = make({ circuit, resonance: 70, motion: 1 });
      const x = new Float32Array(SR * 4);
      x.set(noise(0.1), 0);
      const y = run(fx, x);
      expect(normal(y), `circuit ${circuit}`).toBe(true);
      expect(peak(y.subarray(SR * 3))).toBeLessThan(1e-6);
    }
  });

  it('moves its cutoff and resonance without clicks, however suddenly they are turned', () => {
    for (let circuit = 0; circuit < 3; circuit++) {
      const fx = make({ circuit, type: 0, slope: 3, cutoff: 200, resonance: 20, motion: 0, drive: 0 });
      const x = sine(110, 1, 0.4);
      // the steady filter's largest step from one sample to the next, against the one jumped about
      const still = run(make({ circuit, type: 0, slope: 3, cutoff: 8000, resonance: 90, motion: 0, drive: 0 }), x);
      const y = run(fx, x, (b) => {
        if (b % 40 === 20)
          fx.setParams({
            ...defaultParams('orbit'),
            circuit,
            type: 0,
            slope: 3,
            motion: 0,
            drive: 0,
            ...(b % 80 === 20 ? { cutoff: 8000, resonance: 90 } : { cutoff: 200, resonance: 20 }),
          });
      });
      let worst = 0;
      let calm = 0;
      for (let i = SR / 10; i < y.length; i++) {
        worst = Math.max(worst, Math.abs((y[i] as number) - (y[i - 1] as number)));
        calm = Math.max(calm, Math.abs((still[i] as number) - (still[i - 1] as number)));
      }
      expect(worst, `circuit ${circuit}`).toBeLessThan(calm * 1.5 + 0.01);
    }
  });

  it('opens and closes with its rhythm, on the steps it is given, in time with the song', () => {
    const levels = [100, 0, 100, 0, 100, 0, 100, 0, 100, 0, 100, 0, 100, 0, 100, 0];
    const steps = Object.fromEntries(levels.map((v, i) => [`s${i + 1}`, v]));
    const fx = make({
      type: 0,
      slope: 3,
      cutoff: 40,
      resonance: 0,
      motion: 2,
      amount: 100,
      stepRate: 3,
      smooth: 0,
      drive: 0,
      ...steps,
    });
    // (a sixteenth at 120 bpm is 6000 frames: loud on the even steps, quiet on the odd)
    const y = run(fx, noise(1, 0.5));
    const step = SR * 0.125;
    const open = rms(y, step * 2 + 1000, step * 3 - 500);
    const shut = rms(y, step * 3 + 1000, step * 4 - 500);
    expect(20 * Math.log10(open / shut)).toBeGreaterThan(18);
  });

  it('swings: the second of each pair of steps starts late, by Groove', () => {
    expect(swing(0.25, 0)).toBeCloseTo(0.25);
    expect(swing(0.5, 0)).toBeCloseTo(0.5);
    // (at full groove the second half starts three quarters of the way through the pair)
    expect(swing(0.75, 1)).toBeCloseTo(0.5);
    expect(swing(0.5, 1)).toBeLessThan(0.5);
  });

  it('follows the envelope of what it hears, by Sensitivity', () => {
    const quietThenLoud = new Float32Array(SR);
    quietThenLoud.set(noise(0.5, 0.02), 0);
    quietThenLoud.set(noise(0.5, 0.5), SR / 2);
    const fx = make({ type: 0, slope: 3, cutoff: 100, resonance: 0, motion: 0, envAmount: 80, drive: 0 });
    const y = run(fx, quietThenLoud);
    // the loud half opens it far more than its 28 dB of level alone
    const gain = 20 * Math.log10(rms(y, SR * 0.6, SR) / rms(y, SR * 0.2, SR * 0.5));
    expect(gain).toBeGreaterThan(36);
  });

  it('reports where its cutoffs are for its window', () => {
    const fx = make({ mode: 2, cutoff: 500, link: 1, offset: 12, motion: 0 }) as OrbitFilter;
    run(fx, noise(0.2));
    expect(fx.scope[0]).toBeCloseTo(500, -1);
    expect(fx.scope[1]).toBeCloseTo(1000, -1);
  });

  it('draws the response it plays: a low pass passes the lows and drops 24 dB an octave', () => {
    const out = new Float64Array(3);
    const p = { mode: 0, circuit: 1, type: 0, slope: 3, type2: 0, slope2: 0, res: 0, res2: 0 };
    orbitResponse(p, 1000, 1000, [50, 4000, 8000], out);
    expect(out[0]).toBeCloseTo(0, 0);
    expect((out[1] as number) - (out[2] as number)).toBeGreaterThan(22);
    // and matches what the plugin does, a sine at a time
    for (const circuit of [0, 1, 2]) {
      for (const [hz, type] of [
        [250, 0],
        [4000, 1],
        [1000, 2],
      ] as const) {
        const fx = make({ circuit, type, slope: 1, cutoff: 1000, resonance: 30, motion: 0, drive: 0 });
        const y = run(fx, sine(hz, 0.5, 0.05));
        const got = 20 * Math.log10(rms(y, SR * 0.3) / (0.05 / Math.SQRT2));
        const drawn = orbitResponse(
          { ...p, circuit, type, slope: 1, res: 0.3 },
          1000,
          1000,
          [hz],
          new Float64Array(1),
        )[0] as number;
        expect(Math.abs(got - drawn), `circuit ${circuit} type ${type}`).toBeLessThan(1.5);
      }
    }
  });

  it('gives each preset a level a track could have', () => {
    const def = pluginDef('orbit');
    const x = noise(1, 0.3);
    const dry = rms(x);
    for (const preset of def?.presets ?? []) {
      const fx = make(presetParams('orbit', preset.name, {}) ?? preset.params);
      const y = run(fx, x);
      const db = 20 * Math.log10(rms(y) / dry);
      expect(finite(y), preset.name).toBe(true);
      expect(db, preset.name).toBeLessThan(6);
      expect(db, preset.name).toBeGreaterThan(-30);
    }
  });
});
