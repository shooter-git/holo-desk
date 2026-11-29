/**
 * Clipper: peaks cut off at a ceiling, at once, with no attack or release to pump: what mastering
 * engineers put before a limiter so it has less to do and the loudness costs less punch. Softness
 * rounds the corner (from a hard clip at 0 % to a gentle curve that starts well below the ceiling at
 * 100 %); oversampling runs the clip at two or four times the rate, so the overtones it makes above
 * hearing are filtered off instead of folding back down. Oversampled, what comes out can pass the
 * ceiling: a fraction of a dB on low notes, more on high notes clipped hard (the clipped wave's own
 * fundamental is larger than the clip). A limiter after it catches that, as a mastering chain has.
 */
import { paramValue } from '@holo/session';
import { dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { Twice } from './oversample.ts';

/**
 * The clip's curve: `x` through a ceiling of `ceiling` (linear), its corner rounded by `soft` (0–1):
 * straight up to ceiling × (1 − soft), then a tanh that reaches the ceiling and never passes it.
 */
export function clipCurve(x: number, ceiling: number, soft: number): number {
  const a = Math.abs(x);
  const knee = ceiling * (1 - soft);
  if (a <= knee) return x;
  if (soft <= 0) return x < 0 ? -ceiling : ceiling;
  const room = ceiling - knee;
  return (x < 0 ? -1 : 1) * (knee + room * Math.tanh((a - knee) / room));
}

/**
 * How many frames the half-band filters hold the sound back (2.2 at 2×, 3.3 at 4×, measured, the same
 * across the band), as whole frames for the mixer to make up.
 */
export const CLIPPER_LATENCY = [0, 2, 3] as const;

export class Clipper implements Effect {
  gr = 0;
  private drive = 1;
  private ceiling = dbToGain(-1);
  private soft = 0.3;
  private times = 1;
  private out = 1;
  private readonly outer = [new Twice(), new Twice()];
  private readonly inner = [new Twice(), new Twice()];
  constructor(_host: Host) {}
  get latency(): number {
    return CLIPPER_LATENCY[this.times] ?? 0;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('clipper', p, id);
    this.drive = dbToGain(v('drive'));
    this.ceiling = dbToGain(v('ceiling'));
    this.soft = v('softness') / 100;
    const times = Math.round(v('oversample'));
    if (times !== this.times) for (const t of [...this.outer, ...this.inner]) t.reset();
    this.times = times;
    this.out = dbToGain(v('output'));
  }
  /** One sample through the clip at the rate asked, on channel `c`. */
  private clip(x: number, c: number): number {
    const { ceiling, soft } = this;
    if (this.times === 0) return clipCurve(x, ceiling, soft);
    const outer = this.outer[c] as Twice;
    outer.up(x);
    const a = outer.a;
    const b = outer.b;
    if (this.times === 1) return outer.down(clipCurve(a, ceiling, soft), clipCurve(b, ceiling, soft));
    const inner = this.inner[c] as Twice;
    inner.up(a);
    const a2 = inner.down(clipCurve(inner.a, ceiling, soft), clipCurve(inner.b, ceiling, soft));
    inner.up(b);
    const b2 = inner.down(clipCurve(inner.a, ceiling, soft), clipCurve(inner.b, ceiling, soft));
    return outer.down(a2, b2);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { drive, out } = this;
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const a = (l[i] as number) * drive;
      const b = (r[i] as number) * drive;
      peak = Math.max(peak, Math.abs(a), Math.abs(b));
      l[i] = this.clip(a, 0) * out;
      r[i] = this.clip(b, 1) * out;
    }
    // how far the loudest peak was taken down (dB, ≤ 0): what the meters and `measure` read
    const kept = Math.abs(clipCurve(peak, this.ceiling, this.soft));
    this.gr = peak > 0 && kept < peak ? 20 * Math.log10(kept / peak) : 0;
  }
  reset(): void {
    for (const t of [...this.outer, ...this.inner]) t.reset();
    this.gr = 0;
  }
}
