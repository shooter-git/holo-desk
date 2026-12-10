/**
 * Curve Shaper: the sound through a curve you bend, like an amplifier pushed past what it takes but
 * with a hand on which part of the wave gives. There are no attack or release times: each sample
 * goes through the same curve.
 *
 * In order: Drive (the level into the curve); Detail lifts the quiet parts (as much as 6 dB at the
 * bottom, nothing near the top: an upward compression with no times, a little third harmonic);
 * Peaks rounds the loud ones off toward a ceiling Hardness sets (soft, giving at about −3 dBFS, to
 * hard, at about −10: a third harmonic); Top and Bottom round each half of the wave on its own (the
 * second harmonic; both alike cancel back to a third); then the output. The curve runs at twice the
 * rate, and only what it changes is added back to the sound, so with Detail, Peaks, Top and Bottom
 * at 0 the sound comes out as it went in (but for Drive and Output), sample for sample.
 */
import { paramValue } from '@holo/session';
import { clipCurve } from './clipper.ts';
import { dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** Frames Curve Shaper holds the sound back (none in Low Latency Mode). */
export const SHAPER_LATENCY = LINEAR_TWICE_LATENCY;
/** Where Detail's lift gives way (linear: −20 dBFS), and its most (×2: 6 dB). */
const DETAIL_KNEE = 0.1;
const DETAIL_MOST = 1;
/** How hard Top and Bottom round their half at most (a full-scale peak comes out at half). */
const ROUND_MOST = 1;

/** The curve's settings, worked out from the plugin's. */
export interface ShaperCurve {
  drive: number;
  detail: number;
  peaks: number;
  ceiling: number;
  soft: number;
  top: number;
  bottom: number;
}

export function shaperCurve(p: Record<string, number>): ShaperCurve {
  const v = (id: string) => paramValue('shaper', p, id);
  const hard = v('hardness') / 100;
  return {
    drive: dbToGain(v('drive')),
    detail: (DETAIL_MOST * v('detail')) / 100,
    peaks: v('peaks') / 100,
    ceiling: dbToGain(-3 - 7 * hard),
    soft: 0.9 - 0.7 * hard,
    top: (ROUND_MOST * v('top')) / 100,
    bottom: (ROUND_MOST * v('bottom')) / 100,
  };
}

/** One sample (after Drive) through the curve. */
export function shapeSample(x: number, c: ShaperCurve): number {
  let y = x;
  if (c.detail > 0) {
    const k = y / DETAIL_KNEE;
    y *= 1 + c.detail / (1 + k * k);
  }
  if (c.peaks > 0) y += c.peaks * (clipCurve(y, c.ceiling, c.soft) - y);
  if (y > 0 && c.top > 0) y /= 1 + c.top * y;
  else if (y < 0 && c.bottom > 0) y /= 1 - c.bottom * y;
  return y;
}

export class CurveShaper implements Effect {
  gr = 0;
  private curve: ShaperCurve = shaperCurve({});
  private output = 1;
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  /** In Low Latency Mode: the all-pass oversampler, and the sound through the same filters. */
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  /** The sound after Drive, held back as long as what the curve adds. */
  private readonly dryL = new Float32Array(SHAPER_LATENCY);
  private readonly dryR = new Float32Array(SHAPER_LATENCY);
  private at = 0;
  /** What's added is centered (Top and Bottom apart put an offset in it). */
  private dcR = 0.9995;
  private xl = 0;
  private yl = 0;
  private xr = 0;
  private yr = 0;
  private driveNow = Number.NaN;
  private outputNow = 1;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    this.dcR = 1 - (2 * Math.PI * 5) / host.sr;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : SHAPER_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    this.curve = shaperCurve(p);
    this.output = dbToGain(paramValue('shaper', p, 'output'));
    if (Number.isNaN(this.driveNow)) {
      this.driveNow = this.curve.drive;
      this.outputNow = this.output;
    }
  }
  /** What the curve adds to one sample. */
  private add(x: number): number {
    return shapeSample(x, this.curve) - x;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    const live = this.host.lowLatency;
    const c = this.curve;
    const g0 = this.driveNow;
    const o0 = this.outputNow;
    const dg = (c.drive - g0) / n;
    const dout = (this.output - o0) / n;
    const [tl, tr] = (live ? this.quick : this.twice) as [LinearTwice | Twice, LinearTwice | Twice];
    const [ql, qr] = this.quickDry as [Twice, Twice];
    const { dryL, dryR, dcR } = this;
    const L = SHAPER_LATENCY;
    let { xl, yl, xr, yr, at } = this;
    let peak = 0;
    let kept = 0;
    for (let i = 0; i < n; i++) {
      const g = g0 + dg * (i + 1);
      const ul = (l[i] as number) * g;
      const ur = (r[i] as number) * g;
      tl.up(ul);
      const al = tl.down(this.add(tl.a), this.add(tl.b));
      tr.up(ur);
      const ar = tr.down(this.add(tr.a), this.add(tr.b));
      // (centered: the added part alone, so a sound the curve leaves alone stays exactly itself)
      yl = al - xl + dcR * yl;
      xl = al;
      yr = ar - xr + dcR * yr;
      xr = ar;
      let dl = ul;
      let dr = ur;
      if (live) {
        ql.up(ul);
        dl = ql.down(ql.a, ql.b);
        qr.up(ur);
        dr = qr.down(qr.a, qr.b);
      } else {
        dl = dryL[at] as number;
        dr = dryR[at] as number;
        dryL[at] = ul;
        dryR[at] = ur;
        at = at + 1 === L ? 0 : at + 1;
      }
      const m = Math.max(Math.abs(ul), Math.abs(ur));
      if (m > peak) {
        peak = m;
        kept = Math.abs(shapeSample(ul, c)) > Math.abs(shapeSample(ur, c)) ? shapeSample(ul, c) : shapeSample(ur, c);
      }
      const out = o0 + dout * (i + 1);
      l[i] = (dl + yl) * out;
      r[i] = (dr + yr) * out;
    }
    this.xl = xl;
    this.yl = Math.abs(yl) < 1e-20 ? 0 : yl;
    this.xr = xr;
    this.yr = Math.abs(yr) < 1e-20 ? 0 : yr;
    this.at = at;
    this.driveNow = c.drive;
    this.outputNow = this.output;
    // how far the curve takes the loudest peak down (dB, ≤ 0): what the meters and `measure` read
    const k = Math.abs(kept);
    this.gr = peak > 1e-9 && k < peak ? 20 * Math.log10(k / peak) : 0;
  }
  reset(): void {
    for (const t of [...this.twice, ...this.quick, ...this.quickDry]) t.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.xl = this.yl = this.xr = this.yr = 0;
    this.at = 0;
    this.gr = 0;
    this.driveNow = this.curve.drive;
    this.outputNow = this.output;
  }
}
