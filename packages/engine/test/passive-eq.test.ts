import { defaultParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { PASSIVE_FREQS, passiveCurve } from '../src/passiveeq.ts';

// Passive EQ: plays the curve it draws; a bell's reach falls as it widens; a narrow shelf dips inside
// its corner; overlapping boosts share instead of adding up; flat when every band is out.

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
  const fx = createEffect('passiveeq', host);
  if (!fx) throw new Error('passiveeq');
  fx.setParams({ ...defaultParams('passiveeq'), ...params });
  return fx;
}
const sine = (f: number, seconds: number) =>
  Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => 0.03 * Math.sin((2 * Math.PI * f * i) / SR));
function played(params: Record<string, number>, f: number): number {
  const x = sine(f, 0.5);
  const l = x.slice();
  const fx = make(params);
  for (let at = 0; at < l.length; at += 128) fx.process(l.subarray(at, at + 128), l.slice(at, at + 128), 128);
  let a = 0;
  let b = 0;
  for (let i = 12000; i < l.length; i++) {
    a += (x[i] as number) ** 2;
    b += (l[i] as number) ** 2;
  }
  return 10 * Math.log10(b / a);
}
const curve = (params: Record<string, number>, f: number) =>
  passiveCurve({ ...defaultParams('passiveeq'), ...params }, 'l', [f])[0] as number;

describe('Passive EQ', () => {
  it('is flat, sample for sample, with every band out', () => {
    const x = sine(440, 0.2);
    const l = x.slice();
    const fx = make();
    for (let at = 0; at < l.length; at += 128) fx.process(l.subarray(at, at + 128), l.slice(at, at + 128), 128);
    expect(Array.from(l)).toEqual(Array.from(x));
  });

  it('plays the curve it draws, to the top of the band', () => {
    const params = {
      l1mode: 2,
      l1freq: 4,
      l1gain: 6,
      l1width: 7,
      l3mode: 0,
      l3freq: 6,
      l3gain: 4,
      l3width: 4,
      l4mode: 2,
      l4freq: 9,
      l4gain: 5,
      l4width: 6,
      lhp: 3,
    };
    for (const f of [30, 100, 400, 2200, 8000, 16000])
      expect(Math.abs(played(params, f) - curve(params, f)), `${f} Hz`).toBeLessThan(0.4);
  });

  it('reaches less with a wide bell than a narrow one', () => {
    const at = PASSIVE_FREQS[2]?.[4] ?? 1000;
    const wide = curve({ l3mode: 2, l3freq: 4, l3gain: 11, l3width: 0 }, at);
    const narrow = curve({ l3mode: 2, l3freq: 4, l3gain: 11, l3width: 10 }, at);
    expect(wide).toBeGreaterThan(5);
    expect(wide).toBeLessThan(7);
    expect(narrow).toBeGreaterThan(10);
  });

  it('dips just inside a narrow shelf boost, and not a wide one', () => {
    const f0 = PASSIVE_FREQS[0]?.[4] ?? 100;
    const narrow = { l1mode: 2, l1freq: 4, l1gain: 8, l1width: 10 };
    const wide = { l1mode: 2, l1freq: 4, l1gain: 8, l1width: 0 };
    expect(curve(narrow, f0 / 4)).toBeGreaterThan(6);
    expect(curve(narrow, f0 * 2.2)).toBeLessThan(-1);
    expect(curve(wide, f0 * 2.2)).toBeGreaterThan(0);
  });

  it('lets overlapping boosts share instead of adding up', () => {
    // a 4 dB and an 10 dB shelf in the same place come to about 10, not 14
    const both = curve(
      { l1mode: 2, l1freq: 4, l1gain: 4, l1width: 0, l2mode: 2, l2shape: 0, l2freq: 0, l2gain: 10, l2width: 0 },
      20,
    );
    expect(both).toBeGreaterThan(9);
    expect(both).toBeLessThan(11.5);
  });

  it('works on the middle and the side apart in Mid/Side, unlinked', () => {
    const params = { stereo: 1, link: 0, r3mode: 2, r3freq: 4, r3gain: 8, r3width: 8 };
    const x = sine(1000, 0.4);
    const a = x.slice();
    const b = x.slice();
    const fx = make(params);
    for (let at = 0; at < a.length; at += 128) fx.process(a.subarray(at, at + 128), b.subarray(at, at + 128), 128);
    // the same on both sides: all middle, nothing to the side: unchanged
    let d = 0;
    for (let i = 12000; i < a.length; i++) d = Math.max(d, Math.abs((a[i] as number) - (x[i] as number)));
    expect(d).toBeLessThan(1e-6);
  });
});
