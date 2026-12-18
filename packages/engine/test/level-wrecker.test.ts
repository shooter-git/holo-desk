import { defaultParams, pluginDef, presetParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { LINEAR_TWICE_LATENCY } from '../src/oversample.ts';
import { WRECKER_TARGET, WRECKER_TRAIL_AT, wreckerFirmness, wreckerGain, wreckerShape } from '../src/wrecker.ts';

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};

function make(params: Record<string, number> = {}, h: Host = host): Effect {
  const fx = createEffect('wrecker', h);
  if (!fx) throw new Error('wrecker');
  fx.setParams({ ...defaultParams('wrecker'), ...params });
  return fx;
}

/** A plugin over two channels in place, 128 frames at a time. */
function run(fx: Effect, l: Float32Array, r: Float32Array, between?: (block: number) => void): void {
  for (let at = 0, b = 0; at < l.length; at += 128, b++) {
    between?.(b);
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}

/** A seeded noise source. */
function noise(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/**
 * A drum loop in a room: a hit every half second (a kick's thump and a snare's crack, peaking near
 * full scale) whose room rings on 30 dB down, decaying over the gap.
 */
function drums(seconds = 2): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const rnd = noise(7);
  const beat = SR / 2;
  for (let i = 0; i < n; i++) {
    const t = (i % beat) / SR;
    const hit = 0.85 * Math.exp(-t / 0.03) * (0.6 * Math.sin(2 * Math.PI * 60 * t) + 0.4 * rnd());
    const room = 0.03 * Math.exp(-t / 0.35) * rnd();
    out[i] = hit + room;
  }
  return out;
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
}
const dB = (g: number) => 20 * Math.log10(g + 1e-30);

/** The room's level against the hits' (dB): a hit's first 20 ms against the last 150 ms of its gap. */
function roomToHit(x: Float32Array, lag = 0): number {
  const beat = SR / 2;
  let hits = 0;
  let rooms = 0;
  // (from the second beat: the first has the level control still settling)
  for (let b = beat; b + lag + beat <= x.length; b += beat) {
    hits += rms(x, b + lag, b + lag + 0.02 * SR);
    rooms += rms(x, b + lag + beat - 0.15 * SR, b + lag + beat);
  }
  return dB(rooms / hits);
}

describe('Level Wrecker', () => {
  it('holds loud levels to its target and rides quiet ones up, as Crush says', () => {
    expect(wreckerFirmness(0)).toBe(0);
    expect(wreckerFirmness(10)).toBe(1);
    // nothing at Crush 0
    expect(wreckerGain(-6, 0)).toBeCloseTo(0, 9);
    expect(wreckerGain(-40, 0)).toBeCloseTo(0, 9);
    // flat at 10: a loud level brought to the target, a quiet one up by as much as 40 dB
    expect(wreckerGain(-6, 10)).toBeCloseTo(WRECKER_TARGET + 6, 6);
    expect(wreckerGain(-40, 10)).toBeCloseTo(WRECKER_TARGET + 40, 6);
    expect(wreckerGain(-80, 10)).toBe(40);
    // silence is never ridden up
    expect(wreckerGain(-120, 10)).toBe(0);
  });

  it('shapes with unity slope at rest, bounded for any drive', () => {
    for (const k of [0, 1, 2]) {
      for (const b of [0, 0.1, -0.4]) {
        expect(wreckerShape(0, k, b)).toBeCloseTo(0, 9);
        for (const x of [1e3, -1e3, 1e9, -1e9]) expect(Math.abs(wreckerShape(x, k, b))).toBeLessThan(3);
      }
    }
    expect(wreckerShape(1e-4, 0, 0.2) / 1e-4).toBeCloseTo(1, 2);
  });

  it('brings the room up against the hits: the harder the crush, the more', () => {
    const dry = drums();
    const base = roomToHit(dry);
    const lifted = [2, 5, 9].map((crush) => {
      const l = dry.slice();
      const r = dry.slice();
      run(make({ crush, distortion: 0 }), l, r);
      return roomToHit(l, LINEAR_TWICE_LATENCY);
    });
    expect(lifted[0] as number).toBeGreaterThan(base + 2);
    expect(lifted[1] as number).toBeGreaterThan((lifted[0] as number) + 4);
    expect(lifted[2] as number).toBeGreaterThan((lifted[1] as number) + 4);
    // at 9 the room is near the hits' level
    expect(lifted[2] as number).toBeGreaterThan(-12);
  });

  it('pumps: the gain rises over each gap at a pace Release sets', () => {
    const climb = (release: number) => {
      const fx = make({ mode: 1, crush: 9, distortion: 0, release });
      const l = drums(1);
      const r = l.slice();
      const gains: number[] = [];
      run(fx, l, r, () => gains.push(fx.scope?.[0] ?? 0));
      // the gain 100 ms after the second hit, against just before it
      const at = (s: number) => gains[Math.floor((s * SR) / 128)] as number;
      return at(0.6) - at(0.505);
    };
    const fast = climb(40);
    const slow = climb(800);
    expect(fast).toBeGreaterThan(10);
    expect(slow).toBeLessThan(fast / 2);
  });

  it('keeps about the same loudness whatever the settings, at Output 0', () => {
    const dry = drums();
    const loud = dB(rms(dry));
    for (const crush of [0, 5, 10])
      for (const distortion of [0, 5, 10]) {
        const l = dry.slice();
        const r = dry.slice();
        run(make({ crush, distortion }), l, r);
        const out = dB(rms(l, SR / 2));
        expect(Math.abs(out - loud), `crush ${crush}, distortion ${distortion}`).toBeLessThan(7);
      }
  });

  it('is bounded, finite and free of denormals at extreme settings', () => {
    const extremes: Record<string, number>[] = [
      { mode: 1, crush: 10, distortion: 10, output: 12, darkness: 10, release: 15, mix: 100, character: 2 },
      { mode: 1, crush: 10, distortion: 10, output: 12, darkness: 0, release: 1500, mix: 0, character: 0 },
      { mode: 0, crush: 0, distortion: 0, output: -24 },
    ];
    for (const p of extremes) {
      for (const lowLatency of [false, true]) {
        const fx = make(p, { ...host, lowLatency });
        const n = SR;
        const l = new Float32Array(n);
        const r = new Float32Array(n);
        const rnd = noise(3);
        // a burst far over full scale, then silence (the tails must fall to true zero, not denormals)
        for (let i = 0; i < SR / 4; i++) {
          l[i] = 8 * rnd();
          r[i] = 8 * Math.sin(i * 0.3);
        }
        run(fx, l, r);
        let worst = 0;
        let finite = true;
        let tiny = 0;
        for (let i = 0; i < n; i++) {
          const a = l[i] as number;
          if (!Number.isFinite(a)) finite = false;
          worst = Math.max(worst, Math.abs(a));
          // the very end: nothing tiny and non-zero (a denormal tail)
          if (i > n - 2000 && a !== 0 && Math.abs(a) < 1e-30) tiny++;
        }
        expect(finite).toBe(true);
        expect(worst).toBeLessThan(40);
        expect(tiny).toBe(0);
        expect(Number.isFinite(fx.gr)).toBe(true);
        for (const v of fx.scope ?? []) expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('turns no knob with a click', () => {
    // a steady tone; one setting jumped mid-way: no sample-to-sample step steeper than the sound
    // has steady, before or after (the glides carry it over)
    const jumps: [string, number, number][] = [
      ['crush', 0, 10],
      ['distortion', 0, 10],
      ['output', -24, 12],
      ['darkness', 0, 10],
      ['mix', 100, 0],
      ['mix', 0, 100],
      ['release', 15, 1500],
    ];
    for (const [id, from, to] of jumps) {
      const n = SR / 2;
      const l = new Float32Array(n);
      for (let i = 0; i < n; i++) l[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR);
      const r = l.slice();
      const base = { ...defaultParams('wrecker'), mode: 1, distortion: 2 };
      const fx = make({ ...base, [id]: from });
      run(fx, l, r, (b) => {
        if (b === 60) fx.setParams({ ...base, [id]: to });
      });
      const step = (a: number, z: number) => {
        let worst = 0;
        for (let i = a; i < z; i++) worst = Math.max(worst, Math.abs((l[i] as number) - (l[i - 1] as number)));
        return worst;
      };
      const before = step(40 * 128, 60 * 128);
      const after = step(140 * 128, 180 * 128);
      expect(step(60 * 128, 80 * 128), `${id} ${from} → ${to}`).toBeLessThan(1.25 * Math.max(before, after));
    }
  });

  it('lines the parallel sound up with the dry: Mix 0 is the sound as it came, late by its latency', () => {
    const dry = drums(0.5);
    const l = dry.slice();
    const r = dry.slice();
    const fx = make({ mode: 1, mix: 0 });
    expect(fx.latency).toBe(LINEAR_TWICE_LATENCY);
    run(fx, l, r);
    // (after the mix's glide from the default 100 %)
    for (let i = SR / 4; i < dry.length; i++)
      expect(l[i] as number).toBeCloseTo(dry[i - LINEAR_TWICE_LATENCY] as number, 4);
  });

  it('ignores the Deluxe settings in Simple mode', () => {
    const dry = drums(0.5);
    const a = dry.slice();
    const b = dry.slice();
    run(make({ mode: 0, darkness: 10, mix: 10, release: 1500, character: 2 }), a, a.slice());
    run(make({ mode: 0 }), b, b.slice());
    for (let i = 0; i < a.length; i++) expect(a[i]).toBe(b[i]);
  });

  it('draws a trail of its gain for its window', () => {
    const fx = make({ crush: 8 });
    const l = drums(1);
    run(fx, l, l.slice());
    const trail = fx.scope?.subarray(WRECKER_TRAIL_AT) ?? new Float32Array();
    expect(Math.min(...trail)).toBeLessThan(-6);
    expect(Math.max(...trail)).toBeGreaterThan(0);
  });

  it('ships presets for a drum room, a vocal, a bass and a parallel drum bus', () => {
    const names = (pluginDef('wrecker')?.presets ?? []).map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining(['Drum Room Crush', 'Gritty Vocal', 'Bass Grind', 'Parallel Drum Bus']),
    );
    for (const name of names) {
      const p = presetParams('wrecker', name);
      expect(p).toBeTruthy();
      const l = drums(0.5);
      run(make(p ?? {}), l, l.slice());
      for (const v of l) expect(Number.isFinite(v)).toBe(true);
    }
  });
});
