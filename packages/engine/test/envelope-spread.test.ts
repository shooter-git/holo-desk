import { defaultParams, PLUGINS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { spreadBands } from '../src/bandspread.ts';
import { envCombs, envGroups } from '../src/envreverb.ts';
import { createEffect, type Host } from '../src/fx.ts';

// Envelope Reverb and Band Spread: what each does to a sound, measured against what its settings say.

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};

/** A plugin over two channels in place, 128 frames at a time. */
function run(
  type: string,
  params: Record<string, number>,
  l: Float32Array,
  r: Float32Array,
  settings?: Record<string, string>,
): void {
  const fx = createEffect(type, host);
  if (!fx) throw new Error(type);
  fx.setParams({ ...defaultParams(type), ...params }, settings);
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
}

function noise(seconds: number, seed = 1): Float32Array {
  let s = seed >>> 0 || 1;
  return Float32Array.from({ length: Math.round(SR * seconds) }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return ((s / 0x100000000) * 2 - 1) * 0.3;
  });
}

const sine = (f: number, seconds: number) =>
  Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / SR));

/** RMS of a stretch, in dB. */
const rmsDb = (x: Float32Array, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (x[i] as number) ** 2;
  return 10 * Math.log10(sum / Math.max(1, to - from) + 1e-30);
};

describe('Envelope Reverb', () => {
  const wetOnly = { dry: -60, wet: 0 };

  it('its taps trace the envelope at every turn of a comb, and cancel to nothing after the release', () => {
    const p = { predelay: 12, attack: 180, decay: 300, sustain: 35, hold: 220, release: 650 };
    const groups = envGroups(p, SR);
    expect(groups.length).toBe(7);
    for (const { comb, taps, gains } of groups) {
      const turns = taps.map((t) => (t - (taps[0] as number)) / comb);
      for (const t of turns) expect(Number.isInteger(t)).toBe(true);
      // two combs in a row answer a tap with m·g^(m−1) at the m-th turn after it
      const level = (m: number) =>
        turns.reduce((sum, t, j) => sum + (m > t ? (gains[j] as number) * (m - t) * (63 / 64) ** (m - t - 1) : 0), 0);
      const [, k1, k2, k3, k4] = turns as [number, number, number, number, number];
      expect(level(k1)).toBeCloseTo(1, 12);
      expect(level(k2)).toBeCloseTo(0.35, 12);
      expect(level(k3)).toBeCloseTo(0.35, 12);
      for (let m = k4; m < k4 + 400; m++) expect(Math.abs(level(m))).toBeLessThan(1e-12);
      // the swell rises all the way, and the hold stays at the sustain level
      for (let m = 1; m < k1; m++) expect(level(m + 1)).toBeGreaterThan(level(m));
      for (let m = k2; m <= k3; m++) expect(level(m)).toBeCloseTo(0.35, 2);
    }
  });

  it('sounds first one comb turn after the pre-delay', () => {
    const p = { ...wetOnly, predelay: 25 };
    const l = new Float32Array(SR);
    const r = new Float32Array(SR);
    l[0] = 1;
    r[0] = 1;
    run('envreverb', p, l, r);
    const pre = Math.trunc(Math.fround(Math.fround(25 * Math.fround(0.001)) * SR)) + 1;
    const first = l.findIndex((v) => v !== 0);
    expect(first).toBe(pre + Math.min(...envCombs(undefined, SR)));
  });

  it('rings as its envelope says: a swell, the sustain level through the hold, nothing after the release', () => {
    const response = (sustain: number) => {
      const p = { ...wetOnly, predelay: 0, attack: 100, decay: 150, sustain, hold: 400, release: 200 };
      const l = new Float32Array(Math.round(SR * 1.4));
      const r = new Float32Array(l.length);
      l[0] = 1;
      r[0] = 1;
      run('envreverb', p, l, r);
      return l;
    };
    const at = (s: number) => Math.round(s * SR);
    const full = response(100);
    const half = response(50);
    // (each comb rounds a corner up to its next whole turn, at most a comb's length later: the hold is
    // under way at 0.3 s on every comb and still on at 0.6 s)
    const held = rmsDb(full, at(0.3), at(0.6));
    expect(held - rmsDb(half, at(0.3), at(0.6))).toBeCloseTo(6.02, 0);
    // the swell starts low
    expect(rmsDb(full, at(0.015), at(0.05)) - held).toBeLessThan(-6);
    // after the release (its last corner a comb's length late at most) the combs are silent, and the
    // allpasses' ringing (0.7 a turn) dies at about 170 dB a second
    expect(rmsDb(full, at(1.0), at(1.05)) - held).toBeLessThan(-30);
    expect(rmsDb(full, at(1.3), full.length) - held).toBeLessThan(-80);
  });

  it('keeps the level steady across densities', () => {
    const levels = [0, 50, 100].map((density) => {
      const l = noise(2, 7);
      const r = noise(2, 8);
      run('envreverb', { ...wetOnly, density }, l, r);
      return rmsDb(l, SR, 2 * SR);
    });
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(4);
  }, 20000);

  it('gives back the dry sound alone with the wet off, held back by Dry Delay', () => {
    const l = noise(0.5, 11);
    const r = noise(0.5, 12);
    const dry = l.slice();
    run('envreverb', { dry: -6, wet: -60, dryDelay: 20 }, l, r);
    const d = Math.round(0.02 * SR);
    const g = 10 ** (-6 / 20);
    expect(Array.from(l).every((v, i) => Math.abs(v - (i >= d ? (dry[i - d] as number) * g : 0)) < 1e-6)).toBe(true);
  });

  it('takes a song’s own comb and allpass lengths', () => {
    const combs = { combs: '900,1300' };
    expect(envCombs(combs, SR)).toEqual([900, 1300]);
    expect(envCombs(combs, 96000)).toEqual([1800, 2600]);
    // (no more groups than the song gives combs)
    expect(envGroups({ density: 100 }, SR, combs).map((g) => g.comb)).toEqual([900, 1300]);
    const a = noise(1, 5);
    const b = a.slice();
    const allpass = { allpass: '2,7,15,11,2.2,7.5,14,11.5' };
    run('envreverb', wetOnly, a, a.slice());
    run('envreverb', wetOnly, b, b.slice(), allpass);
    expect(Array.from(a).some((v, i) => v !== b[i])).toBe(true);
  });

  it('stays finite at its extremes', () => {
    const def = PLUGINS.find((d) => d.type === 'envreverb');
    for (const end of ['min', 'max'] as const) {
      const p = Object.fromEntries((def?.params ?? []).map((x) => [x.id, x[end]]));
      const l = noise(2, 13);
      const r = noise(2, 14);
      // (everything at its highest is a very loud reverb: the wet turned down to see it stays in bounds)
      run('envreverb', { ...p, wet: -30 }, l, r);
      expect(l.every((v) => Number.isFinite(v) && Math.abs(v) < 8)).toBe(true);
    }
  }, 20000);
});

describe('Band Spread', () => {
  it('sums back to mono exactly as it was', () => {
    const settings: Record<string, number>[] = [
      {},
      { low: 55, high: 11000, bands: 8, lowAmount: 30, highAmount: -45 },
      { bands: 12, highAmount: 100 },
    ];
    for (const p of settings) {
      const l = noise(1, 21);
      const r = noise(1, 22);
      const sum = l.map((v, i) => v + (r[i] as number));
      run('bandspread', p, l, r);
      expect(l.every((v, i) => Math.abs(v + (r[i] as number) - (sum[i] as number)) < 1e-6)).toBe(true);
    }
  });

  it('makes a mono sound wide, each band leaning as its settings say', () => {
    const p = { low: 200, high: 12800, bands: 6, lowAmount: 40, highAmount: 80 };
    const bands = spreadBands(p, SR);
    expect(bands.map((b) => Math.round(b.freq))).toEqual([200, 400, 800, 1600, 3200, 6400]);
    /** All the bands' response at f, summed (re, im). */
    const response = (f: number) => {
      const w = (2 * Math.PI * f) / SR;
      let re = 0;
      let im = 0;
      for (const b of bands) {
        const nr = 1 - Math.cos(2 * w);
        const ni = Math.sin(2 * w);
        const dr = 1 + b.a1 * Math.cos(w) + b.a2 * Math.cos(2 * w);
        const di = -b.a1 * Math.sin(w) - b.a2 * Math.sin(2 * w);
        const d = dr * dr + di * di;
        re += (b.gain * (nr * dr + ni * di)) / d;
        im += (b.gain * (ni * dr - nr * di)) / d;
      }
      return [re, im] as const;
    };
    const leans: boolean[] = [];
    for (const band of bands) {
      const l = sine(band.freq, 0.5);
      const r = l.slice();
      run('bandspread', p, l, r);
      // the same sound on both sides, m = 2x: the left gets x (1 + 2H), the right x (1 − 2H)
      const [re, im] = response(band.freq);
      const want = 10 * Math.log10(((1 + 2 * re) ** 2 + 4 * im * im) / ((1 - 2 * re) ** 2 + 4 * im * im));
      const got = rmsDb(l, SR * 0.3) - rmsDb(r, SR * 0.3);
      expect(got, `${band.freq} Hz`).toBeCloseTo(want, 1);
      expect(Math.abs(got), `${band.freq} Hz`).toBeGreaterThan(1);
      leans.push(got > 0);
    }
    // every other band to the left, starting with the lowest
    expect(leans).toEqual([true, false, true, false, true, false]);
  });

  it('passes the sound untouched with both amounts at none', () => {
    const l = noise(0.5, 31);
    const r = noise(0.5, 32);
    const [a, b] = [l.slice(), r.slice()];
    run('bandspread', { lowAmount: 0, highAmount: 0 }, l, r);
    expect(Array.from(l)).toEqual(Array.from(a));
    expect(Array.from(r)).toEqual(Array.from(b));
  });

  it('stays finite at its extremes', () => {
    const def = PLUGINS.find((d) => d.type === 'bandspread');
    for (const end of ['min', 'max'] as const) {
      const p = Object.fromEntries((def?.params ?? []).map((x) => [x.id, x[end]]));
      const l = noise(1, 41);
      const r = noise(1, 42);
      run('bandspread', p, l, r);
      expect(l.every((v) => Number.isFinite(v) && Math.abs(v) < 8)).toBe(true);
    }
  });
});
