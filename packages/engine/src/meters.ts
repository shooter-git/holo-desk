/**
 * Plugins that listen and change nothing: a tuner and an analyzer. The sound passes through as it
 * is; what they hear goes to their window as readings (`scope`), kept current as they play. They
 * allocate nothing while they play, and the work that comes in lumps (a pitch search, a spectrum) is
 * spread over the blocks between two readings.
 */
import { paramValue } from '@holo/session';
import { Biquad } from './dsp.ts';
import { type FftPlan, fftPlan, fftStage } from './fft.ts';
import type { Effect, Host } from './fx.ts';
import { Twice } from './oversample.ts';

const DB = 20 / Math.LN10;
const FLOOR_DB = -120;
const dbOf = (x: number): number => (x > 1e-6 ? DB * Math.log(x) : FLOOR_DB);

/** The lowest and highest notes the tuner looks for (Hz): a five-string bass's low B to the top of a piccolo. */
const TUNER_LOW = 27;
const TUNER_HIGH = 1500;
/** How unlike itself a wave may be a period later and still be called a pitch (YIN's threshold). */
const TUNER_CLEAR = 0.2;

/** The tuner's readings: the pitch (Hz; 0: none), how clear it is (0–1), the level (dB), and the A it tunes to (Hz). */
export const TUNER_SCOPE = 4;

/**
 * Tuner: the pitch of what's played, to a fraction of a cent. It keeps the last 85 ms of the sound,
 * and every quarter of that looks for the period at which the wave best repeats itself (YIN): first
 * on a copy at about 11 kHz, a few periods' candidates a block so no block does the whole search,
 * then around the answer at the full rate. Mute silences the track while it's tuned.
 */
export class Tuner implements Effect {
  gr = 0;
  readonly scope = new Float32Array(TUNER_SCOPE);
  private mute = false;
  private readonly ring: Float32Array;
  private readonly frame: Float32Array;
  private readonly round: Float32Array;
  private readonly small: Float32Array;
  private readonly diff: Float32Array;
  private readonly size: number;
  private readonly hop: number;
  private readonly down: number;
  private readonly smallRate: number;
  private readonly minTau: number;
  private readonly maxTau: number;
  private w = 0;
  private since = 0;
  /** The search under way: the next period to try (0: none), and the level of the frame it's on. */
  private tau = 0;
  private level = FLOOR_DB;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    let size = 1024;
    while (size < 0.085 * sr) size <<= 1;
    this.size = size;
    this.hop = size / 4;
    this.ring = new Float32Array(size);
    this.frame = new Float32Array(size);
    this.round = new Float32Array(size);
    this.down = Math.max(1, Math.floor(sr / 11000));
    this.smallRate = sr / this.down;
    const count = Math.floor(size / this.down);
    this.small = new Float32Array(count);
    const half = Math.floor(count / 2);
    this.minTau = Math.max(2, Math.floor(this.smallRate / TUNER_HIGH));
    this.maxTau = Math.min(half - 1, Math.ceil(this.smallRate / TUNER_LOW));
    this.diff = new Float32Array(this.maxTau + 2);
  }
  setParams(p: Record<string, number>): void {
    this.mute = paramValue('tuner', p, 'mute') >= 0.5;
    this.scope[3] = paramValue('tuner', p, 'ref');
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { ring, size } = this;
    const mask = size - 1;
    let w = this.w;
    for (let i = 0; i < n; i++) {
      ring[w] = ((l[i] as number) + (r[i] as number)) * 0.5;
      w = (w + 1) & mask;
    }
    this.w = w;
    this.since += n;
    if (this.tau === 0 && this.since >= this.hop) {
      this.since = 0;
      this.begin();
    }
    // a share of the search each block: done well before the next frame is due
    if (this.tau > 0) this.search(Math.ceil(((this.maxTau + 1) * n) / (this.hop * 0.6)));
    if (this.mute) {
      l.fill(0, 0, n);
      r.fill(0, 0, n);
    }
  }
  /** The last 85 ms laid out in order, and its smaller copy: a search starts on them. */
  private begin(): void {
    const { ring, frame, small, size, down } = this;
    const mask = size - 1;
    let power = 0;
    for (let i = 0; i < size; i++) {
      const v = ring[(this.w + i) & mask] as number;
      frame[i] = v;
      power += v * v;
    }
    this.level = dbOf(Math.sqrt(power / size) * Math.SQRT2);
    this.scope[2] = this.level;
    if (this.level < -66) {
      this.scope[0] = 0;
      this.scope[1] = 0;
      return;
    }
    for (let i = 0; i < small.length; i++) {
      let sum = 0;
      for (let k = 0; k < down; k++) sum += frame[i * down + k] as number;
      small[i] = sum / down;
    }
    this.tau = 1;
    this.diff[0] = 0;
  }
  /** The next `count` periods' differences; once they're all in, the answer. */
  private search(count: number): void {
    const { small, diff, maxTau } = this;
    const half = Math.floor(small.length / 2);
    let tau = this.tau;
    for (let c = 0; c < count && tau <= maxTau + 1; c++, tau++) {
      let sum = 0;
      for (let j = 0; j < half; j++) {
        const d = (small[j] as number) - (small[j + tau] as number);
        sum += d * d;
      }
      diff[tau] = sum;
    }
    this.tau = tau;
    if (tau <= maxTau + 1) return;
    this.tau = 0;
    // each period's difference set against the mean of those before it: near 0 where the wave repeats
    let running = 0;
    let lowest = 1;
    for (let t = 1; t <= maxTau; t++) {
      running += diff[t] as number;
      const v = running > 0 ? ((diff[t] as number) * t) / running : 1;
      diff[t] = v;
      if (t >= this.minTau && v < lowest) lowest = v;
    }
    // the shortest period that repeats about as well as the best one does (a sound with a strong
    // octave in it half repeats at half its period: that dip is there, but it isn't as deep)
    let found = -1;
    let depth = 1;
    const enough = Math.min(TUNER_CLEAR, lowest + 0.04);
    for (let t = Math.max(2, this.minTau); t < maxTau; t++) {
      const v = diff[t] as number;
      if (v > enough || v > (diff[t - 1] as number) || v > (diff[t + 1] as number)) continue;
      found = t;
      depth = v;
      break;
    }
    if (found < 0) {
      this.scope[0] = 0;
      this.scope[1] = 0;
      return;
    }
    this.scope[0] = this.host.sr / this.refine(found * this.down);
    this.scope[1] = Math.max(0, Math.min(1, 1 - depth));
  }
  /** The period to a fraction of a frame: the difference at the full rate around `about`, and a parabola through its lowest three. */
  private refine(about: number): number {
    const { size } = this;
    const span = this.down + 1;
    // on a copy with its corners rounded (each frame the mean of an eighth of a period before it): a
    // bright wave's sharp edges make the dip a V, and a parabola through a V lands to one side
    const box = Math.max(1, Math.round(about / 8));
    const frame = this.round;
    let acc = 0;
    for (let i = 0; i < size; i++) {
      acc += this.frame[i] as number;
      if (i >= box) acc -= this.frame[i - box] as number;
      frame[i] = acc;
    }
    // (from where the rounding has a whole stretch behind it, over a few periods)
    const len = Math.min(size - box - (about + span + 2), Math.max(256, about * 3));
    if (len < 32) return about;
    const at = (tau: number): number => {
      let sum = 0;
      for (let j = box; j < box + len; j++) {
        const d = (frame[j] as number) - (frame[j + tau] as number);
        sum += d * d;
      }
      return sum;
    };
    let best = about;
    let low = Infinity;
    for (let tau = Math.max(2, about - span); tau <= about + span; tau++) {
      const v = at(tau);
      if (v < low) {
        low = v;
        best = tau;
      }
    }
    const a = at(best - 1);
    const c = at(best + 1);
    const bend = a + c - 2 * low;
    const shift = bend > 0 ? (a - c) / (2 * bend) : 0;
    return best + Math.max(-1, Math.min(1, shift));
  }
  reset(): void {
    this.ring.fill(0);
    this.tau = 0;
    this.since = 0;
    this.scope[0] = this.scope[1] = 0;
    this.scope[2] = FLOOR_DB;
  }
}

export const ANALYZER_BANDS = 120;
export const ANALYZER_POINTS = 56;
export const ANALYZER_LOW = 20;
export const ANALYZER_HIGH = 20000;
/**
 * The analyzer's readings, in order: each side's peak and its level over the last 300 ms (dB); the
 * loudness now (400 ms), lately (3 s) and since the song started (LUFS; -120: nothing yet); the
 * highest true peak since then (dBTP); how alike the two sides are (-1 opposite … 1 the same); how
 * many bands; the bands, low to high (dB); then pairs of left and right for the stereo picture.
 */
export const AN_PEAK_L = 0;
export const AN_PEAK_R = 1;
export const AN_RMS_L = 2;
export const AN_RMS_R = 3;
export const AN_MOMENTARY = 4;
export const AN_SHORT = 5;
export const AN_INTEGRATED = 6;
export const AN_TRUE_PEAK = 7;
export const AN_CORRELATION = 8;
export const AN_COUNT = 9;
export const AN_BANDS = 10;
export const AN_POINTS = AN_BANDS + ANALYZER_BANDS;
export const ANALYZER_SCOPE = AN_POINTS + ANALYZER_POINTS * 2;

/** dB a band falls a second at each Speed. */
const FALL = [14, 28, 56];
/** Loudness is read in tenths of a second; a tenth of a LU wide, from -70 up, for the gates. */
const LOUD_BINS = 760;

/** BS.1770's K-weighting as two filters at this rate (the coefficients the finish masters with). */
function kFilters(sr: number): [Biquad, Biquad] {
  const shelf = new Biquad();
  const cut = new Biquad();
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * 1681.974450955533) / sr);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  shelf.b0 = (Vh + (Vb * K) / Q + K * K) / a0;
  shelf.b1 = (2 * (K * K - Vh)) / a0;
  shelf.b2 = (Vh - (Vb * K) / Q + K * K) / a0;
  shelf.a1 = (2 * (K * K - 1)) / a0;
  shelf.a2 = (1 - K / Q + K * K) / a0;
  const Q2 = 0.5003270373238773;
  K = Math.tan((Math.PI * 38.13547087602444) / sr);
  a0 = 1 + K / Q2 + K * K;
  cut.b0 = 1;
  cut.b1 = -2;
  cut.b2 = 1;
  cut.a1 = (2 * (K * K - 1)) / a0;
  cut.a2 = (1 - K / Q2 + K * K) / a0;
  return [shelf, cut];
}

/**
 * Analyzer: the spectrum (a hundred and twenty bands from 20 Hz to 20 kHz, each showing the
 * strongest thing in it, rising at once and falling at its Speed), each side's level, the loudness
 * as broadcasters measure it (momentary, short-term, and integrated since the song last started,
 * with both of BS.1770's gates), the true peak (read between the samples, at four times the rate),
 * and the stereo picture: how alike the two sides are, and a cloud of where the sound sits between
 * them. Tilt, Peak Hold and Target are for the window alone.
 */
export class Analyzer implements Effect {
  gr = 0;
  readonly scope = new Float32Array(ANALYZER_SCOPE);
  private readonly size: number;
  private readonly ring: Float32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly window: Float64Array;
  /** Each band: the first bin it reads and how many (0: between two bins, by `frac`). */
  private readonly binAt: Int32Array;
  private readonly binCount: Int32Array;
  private readonly binFrac: Float32Array;
  private w = 0;
  private since = 0;
  private fall = 28;
  /** The transform under way: its next stage (-1: none), and the frames since the last one was read. */
  private readonly plan: FftPlan;
  private stage = -1;
  private sinceRead = 0;
  private readonly kL: [Biquad, Biquad];
  private readonly kR: [Biquad, Biquad];
  private readonly tpL = [new Twice(), new Twice()];
  private readonly tpR = [new Twice(), new Twice()];
  /** The tenth of a second being summed, and the last thirty. */
  private tenth = 0;
  private tenthFrames = 0;
  private readonly tenths = new Float64Array(30);
  private tenthAt = 0;
  private tenthsHad = 0;
  private readonly loudCount = new Float64Array(LOUD_BINS);
  private readonly loudPower = new Float64Array(LOUD_BINS);
  private truePeak = 0;
  private peakL = 0;
  private peakR = 0;
  private msL = 0;
  private msR = 0;
  private cross = 0;
  private readonly slow: number;
  private lastFrame = Number.NaN;
  private moving = false;
  private pointAt = 0;
  private pointSince = 0;
  private readonly pointEvery: number;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    let size = 4096;
    while (size < 0.08 * sr) size <<= 1;
    this.size = size;
    this.ring = new Float32Array(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.plan = fftPlan(size);
    this.window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    this.binAt = new Int32Array(ANALYZER_BANDS);
    this.binCount = new Int32Array(ANALYZER_BANDS);
    this.binFrac = new Float32Array(ANALYZER_BANDS);
    const hz = sr / size;
    const top = Math.min(ANALYZER_HIGH, sr * 0.49);
    for (let b = 0; b < ANALYZER_BANDS; b++) {
      const lo = ANALYZER_LOW * (top / ANALYZER_LOW) ** (b / ANALYZER_BANDS);
      const hi = ANALYZER_LOW * (top / ANALYZER_LOW) ** ((b + 1) / ANALYZER_BANDS);
      const first = Math.ceil(lo / hz);
      const last = Math.ceil(hi / hz) - 1;
      if (last >= first) {
        this.binAt[b] = first;
        this.binCount[b] = last - first + 1;
      } else {
        // narrower than the bins are apart: between the two it lies between
        const at = Math.sqrt(lo * hi) / hz;
        this.binAt[b] = Math.floor(at);
        this.binFrac[b] = at - Math.floor(at);
      }
    }
    this.kL = kFilters(sr);
    this.kR = kFilters(sr);
    this.slow = 1 - Math.exp(-1 / (0.3 * sr));
    this.pointEvery = Math.max(1, Math.round(size / 4 / ANALYZER_POINTS));
    this.scope[AN_COUNT] = ANALYZER_BANDS;
    this.clear();
  }
  setParams(p: Record<string, number>): void {
    this.fall = FALL[Math.round(paramValue('analyzer', p, 'speed'))] ?? 28;
  }
  /** Everything measured since the song started, forgotten (it starts again). */
  private restart(): void {
    this.loudCount.fill(0);
    this.loudPower.fill(0);
    this.truePeak = 0;
    this.scope[AN_INTEGRATED] = FLOOR_DB;
    this.scope[AN_TRUE_PEAK] = FLOOR_DB;
  }
  private clear(): void {
    this.scope.fill(FLOOR_DB, AN_PEAK_L, AN_CORRELATION);
    this.scope[AN_CORRELATION] = 0;
    this.scope.fill(FLOOR_DB, AN_BANDS, AN_POINTS);
    this.scope.fill(0, AN_POINTS);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { ring, size, scope, slow, kL, kR, tpL, tpR } = this;
    const mask = size - 1;
    // the song started, or its playhead was put elsewhere: loudness and true peak count from here
    const frame = this.host.songFrame();
    const moved = frame !== this.lastFrame;
    if (moved && (!this.moving || frame !== this.lastFrame + n)) this.restart();
    this.moving = moved;
    this.lastFrame = frame;
    let { w, peakL, peakR, msL, msR, cross, tenth, truePeak, pointAt, pointSince } = this;
    const fall = Math.exp(-n / (0.6 * this.host.sr));
    peakL *= fall;
    peakR *= fall;
    const up1 = tpL[0] as Twice;
    const up2 = tpL[1] as Twice;
    const vp1 = tpR[0] as Twice;
    const vp2 = tpR[1] as Twice;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      ring[w] = (a + b) * 0.5;
      w = (w + 1) & mask;
      const aa = Math.abs(a);
      const ab = Math.abs(b);
      if (aa > peakL) peakL = aa;
      if (ab > peakR) peakR = ab;
      msL += (a * a - msL) * slow;
      msR += (b * b - msR) * slow;
      cross += (a * b - cross) * slow;
      // K-weighted power, the two sides together
      kL[0].run(a);
      kL[1].run(kL[0].y);
      kR[0].run(b);
      kR[1].run(kR[0].y);
      tenth += kL[1].y * kL[1].y + kR[1].y * kR[1].y;
      // between the samples: four for each one, and the largest kept
      {
        up1.up(a);
        const p = up1.a;
        const q = up1.b;
        up2.up(p);
        let m = Math.abs(up2.a) > Math.abs(up2.b) ? Math.abs(up2.a) : Math.abs(up2.b);
        up2.up(q);
        if (Math.abs(up2.a) > m) m = Math.abs(up2.a);
        if (Math.abs(up2.b) > m) m = Math.abs(up2.b);
        vp1.up(b);
        const s = vp1.a;
        const t = vp1.b;
        vp2.up(s);
        if (Math.abs(vp2.a) > m) m = Math.abs(vp2.a);
        if (Math.abs(vp2.b) > m) m = Math.abs(vp2.b);
        vp2.up(t);
        if (Math.abs(vp2.a) > m) m = Math.abs(vp2.a);
        if (Math.abs(vp2.b) > m) m = Math.abs(vp2.b);
        if (m > truePeak) truePeak = m;
      }
      if (++pointSince >= this.pointEvery) {
        pointSince = 0;
        scope[AN_POINTS + pointAt * 2] = a;
        scope[AN_POINTS + pointAt * 2 + 1] = b;
        pointAt = (pointAt + 1) % ANALYZER_POINTS;
      }
    }
    this.w = w;
    this.peakL = peakL < 1e-9 ? 0 : peakL;
    this.peakR = peakR < 1e-9 ? 0 : peakR;
    this.msL = msL < 1e-18 ? 0 : msL;
    this.msR = msR < 1e-18 ? 0 : msR;
    this.cross = Math.abs(cross) < 1e-18 ? 0 : cross;
    this.truePeak = truePeak;
    this.pointAt = pointAt;
    this.pointSince = pointSince;
    scope[AN_PEAK_L] = dbOf(peakL);
    scope[AN_PEAK_R] = dbOf(peakR);
    scope[AN_RMS_L] = dbOf(Math.sqrt(msL));
    scope[AN_RMS_R] = dbOf(Math.sqrt(msR));
    scope[AN_TRUE_PEAK] = dbOf(truePeak);
    const both = Math.sqrt(msL * msR);
    scope[AN_CORRELATION] = both > 1e-12 ? Math.max(-1, Math.min(1, cross / both)) : 0;
    // loudness, a tenth of a second at a time
    this.tenth = tenth;
    this.tenthFrames += n;
    const per = Math.round(this.host.sr / 10);
    if (this.tenthFrames >= per) {
      this.loud(this.tenth / this.tenthFrames);
      this.tenth = 0;
      this.tenthFrames = 0;
    }
    // the spectrum: the last stretch of sound taken every quarter of it, and its transform done a
    // stage or two a block, so no block does it all
    this.since += n;
    this.sinceRead += n;
    if (this.stage < 0 && this.since >= size / 4) {
      this.since = 0;
      this.take();
    } else if (this.stage >= 0) {
      const { plan, re, im } = this;
      let stages = Math.max(1, Math.ceil((plan.stages * n) / (size / 6)));
      while (stages-- > 0 && this.stage < plan.stages) fftStage(plan, this.stage++, re, im);
      if (this.stage >= plan.stages) {
        this.stage = -1;
        // (the bands fall by the time since they were last read)
        const drop = (this.fall * this.sinceRead) / this.host.sr;
        this.sinceRead = 0;
        this.bands(drop);
      }
    }
  }
  /** The last stretch of sound, windowed, ready to transform. */
  private take(): void {
    const { ring, re, im, window, size } = this;
    const mask = size - 1;
    for (let i = 0; i < size; i++) {
      re[i] = (ring[(this.w + i) & mask] as number) * (window[i] as number);
      im[i] = 0;
    }
    this.stage = 0;
  }
  /** One more tenth of a second's power: the three loudnesses, as they now stand. */
  private loud(power: number): void {
    const { tenths, scope, loudCount, loudPower } = this;
    tenths[this.tenthAt] = power;
    this.tenthAt = (this.tenthAt + 1) % 30;
    if (this.tenthsHad < 30) this.tenthsHad++;
    const mean = (count: number): number => {
      const have = Math.min(count, this.tenthsHad);
      let sum = 0;
      for (let k = 1; k <= have; k++) sum += tenths[(this.tenthAt - k + 30) % 30] as number;
      return have ? sum / have : 0;
    };
    const lufs = (p: number): number => (p > 1e-12 ? -0.691 + 10 * Math.log10(p) : FLOOR_DB);
    const block = mean(4);
    const m = lufs(block);
    scope[AN_MOMENTARY] = m;
    scope[AN_SHORT] = lufs(mean(30));
    // since the song started: every 400 ms over -70, then those within 10 LU of their mean
    if (this.tenthsHad >= 4 && m > -70) {
      const bin = Math.min(LOUD_BINS - 1, Math.floor((m + 70) * 10));
      loudCount[bin] = (loudCount[bin] as number) + 1;
      loudPower[bin] = (loudPower[bin] as number) + block;
    }
    let count = 0;
    let sum = 0;
    for (let b = 0; b < LOUD_BINS; b++) {
      count += loudCount[b] as number;
      sum += loudPower[b] as number;
    }
    if (!count) {
      scope[AN_INTEGRATED] = FLOOR_DB;
      return;
    }
    const gate = lufs(sum / count) - 10;
    const from = Math.max(0, Math.ceil((gate + 70) * 10));
    count = 0;
    sum = 0;
    for (let b = from; b < LOUD_BINS; b++) {
      count += loudCount[b] as number;
      sum += loudPower[b] as number;
    }
    scope[AN_INTEGRATED] = count ? lufs(sum / count) : FLOOR_DB;
  }
  /** The transform as its bands' levels: each rises to what it finds at once, and has fallen `drop` dB otherwise. */
  private bands(drop: number): void {
    const { re, im, size, scope, binAt, binCount, binFrac } = this;
    // a full-scale sine reads 0 dB (the window halves it, and half its strength is at the mirror bin)
    const scale = 1 / (size / 4) ** 2;
    const power = (bin: number): number => ((re[bin] as number) ** 2 + (im[bin] as number) ** 2) * scale;
    for (let b = 0; b < ANALYZER_BANDS; b++) {
      const first = binAt[b] as number;
      const count = binCount[b] as number;
      let p: number;
      if (count === 0) {
        const f = binFrac[b] as number;
        p = power(first) * (1 - f) + power(first + 1) * f;
      } else {
        p = 0;
        for (let k = 0; k < count; k++) {
          const v = power(first + k);
          if (v > p) p = v;
        }
      }
      const db = p > 1e-12 ? 10 * Math.log10(p) : FLOOR_DB;
      const was = (scope[AN_BANDS + b] as number) - drop;
      scope[AN_BANDS + b] = db > was ? db : Math.max(FLOOR_DB, was);
    }
  }
  reset(): void {
    this.ring.fill(0);
    for (const f of [...this.kL, ...this.kR]) f.reset();
    for (const t of [...this.tpL, ...this.tpR]) t.reset();
    this.tenths.fill(0);
    this.tenthsHad = 0;
    this.tenth = 0;
    this.tenthFrames = 0;
    this.peakL = this.peakR = this.msL = this.msR = this.cross = 0;
    this.stage = -1;
    this.since = this.sinceRead = 0;
    this.restart();
    this.clear();
  }
}

/** The frequency in the middle of an analyzer's band, at this rate (the bands stop short of half of it). */
export function analyzerBandHz(band: number, sr: number): number {
  const top = Math.min(ANALYZER_HIGH, sr * 0.49);
  return ANALYZER_LOW * (top / ANALYZER_LOW) ** ((band + 0.5) / ANALYZER_BANDS);
}
