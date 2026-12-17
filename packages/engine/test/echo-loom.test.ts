import { defaultParams, ECHO_MODES, ECHO_NOTES, ECHO_STYLES, pluginDef, presetParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { ECHO_STYLE_VOICES, echoTaps, echoTimes } from '../src/echoloom.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';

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
  const fx = createEffect('echoloom', host);
  if (!fx) throw new Error('echoloom');
  fx.setParams({ ...defaultParams('echoloom'), ...params });
  fx.settle?.();
  return fx;
}

/** Runs `l`/`r` through in 128-frame blocks; `at` is called before each block (to move a setting). */
function run(fx: Effect, l: Float32Array, r: Float32Array, at?: (frame: number) => void): void {
  for (let i = 0; i < l.length; i += 128) {
    at?.(i);
    const n = Math.min(128, l.length - i);
    fx.process(l.subarray(i, i + n), r.subarray(i, i + n), n);
  }
}

/** A seeded noise burst `ms` long at the start of `frames`, at `level`. */
function burst(frames: number, ms: number, level: number, seed = 1): Float32Array {
  const out = new Float32Array(frames);
  let x = seed;
  for (let i = 0; i < Math.min(frames, (ms / 1000) * SR); i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = (x / 2 ** 32 - 0.5) * 2 * level;
  }
  return out;
}

const peak = (a: Float32Array, from = 0, to = a.length) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(a[i] as number));
  return p;
};
const rms = (a: Float32Array, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += (a[i] as number) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
};
const MIN_NORMAL = 1.1754943508222875e-38;
const subnormal = (a: Float32Array) => a.some((x) => x !== 0 && Math.abs(x) < MIN_NORMAL);

describe('Echo Loom', () => {
  it('lists its styles and modes, and every preset is whole', () => {
    const def = pluginDef('echoloom');
    expect(def?.params.find((p) => p.id === 'style')?.options).toEqual(ECHO_STYLES);
    expect(def?.params.find((p) => p.id === 'mode')?.options).toEqual(ECHO_MODES);
    expect(ECHO_STYLE_VOICES.length).toBe(ECHO_STYLES.length);
    const names = def?.presets?.map((p) => p.name) ?? [];
    for (const want of ['Slapback', 'Dub Echo', 'Ambient Wash', 'Dotted Lead', 'Ping-Pong'])
      expect(names).toContain(want);
    for (const name of names) {
      const p = presetParams('echoloom', name);
      expect(p).toBeDefined();
      for (const param of def?.params ?? []) {
        const v = p?.[param.id] as number;
        expect(v, `${name}: ${param.id}`).toBeGreaterThanOrEqual(param.min);
        expect(v, `${name}: ${param.id}`).toBeLessThanOrEqual(param.max);
      }
    }
  });

  it('syncs to notes, dotted and triplet ones too', () => {
    const at = (name: string) => ECHO_NOTES.findIndex((n) => n.name === name);
    expect(echoTimes({ sync: 1, note: at('1/8.') }, 0.5).left).toBeCloseTo(0.375, 6);
    expect(echoTimes({ sync: 1, note: at('1/4T') }, 0.5).left).toBeCloseTo(1 / 3, 6);
    expect(echoTimes({ sync: 0, time: 120 }, 0.5).left).toBeCloseTo(0.12, 6);
    const dual = echoTimes({ sync: 1, mode: 1, note: at('1/8'), noteR: at('1/4') }, 0.5);
    expect([dual.left, dual.right]).toEqual([0.25, 0.5]);
  });

  it('echoes a click at its time, each repeat softer', () => {
    const fx = make({ style: 6, sync: 0, time: 250, feedback: 50, mix: 100, wobble: 0, saturation: 0 });
    const l = new Float32Array(SR);
    const r = new Float32Array(SR);
    l[0] = r[0] = 0.5;
    run(fx, l, r);
    const first = peak(l, 11000, 13000);
    const second = peak(l, 23000, 25000);
    expect(first).toBeGreaterThan(0.15);
    expect(peak(l, 100, 11000)).toBeLessThan(0.02);
    expect(second).toBeLessThan(first);
    expect(second).toBeGreaterThan(first * 0.25);
  });

  it('ping-pongs a mono input from left to right', () => {
    const fx = make({ style: 6, mode: 2, sync: 0, time: 200, feedback: 60, mix: 100, wobble: 0 });
    const l = new Float32Array(SR);
    const r = new Float32Array(SR);
    l[0] = r[0] = 0.5;
    run(fx, l, r);
    // the first echo on the left, the second on the right
    expect(peak(l, 9000, 10500)).toBeGreaterThan(0.1);
    expect(peak(r, 9000, 10500)).toBeLessThan(0.02);
    expect(peak(r, 18700, 20000)).toBeGreaterThan(0.05);
    const taps = echoTaps({ ...defaultParams('echoloom'), mode: 2, sync: 0, time: 200, feedback: 60 }, 0.5);
    expect(taps.slice(0, 3).map((t) => t.side)).toEqual([0, 1, 0]);
  });

  it('swings and accents its rhythm taps', () => {
    const p = { ...defaultParams('echoloom'), mode: 3, sync: 0, time: 1000, swing: 66, accent: 50, feedback: 0 };
    const taps = echoTaps(p, 0.5).filter((t) => t.side === 0);
    expect(taps.map((t) => +t.time.toFixed(2))).toEqual([0.33, 0.5, 0.83, 1]);
    expect(taps[0]?.gain).toBeCloseTo(0.6, 6);
    expect(taps[1]?.gain).toBe(1);
  });

  it('stays finite, bounded and free of denormals in every style and mode at the extremes', () => {
    for (let style = 0; style < ECHO_STYLES.length; style++) {
      for (let mode = 0; mode < ECHO_MODES.length; mode++) {
        const fx = make({
          style,
          mode,
          sync: 0,
          time: 37,
          timeR: 51,
          feedback: 120,
          saturation: 100,
          wobble: 100,
          character: 100,
          diffusion: 100,
          wobbleRate: 12,
          input: 24,
          output: 0,
          lowcut: 20,
          highcut: 20000,
          mix: 100,
        });
        const l = burst(SR * 2, 300, 1, 3);
        const r = burst(SR * 2, 300, 1, 7);
        run(fx, l, r);
        const label = `${ECHO_STYLES[style]} / ${ECHO_MODES[mode]}`;
        expect(l.every(Number.isFinite) && r.every(Number.isFinite), label).toBe(true);
        expect(peak(l), label).toBeLessThan(3);
        expect(peak(r), label).toBeLessThan(3);
        expect(subnormal(l) || subnormal(r), label).toBe(false);
      }
    }
  });

  it('sings past 100% feedback without running away, and dies away below it', () => {
    for (const style of [0, 4, 6]) {
      const sing = make({ style, sync: 0, time: 120, feedback: 110, mix: 100, saturation: 30 });
      const l = burst(SR * 8, 50, 0.3);
      const r = burst(SR * 8, 50, 0.3, 5);
      run(sing, l, r);
      const late = rms(l, SR * 7, SR * 8);
      expect(late, ECHO_STYLES[style]).toBeGreaterThan(0.05);
      expect(peak(l, SR * 4), ECHO_STYLES[style]).toBeLessThan(2.5);
      const fade = make({ style, sync: 0, time: 120, feedback: 70, mix: 100 });
      const a = burst(SR * 8, 50, 0.3);
      const b = burst(SR * 8, 50, 0.3, 5);
      run(fade, a, b);
      expect(rms(a, SR * 7, SR * 8), ECHO_STYLES[style]).toBeLessThan(1e-4);
    }
  });

  it('is silent when nothing comes in, noise and all', () => {
    for (let style = 0; style < ECHO_STYLES.length; style++) {
      const fx = make({ style, feedback: 100, wobble: 100, character: 100 });
      const l = new Float32Array(SR);
      const r = new Float32Array(SR);
      run(fx, l, r);
      expect(peak(l) + peak(r), ECHO_STYLES[style]).toBe(0);
    }
  });

  it('decays to true zero, no denormals left in its tail', () => {
    const fx = make({ style: 0, feedback: 40 });
    const l = burst(SR * 20, 100, 0.5);
    const r = burst(SR * 20, 100, 0.5, 2);
    run(fx, l, r);
    expect(subnormal(l.subarray(SR * 10)) || subnormal(r.subarray(SR * 10))).toBe(false);
  });

  /** The largest step from one sample to the next in `a` over a range. */
  const jump = (a: Float32Array, from: number, to: number) => {
    let j = 0;
    for (let i = from + 1; i < to; i++) j = Math.max(j, Math.abs((a[i] as number) - (a[i - 1] as number)));
    return j;
  };
  /** A steady sine. */
  const sine = (frames: number, hz: number, level: number) =>
    Float32Array.from({ length: frames }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));

  it('glides to a new time like tape: no clicks', () => {
    for (const style of [0, 5, 6]) {
      const fx = make({ style, sync: 0, time: 300, feedback: 40, mix: 100, wobble: 0 });
      const l = sine(SR * 3, 220, 0.4);
      const r = sine(SR * 3, 220, 0.4);
      run(fx, l, r, (i) => {
        if (i === SR * 1.5)
          fx.setParams({ ...defaultParams('echoloom'), style, sync: 0, time: 700, feedback: 40, mix: 100, wobble: 0 });
      });
      const before = jump(l, SR, SR * 1.5);
      const during = jump(l, SR * 1.5, SR * 3);
      // (a glide bends the pitch, at most half again as fast)
      expect(during, ECHO_STYLES[style]).toBeLessThan(before * 2.2);
    }
  });

  it('moves its mix, feedback, saturation and output without clicks', () => {
    const base = { ...defaultParams('echoloom'), sync: 0, time: 200, wobble: 0 };
    for (const [id, a, b] of [
      ['mix', 0, 100],
      ['feedback', 0, 100],
      ['saturation', 0, 100],
      ['output', -24, 12],
      ['duck', 0, 100],
    ] as const) {
      const fx = make({ ...base, [id]: a });
      const l = sine(SR * 2, 330, 0.3);
      const r = sine(SR * 2, 330, 0.3);
      run(fx, l, r, (i) => {
        if (i === SR) fx.setParams({ ...base, [id]: b });
      });
      const steady = 2 * Math.PI * (330 / SR) * Math.max(peak(l, SR - 4800, SR), peak(l, SR * 1.8));
      expect(jump(l, SR - 128, SR + 4800), id).toBeLessThan(steady * 1.6 + 1e-3);
    }
  });

  it('ducks its echoes under the input', () => {
    const quiet = make({ style: 6, sync: 0, time: 100, feedback: 0, mix: 100, duck: 0 });
    const ducked = make({ style: 6, sync: 0, time: 100, feedback: 0, mix: 100, duck: 100 });
    const a = sine(SR, 220, 0.4);
    const b = sine(SR, 220, 0.4);
    const c = sine(SR, 220, 0.4);
    const d = sine(SR, 220, 0.4);
    run(quiet, a, b);
    run(ducked, c, d);
    expect(rms(c, SR / 2)).toBeLessThan(rms(a, SR / 2) * 0.2);
  });

  it('darkens a bucket brigade as its time grows', () => {
    const bright = (time: number) => {
      const fx = make({ style: 4, sync: 0, time, feedback: 0, mix: 100, wobble: 0, highcut: 20000, lowcut: 20 });
      const l = burst(SR * 2, 2000, 0.3);
      const r = burst(SR * 2, 2000, 0.3, 4);
      run(fx, l, r);
      // the share of the echo's energy in its first difference: a bright sound's is large
      let hi = 0;
      let all = 0;
      for (let i = SR; i < SR * 2; i++) {
        hi += ((l[i] as number) - (l[i - 1] as number)) ** 2;
        all += (l[i] as number) ** 2;
      }
      return hi / all;
    };
    expect(bright(600)).toBeLessThan(bright(60) * 0.5);
  });
});
