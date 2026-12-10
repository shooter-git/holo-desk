import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { BUS_REFERENCE, busReduction } from '../src/buscomp.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';

// Bus Compressor: holds a loud mix down by its ratio over the threshold, breathes with Auto release,
// leaves the kick alone with its side-chain filter, and fades away (and back) with Auto Fade.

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
  const fx = createEffect('buscomp', host);
  if (!fx) throw new Error('buscomp');
  fx.setParams({ ...defaultParams('buscomp'), ...params });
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
const levelDb = (x: Float32Array, from: number, to: number) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i] as number));
  return 20 * Math.log10(p + 1e-12);
};

describe('Bus Compressor', () => {
  it('holds a level over the threshold down by its ratio, and leaves one under it alone', () => {
    for (const [ratio, r] of [
      [0, 2],
      [1, 4],
      [2, 10],
    ] as const) {
      const x = sine(500, BUS_REFERENCE + 12, 1);
      const l = x.slice();
      run(make({ ratio, attack: 2, release: 1 }), l, x.slice());
      const out = levelDb(l, 24000, 48000);
      expect(out - BUS_REFERENCE, `ratio ${r}`).toBeCloseTo(12 - busReduction(12, r), 0);
    }
    const quiet = sine(500, BUS_REFERENCE - 12, 0.5);
    const q = quiet.slice();
    run(make(), q, quiet.slice());
    expect(Math.abs(levelDb(q, 12000, 24000) - (BUS_REFERENCE - 12))).toBeLessThan(0.05);
  });

  it('lets a short peak go quickly on Auto, and holds on after steady compression', () => {
    const recover = (seconds: number) => {
      const loud = sine(300, BUS_REFERENCE + 12, seconds);
      const after = sine(300, BUS_REFERENCE - 20, 0.5);
      const x = new Float32Array(loud.length + after.length);
      x.set(loud);
      x.set(after, loud.length);
      const l = x.slice();
      run(make({ ratio: 1, release: 4 }), l, x.slice());
      // how far under its own level the quiet part still is 150 ms after the loud part stops
      const at = loud.length + Math.round(0.15 * SR);
      return levelDb(l, at, at + 2400) - (BUS_REFERENCE - 20);
    };
    const short = recover(0.08);
    const long = recover(4);
    expect(short).toBeGreaterThan(-2);
    expect(long).toBeLessThan(short - 2);
  });

  it('with its side-chain filter, lets the low end through without pumping', () => {
    const kick = sine(50, BUS_REFERENCE + 12, 1);
    const plain = kick.slice();
    const filtered = kick.slice();
    run(make({ ratio: 1, attack: 2 }), plain, kick.slice());
    run(make({ ratio: 1, attack: 2, scFilter: 200 }), filtered, kick.slice());
    expect(levelDb(filtered, 24000, 48000)).toBeGreaterThan(levelDb(plain, 24000, 48000) + 5);
  });

  it('fades away over its rate with Auto Fade, and comes back', () => {
    const fx = make({ threshold: 15, fade: 0, rate: 1 });
    const x = sine(500, -12, 4);
    const l = x.slice();
    run(fx, l.subarray(0, 48000), l.slice(0, 48000));
    fx.setParams({ ...defaultParams('buscomp'), threshold: 15, fade: 1, rate: 1 });
    run(fx, l.subarray(48000, 120000), l.slice(48000, 120000));
    // half a second in: on its way down; after a second and a half: gone
    expect(levelDb(l, 48000 + 22000, 48000 + 26000)).toBeLessThan(-12 - 10);
    expect(levelDb(l, 110000, 120000)).toBeLessThan(-100);
    fx.setParams({ ...defaultParams('buscomp'), threshold: 15, fade: 0, rate: 1 });
    run(fx, l.subarray(120000), l.slice(120000));
    // a second later: all the way back
    expect(Math.abs(levelDb(l, 180000, 184000) + 12)).toBeLessThan(0.2);
  });

  it('starts faded when the song starts (or is played from) after its fade', () => {
    const fx = make({ fade: 1 });
    const x = sine(500, -12, 0.2);
    const l = x.slice();
    run(fx, l, x.slice());
    expect(levelDb(l, 0, l.length)).toBeLessThan(-100);
  });
});
