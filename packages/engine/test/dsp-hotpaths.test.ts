import { MIC_OFF, micParam } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { BLOCK, Convolver, type ImpulseResponse, type PreparedImpulse, prepareImpulse } from '../src/convolver.ts';
import { Biquad } from '../src/dsp.ts';
import { fft, fftPlan, fftStage, ifft } from '../src/fft.ts';
import { Envelope } from '../src/instrument.ts';
import type { SamplerSpec, SampleZone } from '../src/protocol.ts';
import { Sampler } from '../src/sampler.ts';
import { Shimmer } from '../src/shimmer.ts';
import type { SpaceHost } from '../src/space.ts';

const SR = 44100;

function noise(n: number, seed: number, decay = 0): Float32Array {
  let s = seed >>> 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 4294967296) * 2 - 1) * (decay ? Math.exp(-i / decay) : 1);
  }
  return out;
}

function sameBytes(a: Float32Array | Float64Array, b: Float32Array | Float64Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

/** Reference 4-pt Hermite reader matching the unoptimized SampleLayer.read(). */
function refHermite(data: Float32Array, p: number, wrapLoopLen: number): number {
  const i = Math.floor(p);
  const t = p - i;
  const n = data.length;
  let xm1: number;
  let x0: number;
  let x1: number;
  let x2: number;
  if (i > 0 && i + 2 < n) {
    xm1 = data[i - 1] as number;
    x0 = data[i] as number;
    x1 = data[i + 1] as number;
    x2 = data[i + 2] as number;
  } else {
    const k = wrapLoopLen;
    let j = i - 1;
    xm1 = j >= 0 && j < n ? (data[j] as number) : k > 0 && j >= n && j - k >= 0 ? (data[j - k] as number) : 0;
    j = i;
    x0 = j >= 0 && j < n ? (data[j] as number) : k > 0 && j >= n && j - k >= 0 ? (data[j - k] as number) : 0;
    j = i + 1;
    x1 = j >= 0 && j < n ? (data[j] as number) : k > 0 && j >= n && j - k >= 0 ? (data[j - k] as number) : 0;
    j = i + 2;
    x2 = j >= 0 && j < n ? (data[j] as number) : k > 0 && j >= n && j - k >= 0 ? (data[j - k] as number) : 0;
  }
  const c = (x1 - xm1) * 0.5;
  const v = x0 - x1;
  const w = c + v;
  const a = w + v + (x2 - x0) * 0.5;
  const b = w + a;
  return ((a * t - b) * t + c) * t + x0;
}

/** Reference single-voice render using unoptimized 4-pt Hermite on every sample (accumulates into l/r if given). */
function refRenderZone(
  zone: SampleZone,
  opts: {
    frames: number;
    ratio: number;
    looped: boolean;
    releaseAt?: number;
    bend?: number;
    expression?: number;
    attack?: number;
    release?: number;
    micGain?: number;
    l?: Float32Array;
    r?: Float32Array;
  },
): { l: Float32Array; r: Float32Array } {
  const {
    frames,
    ratio: baseRatio,
    looped: allowLoop,
    releaseAt = -1,
    bend = 0,
    expression = 1,
    attack = 0,
    release = 0.05,
    micGain = 1,
  } = opts;
  const l = opts.l ?? new Float32Array(frames);
  const r = opts.r ?? new Float32Array(frames);
  const env = new Envelope(SR, attack, zone.release ?? release);
  const left = zone.left;
  const right = zone.right ?? zone.left;
  const len = left.length;
  const loopEnd = Math.min(zone.loopEnd, len);
  const loopLen = Math.max(0, loopEnd - zone.loopStart);
  const xf = loopLen > 0 ? Math.min(2048, Math.floor(loopLen / 4), Math.floor(zone.loopStart)) : 0;
  const fadeFrom = loopEnd - xf;
  const gl = zone.gain * expression * micGain;
  const gr = zone.gain * expression * micGain;
  const ratio = baseRatio * 2 ** (bend / 12);
  let pos = 0;
  let released = false;
  for (let i = 0; i < frames; i++) {
    if (i === releaseAt) {
      released = true;
      env.release();
    }
    env.step();
    if (env.off) break;
    const e = env.level;
    const looped = allowLoop && loopLen > 0 && !released;
    if (pos >= len - 1 && !(looped && pos < loopEnd)) break;
    const wrapK = looped ? loopLen : 0;
    let sl = refHermite(left, pos, wrapK);
    let sr = right !== left ? refHermite(right, pos, wrapK) : sl;
    if (looped && xf > 0 && pos > fadeFrom) {
      const a = (pos - fadeFrom) / xf;
      const bl = refHermite(left, pos - loopLen, wrapK);
      const br = right !== left ? refHermite(right, pos - loopLen, wrapK) : bl;
      sl = sl * (1 - a) + bl * a;
      sr = sr * (1 - a) + br * a;
    }
    l[i] = (l[i] as number) + sl * e * gl;
    r[i] = (r[i] as number) + sr * e * gr;
    pos += ratio;
    if (looped && pos >= loopEnd) pos -= loopLen;
  }
  return { l, r };
}

/** Reference linear-scan ZoneSet matching pre-bucketing behavior exactly. */
class RefZoneSet {
  private readonly zones: SampleZone[];
  private readonly slotOf: Int32Array;
  private readonly rr: Int32Array;
  private readonly micOf: Int32Array | null;
  private readonly tied: Int32Array;
  private readonly passed: Int32Array;
  readonly out: SampleZone[];
  count = 0;

  constructor(zones: SampleZone[], micIndex: Map<string, number>) {
    this.zones = zones;
    const slots = new Map<string, number>();
    this.slotOf = new Int32Array(zones.length);
    zones.forEach((z, i) => {
      const key = `${z.lo}:${z.lovel}`;
      let n = slots.get(key);
      if (n === undefined) {
        n = slots.size;
        slots.set(key, n);
      }
      this.slotOf[i] = n;
    });
    this.rr = new Int32Array(Math.max(1, slots.size));
    const mics = micIndex.size;
    const any = mics > 0 && zones.some((z) => z.mic !== undefined && micIndex.has(z.mic));
    this.micOf = any
      ? Int32Array.from(zones, (z) => (z.mic !== undefined ? (micIndex.get(z.mic) ?? mics) : mics))
      : null;
    this.tied = new Int32Array(mics + 1);
    this.passed = new Int32Array(mics + 1);
    this.out = new Array<SampleZone>(mics + 1).fill(zones[0] as SampleZone);
  }

  private score(z: SampleZone, key: number, velocity: number): number {
    const kd = key < z.lo ? z.lo - key : key > z.hi ? key - z.hi : 0;
    const vd = velocity < z.lovel ? z.lovel - velocity : velocity > z.hivel ? velocity - z.hivel : 0;
    return kd * 1000 + vd;
  }

  pick(key: number, velocity: number): SampleZone[] {
    const zones = this.zones;
    let bestScore = Number.POSITIVE_INFINITY;
    let first = -1;
    let ties = 0;
    for (let i = 0; i < zones.length; i++) {
      const s = this.score(zones[i] as SampleZone, key, velocity);
      if (s < bestScore) {
        bestScore = s;
        first = i;
        ties = 1;
      } else if (s === bestScore) ties++;
    }
    this.count = 0;
    if (first < 0) return [];
    const micOf = this.micOf;
    if (micOf === null) {
      if (ties === 1) return [zones[first] as SampleZone];
      const slot = this.slotOf[first] as number;
      const n = (this.rr[slot] as number) % ties;
      this.rr[slot] = n + 1;
      let seen = 0;
      for (let i = first; i < zones.length; i++) {
        const z = zones[i] as SampleZone;
        if (this.score(z, key, velocity) !== bestScore) continue;
        if (seen === n) return [z];
        seen++;
      }
      return [zones[first] as SampleZone];
    }
    const tied = this.tied;
    const passed = this.passed;
    tied.fill(0);
    passed.fill(0);
    for (let i = first; i < zones.length; i++) {
      if (this.score(zones[i] as SampleZone, key, velocity) !== bestScore) continue;
      const g = micOf[i] as number;
      tied[g] = (tied[g] as number) + 1;
    }
    const lead = micOf[first] as number;
    const slot = this.slotOf[first] as number;
    const turn = this.rr[slot] as number;
    this.rr[slot] = (turn % (tied[lead] as number)) + 1;
    const want = turn % (tied[lead] as number);
    let chosen: SampleZone | null = null;
    for (let i = first; i < zones.length && !chosen; i++) {
      if (micOf[i] !== lead || this.score(zones[i] as SampleZone, key, velocity) !== bestScore) continue;
      if (passed[lead] === want) chosen = zones[i] as SampleZone;
      passed[lead] = (passed[lead] as number) + 1;
    }
    const leadZone = chosen ?? (zones[first] as SampleZone);
    const res: SampleZone[] = [leadZone];
    for (let m = 0; m < tied.length; m++) {
      if (m === lead || tied[m] === 0) continue;
      const nth = turn % (tied[m] as number);
      let same: SampleZone | null = null;
      let inTurn: SampleZone | null = null;
      let seen = 0;
      for (let i = first; i < zones.length; i++) {
        if (micOf[i] !== m) continue;
        const z = zones[i] as SampleZone;
        if (this.score(z, key, velocity) !== bestScore) continue;
        if (z.rr === leadZone.rr) {
          same = z;
          break;
        }
        if (seen === nth) inTurn = z;
        seen++;
      }
      const z = same ?? inTurn;
      if (z) res.push(z);
    }
    return res;
  }
}

/** Unoptimized reference radix-4/2 FFT matching pre-optimization fft.ts bit-for-bit. */
function refFft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n < 2) return;
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    if (r > i) {
      const tr = re[i] as number;
      re[i] = re[r] as number;
      re[r] = tr;
      const ti = im[i] as number;
      im[i] = im[r] as number;
      im[r] = ti;
    }
  }
  const single = bits % 2 === 1;
  if (single) {
    for (let a = 0; a < n; a += 2) {
      const xr = re[a + 1] as number;
      const xi = im[a + 1] as number;
      re[a + 1] = (re[a] as number) - xr;
      im[a + 1] = (im[a] as number) - xi;
      re[a] = (re[a] as number) + xr;
      im[a] = (im[a] as number) + xi;
    }
  }
  for (let len = single ? 4 : 2; len < n; len *= 4) {
    const q = len / 2;
    const w1r = new Float64Array(q);
    const w1i = new Float64Array(q);
    const w2r = new Float64Array(q);
    const w2i = new Float64Array(q);
    for (let k = 0; k < q; k++) {
      w1r[k] = Math.cos((2 * Math.PI * k) / len);
      w1i[k] = -Math.sin((2 * Math.PI * k) / len);
      w2r[k] = Math.cos((2 * Math.PI * k) / (2 * len));
      w2i[k] = -Math.sin((2 * Math.PI * k) / (2 * len));
    }
    for (let start = 0; start < n; start += 2 * len) {
      for (let k = 0; k < q; k++) {
        const a0 = start + k;
        const a1 = a0 + q;
        const a2 = a0 + len;
        const a3 = a2 + q;
        const ar = w1r[k] as number;
        const ai = w1i[k] as number;
        const b1r = (re[a1] as number) * ar - (im[a1] as number) * ai;
        const b1i = (re[a1] as number) * ai + (im[a1] as number) * ar;
        const b3r = (re[a3] as number) * ar - (im[a3] as number) * ai;
        const b3i = (re[a3] as number) * ai + (im[a3] as number) * ar;
        const t0r = (re[a0] as number) + b1r;
        const t0i = (im[a0] as number) + b1i;
        const t1r = (re[a0] as number) - b1r;
        const t1i = (im[a0] as number) - b1i;
        const t2r = (re[a2] as number) + b3r;
        const t2i = (im[a2] as number) + b3i;
        const t3r = (re[a2] as number) - b3r;
        const t3i = (im[a2] as number) - b3i;
        const cr = w2r[k] as number;
        const ci = w2i[k] as number;
        const u2r = t2r * cr - t2i * ci;
        const u2i = t2r * ci + t2i * cr;
        const v3r = t3r * cr - t3i * ci;
        const v3i = t3r * ci + t3i * cr;
        re[a0] = t0r + u2r;
        im[a0] = t0i + u2i;
        re[a2] = t0r - u2r;
        im[a2] = t0i - u2i;
        re[a1] = t1r + v3i;
        im[a1] = t1i - v3r;
        re[a3] = t1r - v3i;
        im[a3] = t1i + v3r;
      }
    }
  }
}

/** Reference unoptimized Shimmer helper (identical math to pre-optimization OctaveUp). */
const REF_BUTTER4_Q = [0.541196100146197, 1.3065629648763766];
const REF_PAD = 15;

function refZeroPhaseKernel(freq: number, sr: number): Float64Array {
  const sections = REF_BUTTER4_Q.map((q) => {
    const f = new Biquad();
    f.set('lowpass', freq, q, 0, sr);
    return f;
  });
  const len = 4096;
  const h = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    let v = i === 0 ? 1 : 0;
    for (const f of sections) v = f.tick(v);
    h[i] = v;
  }
  const r = new Float64Array(513);
  for (let k = 0; k < r.length; k++) {
    let acc = 0;
    for (let i = 0; i + k < len; i++) acc += (h[i] as number) * (h[i + k] as number);
    r[k] = acc;
  }
  let K = r.length - 1;
  while (K > 0 && Math.abs(r[K] as number) < 1e-12 * (r[0] as number)) K--;
  return r.slice(0, K + 1);
}

class RefCascade {
  y = 0;
  private readonly c: Float64Array;
  private readonly z = new Float64Array(4);
  constructor(freq: number, sr: number) {
    this.c = new Float64Array(10);
    REF_BUTTER4_Q.forEach((q, s) => {
      const f = new Biquad();
      f.set('lowpass', freq, q, 0, sr);
      this.c.set([f.b0, f.b1, f.b2, f.a1, f.a2], s * 5);
    });
  }
  run(x: number): void {
    const { c, z } = this;
    for (let s = 0; s < 2; s++) {
      const o = s * 5;
      const y = (c[o] as number) * x + (z[2 * s] as number);
      z[2 * s] = (c[o + 1] as number) * x - (c[o + 3] as number) * y + (z[2 * s + 1] as number);
      z[2 * s + 1] = (c[o + 2] as number) * x - (c[o + 4] as number) * y;
      x = y;
    }
    this.y = x;
  }
  settle(v: number): void {
    const { c, z } = this;
    for (let s = 0; s < 2; s++) {
      const o = s * 5;
      z[2 * s + 1] = ((c[o + 2] as number) - (c[o + 4] as number)) * v;
      z[2 * s] = ((c[o + 1] as number) - (c[o + 3] as number)) * v + (z[2 * s + 1] as number);
    }
  }
  clear(): void {
    this.z.fill(0);
  }
  copy(from: RefCascade): void {
    this.z.set(from.z);
  }
}

class RefOctaveUp {
  private readonly size: number;
  private readonly hop: number;
  private readonly win: Float64Array;
  private readonly kernel: Float64Array;
  private readonly raw: Float64Array;
  private readonly rawLen: number;
  private readonly buf: Float64Array;
  private readonly pos: Float64Array;
  private readonly mask: number;
  private readonly rawMask: number;
  private readonly extra: number;
  private t: number;
  private readonly fwd: RefCascade;
  private readonly side: RefCascade;
  private readonly back: RefCascade;
  private readonly fwdOut: Float64Array;
  private readonly rhoIn: Float64Array;
  private readonly fixKind: Uint8Array;
  private readonly fixVal: Float64Array;
  private readonly delta: Float64Array;

  constructor(size: number, kernel: Float64Array, extra: number, start: number, freq: number, sr: number) {
    this.t = start;
    this.size = size;
    this.hop = size / 4;
    this.kernel = kernel;
    this.extra = extra;
    this.win = new Float64Array(size);
    for (let j = 0; j < size; j++) this.win[j] = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (size - 1));
    let len = 1;
    while (len < 2 * size + extra + 4) len <<= 1;
    this.buf = new Float64Array(len);
    this.pos = new Float64Array(len).fill(-1);
    this.mask = len - 1;
    let rawLen = 1;
    while (rawLen < 2 * kernel.length + 2) rawLen <<= 1;
    this.raw = new Float64Array(rawLen * 2);
    this.rawLen = rawLen;
    this.rawMask = rawLen - 1;
    this.fwd = new RefCascade(freq, sr);
    this.side = new RefCascade(freq, sr);
    this.back = new RefCascade(freq, sr);
    this.fwdOut = new Float64Array(rawLen);
    this.rhoIn = new Float64Array(rawLen).fill(-1);
    this.fixKind = new Uint8Array(rawLen);
    this.fixVal = new Float64Array(rawLen);
    this.delta = new Float64Array(kernel.length);
  }

  private inOrder(t: number, count: number, last: number): boolean {
    for (let m = 0; m <= count; m++) if (this.rhoIn[(t - m) & this.rawMask] !== last - m) return false;
    return true;
  }

  private turnStart(t: number, K: number): void {
    const { raw, rawMask, side, back, delta, fwdOut } = this;
    const base = t - K;
    const x = (m: number) => raw[(base + m) & rawMask] as number;
    const x0 = x(0);
    side.settle(2 * x0 - x(REF_PAD));
    for (let k = REF_PAD; k >= 1; k--) side.run(2 * x0 - x(k));
    for (let m = 0; m <= K; m++) {
      side.run(x(m));
      delta[m] = side.y - (fwdOut[(base + m) & rawMask] as number);
    }
    back.clear();
    for (let m = K; m >= 0; m--) {
      const u = (base + m) & rawMask;
      this.fixKind[u] = 1;
      back.run(delta[m] as number);
      this.fixVal[u] = back.y;
    }
  }

  private turnEnd(t: number, K: number): void {
    const { raw, rawMask, fwd, side, back, delta, fwdOut } = this;
    const xl = raw[t & rawMask] as number;
    side.copy(fwd);
    for (let k = 1; k <= REF_PAD; k++) {
      side.run(2 * xl - (raw[(t - k) & rawMask] as number));
      delta[k] = side.y;
    }
    back.settle(delta[REF_PAD] as number);
    for (let k = REF_PAD; k >= 1; k--) back.run(delta[k] as number);
    for (let m = 0; m <= K; m++) {
      const u = (t - m) & rawMask;
      this.fixKind[u] = 2;
      back.run(fwdOut[u] as number);
      this.fixVal[u] = back.y;
    }
  }

  process(x: Float32Array, y: Float32Array, n: number, rho: Float64Array | null = null, turn = 0): void {
    const { size, hop, win, buf, mask, raw, rawLen, rawMask, kernel, pos } = this;
    const K = kernel.length - 1;
    const last = turn > 0 ? Math.floor(turn / hop) : 0;
    const edges = turn > 4 * (K + REF_PAD);
    for (let i = 0; i < n; i++) {
      const t = this.t;
      raw[t & rawMask] = x[i] as number;
      raw[(t & rawMask) + rawLen] = x[i] as number;
      const r0 = rho ? (rho[i] as number) : -1;
      pos[(t + K) & mask] = r0;
      if (edges) {
        this.rhoIn[t & rawMask] = r0;
        this.fwd.run(x[i] as number);
        this.fwdOut[t & rawMask] = this.fwd.y;
        if (r0 === K && this.inOrder(t, K, K)) this.turnStart(t, K);
        else if (r0 === turn - 1 && this.inOrder(t, K + REF_PAD, turn - 1)) this.turnEnd(t, K);
      }
      const c = (t & rawMask) + rawLen - K;
      let v = (kernel[0] as number) * (raw[c] as number);
      for (let k = 1; k <= K; k++) {
        v += (kernel[k] as number) * ((raw[c - k] as number) + (raw[c + k] as number));
      }
      const u = t - K;
      const fix = this.fixKind[u & rawMask];
      if (fix) {
        v = fix === 2 ? (this.fixVal[u & rawMask] as number) : v + (this.fixVal[u & rawMask] as number);
        this.fixKind[u & rawMask] = 0;
      }
      buf[u & mask] = v;
      const tau = u - this.extra - size;
      let acc = 0;
      const r = turn > 0 ? (pos[(tau + K) & mask] as number) : -1;
      if (r >= 0) {
        const kLo = Math.max(0, Math.ceil((r - size + 1) / hop));
        const kHi = Math.min(last, Math.floor(r / hop));
        for (let k = kLo; k <= kHi; k++) {
          const j = r - k * hop;
          acc += (win[j] as number) * (buf[(tau + j) & mask] as number);
        }
        const wLo = Math.max(0, Math.floor((r + turn - size) / hop) + 1);
        for (let k = wLo; k <= last; k++) {
          const j = r + turn - k * hop;
          if (j < size) acc += (win[j] as number) * (buf[(tau + j) & mask] as number);
        }
      } else if (tau >= 0) {
        const kHi = Math.floor(tau / hop);
        const kLo = Math.max(0, Math.floor((tau - size) / hop) + 1);
        for (let k = kLo; k <= kHi; k++) {
          const j = tau - k * hop;
          acc += (win[j] as number) * (buf[(k * hop + 2 * j) & mask] as number);
        }
      }
      y[i] = acc * (2 / 3);
      this.t = t + 1;
    }
  }
}

describe('Sampler hot-path bit-exactness', () => {
  it('unit-ratio integer fast path matches 4-pt Hermite bit-for-bit (mono & stereo, renderAlone & multi-mic)', () => {
    const left = noise(500, 11);
    const right = noise(500, 22);
    const stereoZone: SampleZone = {
      left,
      right,
      root: 60,
      lo: 0,
      hi: 127,
      lovel: 1,
      hivel: 127,
      gain: 0.85,
      loopStart: 0,
      loopEnd: 0,
      rr: 0,
    };
    const monoZone: SampleZone = { ...stereoZone, right: null };

    for (const [label, zone] of [
      ['stereo', stereoZone],
      ['mono', monoZone],
    ] as const) {
      // Single-layer renderAlone (including partial end block and release)
      const spec: SamplerSpec = {
        key: label,
        zones: [zone],
        release: 0.02,
        oneShot: false,
        pitched: false,
        velocityRange: 0,
        attack: 0.002,
      };
      const sampler = new Sampler(SR, spec);
      const frames = 640; // past zone.left.length (500)
      const l = new Float32Array(frames);
      const r = new Float32Array(frames);
      sampler.noteOn(60, 127);
      for (let f = 0; f < frames; f += 128) {
        if (f === 256) sampler.noteOff(60);
        sampler.render(l, r, f, Math.min(frames, f + 128));
      }
      const ref = refRenderZone(zone, {
        frames,
        ratio: 1,
        looped: false,
        releaseAt: 256,
        attack: 0.002,
        release: 0.02,
      });
      expect(sameBytes(l, ref.l), `${label} renderAlone L`).toBe(true);
      expect(sameBytes(r, ref.r), `${label} renderAlone R`).toBe(true);

      // Multi-mic render path (two mics at unit ratio)
      const micSpec: SamplerSpec = {
        ...spec,
        mics: [
          { id: 'close', name: 'Close' },
          { id: 'room', name: 'Room' },
        ],
        zones: [
          { ...zone, mic: 'close' },
          { ...zone, mic: 'room', gain: 0.4 },
        ],
      };
      const kit = new Sampler(SR, micSpec);
      const kl = new Float32Array(frames);
      const kr = new Float32Array(frames);
      kit.noteOn(60, 127);
      for (let f = 0; f < frames; f += 128) {
        if (f === 256) kit.noteOff(60);
        kit.render(kl, kr, f, Math.min(frames, f + 128));
      }
      const expL = ref.l.slice();
      const expR = ref.r.slice();
      refRenderZone(
        { ...zone, gain: 0.4 },
        { frames, ratio: 1, looped: false, releaseAt: 256, attack: 0.002, release: 0.02, l: expL, r: expR },
      );
      expect(sameBytes(kl, expL), `${label} multi-mic L`).toBe(true);
      expect(sameBytes(kr, expR), `${label} multi-mic R`).toBe(true);
    }
  });

  it('general-ratio stereo/mono, pitch bend, and looping crossfade match reference 4-pt Hermite bit-for-bit', () => {
    const left = noise(1000, 33);
    const right = noise(1000, 44);
    const stereoZone: SampleZone = {
      left,
      right,
      root: 60,
      lo: 0,
      hi: 127,
      lovel: 1,
      hivel: 127,
      gain: 0.75,
      loopStart: 200,
      loopEnd: 800,
      rr: 0,
    };
    const monoZone: SampleZone = { ...stereoZone, right: null, loopStart: 0, loopEnd: 0 };

    for (const [label, zone, key, bend] of [
      ['stereo looped transposed', stereoZone, 67, 0.35],
      ['mono non-looped transposed', monoZone, 55, -1.25],
    ] as const) {
      const spec: SamplerSpec = {
        key: label,
        zones: [zone],
        release: 0.03,
        oneShot: false,
        pitched: true,
        velocityRange: 0,
        attack: 0,
      };
      const sampler = new Sampler(SR, spec);
      const bendRaw = Math.round((bend / 2) * 8192);
      const actualBend = (bendRaw / 8192) * 2;
      sampler.pitchBend(bendRaw);
      const frames = 2048;
      const l = new Float32Array(frames);
      const r = new Float32Array(frames);
      sampler.noteOn(key, 127);
      for (let f = 0; f < frames; f += 128) {
        if (f === 1536) sampler.noteOff(key);
        sampler.render(l, r, f, Math.min(frames, f + 128));
      }
      const ref = refRenderZone(zone, {
        frames,
        ratio: 2 ** ((key - 60) / 12),
        looped: true,
        releaseAt: 1536,
        bend: actualBend,
        release: 0.03,
      });
      expect(sameBytes(l, ref.l), `${label} L`).toBe(true);
      expect(sameBytes(r, ref.r), `${label} R`).toBe(true);
    }
  });

  it('muted kit microphone matches gain=0 bit-for-bit and stays phase-locked if unmuted mid-hit', () => {
    const leftA = noise(1024, 51);
    const rightA = noise(1024, 52);
    const leftB = noise(1024, 53);
    const rightB = noise(1024, 54);

    for (const pitched of [false, true]) {
      const mics = [
        { id: 'close', name: 'Close' },
        { id: 'oh', name: 'Overhead' },
      ];
      const spec: SamplerSpec = {
        key: 'kit',
        mics,
        zones: [
          {
            left: leftA,
            right: rightA,
            root: 60,
            lo: 0,
            hi: 127,
            lovel: 1,
            hivel: 127,
            gain: 0.8,
            loopStart: 0,
            loopEnd: 0,
            rr: 0,
            mic: 'close',
          },
          {
            left: leftB,
            right: rightB,
            root: 60,
            lo: 0,
            hi: 127,
            lovel: 1,
            hivel: 127,
            gain: 0.6,
            loopStart: 100,
            loopEnd: 500,
            rr: 0,
            mic: 'oh',
          },
        ],
        release: 0.05,
        oneShot: false,
        pitched,
        velocityRange: 0,
        attack: 0,
      };
      // Kit 1: oh starts muted, unmutes at block 4
      const kit1 = new Sampler(SR, spec, { [micParam('close')]: 0, [micParam('oh')]: MIC_OFF });
      // Kit 2: single-mic spec with only close for blocks 0..3; verify muted oh produces exact 0 contribution
      const closeOnly = new Sampler(
        SR,
        { ...spec, mics: [{ id: 'close', name: 'Close' }], zones: [spec.zones[0] as SampleZone] },
        { [micParam('close')]: 0 },
      );
      const frames = 1024;
      const l1 = new Float32Array(frames);
      const r1 = new Float32Array(frames);
      const l2 = new Float32Array(frames);
      const r2 = new Float32Array(frames);
      const key = pitched ? 65 : 60;
      kit1.noteOn(key, 127);
      closeOnly.noteOn(key, 127);
      for (let f = 0; f < 512; f += 128) {
        kit1.render(l1, r1, f, f + 128);
        closeOnly.render(l2, r2, f, f + 128);
      }
      // First 512 samples while oh is muted: bit-identical to close-only
      expect(sameBytes(l1.subarray(0, 512), l2.subarray(0, 512))).toBe(true);
      expect(sameBytes(r1.subarray(0, 512), r2.subarray(0, 512))).toBe(true);

      // Now unmute oh at frame 512 and verify exact sample position synchronization (ramping up from 0 to 1)
      kit1.update({ [micParam('close')]: 0, [micParam('oh')]: 0 });
      for (let f = 512; f < frames; f += 128) {
        kit1.render(l1, r1, f, f + 128);
        closeOnly.render(l2, r2, f, f + 128);
      }
      // Difference from closeOnly during frames 640..1024 (after ramp) must match oh rendered at full gain from t=0!
      const refOh = refRenderZone(spec.zones[1] as SampleZone, {
        frames,
        ratio: pitched ? 2 ** ((key - 60) / 12) : 1,
        looped: true,
        release: 0.05,
      });
      for (let i = 640; i < frames; i++) {
        const diffL = (l1[i] as number) - (l2[i] as number);
        const diffR = (r1[i] as number) - (r2[i] as number);
        expect(Math.abs(diffL - (refOh.l[i] as number))).toBeLessThan(1e-6);
        expect(Math.abs(diffR - (refOh.r[i] as number))).toBeLessThan(1e-6);
      }
    }
  });

  it('ZoneSet.pick key-bucketing matches linear scan identically across all keys 0..127, velocities, RRs, gaps & mics', () => {
    const mics = [
      { id: 'close', name: 'Close' },
      { id: 'oh', name: 'OH' },
      { id: 'room', name: 'Room' },
    ];
    const micIndex = new Map(mics.map((m, i) => [m.id, i]));
    // Build > 1,000 zones with key gaps (below 24, gaps at 40..43 and 80..85, above 104), 4 velocity layers, 3 RRs, 3 mics
    const zones: SampleZone[] = [];
    let id = 1;
    const keyRanges: [number, number][] = [];
    for (let k = 24; k <= 39; k++) keyRanges.push([k, k]);
    for (let k = 44; k <= 79; k += 2) keyRanges.push([k, k + 1]);
    for (let k = 86; k <= 104; k++) keyRanges.push([k, k]);
    const velRanges: [number, number][] = [
      [1, 31],
      [32, 63],
      [64, 95],
      [96, 127],
    ];
    for (const [lo, hi] of keyRanges) {
      for (const [lovel, hivel] of velRanges) {
        for (let rr = 0; rr < 3; rr++) {
          for (const m of mics) {
            // Encode unique zone id into sample[0] so rendering 1 sample identifies exact chosen zone(s)
            const left = new Float32Array(4);
            left[0] = id++;
            zones.push({
              left,
              right: null,
              root: lo,
              lo,
              hi,
              lovel,
              hivel,
              gain: 1,
              loopStart: 0,
              loopEnd: 0,
              rr,
              mic: m.id,
            });
          }
        }
      }
    }
    expect(zones.length).toBeGreaterThan(1000);

    const spec: SamplerSpec = {
      key: 'big-kit',
      mics,
      zones,
      release: 0.01,
      oneShot: true,
      pitched: false,
      velocityRange: 0,
      attack: 0,
    };
    const sampler = new Sampler(SR, spec);
    const ref = new RefZoneSet(zones, micIndex);
    const vels = [1, 16, 31, 32, 64, 95, 96, 127];

    // Check every MIDI key 0..127 (including below min, inside gaps, exact hits, above max) + fractional & out-of-range
    const keys: number[] = [];
    for (let k = 0; k < 128; k++) keys.push(k);
    keys.push(-5, 60.5, 130);

    const l = new Float32Array(4);
    const r = new Float32Array(4);
    for (const key of keys) {
      for (const vel of vels) {
        // 4 hits per (key, vel) to exercise full round-robin cycling
        for (let hit = 0; hit < 4; hit++) {
          const want = ref.pick(key, vel);
          const wantSum = want.reduce((acc, z) => acc + (z.left[0] as number), 0);
          l.fill(0);
          r.fill(0);
          sampler.allNotesOff(true);
          sampler.noteOn(key, vel);
          sampler.render(l, r, 0, 1);
          expect(l[0], `key=${key} vel=${vel} hit=${hit}`).toBe(wantSum);
        }
      }
    }
  });
});

describe('Shimmer hot-path bit-exactness', () => {
  function makeHost(
    ir: ImpulseResponse,
    opts?: {
      loop?: () => { start: number; end: number } | null;
      songFrame?: () => number;
    },
  ): SpaceHost & { songFrame?(): number; loopRange?(): { start: number; end: number } | null } {
    const prepared = prepareImpulse(ir);
    const cache = new Map<string, PreparedImpulse>();
    return {
      sr: ir.rate,
      impulse(key: string) {
        let p = cache.get(key);
        if (!p) {
          p = prepared;
          cache.set(key, p);
        }
        return p;
      },
      songFrame: opts?.songFrame,
      loopRange: opts?.loop,
    };
  }

  function unitImpulse(len = 256): ImpulseResponse {
    const ll = new Float32Array(len);
    const rr = new Float32Array(len);
    ll[0] = 1;
    rr[0] = 1;
    return { rate: SR, ll, rr, lr: null, rl: null };
  }

  it('cached kernel/windows and lazy generations produce bit-identical output', () => {
    const ir = unitImpulse(256);
    const s1 = new Shimmer(makeHost(ir));
    const s2 = new Shimmer(makeHost(ir));
    // s1 starts at generations=2 (default), then bumps to 4 and resets; s2 starts at 4 directly
    s1.setParams({ generations: 2, feedback: 50, wet: 0, dry: -60, lookahead: 0, lowcut: 20 });
    s1.setParams({ generations: 4, feedback: 50, wet: 0, dry: -60, lookahead: 0, lowcut: 20 });
    s1.reset();
    s2.setParams({ generations: 4, feedback: 50, wet: 0, dry: -60, lookahead: 0, lowcut: 20 });

    const blocks = 160;
    const inL = noise(blocks * BLOCK, 77, 800);
    const inR = noise(blocks * BLOCK, 78, 800);
    const out1L = new Float32Array(blocks * BLOCK);
    const out1R = new Float32Array(blocks * BLOCK);
    const out2L = new Float32Array(blocks * BLOCK);
    const out2R = new Float32Array(blocks * BLOCK);
    const bl1 = new Float32Array(BLOCK);
    const br1 = new Float32Array(BLOCK);
    const bl2 = new Float32Array(BLOCK);
    const br2 = new Float32Array(BLOCK);
    for (let b = 0; b < blocks; b++) {
      bl1.set(inL.subarray(b * BLOCK, (b + 1) * BLOCK));
      br1.set(inR.subarray(b * BLOCK, (b + 1) * BLOCK));
      bl2.set(bl1);
      br2.set(br1);
      s1.process(bl1, br1, BLOCK);
      s2.process(bl2, br2, BLOCK);
      out1L.set(bl1, b * BLOCK);
      out1R.set(br1, b * BLOCK);
      out2L.set(bl2, b * BLOCK);
      out2R.set(br2, b * BLOCK);
    }
    expect(out1L.some((v) => v !== 0)).toBe(true);
    expect(sameBytes(out1L, out2L)).toBe(true);
    expect(sameBytes(out1R, out2R)).toBe(true);
  });

  it('silence bypass (past buf wrap-around) and wake-up match unoptimized reference bit-for-bit', () => {
    const ir = unitImpulse(BLOCK);
    const kernel = refZeroPhaseKernel(7000, SR);
    const stage = 4096 + 256 + kernel.length - 1;
    const shimmer = new Shimmer(makeHost(ir));
    shimmer.setParams({ generations: 1, feedback: 50, cross: 0, wet: 0, dry: -60, lookahead: 0, lowcut: 20 });

    // Reference pipeline for generations=1 with unit impulse:
    // tot = in + gen0_filtered_octUp(in)
    const refOctL = new RefOctaveUp(4096, kernel, 256, 0, 7000, SR);
    const refOctR = new RefOctaveUp(4096 + 256, kernel, 0, 0, 7000, SR);
    const refLp = new Biquad();
    refLp.set('lowpass', 6500, 0.7, 0, SR);
    const refHp = new Biquad();
    refHp.set('highpass', 300, 0.7, 0, SR);
    const refConv0 = new Convolver(prepareImpulse(ir));
    const refConv1 = new Convolver(prepareImpulse(ir));

    // Phase 1: impulse burst (4 blocks)
    // Phase 2: 200 blocks (25,600 frames > buf.length = 16,384!) of exact zeros -> enters silence bypass & wraps ring!
    // Phase 3: second impulse burst + tail (60 blocks)
    const totalBlocks = 4 + 200 + 60;
    const burst1 = noise(4 * BLOCK, 91);
    const burst2 = noise(4 * BLOCK, 92);
    const bl = new Float32Array(BLOCK);
    const br = new Float32Array(BLOCK);
    const curL = new Float32Array(BLOCK);
    const curR = new Float32Array(BLOCK);
    const upL = new Float32Array(BLOCK);
    const upR = new Float32Array(BLOCK);
    const totL = new Float32Array(BLOCK);
    const totR = new Float32Array(BLOCK);
    const refL = new Float32Array(BLOCK);
    const refR = new Float32Array(BLOCK);

    let wokeWithSound = false;
    for (let b = 0; b < totalBlocks; b++) {
      bl.fill(0);
      br.fill(0);
      if (b < 4) {
        bl.set(burst1.subarray(b * BLOCK, (b + 1) * BLOCK));
        br.set(burst1.subarray(b * BLOCK, (b + 1) * BLOCK));
      } else if (b >= 204 && b < 208) {
        const k = b - 204;
        bl.set(burst2.subarray(k * BLOCK, (k + 1) * BLOCK));
        br.set(burst2.subarray(k * BLOCK, (k + 1) * BLOCK));
      }
      refL.set(bl);
      refR.set(br);
      shimmer.process(bl, br, BLOCK);

      // Reference path
      refConv0.process(refL, refR, curL, curR, 0);
      totL.set(curL);
      totR.set(curR);
      refOctL.process(curL, upL, BLOCK, null, 0);
      refOctR.process(curR, upR, BLOCK, null, 0);
      refLp.process(upL, upR, BLOCK);
      refHp.process(upL, upR, BLOCK);
      refConv1.process(upL, upR, curL, curR, 0);
      for (let i = 0; i < BLOCK; i++) {
        curL[i] = (curL[i] as number) * 0.5;
        curR[i] = (curR[i] as number) * 0.5;
        totL[i] = (totL[i] as number) + (curL[i] as number);
        totR[i] = (totR[i] as number) + (curR[i] as number);
      }

      expect(sameBytes(bl, totL), `block ${b} L mismatch`).toBe(true);
      expect(sameBytes(br, totR), `block ${b} R mismatch`).toBe(true);
      // After burst2 finishes at b=208, only the octave-up generation produces sound (proving clean wake-up from silence bypass)
      if (b >= 210 && bl.some((v) => Math.abs(v) > 1e-4)) wokeWithSound = true;
    }
    expect(wokeWithSound).toBe(true);
    void stage;
  });

  it('turn === 0 <-> turn > 0 loop transitions (including turnStart/turnEnd edges and partial posDirty drain) match reference bit-for-bit', () => {
    const ir = unitImpulse(BLOCK);
    const kernel = refZeroPhaseKernel(7000, SR);
    const turnLen = 1024; // > 4 * (K + PAD) so edges = true!
    let currentLoop: { start: number; end: number } | null = null;
    let currentFrame = 0;
    const shimmer = new Shimmer(
      makeHost(ir, {
        loop: () => currentLoop,
        songFrame: () => currentFrame,
      }),
    );
    shimmer.setParams({ generations: 1, feedback: 50, cross: 0, wet: 0, dry: -60, lookahead: 0, lowcut: 20 });

    const refOctL = new RefOctaveUp(4096, kernel, 256, 0, 7000, SR);
    const refOctR = new RefOctaveUp(4096 + 256, kernel, 0, 0, 7000, SR);
    const refLp = new Biquad();
    refLp.set('lowpass', 6500, 0.7, 0, SR);
    const refHp = new Biquad();
    refHp.set('highpass', 300, 0.7, 0, SR);
    const refConv0 = new Convolver(prepareImpulse(ir));
    const refConv1 = new Convolver(prepareImpulse(ir));

    // Schedule:
    // Blocks 0..49: turn = 0 (non-looping fast path)
    // Blocks 50..89: loop active (turn = 1024, edges = true -> triggers turnStart & turnEnd & posDirty!)
    // Blocks 90..99: turn = 0 (partial posDirty drain, < len samples!)
    // Blocks 100..119: loop active again (must preserve unread pos entries from blocks 50..89!)
    // Blocks 120..260: turn = 0 (full posDirty drain past len = 16384 -> returns to fast path!)
    const totalBlocks = 260;
    const sigL = noise(totalBlocks * BLOCK, 101);
    const sigR = noise(totalBlocks * BLOCK, 102);
    const rho = new Float64Array(BLOCK);
    const bl = new Float32Array(BLOCK);
    const br = new Float32Array(BLOCK);
    const curL = new Float32Array(BLOCK);
    const curR = new Float32Array(BLOCK);
    const upL = new Float32Array(BLOCK);
    const upR = new Float32Array(BLOCK);
    const totL = new Float32Array(BLOCK);
    const totR = new Float32Array(BLOCK);
    const refL = new Float32Array(BLOCK);
    const refR = new Float32Array(BLOCK);

    for (let b = 0; b < totalBlocks; b++) {
      const inLoop = (b >= 50 && b < 90) || (b >= 100 && b < 120);
      currentLoop = inLoop ? { start: 0, end: turnLen } : null;
      currentFrame = inLoop ? ((b - 50) * BLOCK) % turnLen : 0;

      bl.set(sigL.subarray(b * BLOCK, (b + 1) * BLOCK));
      br.set(sigR.subarray(b * BLOCK, (b + 1) * BLOCK));
      refL.set(bl);
      refR.set(br);
      shimmer.process(bl, br, BLOCK);

      refConv0.process(refL, refR, curL, curR, 0);
      totL.set(curL);
      totR.set(curR);
      if (inLoop) {
        for (let i = 0; i < BLOCK; i++) rho[i] = (currentFrame + i) % turnLen;
        refOctL.process(curL, upL, BLOCK, rho, turnLen);
        refOctR.process(curR, upR, BLOCK, rho, turnLen);
      } else {
        refOctL.process(curL, upL, BLOCK, null, 0);
        refOctR.process(curR, upR, BLOCK, null, 0);
      }
      refLp.process(upL, upR, BLOCK);
      refHp.process(upL, upR, BLOCK);
      refConv1.process(upL, upR, curL, curR, 0);
      for (let i = 0; i < BLOCK; i++) {
        curL[i] = (curL[i] as number) * 0.5;
        curR[i] = (curR[i] as number) * 0.5;
        totL[i] = (totL[i] as number) + (curL[i] as number);
        totR[i] = (totR[i] as number) + (curR[i] as number);
      }

      expect(sameBytes(bl, totL), `loop transition block ${b} L`).toBe(true);
      expect(sameBytes(br, totR), `loop transition block ${b} R`).toBe(true);
    }
  });
});

describe('FFT & Convolver hot-path bit-exactness', () => {
  it('FFT matches pre-optimization radix-4/2 reference bit-for-bit across even & odd powers of 2 (full and staged)', () => {
    for (let size = 2; size <= 32768; size *= 2) {
      const xRe = noise(size, size + 1);
      const xIm = noise(size, size + 2);
      const re1 = Float64Array.from(xRe);
      const im1 = Float64Array.from(xIm);
      const re2 = Float64Array.from(xRe);
      const im2 = Float64Array.from(xIm);
      const reRef = Float64Array.from(xRe);
      const imRef = Float64Array.from(xIm);

      fft(re1, im1);
      const plan = fftPlan(size);
      for (let s = 0; s < plan.stages; s++) fftStage(plan, s, re2, im2);
      refFft(reRef, imRef);

      expect(sameBytes(re1, reRef), `size=${size} fft re`).toBe(true);
      expect(sameBytes(im1, imRef), `size=${size} fft im`).toBe(true);
      expect(sameBytes(re2, reRef), `size=${size} staged re`).toBe(true);
      expect(sameBytes(im2, imRef), `size=${size} staged im`).toBe(true);

      // Round-trip error < 1e-13
      ifft(re1, im1);
      let err = 0;
      for (let i = 0; i < size; i++) {
        err = Math.max(
          err,
          Math.abs((re1[i] as number) - (xRe[i] as number)),
          Math.abs((im1[i] as number) - (xIm[i] as number)),
        );
      }
      expect(err, `size=${size} round-trip`).toBeLessThan(1e-13);
    }
  });

  it('FFT of unit impulse produces exact flat spectrum (1 + 0i)', () => {
    for (const size of [4, 256, 2048, 32768]) {
      const re = new Float64Array(size);
      const im = new Float64Array(size);
      re[0] = 1;
      fft(re, im);
      for (let k = 0; k < size; k++) {
        expect(re[k]).toBe(1);
        expect(im[k]).toBe(0);
      }
    }
  });

  it('Convolver matches direct Float64 reference for cross === 0 and cross > 0 across all segments and pre/post wrap', () => {
    const len = 50000; // covers head (0..127), 128-seg (128..2175), 1024-seg (2176..32895), 16384-seg (32896..49999)
    const ir4: ImpulseResponse = {
      rate: SR,
      ll: noise(len, 201, 7000),
      rr: noise(len, 202, 7000),
      lr: noise(len, 203, 5000),
      rl: noise(len, 204, 5000),
    };
    const ir2: ImpulseResponse = {
      rate: SR,
      ll: ir4.ll,
      rr: ir4.rr,
      lr: null,
      rl: null,
    };

    const blocks = 600; // 76,800 samples: tests both periods < parts AND periods >= parts wrap-around!
    const n = blocks * BLOCK;
    const xl = noise(BLOCK * 260, 205);
    const xr = noise(BLOCK * 260, 206);

    const runConv = (ir: ImpulseResponse, cross: number) => {
      const conv = new Convolver(prepareImpulse(ir));
      const outL = new Float32Array(n);
      const outR = new Float32Array(n);
      const bl = new Float32Array(BLOCK);
      const br = new Float32Array(BLOCK);
      const ol = new Float32Array(BLOCK);
      const or = new Float32Array(BLOCK);
      for (let b = 0; b < blocks; b++) {
        bl.fill(0);
        br.fill(0);
        if (b * BLOCK < xl.length) {
          bl.set(xl.subarray(b * BLOCK, (b + 1) * BLOCK));
          br.set(xr.subarray(b * BLOCK, (b + 1) * BLOCK));
        }
        conv.process(bl, br, ol, or, cross);
        outL.set(ol, b * BLOCK);
        outR.set(or, b * BLOCK);
      }
      return { outL, outR };
    };

    // cross === 0 on 4-path true-stereo IR must be 100% bit-identical to 2-path IR (lr=rl=null)
    const c4Zero = runConv(ir4, 0);
    const c2Zero = runConv(ir2, 0);
    expect(sameBytes(c4Zero.outL, c2Zero.outL)).toBe(true);
    expect(sameBytes(c4Zero.outR, c2Zero.outR)).toBe(true);

    // Direct Float64 convolution reference check for both cross === 0 and cross === 0.65
    const want = (x: Float32Array, h: Float32Array, t: number) => {
      let acc = 0;
      const lo = Math.max(0, t - x.length + 1);
      const hi = Math.min(h.length - 1, t);
      for (let j = lo; j <= hi; j++) acc += (h[j] as number) * (x[t - j] as number);
      return acc;
    };

    for (const [label, res, cross] of [
      ['cross=0', c4Zero, 0],
      ['cross=0.65', runConv(ir4, 0.65), 0.65],
    ] as const) {
      let maxErr = 0;
      let peak = 0;
      // Sample densely in head (0..255) and strided through all 3 segments
      const taps: number[] = [];
      for (let t = 0; t < 256; t += 7) taps.push(t);
      for (let t = 256; t < n; t += 211) taps.push(t);
      for (const t of taps) {
        const l = want(xl, ir4.ll, t) + (cross !== 0 ? cross * want(xr, ir4.rl as Float32Array, t) : 0);
        const r = want(xr, ir4.rr, t) + (cross !== 0 ? cross * want(xl, ir4.lr as Float32Array, t) : 0);
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
        maxErr = Math.max(maxErr, Math.abs((res.outL[t] as number) - l), Math.abs((res.outR[t] as number) - r));
      }
      expect(peak, label).toBeGreaterThan(1);
      expect(maxErr / peak, label).toBeLessThan(1e-5);
    }
  });

  it('Convolver impulse response lands on exact tap across head, 128, 1024, and 16384 segments', () => {
    const taps = [0, 63, 127, 128, 2175, 2176, 32895, 32896, 40000];
    const len = 41000;
    const ll = new Float32Array(len);
    const rr = new Float32Array(len);
    const lr = new Float32Array(len);
    const rl = new Float32Array(len);
    for (const t of taps) {
      ll[t] = 1;
      rr[t] = 0.5;
      rl[t] = 0.25;
      lr[t] = 0.125;
    }
    const conv = new Convolver(prepareImpulse({ rate: SR, ll, rr, lr, rl }));
    const totalBlocks = Math.ceil(len / BLOCK) + 2;
    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const zeros = new Float32Array(BLOCK);
    const ol = new Float32Array(BLOCK);
    const or = new Float32Array(BLOCK);
    inL[0] = 1;
    inR[0] = 1;
    const outL = new Float32Array(totalBlocks * BLOCK);
    const outR = new Float32Array(totalBlocks * BLOCK);
    const cross = 0.5;
    for (let b = 0; b < totalBlocks; b++) {
      conv.process(b === 0 ? inL : zeros, b === 0 ? inR : zeros, ol, or, cross);
      outL.set(ol, b * BLOCK);
      outR.set(or, b * BLOCK);
    }
    for (const t of taps) {
      expect(outL[t], `tap ${t} L`).toBeCloseTo(1 + cross * 0.25, 5);
      expect(outR[t], `tap ${t} R`).toBeCloseTo(0.5 + cross * 0.125, 5);
    }
  });
});
