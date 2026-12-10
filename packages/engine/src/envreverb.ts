/**
 * Envelope Reverb: a reverb whose loudness over time is an envelope you draw. It waits out the
 * pre-delay, swells over Attack, falls to Sustain over Decay, stays there through Hold, dies away
 * over Release, and then stops: gated drums, reverse swells and short bright rooms come from the
 * shape alone.
 *
 * How: each side's sound goes into a long delay line. Comb groups, one to seven by Density, each
 * listen to it through five taps: one at the pre-delay and one at each of the envelope's corners,
 * rounded to whole turns of the group's comb. A group is two feedback combs in a row (feedback 63/64),
 * which answer an impulse with a ramp, (k + 1)·(63/64)^k at the k-th turn; each tap starts a ramp of
 * its own, and the taps' gains, worked out from the envelope, bend the sum into it: up to 1 at the end
 * of the attack, down to the sustain level, flat, then down to nothing a turn after the release, where
 * the ramps cancel. The groups' combs differ in length, so their turns interleave into a dense tail.
 * The sum goes through a high cut (two poles, 3 dB down at its frequency), a crossover (the lows at
 * Low Level, the highs in opposite polarity) and four allpasses (longer with Spread, a little
 * different on each side), and comes out at Wet over the square root of the groups. Dry Delay holds
 * the dry sound back.
 *
 * A song may give its own comb lengths (`settings.combs`: up to seven, in frames at 48 kHz, comma
 * separated) and allpass lengths (`settings.allpass`: four for the left and four for the right, in
 * ms at a Spread of 100%), in place of the ones below.
 */
import { paramValue } from '@holo/session';
import { dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

const flushDenormal = (s: number) => (s > -1e-20 && s < 1e-20 ? 0 : s);

/** The combs' lengths (frames at 48 kHz), the groups taken in this order as Density rises. */
export const ENV_COMBS = [937, 1171, 1049, 1453, 1559, 1259, 1019];
/** The allpasses' lengths (ms at a Spread of 100%): the left side's four, then the right's. */
export const ENV_ALLPASSES = [1.3, 6.1, 18.3, 8.9, 1.4, 6.4, 17.7, 9.6];
const FEEDBACK = 63 / 64;
const AP_GAIN = 0.7;
/** The longest comb (frames at 48 kHz) and allpass (ms) a song may ask for. */
const MAX_COMB = 2047;
const MAX_AP_MS = 30;
/** A two-pole, critically damped filter 3 dB down at its frequency: √2 − 1 to four places, and twice its root. */
const Q_B = 0.4142;
const Q_A = 1.2872;

/** Frames for `ms` at `sr`, worked out in single precision so a whole number of milliseconds lands on a whole frame. */
const framesOf = (ms: number, sr: number) => Math.trunc(Math.fround(Math.fround(ms * Math.fround(0.001)) * sr));

/** The comb groups' lengths at `sr`, from the song's own list if it has one. */
export function envCombs(settings: Record<string, string> | undefined, sr: number): number[] {
  const given = (settings?.combs ?? '')
    .split(',')
    .map((s) => Math.round(Number(s)))
    .filter((x) => Number.isFinite(x) && x >= 1);
  const list = given.length ? given.slice(0, 7) : ENV_COMBS;
  return list.map((d) => Math.max(1, Math.min(MAX_COMB, d)) * (sr / 48000)).map((d) => Math.max(1, Math.round(d)));
}

function envAllpasses(settings: Record<string, string> | undefined): number[] {
  const given = (settings?.allpass ?? '')
    .split(/[,/ ]+/)
    .map(Number)
    .filter((x) => Number.isFinite(x) && x > 0);
  return given.length === 8 ? given.map((ms) => Math.min(MAX_AP_MS, ms)) : ENV_ALLPASSES;
}

/** One comb group: its comb length, and its five taps' delays (frames) and gains. */
export interface EnvGroup {
  comb: number;
  taps: number[];
  gains: number[];
}

/**
 * The comb groups an Envelope Reverb's settings make: how many (Density), and for each its taps,
 * placed at the pre-delay and the envelope's corners and weighted to draw the envelope.
 */
export function envGroups(params: Record<string, number>, sr: number, settings?: Record<string, string>): EnvGroup[] {
  const v = (id: string) => paramValue('envreverb', params, id);
  const combs = envCombs(settings, sr);
  const count = Math.min(combs.length, Math.trunc((v('density') / 100) * 6 + 1));
  const sustain = v('sustain') / 100;
  const pre = framesOf(v('predelay'), sr) + 1;
  // each corner's distance from the last, in frames
  const attack = v('attack') * 0.001 * sr;
  const decay = v('decay') * 0.001 * sr;
  const hold = v('hold') * 0.001 * sr;
  const release = sr * (0.001 * v('release'));
  const out: EnvGroup[] = [];
  const pw = (k: number) => FEEDBACK ** k;
  for (let i = 0; i < count; i++) {
    const d = combs[i] as number;
    // the corners in whole turns of this comb (each at least one turn after the last)
    const turns = (frames: number) => Math.max(1, Math.trunc(frames / d));
    const k1 = turns(attack);
    const k2 = k1 + turns(decay);
    const k3 = k2 + turns(hold);
    const k4 = k3 + turns(release);
    // ramps starting at turn 0, k1 + 1, k2 + 1, k3 + 1 and k4 + 1: the first reaches 1 at k1, the second
    // bends the sum to the sustain level by k2, the third holds it through k3, the fourth brings it to
    // nothing at k4 and the fifth keeps it there
    const g0 = 1 / (pw(k1) * (k1 + 1));
    const g1 = (sustain - (k2 + 1) * g0 * pw(k2)) / (pw(k2 - k1 - 1) * (k2 - k1));
    const g2 = (sustain - (k3 + 1) * g0 * pw(k3) - (k3 - k1) * g1 * pw(k3 - k1 - 1)) / (pw(k3 - k2 - 1) * (k3 - k2));
    const g3 =
      (0 - (k4 + 1) * g0 * pw(k4) - (k4 - k1) * g1 * pw(k4 - k1 - 1) - (k4 - k2) * g2 * pw(k4 - k2 - 1)) /
      (pw(k4 - k3 - 1) * (k4 - k3));
    const g4 =
      0 -
      (k4 + 2) * g0 * pw(k4 + 1) -
      (k4 + 1 - k1) * g1 * pw(k4 - k1) -
      (k4 + 1 - k2) * g2 * pw(k4 - k2) -
      (k4 + 1 - k3) * g3 * pw(k4 - k3);
    out.push({
      comb: d,
      taps: [pre, d * (k1 + 1) + pre, d * (k2 + 1) + pre, d * (k3 + 1) + pre, d * (k4 + 1) + pre],
      gains: [g0, g1, g2, g3, g4],
    });
  }
  return out;
}

/** A two-pole low-pass's coefficients (v = c0·x − c1·v1 − c2·v2, out v + 2·v1 + v2) and the matching high-pass's. */
function twoPole(f: number, sr: number): { lp: number[]; hp: number[] } {
  const w = (f * Math.PI) / sr;
  const k = Math.cos(w) / Math.sin(w);
  const a = k * Q_A;
  const b = k * Q_B * k;
  const kk = k * k;
  const n1 = 1 / (1 + a + b);
  const n2 = 1 / (a + Q_B + kk);
  return {
    lp: [n1, (1 - b + (1 - b)) * n1, (b + (1 - a)) * n1],
    hp: [kk * n2, (Q_B - kk + (Q_B - kk)) * n2, (kk + (Q_B - a)) * n2],
  };
}

const pow2 = (n: number) => {
  let s = 16;
  while (s < n) s <<= 1;
  return s;
};

export class EnvelopeReverb implements Effect {
  gr = 0;
  private readonly host: Host;
  private readonly main: Float32Array[];
  private readonly mainMask: number;
  /** Each side's combs: group g's first comb at 2g, its second at 2g + 1. */
  private readonly combs: Float32Array[][];
  private readonly combMask: number;
  private readonly aps: Float32Array[][];
  private readonly apMask: number;
  private w = 0;
  private groups = 0;
  private readonly combLen = new Int32Array(7);
  private readonly taps = new Int32Array(35);
  private readonly gains = new Float64Array(35);
  /** Allpass lengths: the left side's four, then the right's. */
  private readonly apLen = new Int32Array(8);
  private hc = [1, 0, 0];
  private lp = [1, 0, 0];
  private hp = [0, 0, 0];
  private low = 1;
  private wet = 0.5;
  private dry = 1;
  private dryFrames = 0;
  /** Each side's filter memories: high cut, lows, highs (two each). */
  private readonly st = new Float64Array(12);
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    const size = pow2(Math.ceil(sr * 5.1));
    this.mainMask = size - 1;
    this.main = [new Float32Array(size), new Float32Array(size)];
    const comb = pow2(Math.ceil(MAX_COMB * (sr / 48000)) + 2);
    this.combMask = comb - 1;
    this.combs = [0, 1].map(() => Array.from({ length: 14 }, () => new Float32Array(comb)));
    const ap = pow2(Math.ceil(MAX_AP_MS * 1.5 * 0.001 * sr) + 2);
    this.apMask = ap - 1;
    this.aps = [0, 1].map(() => Array.from({ length: 4 }, () => new Float32Array(ap)));
  }
  setParams(p: Record<string, number>, settings?: Record<string, string>): void {
    const v = (id: string) => paramValue('envreverb', p, id);
    const sr = this.host.sr;
    const groups = envGroups(p, sr, settings);
    this.groups = groups.length;
    groups.forEach((g, i) => {
      this.combLen[i] = g.comb;
      for (let j = 0; j < 5; j++) {
        this.taps[i * 5 + j] = Math.min(this.mainMask, g.taps[j] as number);
        this.gains[i * 5 + j] = g.gains[j] as number;
      }
    });
    const scale = Math.fround(Math.fround(v('spread') / 200) + 0.5);
    envAllpasses(settings).forEach((ms, k) => {
      this.apLen[k] = Math.max(1, Math.trunc(Math.fround(Math.fround(scale * Math.fround(ms / 1000)) * sr)));
    });
    this.hc = twoPole(v('highcut'), sr).lp;
    const xo = twoPole(v('crossover'), sr);
    this.lp = xo.lp;
    this.hp = xo.hp;
    const low = v('lowLevel');
    this.low = low <= -60 ? 0 : dbToGain(low);
    const wet = v('wet');
    this.wet = wet <= -60 || !groups.length ? 0 : dbToGain(wet) / Math.sqrt(groups.length);
    const dry = v('dry');
    this.dry = dry <= -60 ? 0 : dbToGain(dry);
    this.dryFrames = Math.min(this.mainMask, framesOf(v('dryDelay'), sr));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { taps, gains, combLen, apLen, st, mainMask, combMask, apMask, groups, low, wet, dry, dryFrames } = this;
    const [h0, h1, h2] = this.hc as [number, number, number];
    const [l0, l1, l2] = this.lp as [number, number, number];
    const [p0, p1, p2] = this.hp as [number, number, number];
    const w0 = this.w;
    for (let c = 0; c < 2; c++) {
      const io = c === 0 ? l : r;
      const main = this.main[c] as Float32Array;
      const combs = this.combs[c] as Float32Array[];
      const aps = this.aps[c] as Float32Array[];
      const ap0 = aps[0] as Float32Array;
      const ap1 = aps[1] as Float32Array;
      const ap2 = aps[2] as Float32Array;
      const ap3 = aps[3] as Float32Array;
      const d0 = apLen[c * 4] as number;
      const d1 = apLen[c * 4 + 1] as number;
      const d2 = apLen[c * 4 + 2] as number;
      const d3 = apLen[c * 4 + 3] as number;
      const o = c * 6;
      let hc1 = st[o] as number;
      let hc2 = st[o + 1] as number;
      let lo1 = st[o + 2] as number;
      let lo2 = st[o + 3] as number;
      let hi1 = st[o + 4] as number;
      let hi2 = st[o + 5] as number;
      let w = w0;
      for (let i = 0; i < n; i++) {
        const x = io[i] as number;
        main[w & mainMask] = x;
        // the groups: taps into two combs in a row
        let sum = 0;
        const at = w & combMask;
        for (let g = 0; g < groups; g++) {
          const t = g * 5;
          let fed = 0;
          for (let j = 4; j >= 0; j--)
            fed += (gains[t + j] as number) * (main[(w - (taps[t + j] as number)) & mainMask] as number);
          const into = (w + (combLen[g] as number)) & combMask;
          const first = combs[2 * g] as Float32Array;
          const second = combs[2 * g + 1] as Float32Array;
          const a = (first[at] as number) * FEEDBACK + fed;
          first[into] = a;
          const b = second[at] as number;
          sum += b;
          second[into] = a + b * FEEDBACK;
        }
        // high cut, then the crossover: the lows at their level, the highs flipped
        const hv = h0 * sum - h1 * hc1 - h2 * hc2;
        const cut = hv + 2 * hc1 + hc2;
        hc2 = hc1;
        hc1 = hv;
        const lv = l0 * cut - l1 * lo1 - l2 * lo2;
        const lows = lv + 2 * lo1 + lo2;
        lo2 = lo1;
        lo1 = lv;
        const pv = p0 * cut - p1 * hi1 - p2 * hi2;
        const highs = pv - 2 * hi1 + hi2;
        hi2 = hi1;
        hi1 = pv;
        let u = lows * low - highs;
        // four allpasses, the last in the list first
        const ra = w & apMask;
        let y = u * AP_GAIN - (ap3[ra] as number);
        ap3[(w + d3) & apMask] = u - AP_GAIN * y;
        u = y;
        y = u * AP_GAIN - (ap2[ra] as number);
        ap2[(w + d2) & apMask] = u - AP_GAIN * y;
        u = y;
        y = u * AP_GAIN - (ap1[ra] as number);
        ap1[(w + d1) & apMask] = u - AP_GAIN * y;
        u = y;
        y = u * AP_GAIN - (ap0[ra] as number);
        ap0[(w + d0) & apMask] = u - AP_GAIN * y;
        io[i] = y * wet + dry * (main[(w - dryFrames) & mainMask] as number);
        w++;
      }
      st[o] = flushDenormal(hc1);
      st[o + 1] = flushDenormal(hc2);
      st[o + 2] = flushDenormal(lo1);
      st[o + 3] = flushDenormal(lo2);
      st[o + 4] = flushDenormal(hi1);
      st[o + 5] = flushDenormal(hi2);
    }
    // (the write position runs on as an integer; masked on every use)
    this.w = (w0 + n) % 0x40000000;
  }
  reset(): void {
    for (const m of this.main) m.fill(0);
    for (const side of [...this.combs, ...this.aps]) for (const b of side) b.fill(0);
    this.st.fill(0);
    this.w = 0;
  }
}
