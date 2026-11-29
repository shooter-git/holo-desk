/** Small DSP building blocks for the audio thread. Nothing here allocates while audio runs. */

export const dbToGain = (db: number): number => (db <= -144 ? 0 : 10 ** (db / 20));
export const gainToDb = (g: number): number => (g <= 1e-9 ? -180 : 20 * Math.log10(g));

/** A one-pole smoother for parameters, so a moved fader never clicks. */
export class Smooth {
  // (numbers written per sample are declared with a value: made by a later assignment, V8 keeps them boxed)
  value = 0;
  target = 0;
  private coef: number;
  constructor(value: number, sr: number, ms = 20) {
    this.value = value;
    this.target = value;
    this.coef = Math.exp(-1 / ((ms / 1000) * sr));
  }
  set(target: number, immediate = false): void {
    this.target = target;
    if (immediate) this.value = target;
  }
  next(): number {
    this.value = this.target + (this.value - this.target) * this.coef;
    return this.value;
  }
  /** As next(), leaving the result in `value`: a call that returns a double allocates when it isn't inlined. */
  step(): void {
    this.value = this.target + (this.value - this.target) * this.coef;
  }
  get settled(): boolean {
    return Math.abs(this.value - this.target) < 1e-6;
  }
  /**
   * Come to rest: a step from here leaves the value exactly where it is (at its target, or the last
   * rounding short of it, where it stays for good), so whoever uses it may take the one number for
   * every frame and skip the steps.
   */
  get still(): boolean {
    return this.target + (this.value - this.target) * this.coef === this.value;
  }
  /**
   * For a gain a sample is multiplied by: once it's within the smallest numbers of its target, it's
   * there. On its way to 0 it would otherwise stay at the smallest number there is for good (a
   * strip panned hard to one side, a fader at the bottom), which multiplies to the same zero in the
   * sound, sign and all, at many times the cost on some processors.
   */
  land(): void {
    const d = this.value - this.target;
    if (d !== 0 && d < 1e-300 && d > -1e-300) this.value = this.target;
  }
}

export type BiquadKind = 'lowpass' | 'highpass' | 'bandpass' | 'peak' | 'lowshelf' | 'highshelf' | 'notch' | 'allpass';

/** RBJ-cookbook biquad, transposed direct form II, stereo. */
export class Biquad {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  /** The last sample run() made. */
  y = 0;
  private zl1 = 0;
  private zl2 = 0;
  private zr1 = 0;
  private zr2 = 0;

  set(kind: BiquadKind, freq: number, q: number, gainDb: number, sr: number): void {
    const f = Math.min(Math.max(freq, 5), sr * 0.49);
    const w = (2 * Math.PI * f) / sr;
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
      case 'allpass':
        b0 = 1 - alpha;
        b1 = -2 * cos;
        b2 = 1 + alpha;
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
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  process(l: Float32Array, r: Float32Array, n: number): void {
    const { b0, b1, b2, a1, a2 } = this;
    let zl1 = this.zl1;
    let zl2 = this.zl2;
    let zr1 = this.zr1;
    let zr2 = this.zr2;
    for (let i = 0; i < n; i++) {
      const xl = l[i] as number;
      const yl = b0 * xl + zl1;
      zl1 = b1 * xl - a1 * yl + zl2;
      zl2 = b2 * xl - a2 * yl;
      l[i] = yl;
      const xr = r[i] as number;
      const yr = b0 * xr + zr1;
      zr1 = b1 * xr - a1 * yr + zr2;
      zr2 = b2 * xr - a2 * yr;
      r[i] = yr;
    }
    // flush denormals
    this.zl1 = Math.abs(zl1) < 1e-20 ? 0 : zl1;
    this.zl2 = Math.abs(zl2) < 1e-20 ? 0 : zl2;
    this.zr1 = Math.abs(zr1) < 1e-20 ? 0 : zr1;
    this.zr2 = Math.abs(zr2) < 1e-20 ? 0 : zr2;
  }

  /** One channel in place, on the left channel's state (a band on the middle or the side of a stereo pair). */
  processOne(x: Float32Array, n: number): void {
    const { b0, b1, b2, a1, a2 } = this;
    let z1 = this.zl1;
    let z2 = this.zl2;
    for (let i = 0; i < n; i++) {
      const v = x[i] as number;
      const y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      x[i] = y;
    }
    this.zl1 = Math.abs(z1) < 1e-20 ? 0 : z1;
    this.zl2 = Math.abs(z2) < 1e-20 ? 0 : z2;
  }

  /** One sample, mono (for filters inside a voice). */
  tick(x: number): number {
    const y = this.b0 * x + this.zl1;
    this.zl1 = this.b1 * x - this.a1 * y + this.zl2;
    this.zl2 = this.b2 * x - this.a2 * y;
    return y;
  }

  /** As tick(), the result left in `y` (the same arithmetic): per sample, a returned double is boxed unless inlined. */
  run(x: number): void {
    const y = this.b0 * x + this.zl1;
    this.zl1 = this.b1 * x - this.a1 * y + this.zl2;
    this.zl2 = this.b2 * x - this.a2 * y;
    this.y = y;
  }

  reset(): void {
    this.zl1 = this.zl2 = this.zr1 = this.zr2 = 0;
  }
}

/**
 * Zavalishin's topology-preserving state-variable filter: stays stable while its cutoff moves every
 * sample, so it suits synth voices.
 */
export class Svf {
  private ic1 = 0;
  private ic2 = 0;
  lp = 0;
  bp = 0;
  hp = 0;
  run(x: number, cutoff: number, res: number, sr: number): number {
    const g = Math.tan((Math.PI * Math.min(cutoff, sr * 0.45)) / sr);
    const k = 2 - 2 * Math.min(res, 0.98);
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v3 = x - this.ic2;
    const v1 = a1 * this.ic1 + a2 * v3;
    const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - k * v1 - v2;
    return v2;
  }
  reset(): void {
    this.ic1 = this.ic2 = 0;
  }
}

/** A fast, seeded noise source (xorshift), −1..1. */
export class Noise {
  private s = 1;
  constructor(seed = 22222) {
    this.s = seed | 0 || 1;
  }
  next(): number {
    let s = this.s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.s = s;
    return (s | 0) / 2147483648;
  }
  /** The last draw step() made. */
  value = 0;
  /** As next(), the draw left in `value` (a voice reads it once a sample: no boxed return). */
  step(): void {
    let s = this.s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.s = s;
    this.value = (s | 0) / 2147483648;
  }
}

/** Four-point, third-order Hermite interpolation. */
export function hermite(xm1: number, x0: number, x1: number, x2: number, t: number): number {
  const c = (x1 - xm1) * 0.5;
  const v = x0 - x1;
  const w = c + v;
  const a = w + v + (x2 - x0) * 0.5;
  const b = w + a;
  return ((a * t - b) * t + c) * t + x0;
}
