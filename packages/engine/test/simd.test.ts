import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BLOCK, Convolver, prepareImpulse } from '../src/convolver.ts';
import { fft } from '../src/fft.ts';
import { namedRandom } from '../src/random.ts';
import { resample } from '../src/resample.ts';
import { simdState, useSimd } from '../src/simd.ts';
import { KERNEL_SOURCE } from '../src/simd-kernel.ts';
import { generateSpace } from '../src/spaces.ts';

/** A small deterministic noise source for test signals. */
function source(seed: number) {
  let s = seed;
  return (n: number, decay = 0): Float32Array => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      out[i] = ((s / 4294967296) * 2 - 1) * (decay ? Math.exp(-i / decay) : 1);
    }
    return out;
  };
}

/** The very same bytes (a NaN or a zero's sign included). */
const same = (a: ArrayBufferView, b: ArrayBufferView) =>
  Buffer.compare(
    Buffer.from(a.buffer, a.byteOffset, a.byteLength),
    Buffer.from(b.buffer, b.byteOffset, b.byteLength),
  ) === 0;

afterEach(() => useSimd(true));

describe('the SIMD kernel', () => {
  it('is the one compiled from its source (node tools/wasm.mjs makes it again)', () => {
    const kernel = readFileSync(new URL('../wasm/kernel.ts', import.meta.url));
    expect(createHash('sha256').update(kernel).digest('hex')).toBe(KERNEL_SOURCE);
    expect(simdState().on).toBe(true);
  });

  // (head alone and shorter than it, one segment, two, all three; silent heads; with and without cross paths)
  for (const [taps, crossed, silent] of [
    [60, true, false],
    [300, false, false],
    [2300, true, false],
    [20000, false, true],
    [60000, true, false],
  ] as const) {
    it(`convolves ${taps} taps${crossed ? ' with cross paths' : ''} to the plain code's very numbers`, () => {
      const noise = source(taps);
      const path = () => {
        const h = noise(taps, taps / 3);
        if (silent) h.fill(0, 0, 300);
        return h;
      };
      const ir = prepareImpulse({
        rate: 48000,
        ll: path(),
        rr: path(),
        lr: crossed ? path() : null,
        rl: crossed ? path() : null,
      });
      useSimd(false);
      const plain = new Convolver(ir);
      useSimd(true);
      const fast = new Convolver(ir);
      const out = Array.from({ length: 4 }, () => new Float32Array(BLOCK));
      const [l1, r1, l2, r2] = out as [Float32Array, Float32Array, Float32Array, Float32Array];
      let loud = 0;
      for (let b = 0; b < 900; b++) {
        // sound, then silence with the tail ringing, then sound at another bleed (and none)
        const quiet = b > 400 && b < 500;
        const x = quiet ? new Float32Array(BLOCK) : noise(BLOCK);
        const y = quiet ? new Float32Array(BLOCK) : noise(BLOCK);
        const cross = b < 300 ? 0.55 : b < 600 ? 0 : 0.2;
        plain.process(x, y, l1, r1, cross);
        fast.process(x, y, l2, r2, cross);
        if (!same(l1, l2) || !same(r1, r2)) expect.fail(`block ${b} differs`);
        for (const v of l2) loud = Math.max(loud, Math.abs(v));
      }
      expect(loud).toBeGreaterThan(0.1);
      expect(Number.isFinite(loud)).toBe(true);
      fast.free();
    });
  }

  it('gives a convolver its memory back, shares a response, and plays silence once freed', () => {
    const noise = source(9);
    const ir = prepareImpulse({ rate: 48000, ll: noise(9000), rr: noise(9000), lr: null, rl: null });
    new Convolver(ir).free(); // (the transforms' tables stay)
    const before = simdState().held;
    const one = new Convolver(ir);
    const alone = simdState().held - before;
    const two = new Convolver(ir);
    expect(simdState().held - before).toBeLessThan(alone * 2);
    const x = noise(BLOCK);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    one.free();
    one.free();
    one.process(x, x, l, r, 0);
    expect(l.every((v) => v === 0)).toBe(true);
    // the other still has its response
    two.process(x, x, l, r, 0);
    expect(l.some((v) => v !== 0)).toBe(true);
    two.free();
    expect(simdState().held).toBe(before);
    // a run used again starts from silence
    const again = new Convolver(ir);
    again.process(new Float32Array(BLOCK), new Float32Array(BLOCK), l, r, 0);
    expect(l.every((v) => v === 0)).toBe(true);
    again.free();
  });

  it('transforms and changes rates to the plain numbers', () => {
    const noise = source(4);
    for (const n of [4096, 8192, 32768]) {
      const x = noise(n);
      const y = noise(n);
      const run = (on: boolean) => {
        useSimd(on);
        const re = Float64Array.from(x);
        const im = Float64Array.from(y);
        fft(re, im);
        return [re, im] as const;
      };
      const a = run(false);
      const b = run(true);
      expect(same(a[0], b[0]) && same(a[1], b[1]), `a transform of ${n}`).toBe(true);
    }
    for (const [from, to] of [
      [44100, 48000],
      [48000, 44100],
      [96000, 48000],
      [22050, 48000],
      [32000, 44100],
    ] as const)
      for (const n of [10, 1500, 30011]) {
        const x = noise(n);
        useSimd(false);
        const a = resample(x, from, to);
        useSimd(true);
        expect(same(a, resample(x, from, to)), `${n} frames, ${from} to ${to}`).toBe(true);
      }
  });

  it('draws the plain normals, and leaves the stream where they leave it', () => {
    const one = namedRandom('simd', 1);
    const many = namedRandom('simd', 1);
    for (const n of [128, 5, 5000, 300_000]) {
      const a = Float64Array.from({ length: n }, () => one.standardNormal());
      const b = new Float64Array(n);
      many.drawNormals(b, n);
      expect(same(a, b), `${n} draws`).toBe(true);
      expect(many.save()).toEqual(one.save());
    }
    expect(many.uniform()).toBe(one.uniform());
  });

  it('makes the same space', () => {
    useSimd(false);
    const a = generateSpace('room', 7, 1, 44100);
    useSimd(true);
    const b = generateSpace('room', 7, 1, 44100);
    for (const p of ['ll', 'rr', 'lr', 'rl'] as const)
      expect(same(a[p] as Float32Array, b[p] as Float32Array)).toBe(true);
  });
});
