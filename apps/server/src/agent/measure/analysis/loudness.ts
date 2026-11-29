/**
 * Integrated loudness alone (BS.1770: K-weighted, 400 ms blocks every 100 ms, gated at −70 LUFS and
 * 10 LU under), for the measurements that compare one version of a sound with another (summed to
 * mono, through a Listen stand-in): the finish's own K-weighting (master.ts `kWeight`), run as the
 * sound streams past in small pieces, so a long song costs one pass and no copies of itself (the full
 * meter reads the true peak too, which costs several times more).
 */
import { Monitor, type MonitorMode } from '@holo/engine';
import { Biquad } from '@holo/engine/dsp';

/** The K-weighting's two sections at a rate, as master.ts works them out (pyloudnorm's). */
function kCoefficients(sr: number): [number[], number[]][] {
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const fc = 1681.974450955533;
  let K = Math.tan((Math.PI * fc) / sr);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf: [number[], number[]] = [
    [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  ];
  const fc2 = 38.13547087602444;
  const Q2 = 0.5003270373238773;
  K = Math.tan((Math.PI * fc2) / sr);
  a0 = 1 + K / Q2 + K * K;
  const high: [number[], number[]] = [
    [1, -2, 1],
    [1, (2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0],
  ];
  return [shelf, high];
}

/** A running integrated-loudness meter for two channels, fed a piece at a time. */
export class KMeter {
  private readonly coef: [number[], number[]][];
  /** Each channel's two sections' state (z1, z2). */
  private readonly z = new Float64Array(8);
  private readonly step: number;
  private acc = 0;
  private count = 0;
  private readonly steps: number[] = [];
  constructor(sr: number) {
    this.coef = kCoefficients(sr);
    this.step = Math.round(0.1 * sr);
  }
  push(l: Float32Array, r: Float32Array, n: number): void {
    const [[b1, a1], [b2, a2]] = this.coef as [[number[], number[]], [number[], number[]]];
    const z = this.z;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let c = 0; c < 2; c++) {
        const x = (c === 0 ? l[i] : r[i]) as number;
        const o = c * 4;
        const y1 = (b1[0] as number) * x + (z[o] as number);
        z[o] = (b1[1] as number) * x - (a1[1] as number) * y1 + (z[o + 1] as number);
        z[o + 1] = (b1[2] as number) * x - (a1[2] as number) * y1;
        const y2 = (b2[0] as number) * y1 + (z[o + 2] as number);
        z[o + 2] = (b2[1] as number) * y1 - (a2[1] as number) * y2 + (z[o + 3] as number);
        z[o + 3] = (b2[2] as number) * y1 - (a2[2] as number) * y2;
        p += y2 * y2;
      }
      this.acc += p;
      if (++this.count === this.step) {
        this.steps.push(this.acc / this.step);
        this.acc = 0;
        this.count = 0;
      }
    }
  }
  /** The integrated loudness so far (LUFS); null for silence. */
  integrated(): number | null {
    const s = this.steps;
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= s.length; i++)
      blocks.push(((s[i] as number) + (s[i + 1] as number) + (s[i + 2] as number) + (s[i + 3] as number)) / 4);
    if (!blocks.length && s.length) blocks.push(s.reduce((a, b) => a + b, 0) / 4);
    const lufs = (v: number) => -0.691 + 10 * Math.log10(Math.max(v, 1e-20));
    const loud = blocks.filter((b) => lufs(b) > -70);
    if (!loud.length) return null;
    const mean = (a: number[]) => a.reduce((p, v) => p + v, 0) / a.length;
    const gate = lufs(mean(loud)) - 10;
    const kept = loud.filter((b) => lufs(b) > gate);
    return lufs(mean(kept.length ? kept : loud));
  }
}

const PIECE = 4096;

/** A sound's integrated loudness (LUFS); null for silence. One channel counts as both sides. */
export function integratedLufs(channels: readonly Float32Array[], sampleRate: number): number | null {
  const l = channels[0];
  if (!l) return null;
  const r = channels[1] ?? l;
  const m = new KMeter(sampleRate);
  for (let at = 0; at < l.length; at += PIECE) {
    const n = Math.min(PIECE, l.length - at);
    m.push(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return m.integrated();
}

/**
 * A sound through a Listen stand-in (`off`: as it is), streamed: its integrated loudness there, and
 * the power of its lows there (under about 250 Hz, from 45 Hz: dB, null when there are none).
 */
export function heardThrough(
  channels: readonly Float32Array[],
  sampleRate: number,
  mode: MonitorMode,
): { lufs: number | null; lows: number | null } {
  const l = channels[0];
  if (!l) return { lufs: null, lows: null };
  const r = channels[1] ?? l;
  const monitor = new Monitor(sampleRate);
  monitor.set(mode);
  const meter = new KMeter(sampleRate);
  const lows = (['lowpass', 'lowpass', 'highpass'] as const).map((kind) => {
    const b = new Biquad();
    b.set(kind, kind === 'highpass' ? 45 : 250, Math.SQRT1_2, 0, sampleRate);
    return b;
  });
  const bl = new Float32Array(PIECE);
  const br = new Float32Array(PIECE);
  let low = 0;
  for (let at = 0; at < l.length; at += PIECE) {
    const n = Math.min(PIECE, l.length - at);
    const a = bl.subarray(0, n);
    const b = br.subarray(0, n);
    a.set(l.subarray(at, at + n));
    b.set(r.subarray(at, at + n));
    monitor.process(a, b, n);
    meter.push(a, b, n);
    for (const f of lows) f.process(a, b, n);
    for (let i = 0; i < n; i++) low += (a[i] as number) ** 2 + (b[i] as number) ** 2;
  }
  return { lufs: meter.integrated(), lows: low > 0 ? 10 * Math.log10(low / (2 * l.length)) : null };
}
