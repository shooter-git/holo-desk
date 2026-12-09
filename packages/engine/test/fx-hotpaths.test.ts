import { paramValue } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { BLOCK, Convolver, prepareImpulse } from '../src/convolver.ts';
import { Biquad, type BiquadKind, dbToGain } from '../src/dsp.ts';
import { createEffect, DIVISION_BEATS, type Host } from '../src/fx.ts';
import { Instrument, type Voice } from '../src/instrument.ts';
import { bandsResponse, type EqBand } from '../src/peq.ts';
import { resample } from '../src/resample.ts';
import { SpaceDesigner } from '../src/space.ts';
import { generateSpace } from '../src/spaces.ts';

const SR = 48000;

function makeHost(sr = SR, lowLatency = false): Host {
  return {
    sr,
    lowLatency,
    beatSeconds: () => 0.5,
    impulse: () => undefined,
    songFrame: () => 0,
    clip: () => undefined,
  };
}

/** Deterministic stereo test signal with transients, swells, quiet stretches, and full silence tail. */
function makeSignal(seconds: number, sr = SR): [Float32Array, Float32Array] {
  const n = Math.round(sr * seconds);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t > seconds * 0.72) continue; // long silence tail for subnormal / decay tests
    const k = Math.floor(t / 0.25);
    const tt = t - k * 0.25;
    if (tt >= 0.18) continue;
    const amp = k % 3 === 0 ? 0.85 : k % 3 === 1 ? 0.14 : 0.02;
    const env = Math.exp(-tt * 10) * amp;
    const f = [110, 220, 330, 523.25][k % 4] as number;
    l[i] = (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * f * 2.5 * t)) * env;
    r[i] = (Math.cos(2 * Math.PI * f * 1.01 * t) + 0.35 * Math.sin(2 * Math.PI * f * 1.5 * t)) * env * 0.9;
  }
  return [l, r];
}

function bytesEqual(a: Float32Array, b: Float32Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

/** Unoptimized reference Ring matching pre-optimization fx.ts bit-for-bit. */
class RefRing {
  out = 0;
  private readonly buf: Float32Array;
  private readonly len: number;
  private w = 0;
  constructor(size: number) {
    this.len = Math.max(4, size);
    this.buf = new Float32Array(this.len);
  }
  write(x: number): void {
    this.buf[this.w] = x;
    const w = this.w + 1;
    this.w = w === this.len ? 0 : w;
  }
  peek(d: number): void {
    const len = this.len;
    const pos = this.w - d;
    const i = Math.floor(pos);
    const f = pos - i;
    let ia = i;
    let ib = i + 1;
    if (i > -len && i < len - 1) {
      if (ia < 0) ia += len;
      if (ib < 0) ib += len;
    } else {
      ia = ((i % len) + len) % len;
      ib = (((i + 1) % len) + len) % len;
    }
    const a = this.buf[ia] as number;
    const b = this.buf[ib] as number;
    this.out = a + (b - a) * f;
  }
}

describe('Compressor hot-path bit-exactness', () => {
  function runRefCompressor(
    l: Float32Array,
    r: Float32Array,
    p: Record<string, number>,
    sr = SR,
    blockSize = 128,
  ): number[] {
    const v = (id: string) => paramValue('compressor', p, id);
    const threshold = v('threshold');
    const ratio = v('ratio');
    const knee = v('knee');
    const makeup = dbToGain(v('makeup'));
    const mix = v('mix') / 100;
    const att = Math.exp(-1 / ((v('attack') / 1000) * sr));
    const rel = Math.exp(-1 / ((v('release') / 1000) * sr));
    const linear = v('detector') >= 0.5;
    let env = -120;
    let amp = 0;
    const curve = (x: number) => {
      const slope = 1 / ratio - 1;
      if (knee > 0 && x > threshold - knee / 2 && x < threshold + knee / 2) {
        return (slope * (x - threshold + knee / 2) ** 2) / (2 * knee);
      }
      return x >= threshold + knee / 2 ? slope * (x - threshold) : 0;
    };
    const grs: number[] = [];
    for (let at = 0; at < l.length; at += blockSize) {
      const n = Math.min(blockSize, l.length - at);
      let maxGr = 0;
      for (let i = 0; i < n; i++) {
        const a = l[at + i] as number;
        const b = r[at + i] as number;
        const peak = Math.max(Math.abs(a), Math.abs(b));
        if (linear) {
          const coef = peak > amp ? att : rel;
          amp = coef * amp + (1 - coef) * peak;
          env = 20 * Math.log10(amp + 1e-9);
        } else {
          const x = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
          const coef = x > env ? att : rel;
          env = x + (env - x) * coef;
        }
        const gdb = curve(env);
        if (gdb < maxGr) maxGr = gdb;
        const g = 10 ** (gdb / 20) * makeup;
        l[at + i] = a * (1 - mix) + a * g * mix;
        r[at + i] = b * (1 - mix) + b * g * mix;
      }
      grs.push(maxGr);
    }
    return grs;
  }

  for (const [label, params] of [
    ['log soft-knee', { detector: 0, threshold: -20, ratio: 4, knee: 6, attack: 5, release: 40, makeup: 3, mix: 100 }],
    [
      'log hard-knee parallel',
      { detector: 0, threshold: -18, ratio: 6, knee: 0, attack: 2, release: 80, makeup: 2, mix: 65 },
    ],
    [
      'linear soft-knee',
      { detector: 1, threshold: -20, ratio: 4, knee: 6, attack: 5, release: 30, makeup: 3, mix: 100 },
    ],
    [
      'linear hard-knee parallel',
      { detector: 1, threshold: -16, ratio: 8, knee: 0, attack: 1, release: 20, makeup: 4, mix: 50 },
    ],
  ] as const) {
    it(`matches unoptimized reference byte-for-byte (${label})`, () => {
      const [l, r] = makeSignal(2);
      const lRef = l.slice();
      const rRef = r.slice();
      const refGr = runRefCompressor(lRef, rRef, params);

      const fx = createEffect('compressor', makeHost());
      if (!fx) throw new Error('missing compressor');
      fx.setParams(params);
      const gotGr: number[] = [];
      for (let at = 0; at < l.length; at += 128) {
        const n = Math.min(128, l.length - at);
        fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
        gotGr.push(fx.gr);
      }

      expect(bytesEqual(l, lRef)).toBe(true);
      expect(bytesEqual(r, rRef)).toBe(true);
      expect(gotGr).toEqual(refGr);
    });
  }

  it('flushes subnormal linear envelope tail without losing bit-exactness on silence + re-entry', () => {
    const sr = SR;
    const params = { detector: 1, threshold: -18, ratio: 4, knee: 6, attack: 2, release: 10, makeup: 2, mix: 100 };
    // Impulse, then 3 seconds of pure silence (decays amp well below 1e-26), then another burst
    const n = sr * 4;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let i = 0; i < 2048; i++) {
      l[i] = Math.sin(i * 0.1) * 0.8;
      r[i] = Math.cos(i * 0.1) * 0.7;
    }
    for (let i = sr * 3; i < sr * 3 + 2048; i++) {
      l[i] = Math.sin(i * 0.15) * 0.6;
      r[i] = Math.cos(i * 0.15) * 0.5;
    }
    const lRef = l.slice();
    const rRef = r.slice();
    const refGr = runRefCompressor(lRef, rRef, params, sr);

    const fx = createEffect('compressor', makeHost(sr));
    if (!fx) throw new Error('missing compressor');
    fx.setParams(params);
    const gotGr: number[] = [];
    for (let at = 0; at < n; at += 128) {
      const len = Math.min(128, n - at);
      fx.process(l.subarray(at, at + len), r.subarray(at, at + len), len);
      gotGr.push(fx.gr);
    }

    expect(bytesEqual(l, lRef)).toBe(true);
    expect(bytesEqual(r, rRef)).toBe(true);
    expect(gotGr).toEqual(refGr);
  });

  it('setParam matches setParams byte-for-byte including detector mode switches', () => {
    const whole = createEffect('compressor', makeHost());
    const one = createEffect('compressor', makeHost());
    if (!whole || !one?.setParam) throw new Error('missing compressor.setParam');
    const params: Record<string, number> = {
      threshold: -18,
      ratio: 3,
      knee: 6,
      attack: 10,
      release: 60,
      makeup: 2,
      mix: 100,
      detector: 1,
    };
    whole.setParams(params);
    one.setParams(params);
    const [l1, r1] = makeSignal(1.5);
    const l2 = l1.slice();
    const r2 = r1.slice();
    const edits: [string, number][] = [
      ['threshold', -24],
      ['ratio', 5],
      ['knee', 0],
      ['detector', 0], // switch linear -> log mid-stream!
      ['makeup', 4],
      ['mix', 70],
      ['attack', 2],
      ['release', 120],
      ['detector', 1], // switch log -> linear mid-stream!
      ['knee', 8],
    ];
    for (let at = 0, blk = 0; at < l1.length; at += 128, blk++) {
      if (blk > 0 && blk % 40 === 0) {
        const edit = edits[(blk / 40 - 1) % edits.length];
        if (edit) {
          params[edit[0]] = edit[1];
          whole.setParams(params);
          one.setParam(edit[0], params);
        }
      }
      const n = Math.min(128, l1.length - at);
      whole.process(l1.subarray(at, at + n), r1.subarray(at, at + n), n);
      one.process(l2.subarray(at, at + n), r2.subarray(at, at + n), n);
      expect(one.gr).toBe(whole.gr);
    }
    expect(bytesEqual(l1, l2)).toBe(true);
    expect(bytesEqual(r1, r2)).toBe(true);
  });

  it('bypasses curve below knee in linear mode with exact makeup gain and zero gr', () => {
    const fx = createEffect('compressor', makeHost());
    if (!fx) throw new Error('missing compressor');
    const params = { detector: 1, threshold: -12, ratio: 4, knee: 6, attack: 5, release: 50, makeup: 6, mix: 100 };
    fx.setParams(params);
    // Peak 0.01 (-40 dBFS), far below kneeLo (-15 dBFS)
    const l = new Float32Array(256);
    const r = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      l[i] = Math.sin(i * 0.2) * 0.01;
      r[i] = Math.cos(i * 0.2) * 0.01;
    }
    const lRef = l.slice();
    const rRef = r.slice();
    runRefCompressor(lRef, rRef, params);
    fx.process(l, r, 256);
    expect(fx.gr).toBe(0);
    expect(bytesEqual(l, lRef)).toBe(true);
    expect(bytesEqual(r, rRef)).toBe(true);
  });
});

describe('Reverb unrolled Hadamard & peekInt pre-delay bit-exactness', () => {
  it('matches nested-loop Hadamard & fractional peek reference byte-for-byte', () => {
    const params = { size: 65, decay: 2.4, damping: 4500, predelay: 35, lowcut: 180, mix: 45, width: 120 };
    const [l, r] = makeSignal(2);
    const lRef = l.slice();
    const rRef = r.slice();

    // Unoptimized reference Reverb
    const BASE = [1031, 1327, 1523, 1811, 2053, 2371, 2633, 2963];
    const v = (id: string) => paramValue('reverb', params, id);
    const max = Math.ceil(SR * 0.25);
    const lines = BASE.map(() => new RefRing(max));
    const pre = new RefRing(Math.ceil(SR * 0.26));
    const preL = new RefRing(Math.ceil(SR * 0.26));
    const size = 0.35 + (v('size') / 100) * 1.4;
    const decay = v('decay');
    const lengths = new Float64Array(8);
    const gains = new Float64Array(8);
    const lp = new Float64Array(8);
    const x = new Float64Array(8);
    for (let i = 0; i < 8; i++) {
      const len = ((BASE[i] as number) * size * SR) / 44100;
      lengths[i] = len;
      gains[i] = 10 ** ((-3 * len) / (SR * decay));
    }
    const damp = Math.exp((-2 * Math.PI * v('damping')) / SR);
    const preSamples = Math.max(1, Math.round((v('predelay') / 1000) * SR));
    const inHp = new Biquad();
    inHp.set('highpass', v('lowcut'), Math.SQRT1_2, 0, SR);
    const mix = v('mix') / 100;
    const width = v('width') / 100;
    let lfo = 0;
    const s = 1 / Math.sqrt(8);
    const scratchL = new Float32Array(128);
    const scratchR = new Float32Array(128);
    for (let at = 0; at < lRef.length; at += 128) {
      const n = Math.min(128, lRef.length - at);
      for (let i = 0; i < n; i++) {
        scratchL[i] = lRef[at + i] as number;
        scratchR[i] = rRef[at + i] as number;
      }
      inHp.process(scratchL, scratchR, n);
      for (let i = 0; i < n; i++) {
        pre.write(scratchL[i] as number);
        preL.write(scratchR[i] as number);
        pre.peek(preSamples);
        preL.peek(preSamples);
        const inL = pre.out;
        const inR = preL.out;
        lfo += 0.7 / SR;
        if (lfo > 1) lfo -= 1;
        const wob = Math.sin(lfo * 2 * Math.PI) * 6;
        for (let k = 0; k < 8; k++) {
          const d = (lengths[k] as number) + (k < 2 ? (k === 0 ? wob : -wob) : 0);
          const line = lines[k] as RefRing;
          line.peek(d);
          let y = line.out;
          y = y * (1 - damp) + (lp[k] as number) * damp;
          lp[k] = y;
          x[k] = y * (gains[k] as number);
        }
        for (let h = 1; h < 8; h <<= 1) {
          for (let a = 0; a < 8; a += h << 1) {
            for (let b = a; b < a + h; b++) {
              const u = x[b] as number;
              const w = x[b + h] as number;
              x[b] = u + w;
              x[b + h] = u - w;
            }
          }
        }
        for (let k = 0; k < 8; k++) {
          (lines[k] as RefRing).write((x[k] as number) * s + (k & 1 ? inR : inL) * 0.5);
        }
        const wl = ((lp[0] as number) + (lp[2] as number) + (lp[4] as number) + (lp[6] as number)) * 0.5;
        const wr = ((lp[1] as number) + (lp[3] as number) + (lp[5] as number) + (lp[7] as number)) * 0.5;
        const mid = (wl + wr) * 0.5;
        const side = (wl - wr) * 0.5 * width;
        lRef[at + i] = (lRef[at + i] as number) * (1 - mix) + (mid + side) * mix;
        rRef[at + i] = (rRef[at + i] as number) * (1 - mix) + (mid - side) * mix;
      }
    }

    const fx = createEffect('reverb', makeHost());
    if (!fx) throw new Error('missing reverb');
    fx.setParams(params);
    for (let at = 0; at < l.length; at += 128) {
      const n = Math.min(128, l.length - at);
      fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
    }

    expect(bytesEqual(l, lRef)).toBe(true);
    expect(bytesEqual(r, rRef)).toBe(true);
  });
});

describe('SpaceDesigner power-of-2 pre-delay wrap-around parity', () => {
  it('matches modulo pre-delay reference byte-for-byte across multiple full buffer wraps', () => {
    const prepared = prepareImpulse(generateSpace('room', 1, 0.35, SR));
    const spaceHost = { sr: SR, impulse: () => prepared };

    for (const predelayMs of [0, 37, 250]) {
      const params = { space: 0, wet: -3, dry: -6, cross: 60, predelay: predelayMs, lowcut: 120, highcut: 9000 };
      const [l, r] = makeSignal(1.2); // 57,600 samples > 3x power-of-2 pre-delay ring (16,384)
      const lRef = l.slice();
      const rRef = r.slice();

      // Reference SpaceDesigner using non-power-of-2 modulo pre-delay
      const size = Math.ceil(SR * 0.26) + BLOCK;
      const preL = new Float32Array(size);
      const preR = new Float32Array(size);
      let prePos = 0;
      const delay = Math.round((predelayMs / 1000) * SR);
      const wet = dbToGain(params.wet);
      const dry = dbToGain(params.dry);
      const cross = params.cross / 100;
      const conv = new Convolver(prepared);
      const lowcut = new Biquad();
      const highcut = new Biquad();
      lowcut.set('highpass', params.lowcut, Math.SQRT1_2, 0, SR);
      highcut.set('lowpass', params.highcut, Math.SQRT1_2, 0, SR);
      const inL = new Float32Array(BLOCK);
      const inR = new Float32Array(BLOCK);
      const wL = new Float32Array(BLOCK);
      const wR = new Float32Array(BLOCK);

      const fx = new SpaceDesigner(spaceHost);
      fx.setParams(params);

      // Include a partial trailing block to test n < BLOCK too
      for (let at = 0; at < l.length; at += 128) {
        const n = Math.min(128, l.length - at);
        const blRef = lRef.subarray(at, at + n);
        const brRef = rRef.subarray(at, at + n);
        for (let i = 0; i < BLOCK; i++) {
          const x = i < n ? (blRef[i] as number) : 0;
          const y = i < n ? (brRef[i] as number) : 0;
          const w = (prePos + i) % size;
          preL[w] = x;
          preR[w] = y;
          const rd = (w - delay + size) % size;
          inL[i] = preL[rd] as number;
          inR[i] = preR[rd] as number;
        }
        prePos = (prePos + BLOCK) % size;
        conv.process(inL, inR, wL, wR, cross);
        lowcut.process(wL, wR, BLOCK);
        highcut.process(wL, wR, BLOCK);
        for (let i = 0; i < n; i++) {
          blRef[i] = (blRef[i] as number) * dry + (wL[i] as number) * wet;
          brRef[i] = (brRef[i] as number) * dry + (wR[i] as number) * wet;
        }

        fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
      }

      expect(bytesEqual(l, lRef)).toBe(true);
      expect(bytesEqual(r, rRef)).toBe(true);
    }
  });
});

describe('Delay, Saturator, Gate & Limiter hot-path parity', () => {
  it('Delay.reset() zeroes feedback filter state z for deterministic replay', () => {
    const params = { time: 120, sync: 0, feedback: 65, lowcut: 300, highcut: 3500, pingpong: 1, mix: 50 };
    const [origL, origR] = makeSignal(0.8);

    const fresh = createEffect('delay', makeHost());
    const reused = createEffect('delay', makeHost());
    if (!fresh || !reused) throw new Error('missing delay');
    fresh.setParams(params);
    reused.setParams(params);

    // Dirty `reused` with loud signal so feedback filters `z` hold non-zero state
    const dirtyL = origL.slice();
    const dirtyR = origR.slice();
    for (let at = 0; at < dirtyL.length; at += 128) {
      const n = Math.min(128, dirtyL.length - at);
      reused.process(dirtyL.subarray(at, at + n), dirtyR.subarray(at, at + n), n);
    }
    reused.reset();

    const l1 = origL.slice();
    const r1 = origR.slice();
    const l2 = origL.slice();
    const r2 = origR.slice();
    for (let at = 0; at < l1.length; at += 128) {
      const n = Math.min(128, l1.length - at);
      fresh.process(l1.subarray(at, at + n), r1.subarray(at, at + n), n);
      reused.process(l2.subarray(at, at + n), r2.subarray(at, at + n), n);
    }

    expect(bytesEqual(l1, l2)).toBe(true);
    expect(bytesEqual(r1, r2)).toBe(true);
  });

  it('Delay matches reference for both integer (peekInt) and fractional (peek) delays', () => {
    for (const [sr, params] of [
      [48000, { sync: 1, division: 3, feedback: 45, lowcut: 200, highcut: 5000, pingpong: 0, mix: 40 }], // integer delay
      [44100, { sync: 0, time: 123.4, feedback: 55, lowcut: 250, highcut: 4000, pingpong: 1, mix: 35 }], // fractional delay
    ] as const) {
      const [l, r] = makeSignal(1, sr);
      const lRef = l.slice();
      const rRef = r.slice();

      const v = (id: string) => paramValue('delay', params, id);
      const dl = new RefRing(Math.ceil(sr * 4.1));
      const dr = new RefRing(Math.ceil(sr * 4.1));
      const hpL = new Biquad();
      const lpL = new Biquad();
      hpL.set('highpass', v('lowcut'), Math.SQRT1_2, 0, sr);
      lpL.set('lowpass', v('highcut'), Math.SQRT1_2, 0, sr);
      const sync = v('sync') >= 0.5;
      const division = DIVISION_BEATS[Math.round(v('division'))] ?? 0.5;
      const seconds = sync ? division * 0.5 : v('time') / 1000;
      const d = Math.min(sr * 4, Math.max(1, seconds * sr));
      const feedback = v('feedback') / 100;
      const ping = v('pingpong') >= 0.5;
      const mix = v('mix') / 100;
      let [h1l, h2l, h1r, h2r, p1l, p2l, p1r, p2r] = [0, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < lRef.length; i++) {
        const a = lRef[i] as number;
        const b = rRef[i] as number;
        dl.peek(d);
        dr.peek(d);
        const yl = dl.out;
        const yr = dr.out;
        let xl = Math.fround(yl);
        let xr = Math.fround(yr);
        let ol = hpL.b0 * xl + h1l;
        h1l = hpL.b1 * xl - hpL.a1 * ol + h2l;
        h2l = hpL.b2 * xl - hpL.a2 * ol;
        let or = hpL.b0 * xr + h1r;
        h1r = hpL.b1 * xr - hpL.a1 * or + h2r;
        h2r = hpL.b2 * xr - hpL.a2 * or;
        if (Math.abs(h1l) < 1e-20) h1l = 0;
        if (Math.abs(h2l) < 1e-20) h2l = 0;
        if (Math.abs(h1r) < 1e-20) h1r = 0;
        if (Math.abs(h2r) < 1e-20) h2r = 0;
        xl = Math.fround(ol);
        xr = Math.fround(or);
        ol = lpL.b0 * xl + p1l;
        p1l = lpL.b1 * xl - lpL.a1 * ol + p2l;
        p2l = lpL.b2 * xl - lpL.a2 * ol;
        or = lpL.b0 * xr + p1r;
        p1r = lpL.b1 * xr - lpL.a1 * or + p2r;
        p2r = lpL.b2 * xr - lpL.a2 * or;
        if (Math.abs(p1l) < 1e-20) p1l = 0;
        if (Math.abs(p2l) < 1e-20) p2l = 0;
        if (Math.abs(p1r) < 1e-20) p1r = 0;
        if (Math.abs(p2r) < 1e-20) p2r = 0;
        const fl = Math.fround(ol) * feedback;
        const fr = Math.fround(or) * feedback;
        if (ping) {
          dl.write((a + b) * 0.5 + fr);
          dr.write(fl);
        } else {
          dl.write(a + fl);
          dr.write(b + fr);
        }
        lRef[i] = a * (1 - mix * 0.5) + yl * mix;
        rRef[i] = b * (1 - mix * 0.5) + yr * mix;
      }

      const fx = createEffect('delay', makeHost(sr));
      if (!fx) throw new Error('missing delay');
      fx.setParams(params);
      for (let at = 0; at < l.length; at += 128) {
        const n = Math.min(128, l.length - at);
        fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
      }
      expect(bytesEqual(l, lRef)).toBe(true);
      expect(bytesEqual(r, rRef)).toBe(true);
    }
  });

  it('Saturator mix === 1 (with unity and non-unity output) and mix < 1 match reference bit-for-bit', () => {
    for (const params of [
      { drive: 12, tone: 7000, output: 0, mix: 100 },
      { drive: 18, tone: 5000, output: -4.5, mix: 100 },
      { drive: 15, tone: 6000, output: -2, mix: 60 },
    ]) {
      const [l, r] = makeSignal(0.5);
      const lRef = l.slice();
      const rRef = r.slice();

      const v = (id: string) => paramValue('saturator', params, id);
      const drive = dbToGain(v('drive'));
      const out = dbToGain(v('output'));
      const mix = v('mix') / 100;
      const tone = new Biquad();
      tone.set('lowpass', v('tone'), Math.SQRT1_2, 0, SR);
      const norm = 1 / Math.tanh(drive);
      const level = Math.min(norm, 1 / drive + 0.5);
      for (let at = 0; at < lRef.length; at += 128) {
        const n = Math.min(128, lRef.length - at);
        const bl = lRef.subarray(at, at + n);
        const br = rRef.subarray(at, at + n);
        const dryL = bl.slice();
        const dryR = br.slice();
        for (let i = 0; i < n; i++) {
          bl[i] = Math.tanh((bl[i] as number) * drive) * level;
          br[i] = Math.tanh((br[i] as number) * drive) * level;
        }
        tone.process(bl, br, n);
        for (let i = 0; i < n; i++) {
          bl[i] = ((bl[i] as number) * mix + (dryL[i] as number) * (1 - mix)) * out;
          br[i] = ((br[i] as number) * mix + (dryR[i] as number) * (1 - mix)) * out;
        }
      }

      const fx = createEffect('saturator', makeHost());
      if (!fx) throw new Error('missing saturator');
      fx.setParams(params);
      for (let at = 0; at < l.length; at += 128) {
        const n = Math.min(128, l.length - at);
        fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
      }

      // Every sample is IEEE-754 equal (0 ULP difference; only -0 vs +0 sign bit can differ on silent filter tail)
      let mismatchL = -1;
      let mismatchR = -1;
      for (let i = 0; i < l.length; i++) {
        if (l[i] !== lRef[i]) {
          mismatchL = i;
          break;
        }
        if (r[i] !== rRef[i]) {
          mismatchR = i;
          break;
        }
      }
      expect(mismatchL).toBe(-1);
      expect(mismatchR).toBe(-1);
      if (params.mix < 100) {
        expect(bytesEqual(l, lRef)).toBe(true);
        expect(bytesEqual(r, rRef)).toBe(true);
      }
    }
  });

  it('Limiter peekInt look-ahead matches fractional peek reference byte-for-byte', () => {
    const params = { ceiling: -3, gain: 8, lookahead: 5, release: 50 };
    const [l, r] = makeSignal(1);
    const lRef = l.slice();
    const rRef = r.slice();

    const v = (id: string) => paramValue('limiter', params, id);
    const c = dbToGain(v('ceiling'));
    const input = dbToGain(v('gain'));
    const look = Math.max(1, Math.round((v('lookahead') / 1000) * SR));
    const dl = new RefRing(look + 2);
    const dr = new RefRing(look + 2);
    let size = 4;
    while (size < look + 2) size <<= 1;
    const need = new Float32Array(size).fill(1);
    const needMask = size - 1;
    const dq = new Int32Array(size);
    const dqMask = size - 1;
    let dqHead = 0;
    let dqTail = 0;
    let counter = 0;
    let gain = 1;
    const rel = Math.exp(-1 / ((v('release') / 1000) * SR));
    const att = Math.exp(-1 / (look / 3));
    const W = look + 1;
    const refGr: number[] = [];
    for (let at = 0; at < lRef.length; at += 128) {
      const n = Math.min(128, lRef.length - at);
      let minG = 1;
      for (let i = 0; i < n; i++) {
        const a = (lRef[at + i] as number) * input;
        const b = (rRef[at + i] as number) * input;
        const peak = Math.max(Math.abs(a), Math.abs(b));
        const req = peak > c ? c / peak : 1;
        const idx = counter++;
        need[idx & needMask] = req;
        while (dqTail !== dqHead) {
          const last = dq[(dqTail - 1) & dqMask] as number;
          if ((need[last & needMask] as number) >= req && idx - last < W) dqTail = (dqTail - 1) & dqMask;
          else break;
        }
        dq[dqTail] = idx;
        dqTail = (dqTail + 1) & dqMask;
        while (idx - (dq[dqHead] as number) >= W) dqHead = (dqHead + 1) & dqMask;
        const target = need[(dq[dqHead] as number) & needMask] as number;
        gain = target < gain ? target + (gain - target) * att : target + (gain - target) * rel;
        if (gain < minG) minG = gain;
        dl.write(a);
        dr.write(b);
        dl.peek(look);
        dr.peek(look);
        const ya = dl.out * gain;
        const yb = dr.out * gain;
        lRef[at + i] = ya > c ? c : ya < -c ? -c : ya;
        rRef[at + i] = yb > c ? c : yb < -c ? -c : yb;
      }
      refGr.push(20 * Math.log10(Math.max(minG, 1e-6)));
    }

    const fx = createEffect('limiter', makeHost());
    if (!fx) throw new Error('missing limiter');
    fx.setParams(params);
    const gotGr: number[] = [];
    for (let at = 0; at < l.length; at += 128) {
      const n = Math.min(128, l.length - at);
      fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
      gotGr.push(fx.gr);
    }

    expect(bytesEqual(l, lRef)).toBe(true);
    expect(bytesEqual(r, rRef)).toBe(true);
    expect(gotGr).toEqual(refGr);
  });

  it('Gate hoisted locals match unhoisted reference byte-for-byte', () => {
    const params = { threshold: -28, range: -40, attack: 3, hold: 25, release: 70 };
    const [l, r] = makeSignal(1);
    const lRef = l.slice();
    const rRef = r.slice();

    const v = (id: string) => paramValue('gate', params, id);
    const open = dbToGain(v('threshold'));
    const range = dbToGain(v('range'));
    const att = 1 - Math.exp(-1 / ((v('attack') / 1000) * SR));
    const rel = 1 - Math.exp(-1 / ((v('release') / 1000) * SR));
    const hold = Math.round((v('hold') / 1000) * SR);
    const follow = Math.exp(-1 / (0.002 * SR));
    let env = 0;
    let gain = 0;
    let holdLeft = 0;
    const refGr: number[] = [];
    for (let at = 0; at < lRef.length; at += 128) {
      const n = Math.min(128, lRef.length - at);
      for (let i = 0; i < n; i++) {
        const a = lRef[at + i] as number;
        const b = rRef[at + i] as number;
        const x = Math.max(Math.abs(a), Math.abs(b));
        env = Math.max(x, env * follow);
        let target = range;
        if (env >= open) {
          holdLeft = hold;
          target = 1;
        } else if (holdLeft > 0) {
          holdLeft--;
          target = 1;
        }
        gain += (target - gain) * (target > gain ? att : rel);
        lRef[at + i] = a * gain;
        rRef[at + i] = b * gain;
      }
      refGr.push(gain > 1e-6 ? 20 * Math.log10(gain) : -90);
    }

    const fx = createEffect('gate', makeHost());
    if (!fx) throw new Error('missing gate');
    fx.setParams(params);
    const gotGr: number[] = [];
    for (let at = 0; at < l.length; at += 128) {
      const n = Math.min(128, l.length - at);
      fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
      gotGr.push(fx.gr);
    }

    expect(bytesEqual(l, lRef)).toBe(true);
    expect(bytesEqual(r, rRef)).toBe(true);
    expect(gotGr).toEqual(refGr);
  });
});

describe('Biquad.set & PEQ bandsResponse bit-exactness', () => {
  it('Biquad.set produces identical coefficients for all 7 filter kinds', () => {
    const kinds: BiquadKind[] = ['lowpass', 'highpass', 'bandpass', 'notch', 'peak', 'lowshelf', 'highshelf'];
    for (const kind of kinds) {
      const bq = new Biquad();
      const freq = 1234.5;
      const q = 1.7;
      const gainDb = -7.5;
      bq.set(kind, freq, q, gainDb, SR);

      // Reference RBJ equations
      const f = Math.min(Math.max(freq, 5), SR * 0.49);
      const w = (2 * Math.PI * f) / SR;
      const cos = Math.cos(w);
      const sin = Math.sin(w);
      const A = 10 ** (gainDb / 40);
      const alpha = sin / (2 * Math.max(q, 0.01));
      let b0 = 1;
      let b1 = 0;
      let b2 = 0;
      let a0 = 1;
      let a1 = 0;
      let a2 = 0;
      switch (kind) {
        case 'lowpass':
          b0 = (1 - cos) / 2;
          b1 = 1 - cos;
          b2 = b0;
          a0 = 1 + alpha;
          a1 = -2 * cos;
          a2 = 1 - alpha;
          break;
        case 'highpass':
          b0 = (1 + cos) / 2;
          b1 = -(1 + cos);
          b2 = b0;
          a0 = 1 + alpha;
          a1 = -2 * cos;
          a2 = 1 - alpha;
          break;
        case 'bandpass':
          b0 = alpha;
          b1 = 0;
          b2 = -alpha;
          a0 = 1 + alpha;
          a1 = -2 * cos;
          a2 = 1 - alpha;
          break;
        case 'notch':
          b0 = 1;
          b1 = -2 * cos;
          b2 = 1;
          a0 = 1 + alpha;
          a1 = -2 * cos;
          a2 = 1 - alpha;
          break;
        case 'peak':
          b0 = 1 + alpha * A;
          b1 = -2 * cos;
          b2 = 1 - alpha * A;
          a0 = 1 + alpha / A;
          a1 = -2 * cos;
          a2 = 1 - alpha / A;
          break;
        case 'lowshelf': {
          const s = 2 * Math.sqrt(A) * alpha;
          b0 = A * (A + 1 - (A - 1) * cos + s);
          b1 = 2 * A * (A - 1 - (A + 1) * cos);
          b2 = A * (A + 1 - (A - 1) * cos - s);
          a0 = A + 1 + (A - 1) * cos + s;
          a1 = -2 * (A - 1 + (A + 1) * cos);
          a2 = A + 1 + (A - 1) * cos - s;
          break;
        }
        case 'highshelf': {
          const s = 2 * Math.sqrt(A) * alpha;
          b0 = A * (A + 1 + (A - 1) * cos + s);
          b1 = -2 * A * (A - 1 + (A + 1) * cos);
          b2 = A * (A + 1 + (A - 1) * cos - s);
          a0 = A + 1 - (A - 1) * cos + s;
          a1 = 2 * (A - 1 - (A + 1) * cos);
          a2 = A + 1 - (A - 1) * cos - s;
          break;
        }
      }
      expect(bq.b0).toBe(b0 / a0);
      expect(bq.b1).toBe(b1 / a0);
      expect(bq.b2).toBe(b2 / a0);
      expect(bq.a1).toBe(a1 / a0);
      expect(bq.a2).toBe(a2 / a0);
    }
  });

  it('bandsResponse matches per-band reference bit-for-bit across 8 bands and 512 frequencies', () => {
    const bands: EqBand[] = [
      { kind: 'highpass', freq: 45, q: Math.SQRT1_2, gain: 0 },
      { kind: 'lowshelf', freq: 110, q: 0.7, gain: 4.5 },
      { kind: 'peak', freq: 340, q: 2.2, gain: -3.5 },
      { kind: 'notch', freq: 880, q: 6, gain: 0 },
      { kind: 'peak', freq: 2100, q: 1.4, gain: 5.2 },
      { kind: 'bandpass', freq: 3500, q: 0.9, gain: 0 },
      { kind: 'highshelf', freq: 8500, q: 0.8, gain: -2.8 },
      { kind: 'lowpass', freq: 16500, q: Math.SQRT1_2, gain: 0 },
    ];
    const freqs = new Float64Array(512);
    for (let i = 0; i < freqs.length; i++) freqs[i] = 20 * 1000 ** (i / (freqs.length - 1));

    // Per-band reference
    const ref = new Float64Array(freqs.length);
    const bq = new Biquad();
    for (const b of bands) {
      bq.set(b.kind, b.freq, b.q, b.gain, SR);
      for (let i = 0; i < freqs.length; i++) {
        const w = (2 * Math.PI * (freqs[i] as number)) / SR;
        const c1 = Math.cos(w);
        const s1 = Math.sin(w);
        const c2 = Math.cos(2 * w);
        const s2 = Math.sin(2 * w);
        const nr = bq.b0 + bq.b1 * c1 + bq.b2 * c2;
        const ni = -(bq.b1 * s1 + bq.b2 * s2);
        const dr = 1 + bq.a1 * c1 + bq.a2 * c2;
        const di = -(bq.a1 * s1 + bq.a2 * s2);
        ref[i] = (ref[i] as number) + 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
      }
    }

    const got = bandsResponse(bands, freqs, SR);
    expect(Buffer.from(got.buffer).equals(Buffer.from(ref.buffer))).toBe(true);
    expect(bandsResponse([], freqs, SR)).toEqual(new Float64Array(freqs.length));
  });
});

describe('Instrument voice pool trimming and activeCount', () => {
  class TestVoice implements Voice {
    key: number;
    sustained = false;
    released = false;
    done = false;
    age = 0;
    private remaining: number;
    constructor(key: number, frames: number) {
      this.key = key;
      this.remaining = frames;
    }
    release(): void {
      this.released = true;
      this.remaining = Math.min(this.remaining, 64);
    }
    kill(): void {
      this.released = true;
      this.remaining = Math.min(this.remaining, 16);
    }
    render(l: Float32Array, r: Float32Array, start: number, end: number): void {
      const n = Math.min(this.remaining, end - start);
      for (let i = 0; i < n; i++) {
        l[start + i] = (l[start + i] as number) + 0.01;
        r[start + i] = (r[start + i] as number) + 0.01;
      }
      this.remaining -= n;
      if (this.remaining <= 0) this.done = true;
    }
  }

  class TestInstrument extends Instrument {
    voiceDuration = 512;
    seenDoneAfterSuper = 0;
    protected startVoice(key: number): Voice {
      return new TestVoice(key, this.voiceDuration);
    }
    get slotCount(): number {
      return this.voices.length;
    }
    override render(l: Float32Array, r: Float32Array, start: number, end: number): void {
      super.render(l, r, start, end);
      for (const v of this.voices) {
        if (v.done && !v.released) this.seenDoneAfterSuper++;
      }
    }
  }

  it('shrinks voice array back down after heavy voice stealing while keeping active count accurate', () => {
    const inst = new TestInstrument(SR);
    inst.maxVoices = 16;
    const l = new Float32Array(128);
    const r = new Float32Array(128);

    // Burst 60 notes in one block -> voice stealing pushes voices array well past maxVoices
    for (let i = 0; i < 60; i++) inst.noteOn(36 + (i % 48), 100);
    expect(inst.active).toBe(60);
    expect(inst.slotCount).toBe(60);

    // Render one block: stolen voice finishes (16 frames) and active count updates accurately
    inst.render(l, r, 0, 128);
    expect(inst.active).toBe(59);

    // Release all notes and render one block: all voices finish and trailing slots trim to 0
    inst.allNotesOff(false);
    inst.render(l, r, 0, 128);
    expect(inst.active).toBe(0);
    expect(inst.slotCount).toBe(0);

    // Repeated steal-and-fade bursts stay bounded and shrink back to 0 when silent
    for (let burst = 0; burst < 5; burst++) {
      for (let i = 0; i < 24; i++) {
        inst.noteOn(48 + i, 100);
        inst.render(l, r, 0, 16);
      }
      expect(inst.slotCount).toBeGreaterThan(inst.maxVoices);
      inst.allNotesOff(true);
      inst.render(l, r, 0, 128);
      expect(inst.active).toBe(0);
      expect(inst.slotCount).toBe(0);
    }
  });

  it('keeps unreleased voices that just finished visible for subclass render(), then trims on next block', () => {
    const inst = new TestInstrument(SR);
    inst.voiceDuration = 100;
    const l = new Float32Array(128);
    const r = new Float32Array(128);

    inst.noteOn(60, 100);
    expect(inst.active).toBe(1);

    // Block 1: voice finishes without being released -> active drops to 0, subclass still sees it
    inst.render(l, r, 0, 128);
    expect(inst.active).toBe(0);
    expect(inst.seenDoneAfterSuper).toBe(1);
    expect(inst.slotCount).toBe(1);

    // Block 2: already-done trailing slot is trimmed at start of render()
    inst.render(l, r, 0, 128);
    expect(inst.active).toBe(0);
    expect(inst.slotCount).toBe(0);
  });
});

describe('resample() zero-copy Float32Array bit-exactness', () => {
  const ZEROS = 32;
  const TAPS = ZEROS * 2;
  const BETA = 12;

  function besselI0(x: number): number {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 64; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return sum;
  }

  function gcd(a: number, b: number): number {
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function refResample(x: Float32Array, from: number, to: number): Float32Array {
    if (from === to) return x.slice();
    const g = gcd(Math.round(from), Math.round(to));
    const up = Math.round(to) / g;
    const down = Math.round(from) / g;
    const cutoff = Math.min(1, to / from) * 0.95;
    const t = new Float64Array(up * TAPS);
    const i0 = besselI0(BETA);
    for (let p = 0; p < up; p++) {
      const frac = p / up;
      for (let j = 0; j < TAPS; j++) {
        const dist = j - ZEROS + 1 - frac;
        const arg = dist * cutoff;
        const sinc = arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
        const r = dist / ZEROS;
        const w = Math.abs(r) >= 1 ? 0 : besselI0(BETA * Math.sqrt(1 - r * r)) / i0;
        t[p * TAPS + j] = sinc * w * cutoff;
      }
    }
    const padded = new Float64Array(x.length + TAPS * 2);
    padded.set(x, TAPS);
    const out = new Float32Array(Math.round((x.length * to) / from));
    let base = 0;
    let phase = 0;
    for (let i = 0; i < out.length; i++) {
      const row = phase * TAPS;
      const first = base - ZEROS + 1 + TAPS;
      let acc = 0;
      for (let j = 0; j < TAPS; j++) acc += (padded[first + j] as number) * (t[row + j] as number);
      out[i] = acc;
      phase += down;
      while (phase >= up) {
        phase -= up;
        base++;
      }
    }
    return out;
  }

  it('matches Float64-padded reference byte-for-byte across upsampling, downsampling, and edge lengths', () => {
    const ratios: [number, number][] = [
      [44100, 48000],
      [48000, 44100],
      [22050, 48000],
      [96000, 44100],
      [48000, 96000],
      [48000, 48000],
    ];
    for (const [from, to] of ratios) {
      for (const len of [0, 1, 17, 63, 64, 65, 2000]) {
        const x = new Float32Array(len);
        for (let i = 0; i < len; i++) {
          x[i] = Math.sin(i * 0.13) * 0.6 + Math.cos(i * 0.47) * 0.3;
        }
        const got = resample(x, from, to);
        const ref = refResample(x, from, to);
        expect(got.length).toBe(ref.length);
        expect(bytesEqual(got, ref)).toBe(true);
      }
    }
  });
});
