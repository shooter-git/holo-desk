/**
 * Resonance Tamer: it listens for the narrow peaks that stand out of a sound's spectrum (a ringing,
 * a harshness, a whistle in a voice, a cymbal's sting) and turns down just those, only while they
 * sound, by as much as they stand out. Nothing is taken from what doesn't stick out.
 *
 * Every 256 samples (at 44.1 and 48 kHz; twice that at 88.2 and 96) it looks at the last 2048
 * (4096), windowed: each bin's level against a reference made from its neighbours over a band
 * (an octave at a low Focus, a sixth of one at a high: a narrow reference finds only narrow peaks),
 * the clipped-off peaks left out of that reference. How far a bin stands out of it, weighted by where
 * it's asked to listen, is how much it's turned down: past a threshold Amount sets, with a soft knee,
 * never by more than Max Cut. Absolute listens to the level as well: only what's loud enough is
 * touched. The cuts are widened across their neighbours (more at a low Focus), smoothed, and follow
 * in time at Attack and Release (those at 1 kHz: faster above, slower below).
 *
 * Only what's taken out is made again (the sound's spectrum times one less each bin's gain, windowed
 * and added up) and taken from the sound, held back as long: so where nothing is cut the sound comes
 * out as it went in, sample for sample, and Delta plays exactly what's taken. Link shares the two
 * sides' listening (100 %: both cut alike); Mid/Side works on the middle and the sides; Balance leans
 * the work to one of them. With a side chain it listens to another track and cuts this one.
 *
 * In Low Latency Mode it can't hold the sound back, so it listens as ever and cuts with up to eight
 * notches on each side, moved to the deepest of its cuts at each look (their depth, their width),
 * on the sound as it plays: no delay, but nothing seen ahead, and the cuts fewer and rounder.
 */
import { paramValue } from '@holo/session';
import { Biquad, dbToGain } from './dsp.ts';
import { fft, ifft } from './fft.ts';
import type { Effect, Host } from './fx.ts';

/** Points across the window's display (20 Hz–20 kHz, even in octaves). */
export const TAMER_POINTS = 96;
/** Where its readings sit: the cut at each point (dB ≤ 0), the level there (dBFS), how much quieter it all is. */
export const TAMER_CUT = 0;
export const TAMER_LEVEL = TAMER_POINTS;
export const TAMER_DROP = 2 * TAMER_POINTS;

/** The window it looks at (samples) at a rate: about 43 ms. */
export function tamerSize(sr: number): number {
  return sr <= 50000 ? 2048 : sr <= 100000 ? 4096 : 8192;
}
/** Frames it holds the sound back (none in Low Latency Mode). */
export function tamerLatency(sr: number): number {
  return tamerSize(sr) - 1;
}

/** Frequencies of the display's points. */
export const TAMER_FREQS = Float64Array.from({ length: TAMER_POINTS }, (_, i) => 20 * 1000 ** (i / (TAMER_POINTS - 1)));

/**
 * Where it listens, at each of `freqs` (dB, 0 = as is): far less below Listen From and above Listen
 * To (48 dB an octave: a peak an octave outside is left alone), more or less around its two bands.
 */
export function tamerListen(params: Record<string, number>, freqs: ArrayLike<number>): Float64Array {
  const v = (id: string) => paramValue('tamer', params, id);
  const from = v('from');
  const to = v('to');
  const bands = [1, 2].map((b) => ({
    f: v(`e${b}Freq`),
    g: v(`e${b}Gain`),
    sigma: v(`e${b}Width`) / 2.355,
  }));
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const f = Math.max(1, freqs[i] as number);
    let db = 0;
    if (f < from) db -= 48 * Math.log2(from / f);
    if (f > to) db -= 48 * Math.log2(f / to);
    for (const b of bands) {
      if (b.g === 0) continue;
      const o = Math.log2(f / b.f) / b.sigma;
      db += b.g * Math.exp(-0.5 * o * o);
    }
    out[i] = Math.max(-60, db);
  }
  return out;
}

/** The notches it cuts with in Low Latency Mode, on each side. */
const NOTCHES = 8;

/** How long the cuts take to follow at a bin, for its frequency: the time asked at 1 kHz, faster above. */
function tilt(f: number): number {
  return Math.min(4, Math.max(0.25, Math.sqrt(1000 / Math.max(f, 1))));
}

export class ResonanceTamer implements Effect {
  gr = 0;
  scope = new Float32Array(2 * TAMER_POINTS + 1);
  private readonly host: Host;
  private readonly N: number;
  private readonly hop: number;
  private readonly K: number;
  private readonly win: Float64Array;
  // the settings, worked out
  private absolute = false;
  private threshold = 12;
  private ratio = 0.6;
  private absFloor = -30;
  private maxCut = 12;
  private refOct = 0.5;
  private spread = 1;
  private midSide = false;
  private link = 1;
  private weight = [1, 1];
  private delta = false;
  private mix = 1;
  private output = 1;
  private readonly listenDb: Float64Array;
  private readonly attack: Float64Array;
  private readonly release: Float64Array;
  /** The reference band's ends for each bin (for the reference's sums). */
  private readonly lo: Int32Array;
  private readonly hi: Int32Array;
  // the sound
  private readonly ins = [new Float64Array(0), new Float64Array(0)];
  private readonly keys = [new Float64Array(0), new Float64Array(0)];
  private readonly acc = [new Float64Array(0), new Float64Array(0)];
  private readonly taken = [new Float64Array(0), new Float64Array(0)];
  private readonly dry = [new Float64Array(0), new Float64Array(0)];
  private t = 0;
  private count = 0;
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  // a frame's work
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly kre: Float64Array;
  private readonly kim: Float64Array;
  private readonly x = [new Float64Array(0), new Float64Array(0), new Float64Array(0), new Float64Array(0)];
  private readonly power = [new Float64Array(0), new Float64Array(0)];
  private readonly level = [new Float64Array(0), new Float64Array(0)];
  private readonly cut = [new Float64Array(0), new Float64Array(0)];
  private readonly gain = [new Float64Array(0), new Float64Array(0)];
  private readonly sum: Float64Array;
  private readonly ref: Float64Array;
  private readonly want: Float64Array;
  private readonly spare: Float64Array;
  /** The bins of the dips found (Low Latency Mode). */
  private readonly lo2 = new Int32Array(NOTCHES);
  /** Low Latency Mode's notches on each side: where they are, how deep, how narrow; and where they're going. */
  private readonly notch = [0, 1].map(() => ({
    filters: Array.from({ length: NOTCHES }, () => new Biquad()),
    hz: new Float64Array(NOTCHES).fill(1000),
    db: new Float64Array(NOTCHES),
    q: new Float64Array(NOTCHES).fill(4),
    toHz: new Float64Array(NOTCHES).fill(1000),
    toDb: new Float64Array(NOTCHES),
    toQ: new Float64Array(NOTCHES).fill(4),
    on: new Uint8Array(NOTCHES),
  }));
  private live0 = new Float32Array(128);
  private live1 = new Float32Array(128);
  private readonly taken2 = new Uint8Array(NOTCHES);
  /** A full-scale sine's level in a bin, taken off so the levels read in dBFS. */
  private readonly fullScale: number;
  /** The display's points' first bins. */
  private readonly pointBins: Int32Array;

  constructor(host: Host) {
    this.host = host;
    const N = tamerSize(host.sr);
    this.N = N;
    this.hop = N / 8;
    this.K = N / 2 + 1;
    const K = this.K;
    this.win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    this.fullScale = 20 * Math.log10(N / 4);
    for (let c = 0; c < 2; c++) {
      this.ins[c] = new Float64Array(N);
      this.keys[c] = new Float64Array(N);
      this.acc[c] = new Float64Array(N);
      this.taken[c] = new Float64Array(N);
      this.dry[c] = new Float64Array(N);
      this.power[c] = new Float64Array(K);
      this.level[c] = new Float64Array(K);
      this.cut[c] = new Float64Array(K);
      this.gain[c] = new Float64Array(K).fill(1);
    }
    for (let c = 0; c < 4; c++) this.x[c] = new Float64Array(2 * K);
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);
    this.kre = new Float64Array(N);
    this.kim = new Float64Array(N);
    this.sum = new Float64Array(K + 1);
    this.ref = new Float64Array(K);
    this.want = new Float64Array(K);
    this.spare = new Float64Array(K);
    this.listenDb = new Float64Array(K);
    this.attack = new Float64Array(K);
    this.release = new Float64Array(K);
    this.lo = new Int32Array(K);
    this.hi = new Int32Array(K);
    this.pointBins = Int32Array.from({ length: TAMER_POINTS + 1 }, (_, i) => {
      const f = 20 * 1000 ** ((i - 0.5) / (TAMER_POINTS - 1));
      return Math.min(K - 1, Math.max(1, Math.round((f * N) / host.sr)));
    });
  }

  get latency(): number {
    return this.host.lowLatency ? 0 : this.N - 1;
  }

  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }

  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('tamer', p, id);
    const sr = this.host.sr;
    const { N, K, hop } = this;
    this.absolute = Math.round(v('mode')) === 1;
    const amount = v('amount') / 100;
    // how far a bin must stand out before it's touched (18 dB at none, 3 at all), and how much of the rest goes
    this.threshold = 3 + 15 * (1 - amount);
    this.ratio = Math.sqrt(amount);
    // Absolute: only what's louder than this (dBFS in a bin) is touched
    this.absFloor = -10 - 50 * amount;
    this.maxCut = -v('maxCut');
    const focus = v('focus') / 100;
    this.refOct = 2 ** (Math.log2(1) * (1 - focus) + Math.log2(1 / 6) * focus);
    this.spread = Math.round(3 * (1 - focus));
    this.midSide = Math.round(v('stereo')) === 1;
    this.link = v('link') / 100;
    const balance = v('balance') / 100;
    this.weight = [balance > 0 ? 1 - balance : 1, balance < 0 ? 1 + balance : 1];
    this.delta = v('delta') >= 0.5;
    this.mix = v('mix') / 100;
    this.output = dbToGain(v('output'));
    const freqs = Float64Array.from({ length: K }, (_, k) => (k * sr) / N);
    this.listenDb.set(tamerListen(p, freqs));
    const att = v('attack') / 1000;
    const rel = v('release') / 1000;
    const frame = hop / sr;
    const half = 2 ** (this.refOct / 2);
    for (let k = 0; k < K; k++) {
      const f = freqs[k] as number;
      const s = tilt(f);
      this.attack[k] = 1 - Math.exp(-frame / Math.max(1e-4, att * s));
      this.release[k] = 1 - Math.exp(-frame / Math.max(1e-4, rel * s));
      const lo = Math.min(k - 2, Math.floor(k / half));
      const hi = Math.max(k + 2, Math.ceil(k * half));
      this.lo[k] = Math.max(1, lo);
      this.hi[k] = Math.min(K - 1, hi);
    }
  }

  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.host.lowLatency) {
      this.processNow(l, r, n);
      return;
    }
    const { N, hop, ins, keys, taken, dry, kl, kr, midSide, delta, mix, output } = this;
    const keyed = kl !== null && kr !== null;
    const [i0, i1] = ins as [Float64Array, Float64Array];
    const [k0, k1] = keys as [Float64Array, Float64Array];
    const [t0, t1] = taken as [Float64Array, Float64Array];
    const [d0, d1] = dry as [Float64Array, Float64Array];
    let t = this.t;
    let count = this.count;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const w = t % N;
      d0[w] = a;
      d1[w] = b;
      i0[w] = midSide ? (a + b) * 0.5 : a;
      i1[w] = midSide ? (a - b) * 0.5 : b;
      if (keyed) {
        const ka = (kl as Float32Array)[i] as number;
        const kb = (kr as Float32Array)[i] as number;
        k0[w] = midSide ? (ka + kb) * 0.5 : ka;
        k1[w] = midSide ? (ka - kb) * 0.5 : kb;
      }
      if (++count === hop) {
        count = 0;
        this.frame(t, keyed, false);
      }
      // the sound N − 1 frames ago, and what's taken from it
      const back = (t + 1) % N;
      const da = d0[back] as number;
      const db = d1[back] as number;
      const ta = midSide ? (t0[back] as number) + (t1[back] as number) : (t0[back] as number);
      const tb = midSide ? (t0[back] as number) - (t1[back] as number) : (t1[back] as number);
      if (delta) {
        l[i] = ta;
        r[i] = tb;
      } else {
        l[i] = da + mix * ((da - ta) * output - da);
        r[i] = db + mix * ((db - tb) * output - db);
      }
      t++;
    }
    this.t = t;
    this.count = count;
  }

  /**
   * Low Latency Mode: it listens to the sound as it comes (looking at it as ever), and cuts with its
   * notches, set at each look, on the sound now.
   */
  private processNow(l: Float32Array, r: Float32Array, n: number): void {
    const { N, hop, ins, keys, kl, kr, midSide, delta, mix, output } = this;
    const keyed = kl !== null && kr !== null;
    const [i0, i1] = ins as [Float64Array, Float64Array];
    const [k0, k1] = keys as [Float64Array, Float64Array];
    if (this.live0.length < n) {
      this.live0 = new Float32Array(n);
      this.live1 = new Float32Array(n);
    }
    const w0 = this.live0;
    const w1 = this.live1;
    let t = this.t;
    let count = this.count;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const w = t % N;
      const m0 = midSide ? (a + b) * 0.5 : a;
      const m1 = midSide ? (a - b) * 0.5 : b;
      i0[w] = m0;
      i1[w] = m1;
      w0[i] = m0;
      w1[i] = m1;
      if (keyed) {
        const ka = (kl as Float32Array)[i] as number;
        const kb = (kr as Float32Array)[i] as number;
        k0[w] = midSide ? (ka + kb) * 0.5 : ka;
        k1[w] = midSide ? (ka - kb) * 0.5 : kb;
      }
      if (++count === hop) {
        count = 0;
        this.frame(t, keyed, true);
      }
      t++;
    }
    this.t = t;
    this.count = count;
    // the notches, gliding toward where the last look put them
    for (let c = 0; c < 2; c++) {
      const s = this.notch[c] as (typeof this.notch)[number];
      const work = c === 0 ? w0 : w1;
      for (let j = 0; j < NOTCHES; j++) {
        const hz = (s.hz[j] as number) * ((s.toHz[j] as number) / (s.hz[j] as number)) ** 0.5;
        const db = (s.db[j] as number) + ((s.toDb[j] as number) - (s.db[j] as number)) * 0.5;
        const q = (s.q[j] as number) + ((s.toQ[j] as number) - (s.q[j] as number)) * 0.5;
        s.hz[j] = hz;
        s.db[j] = db;
        s.q[j] = q;
        const f = s.filters[j] as Biquad;
        if (db > -0.02) {
          s.on[j] = 0;
          continue;
        }
        if (!s.on[j]) f.reset();
        s.on[j] = 1;
        f.set('peak', hz, q, db, this.host.sr);
        f.processOne(work, n);
      }
    }
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const y0 = w0[i] as number;
      const y1 = w1[i] as number;
      const ya = midSide ? y0 + y1 : y0;
      const yb = midSide ? y0 - y1 : y1;
      if (delta) {
        l[i] = a - ya;
        r[i] = b - yb;
      } else {
        l[i] = a + mix * (ya * output - a);
        r[i] = b + mix * (yb * output - b);
      }
    }
  }

  /** Low Latency Mode: side `c`'s notches moved to the deepest dips of its cuts (each one's depth and width). */
  private placeNotches(c: number): void {
    const { K, N } = this;
    const sr = this.host.sr;
    const cut = this.cut[c] as Float64Array;
    const weight = this.weight[c] as number;
    const s = this.notch[c] as (typeof this.notch)[number];
    const want = this.want;
    // the dips: each bin deeper than both its neighbours, deepest first (up to NOTCHES of them)
    let found = 0;
    const at = this.lo2;
    for (let k = 2; k < K - 2; k++) {
      const v = (cut[k] as number) * weight;
      if (v < -0.3 && v <= (cut[k - 1] as number) * weight && v < (cut[k + 1] as number) * weight) {
        // insert into the deepest list
        let pos = Math.min(found, NOTCHES);
        while (pos > 0 && v < (want[pos - 1] as number)) {
          if (pos < NOTCHES) {
            want[pos] = want[pos - 1] as number;
            at[pos] = at[pos - 1] as number;
          }
          pos--;
        }
        if (pos < NOTCHES) {
          want[pos] = v;
          at[pos] = k;
          if (found < NOTCHES) found++;
        }
      }
    }
    const taken = this.taken2;
    taken.fill(0);
    for (let j = 0; j < NOTCHES; j++) s.toDb[j] = 0;
    for (let d = 0; d < found; d++) {
      const k = at[d] as number;
      const depth = want[d] as number;
      // the dip's middle between bins, and its width where it's half as deep
      const y0 = (cut[k - 1] as number) * weight;
      const y1 = depth;
      const y2 = (cut[k + 1] as number) * weight;
      const bend = y0 - 2 * y1 + y2;
      const mid = k + (bend !== 0 ? (0.5 * (y0 - y2)) / bend : 0);
      let lo = k;
      while (lo > 1 && (cut[lo] as number) * weight < depth / 2) lo--;
      let hi = k;
      while (hi < K - 1 && (cut[hi] as number) * weight < depth / 2) hi++;
      const hz = (Math.max(1, mid) * sr) / N;
      const width = (Math.max(1.5, hi - lo) * sr) / N;
      const q = Math.min(40, Math.max(0.5, hz / width));
      // the notch already nearest it (within a third of an octave), else a free one, else the shallowest
      let best = -1;
      let near = 0.34;
      for (let j = 0; j < NOTCHES; j++) {
        if (taken[j]) continue;
        const o = Math.abs(Math.log2(hz / (s.hz[j] as number)));
        if (o < near && (s.db[j] as number) < -0.02) {
          near = o;
          best = j;
        }
      }
      if (best < 0)
        for (let j = 0; j < NOTCHES; j++)
          if (!taken[j] && (s.db[j] as number) > -0.3 && (best < 0 || (s.db[j] as number) > (s.db[best] as number)))
            best = j;
      if (best < 0)
        for (let j = 0; j < NOTCHES; j++)
          if (!taken[j] && (best < 0 || (s.db[j] as number) > (s.db[best] as number))) best = j;
      if (best < 0) break;
      taken[best] = 1;
      // (a free notch starts where it's going: it fades in there, it doesn't sweep to it)
      if ((s.db[best] as number) > -0.02) {
        s.hz[best] = hz;
        s.q[best] = q;
      }
      s.toHz[best] = hz;
      s.toDb[best] = depth;
      s.toQ[best] = q;
    }
  }

  /** One look: at the window ending with sample `end`, then what to take, added into what's taken. */
  private frame(end: number, keyed: boolean, live: boolean): void {
    const { N, K, hop, win, re, im, ins } = this;
    const start = (end + 1) % N;
    const [i0, i1] = ins as [Float64Array, Float64Array];
    for (let j = 0; j < N; j++) {
      const at = (start + j) % N;
      const w = win[j] as number;
      re[j] = (i0[at] as number) * w;
      im[j] = (i1[at] as number) * w;
    }
    fft(re, im);
    const [x0, x1] = this.x as [Float64Array, Float64Array];
    split(re, im, x0, x1, N);
    let det0 = x0;
    let det1 = x1;
    if (keyed) {
      const { kre, kim, keys } = this;
      const [k0, k1] = keys as [Float64Array, Float64Array];
      for (let j = 0; j < N; j++) {
        const at = (start + j) % N;
        const w = win[j] as number;
        kre[j] = (k0[at] as number) * w;
        kim[j] = (k1[at] as number) * w;
      }
      fft(kre, kim);
      det0 = this.x[2] as Float64Array;
      det1 = this.x[3] as Float64Array;
      split(kre, kim, det0, det1, N);
    }
    // each side's power, a little steadied over time (so one noisy look never cuts), shared by Link
    const [p0, p1] = this.power as [Float64Array, Float64Array];
    const steady = 0.5;
    const link = this.link;
    for (let k = 0; k < K; k++) {
      const a = (det0[2 * k] as number) ** 2 + (det0[2 * k + 1] as number) ** 2;
      const b = (det1[2 * k] as number) ** 2 + (det1[2 * k + 1] as number) ** 2;
      p0[k] = (p0[k] as number) + (a - (p0[k] as number)) * steady;
      p1[k] = (p1[k] as number) + (b - (p1[k] as number)) * steady;
    }
    const [l0, l1] = this.level as [Float64Array, Float64Array];
    for (let k = 0; k < K; k++) {
      const a = p0[k] as number;
      const b = p1[k] as number;
      const both = (a + b) * 0.5;
      l0[k] = 10 * Math.log10(a + link * (both - a) + 1e-24) - this.fullScale;
      l1[k] = 10 * Math.log10(b + link * (both - b) + 1e-24) - this.fullScale;
    }
    let anyCut = false;
    for (let c = 0; c < 2; c++) {
      if (this.follow(c)) anyCut = true;
    }
    if (live) {
      // (Low Latency Mode: the notches cut; nothing's made again here)
      for (let c = 0; c < 2; c++) this.placeNotches(c);
      this.readings(x0, x1);
      return;
    }
    // what's taken: the sound's spectrum times one less each bin's gain, made again and added in
    const { acc, taken } = this;
    const [a0, a1] = acc as [Float64Array, Float64Array];
    if (anyCut) {
      const [g0, g1] = this.gain as [Float64Array, Float64Array];
      for (let k = 0; k < K; k++) {
        const u = 1 - (g0[k] as number);
        const v = 1 - (g1[k] as number);
        const y0r = (x0[2 * k] as number) * u;
        const y0i = (x0[2 * k + 1] as number) * u;
        const y1r = (x1[2 * k] as number) * v;
        const y1i = (x1[2 * k + 1] as number) * v;
        // the two real sides as one complex signal: Y0 + i·Y1, and its mirror
        re[k] = y0r - y1i;
        im[k] = y0i + y1r;
        if (k > 0 && k < K - 1) {
          re[N - k] = y0r + y1i;
          im[N - k] = -y0i + y1r;
        }
      }
      ifft(re, im);
      // (Hann in and out, a look every eighth of the window: they add up to three times the sound)
      for (let j = 0; j < N; j++) {
        const w = (win[j] as number) / 3;
        a0[j] = (a0[j] as number) + (re[j] as number) * w;
        a1[j] = (a1[j] as number) + (im[j] as number) * w;
      }
    }
    // the oldest hop of the sum is whole: it goes out, the rest moves up
    const [t0, t1] = taken as [Float64Array, Float64Array];
    const first = end - N + 1;
    for (let j = 0; j < hop; j++) {
      const at = (((first + j) % N) + N) % N;
      t0[at] = a0[j] as number;
      t1[at] = a1[j] as number;
    }
    a0.copyWithin(0, hop);
    a1.copyWithin(0, hop);
    a0.fill(0, N - hop);
    a1.fill(0, N - hop);
    this.readings(x0, x1);
  }

  /** Each bin's reference: its neighbours' mean level over the band (without it and the two next to it). */
  private reference(values: Float64Array): void {
    const { K, sum, ref, lo, hi } = this;
    sum[0] = 0;
    for (let k = 0; k < K; k++) sum[k + 1] = (sum[k] as number) + (values[k] as number);
    for (let k = 1; k < K; k++) {
      const a = lo[k] as number;
      const b = hi[k] as number;
      const mid0 = Math.max(a, k - 1);
      const mid1 = Math.min(b, k + 1);
      const total = (sum[b + 1] as number) - (sum[a] as number) - ((sum[mid1 + 1] as number) - (sum[mid0] as number));
      const many = b - a + 1 - (mid1 - mid0 + 1);
      ref[k] = many > 0 ? total / many : (values[k] as number);
    }
    ref[0] = ref[1] as number;
  }

  /** Side `c`: how far each bin stands out, what to cut, the cuts followed in time; true if any. */
  private follow(c: number): boolean {
    const { K, ref, want, spare, listenDb, threshold, ratio, maxCut, absolute, absFloor } = this;
    const level = this.level[c] as Float64Array;
    const cut = this.cut[c] as Float64Array;
    const gain = this.gain[c] as Float64Array;
    const weight = this.weight[c] as number;
    // the reference twice over: the second time with every bin clipped to 3 dB over its first, so
    // peaks don't lift it
    this.reference(level);
    for (let k = 0; k < K; k++) spare[k] = Math.min(level[k] as number, (ref[k] as number) + 3);
    this.reference(spare);
    const knee = 6;
    let most = 0;
    for (let k = 0; k < K; k++) {
      const lv = level[k] as number;
      const heard = listenDb[k] as number;
      let over = lv + heard - (ref[k] as number);
      if (absolute) over = Math.min(over, lv + heard - absFloor);
      const x = over - threshold;
      const past = x <= -knee / 2 ? 0 : x >= knee / 2 ? x : ((x + knee / 2) * (x + knee / 2)) / (2 * knee);
      // (silence and the bottom bin are never cut)
      want[k] = k === 0 || lv < -120 ? 0 : Math.max(-maxCut, -ratio * past);
    }
    // widened over the neighbours (each pass takes the deepest of three), then smoothed
    for (let s = 0; s < this.spread; s++) {
      spare.set(want);
      for (let k = 1; k < K - 1; k++)
        want[k] = Math.min(spare[k - 1] as number, spare[k] as number, spare[k + 1] as number);
    }
    spare.set(want);
    for (let k = 1; k < K - 1; k++)
      want[k] = 0.25 * (spare[k - 1] as number) + 0.5 * (spare[k] as number) + 0.25 * (spare[k + 1] as number);
    const { attack, release } = this;
    for (let k = 0; k < K; k++) {
      const now = cut[k] as number;
      const to = want[k] as number;
      let next = now + (to - now) * (to < now ? (attack[k] as number) : (release[k] as number));
      if (next > -1e-4) next = 0;
      cut[k] = next;
      const db = next * weight;
      gain[k] = db === 0 ? 1 : Math.exp(db * 0.11512925464970229);
      if (db < most) most = db;
    }
    return most < 0;
  }

  /** The window's readings: the cut and the level across the display, and how much quieter it is. */
  private readings(x0: Float64Array, x1: Float64Array): void {
    const { K, scope, pointBins } = this;
    const [g0, g1] = this.gain as [Float64Array, Float64Array];
    const [l0, l1] = this.level as [Float64Array, Float64Array];
    const [c0, c1] = this.cut as [Float64Array, Float64Array];
    const [w0, w1] = this.weight as [number, number];
    let before = 0;
    let after = 0;
    for (let k = 1; k < K; k++) {
      const a = (x0[2 * k] as number) ** 2 + (x0[2 * k + 1] as number) ** 2;
      const b = (x1[2 * k] as number) ** 2 + (x1[2 * k + 1] as number) ** 2;
      before += a + b;
      after += a * (g0[k] as number) ** 2 + b * (g1[k] as number) ** 2;
    }
    const drop = before > 1e-20 ? 10 * Math.log10(after / before) : 0;
    this.gr = drop < 0 ? drop : 0;
    for (let p = 0; p < TAMER_POINTS; p++) {
      const a = pointBins[p] as number;
      const b = Math.max(a, (pointBins[p + 1] as number) - 1);
      let deepest = 0;
      let loudest = -160;
      for (let k = a; k <= b; k++) {
        deepest = Math.min(deepest, (c0[k] as number) * w0, (c1[k] as number) * w1);
        loudest = Math.max(loudest, l0[k] as number, l1[k] as number);
      }
      scope[TAMER_CUT + p] = deepest;
      scope[TAMER_LEVEL + p] = loudest;
    }
    scope[TAMER_DROP] = this.gr;
  }

  reset(): void {
    for (const a of [...this.ins, ...this.keys, ...this.acc, ...this.taken, ...this.dry, ...this.power, ...this.cut])
      a.fill(0);
    for (const g of this.gain) g.fill(1);
    for (const s of this.notch) {
      for (const f of s.filters) f.reset();
      s.db.fill(0);
      s.toDb.fill(0);
      s.on.fill(0);
    }
    for (const l of this.level) l.fill(0);
    this.t = 0;
    this.count = 0;
    this.gr = 0;
    this.scope.fill(0);
  }
}

/**
 * Two real signals' spectra from the transform of one as the real part and the other as the
 * imaginary: bins 0 … N/2 of each, interleaved (re, im).
 */
function split(re: Float64Array, im: Float64Array, a: Float64Array, b: Float64Array, N: number): void {
  const K = N / 2 + 1;
  for (let k = 0; k < K; k++) {
    const m = (N - k) % N;
    const zr = re[k] as number;
    const zi = im[k] as number;
    const cr = re[m] as number;
    const ci = -(im[m] as number);
    a[2 * k] = (zr + cr) * 0.5;
    a[2 * k + 1] = (zi + ci) * 0.5;
    b[2 * k] = (zi - ci) * 0.5;
    b[2 * k + 1] = -(zr - cr) * 0.5;
  }
}
