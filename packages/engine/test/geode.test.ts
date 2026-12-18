import { GEODE, geodeLag, geodeShape, lockPitch, presetParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fft } from '../src/fft.ts';
import type { Host } from '../src/fx.ts';
import { Geode, softLimit } from '../src/geode.ts';

const SR = 48000;
const beat = 0.5;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => beat,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};

function make(params: Record<string, number> = {}): Geode {
  const fx = new Geode(host);
  fx.setParams(params);
  return fx;
}

function run(fx: Geode, l: Float32Array, r: Float32Array, block = 128): void {
  for (let at = 0; at < l.length; at += block) {
    const n = Math.min(block, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}

function sine(f: number, seconds: number, amp = 0.5, until = seconds): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  const end = Math.round(until * SR);
  for (let i = 0; i < end; i++) out[i] = amp * Math.sin((2 * Math.PI * f * i) / SR);
  return out;
}

/** The loudest frequency in a stretch (Hz), from a Hann-windowed transform, between its two nearest bins. */
function loudest(x: Float32Array, from: number, size = 8192): number {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < size; i++) re[i] = (x[from + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  fft(re, im);
  let best = 1;
  let most = 0;
  for (let b = 1; b < size / 2; b++) {
    const m = (re[b] as number) ** 2 + (im[b] as number) ** 2;
    if (m > most) {
      most = m;
      best = b;
    }
  }
  const a = Math.hypot(re[best - 1] as number, im[best - 1] as number);
  const c = Math.hypot(re[best + 1] as number, im[best + 1] as number);
  const m = Math.sqrt(most);
  const shift = (c - a) / (2 * (2 * m - a - c) || 1);
  return ((best + shift) * SR) / size;
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
}

describe('Geode', () => {
  it('locks a pitch to the nearest allowed interval', () => {
    expect(lockPitch(5, 0)).toBe(5);
    expect(lockPitch(5, 1)).toBe(0);
    expect(lockPitch(7, 1)).toBe(12);
    expect(lockPitch(5, 2)).toBe(7);
    expect(lockPitch(-5, 2)).toBe(-5);
    expect(lockPitch(-4, 2)).toBe(-5);
    expect(lockPitch(6, 3)).toBe(5);
    expect(lockPitch(-13, 1)).toBe(-12);
  });

  it('reads far enough back to never read ahead of what is written', () => {
    // forward a fifth up: the run's half times what it gains; backwards: the whole splice and its gain
    expect(geodeLag(0.001, 0.2, 1.5, false)).toBeCloseTo(0.05 + 0.0005, 6);
    expect(geodeLag(0.001, 0.2, 1, true)).toBeCloseTo(0.2 + 0.0005, 6);
    expect(geodeLag(0.5, 0.2, 2, true)).toBe(0.5);
  });

  it('follows the tempo when synced', () => {
    const p = { sync: 1, spliceNote: 8, delayNote: 5 };
    expect(geodeShape(p, 0.5).delay).toBeCloseTo(0.25, 6);
    expect(geodeShape(p, 0.5).splice).toBeCloseTo(0.125, 6);
    expect(geodeShape(p, 0.4).delay).toBeCloseTo(0.2, 6);
  });

  it('is silent on silence', () => {
    for (const preset of GEODE.presets ?? []) {
      const fx = make(presetParams('geode', preset.name) ?? {});
      const l = new Float32Array(SR);
      const r = new Float32Array(SR);
      run(fx, l, r);
      expect(rms(l) + rms(r), preset.name).toBe(0);
    }
  });

  it('shifts each splice by its pitch', () => {
    for (const pitch of [12, 7, -12, -5, 24]) {
      for (const reverse of [0, 1]) {
        const fx = make({ pitch, reverse, recycle: 0, mix: 100, splice: 300, delay: 40, smooth: 100 });
        const l = sine(330, 2);
        const r = l.slice();
        run(fx, l, r);
        const want = 330 * 2 ** (pitch / 12);
        // (splices begin every 150 ms, each from its own place: the shifted tone's lines are 1/0.15 s apart,
        // so the loudest is within half that of the pitch)
        expect(Math.abs(loudest(l, SR, 32768) - want), `${pitch} st ${reverse ? 'reversed' : ''}`).toBeLessThan(
          0.5 / 0.15 + 0.5,
        );
      }
    }
  });

  it('shifts each repeat again: a cascade that climbs', () => {
    // a short note, a fifth up each time round, 400 ms apart
    const fx = make({ pitch: 7, recycle: 80, mix: 100, splice: 60, delay: 400, smooth: 100, tone: 20000 });
    const l = sine(220, 2, 0.5, 0.3);
    const r = l.slice();
    run(fx, l, r);
    const first = loudest(l, Math.round(0.45 * SR), 4096);
    const second = loudest(l, Math.round(0.85 * SR), 4096);
    expect(first / (220 * 2 ** (7 / 12))).toBeCloseTo(1, 1);
    expect(second / (220 * 2 ** (14 / 12))).toBeCloseTo(1, 1);
  });

  it('gives each side its own pitch in Dual', () => {
    const fx = make({ pitch: 12, dual: 1, pitch2: -12, recycle: 0, mix: 100, splice: 100, delay: 30 });
    const l = sine(440, 1.5);
    const r = l.slice();
    run(fx, l, r);
    expect(loudest(l, SR / 2) / 880).toBeCloseTo(1, 1);
    expect(loudest(r, SR / 2) / 220).toBeCloseTo(1, 1);
  });

  it('stays finite, bounded and free of denormals at its extremes', () => {
    const sets: Record<string, number>[] = [
      ...(GEODE.presets ?? []).map((p) => presetParams('geode', p.name) ?? {}),
      { recycle: 100, pitch: 0, smooth: 0, splice: 10, delay: 1, tone: 20000, mix: 100 },
      { recycle: 100, pitch: -24, reverse: 1, splice: 1000, delay: 2000, mix: 100 },
      { recycle: 100, pitch: 24, reverse: 1, splice: 1000, delay: 1, pitchMod: 12, spliceMod: 100, mix: 100 },
      { recycle: 100, pitch: 0, detune: 50, dual: 1, pitch2: 0, splice: 25, delay: 3, smooth: 100, mix: 50 },
      { recycle: 100, sync: 1, spliceNote: 0, delayNote: 0, pitch: -12, tone: 500, mix: 100 },
    ];
    let seed = 3;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296 - 0.5;
    };
    for (const params of sets) {
      const fx = make(params);
      // loud noise for a moment, then silence for the tail to die (or hold) in
      const l = new Float32Array(6 * SR);
      const r = new Float32Array(6 * SR);
      for (let i = 0; i < 2 * SR; i++) {
        l[i] = rand() * 1.6;
        r[i] = rand() * 1.6;
      }
      run(fx, l, r);
      let peak = 0;
      let subnormal = 0;
      for (const x of [l, r])
        for (const v of x) {
          if (!Number.isFinite(v)) throw new Error(`not finite: ${JSON.stringify(params)}`);
          const a = Math.abs(v);
          if (a > peak) peak = a;
          if (a > 0 && a < 1e-30) subnormal++;
        }
      expect(peak, JSON.stringify(params)).toBeLessThan(3);
      expect(subnormal, JSON.stringify(params)).toBe(0);
    }
  }, 30_000);

  it('soft-limits what goes round again', () => {
    expect(softLimit(0.3)).toBe(0.3);
    expect(softLimit(-0.3)).toBe(-0.3);
    expect(softLimit(100)).toBeLessThanOrEqual(1);
    expect(softLimit(-100)).toBeGreaterThanOrEqual(-1);
    expect(softLimit(0.6)).toBeGreaterThan(softLimit(0.55));
  });

  it('does not click when its settings move as it plays', () => {
    // a low, quiet note in: its own steps are tiny, so a click stands out
    const f = 110;
    const steady = (params: Record<string, number>) => {
      const fx = make(params);
      const l = sine(f, 3, 0.25);
      const r = l.slice();
      run(fx, l, r);
      return l;
    };
    const jump = (x: Float32Array, from: number) => {
      let most = 0;
      for (let i = from + 2; i < x.length; i++)
        most = Math.max(most, Math.abs((x[i] as number) - 2 * (x[i - 1] as number) + (x[i - 2] as number)));
      return most;
    };
    // what the steadiest of its sounds step by, at the highest pitch it will be moved to
    const calm = jump(steady({ pitch: 24, recycle: 60, mix: 100 }), SR);
    const fx = make({ mix: 100, recycle: 60 });
    const l = sine(f, 6, 0.25);
    const r = l.slice();
    let seed = 11;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const ids = ['pitch', 'splice', 'delay', 'recycle', 'reverse', 'mix', 'tone', 'smooth', 'detune', 'dual', 'lock'];
    const params: Record<string, number> = { mix: 100, recycle: 60 };
    for (let at = 0, b = 0; at < l.length; at += 128, b++) {
      if (b % 9 === 4) {
        const id = ids[b % ids.length] as string;
        const def = GEODE.params.find((p) => p.id === id);
        if (def) {
          let v = def.min + next() * (def.max - def.min);
          if (def.step) v = Math.round(v / def.step) * def.step;
          // (a pitch kept within what the steady run was measured at)
          params[id] = id === 'pitch' ? Math.min(24, Math.max(-24, v)) : id === 'mix' ? 60 + v * 0.4 : v;
          fx.setParams(params);
        }
      }
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    expect(jump(l, SR)).toBeLessThan(Math.max(calm * 2.5, 0.02));
  });

  it('starts again from nothing on reset', () => {
    const fx = make({ pitchMod: 6, spliceMod: 40, recycle: 70 });
    const a = sine(300, 1);
    const ar = a.slice();
    run(fx, a, ar);
    fx.reset();
    const b = sine(300, 1);
    const br = b.slice();
    run(fx, b, br);
    for (let i = 0; i < a.length; i++) expect(Math.abs((a[i] as number) - (b[i] as number))).toBeLessThan(1e-4);
  });
});
