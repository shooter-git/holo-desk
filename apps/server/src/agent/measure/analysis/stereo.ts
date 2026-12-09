/**
 * A recording's stereo picture, for the agent's measurements (not the studio's: the Analyzer draws
 * its own, live): how alike the two sides are (correlation), how loud the sides are against the middle,
 * what summing to mono loses, the balance of left against right, each by octave band and overall, and
 * where the lows are least alike. Measuring only, so it lives with the host's measurements and leaves
 * HO[LO] Engine's code (and its fingerprint) alone.
 *
 * By band, from one complex FFT a frame of L + iR (the two channels at once, split apart again):
 * PL, PR, and C = Re(L·R̄) summed over the band's bins. Correlation is C / √(PL·PR); the middle
 * ((L+R)/2) has (PL+PR+2C)/4, the side ((L−R)/2) (PL+PR−2C)/4; summed to mono and played on both
 * sides, it keeps (PL+PR+2C)/2 of PL+PR. Overall, correlation is the Analyzer's (Σlr / √(Σl²·Σr²)),
 * and the mono loss is the loudness of (L+R)/2 on both sides against the stereo's (BS.1770).
 */
import { OCTAVE_BANDS } from '@holo/engine/analysis';
import { fft } from '@holo/engine/fft';
import { integratedLufs } from './loudness.ts';

export interface StereoBand {
  /** −1 to 1: 1 the same on both sides (mono), 0 unrelated, below 0 out of phase. */
  correlation: number | null;
  /** The side against the middle, dB (−∞ for mono: null when silent). */
  side: number | null;
  /** What summing to mono does to its level, dB (0 for mono, about −3 for unrelated sides). */
  mono: number | null;
}

/** How far the balance reads, dB: a side this much quieter, or silent, has the sound all on the other. */
export const BALANCE_MAX = 60;

export interface StereoReport {
  correlation: number | null;
  side: number | null;
  /** Right against left, dB (positive: the right is louder); ±BALANCE_MAX: all on that side. */
  balance: number | null;
  /** Integrated loudness summed to mono against stereo, LU (negative: mono is quieter). */
  monoLoss: number | null;
  /** By octave band (OCTAVE_BANDS). */
  octaves: StereoBand[];
  /** Below 250 Hz, the 3 seconds whose sides are least alike (while the lows sound): seconds in, and where on the timeline when it's known. */
  lowWorst: { at: number; length: number; correlation: number; tick?: number | null; end?: number | null } | null;
}

const SIZE = 8192;
const HOP = 4096;
const LOW = 250;
const WINDOW_S = 3;

const r2 = (v: number) => Math.round(v * 100) / 100;
const r1 = (v: number) => Math.round(v * 10) / 10;
const db = (ratio: number): number | null => (Number.isFinite(ratio) && ratio > 0 ? r1(10 * Math.log10(ratio)) : null);

/** Each octave band's FFT bins (from, to) at this rate; [0, 0] where it has none. */
function octaveBins(sampleRate: number): [number, number][] {
  const df = sampleRate / SIZE;
  return OCTAVE_BANDS.map((_, i) => {
    const c = 1000 * 2 ** (i - 5);
    const lo = c / Math.SQRT2;
    const hi = c * Math.SQRT2;
    const a = Math.max(1, Math.ceil(lo / df));
    const b = Math.min(SIZE / 2, Math.ceil(hi / df));
    return b > a && lo < sampleRate / 2 ? [a, b] : [0, 0];
  });
}

function band(pl: number, pr: number, c: number, floor: number): StereoBand {
  const sum = pl + pr;
  if (sum <= floor) return { correlation: null, side: null, mono: null };
  const mid = (sum + 2 * c) / 4;
  const side = (sum - 2 * c) / 4;
  return {
    correlation: r2(Math.max(-1, Math.min(1, c / Math.sqrt(Math.max(pl * pr, 1e-30))))),
    side: side <= sum * 1e-7 ? null : db(side / Math.max(mid, 1e-30)),
    mono: db(Math.max((sum + 2 * c) / 2, sum * 1e-7) / sum),
  };
}

/**
 * The stereo picture of two channels; null for one channel (a mono recording has none), or for
 * silence. `range` limits it to frames from–to.
 */
export function measureStereo(channels: readonly Float32Array[], sampleRate: number): StereoReport | null {
  const [l, r] = channels;
  if (!l || !r) return null;
  const n = Math.min(l.length, r.length);
  // overall, in time: the Analyzer's correlation, the balance, the side against the middle
  let ll = 0;
  let rr = 0;
  let lr = 0;
  for (let i = 0; i < n; i++) {
    const a = l[i] as number;
    const b = r[i] as number;
    ll += a * a;
    rr += b * b;
    lr += a * b;
  }
  if (ll + rr < 1e-9) return null;
  const correlation = ll > 0 && rr > 0 ? r2(lr / Math.sqrt(ll * rr)) : null;
  // (a side silent, or as good as, reads as far over as the reading goes: all on the other side)
  const least = (ll + rr) * 10 ** (-BALANCE_MAX / 10);
  const balance = r1(
    Math.max(-BALANCE_MAX, Math.min(BALANCE_MAX, 10 * Math.log10(Math.max(rr, least) / Math.max(ll, least)))),
  );
  const midAll = (ll + rr + 2 * lr) / 4;
  const sideAll = (ll + rr - 2 * lr) / 4;
  const side = sideAll <= (ll + rr) * 1e-7 ? null : db(sideAll / Math.max(midAll, 1e-30));
  // summed to mono, on both sides, against stereo (as streaming and a phone's speaker would)
  const m = new Float32Array(n);
  for (let i = 0; i < n; i++) m[i] = ((l[i] as number) + (r[i] as number)) / 2;
  const stereo = integratedLufs([l.subarray(0, n), r.subarray(0, n)], sampleRate);
  const mono = integratedLufs([m, m], sampleRate);
  const monoLoss = stereo !== null && mono !== null ? r1(mono - stereo) : stereo !== null ? -99 : null;

  // by band, a frame at a time
  const bins = octaveBins(sampleRate);
  const lowBin = Math.ceil(LOW / (sampleRate / SIZE));
  const w = new Float64Array(SIZE);
  for (let i = 0; i < SIZE; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const pl = new Float64Array(bins.length);
  const pr = new Float64Array(bins.length);
  const cc = new Float64Array(bins.length);
  const lows: [number, number, number][] = [];
  const last = Math.max(0, n - SIZE);
  for (let at = 0; at <= last; at += HOP) {
    for (let i = 0; i < SIZE; i++) {
      const j = at + i;
      const g = w[i] as number;
      re[i] = j < n ? (l[j] as number) * g : 0;
      im[i] = j < n ? (r[j] as number) * g : 0;
    }
    fft(re, im);
    let lowL = 0;
    let lowR = 0;
    let lowC = 0;
    const each = (k: number): [number, number, number] => {
      // split X = FFT(l + ir) into L and R: L = (X[k] + X̄[N−k]) / 2, R = (X[k] − X̄[N−k]) / 2i
      const j = (SIZE - k) % SIZE;
      const ar = re[k] as number;
      const ai = im[k] as number;
      const br = re[j] as number;
      const bi = im[j] as number;
      const lre = (ar + br) / 2;
      const lim = (ai - bi) / 2;
      const rre = (ai + bi) / 2;
      const rim = (br - ar) / 2;
      return [lre * lre + lim * lim, rre * rre + rim * rim, lre * rre + lim * rim];
    };
    for (let b = 0; b < bins.length; b++) {
      const [lo, hi] = bins[b] as [number, number];
      for (let k = lo; k < hi; k++) {
        const [a, c2, x] = each(k);
        pl[b] = (pl[b] as number) + a;
        pr[b] = (pr[b] as number) + c2;
        cc[b] = (cc[b] as number) + x;
      }
    }
    for (let k = 1; k < lowBin; k++) {
      const [a, c2, x] = each(k);
      lowL += a;
      lowR += c2;
      lowC += x;
    }
    lows.push([lowL, lowR, lowC]);
    if (n <= SIZE) break;
  }
  const total = [...pl, ...pr].reduce((s, v) => s + v, 0);
  const floor = total * 1e-9;
  const octaves = bins.map((_, b) => band(pl[b] as number, pr[b] as number, cc[b] as number, floor));

  // the lows' least alike 3 seconds, among those where the lows are within 30 dB of their loudest
  let lowWorst: StereoReport['lowWorst'] = null;
  const per = Math.max(1, Math.round((WINDOW_S * sampleRate) / HOP));
  if (lows.length >= per) {
    const sums: [number, number, number][] = [];
    for (let i = 0; i + per <= lows.length; i++) {
      let a = 0;
      let b = 0;
      let c = 0;
      for (let k = i; k < i + per; k++) {
        const v = lows[k] as [number, number, number];
        a += v[0];
        b += v[1];
        c += v[2];
      }
      sums.push([a, b, c]);
    }
    const loudest = Math.max(...sums.map((s) => s[0] + s[1]));
    let worst = Number.POSITIVE_INFINITY;
    let where = -1;
    sums.forEach(([a, b, c], i) => {
      if (a + b < loudest * 1e-3 || a <= 0 || b <= 0) return;
      const k = c / Math.sqrt(a * b);
      if (k < worst) {
        worst = k;
        where = i;
      }
    });
    if (where >= 0 && loudest > floor)
      lowWorst = {
        at: r1((where * HOP) / sampleRate),
        length: r1((per * HOP + SIZE - HOP) / sampleRate),
        correlation: r2(worst),
      };
  }
  return { correlation, side, balance, monoLoss, octaves, lowWorst };
}
