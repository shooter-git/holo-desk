/**
 * Geode: a granular pitch echo, after the reverse-shifted echo of the late-1980s digital multi-effects
 * racks. What comes in, and what goes round again, is written into an echo's memory; splices of that
 * memory are read back faster or slower than they were written (higher or lower), forwards or
 * backwards, each one fading in as the one before it fades out. What they play is darkened (Tone),
 * kept above the rumble, softly held under full scale and written back in, so every repeat is shifted
 * once more: a cascade that climbs or falls.
 *
 * A splice keeps everything it was given when it began (its length, its pitch, how far back it reads,
 * which way it plays), so a setting that moves is heard from the next splice on and never clicks.
 * A splice reads from the moment `lag` behind, at its middle: never less than the delay, and long
 * enough that its whole run lies in what has already been written.
 */
import { GEODE_MAX_DELAY, GEODE_MAX_SPLICE, type GeodeShape, geodeLag, geodeShape, lockPitch } from '@holo/session';
import type { Effect, Host } from './fx.ts';

/** Splices at once, at most: one playing out while the next comes in. */
const SLOTS = 2;
/** The shortest fade between two splices (frames), so even the hardest cut doesn't click. */
const LEAST_FADE = 48;
/** Frames kept between a splice's nearest read and the write head (the interpolation reads ahead). */
const MARGIN = 4;
/** The highest and lowest a splice may be shifted (semitones), its random scatter included. */
const MOST_SHIFT = 24;

/** A quarter of a sine (0 to 1 over 0 to 1), for the splices' fades: read, not worked out, each frame. */
const QUARTER = new Float32Array(1026);
for (let i = 0; i < QUARTER.length; i++) QUARTER[i] = Math.sin((0.5 * Math.PI * Math.min(i, 1024)) / 1024);
function quarter(u: number): number {
  const x = u * 1024;
  const i = x | 0;
  const a = QUARTER[i] as number;
  return a + ((QUARTER[i + 1] as number) - a) * (x - i);
}

/** A soft ceiling: unchanged to ±0.5, then bending to ±1 (what goes round again never runs away). */
export function softLimit(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.5) return x;
  const y = 0.5 + 0.5 * Math.tanh((a - 0.5) * 2);
  return x < 0 ? -y : y;
}

/** The echoes' own ceiling: unchanged to ±1, then bending to ±1.5 (splices that pile up stay in reach). */
function ceiling(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 1) return x;
  const y = 1 + 0.5 * Math.tanh((a - 1) * 2);
  return x < 0 ? -y : y;
}

export class Geode implements Effect {
  gr = 0;
  private readonly host: Host;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly mask: number;
  private w = 0;
  private params: Record<string, number> = {};
  private beat = 0;
  private s: GeodeShape;
  // each slot's splice: where it is (frames in), its length, its fades, how far back its middle reads,
  // its two pitches (as read rates) and which way it plays
  private readonly k = new Float64Array(SLOTS);
  private readonly len = new Float64Array(SLOTS);
  private readonly fadeIn = new Float64Array(SLOTS);
  /** Frames in when its fade out begins (Infinity: not yet, the next splice hasn't come). */
  private readonly outAt = new Float64Array(SLOTS);
  private readonly fadeOut = new Float64Array(SLOTS);
  private readonly lag = new Float64Array(SLOTS);
  private readonly rateL = new Float64Array(SLOTS);
  private readonly rateR = new Float64Array(SLOTS);
  private readonly back = new Uint8Array(SLOTS);
  private readonly live = new Uint8Array(SLOTS);
  /** The slot last begun, and frames until the next begins. */
  private last = 0;
  private until = 0;
  /** The fade the last splice asks of the one that follows it (frames). */
  private nextFade = LEAST_FADE;
  private seed = 0x2545f491;
  // the loop's filters: Tone's two-pole low pass and a one-pole high pass under the rumble, per side
  private lp1L = 0;
  private lp2L = 0;
  private lp1R = 0;
  private lp2R = 0;
  private hpL = 0;
  private hpR = 0;
  private hpK = 0;
  /** Tone's corner as it glides (Hz), the mix's and the recycle's levels as they glide. */
  private tone = -1;
  private mix = -1;
  private recycle = -1;
  private glide = 0;
  constructor(host: Host) {
    this.host = host;
    // (the farthest back a splice reads: a reversed splice two octaves up, its lag and its run)
    const most = (GEODE_MAX_DELAY + ((1 + 4) * GEODE_MAX_SPLICE) / 2 + ((1 + 4) * GEODE_MAX_SPLICE) / 2) * host.sr;
    let size = 1024;
    while (size < most + 64) size <<= 1;
    this.bufL = new Float32Array(size);
    this.bufR = new Float32Array(size);
    this.mask = size - 1;
    this.s = geodeShape({}, 0.5);
    this.hpK = 1 - Math.exp((-2 * Math.PI * 30) / host.sr);
    this.glide = 1 - Math.exp(-1 / (0.02 * host.sr));
  }
  setParams(p: Record<string, number>): void {
    this.params = p;
    this.beat = this.host.beatSeconds();
    this.s = geodeShape(p, this.beat);
  }
  private random(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }
  /** A splice begins: everything it plays by is settled now. */
  private begin(): void {
    const s = this.s;
    const sr = this.host.sr;
    const slot = (this.last + 1) % SLOTS;
    // the one before fades out as this comes in
    const prev = this.last;
    const scatter = s.pitchMod > 0 ? s.pitchMod * (this.random() * 2 - 1) : 0;
    const stretch = s.spliceMod > 0 ? 1 + 0.75 * s.spliceMod * (this.random() * 2 - 1) : 1;
    const shift = (pitch: number, detune: number) => {
      const base = pitch - detune;
      const semis = (scatter ? lockPitch(base + scatter, s.lock) : base) + detune;
      return 2 ** (Math.max(-MOST_SHIFT, Math.min(MOST_SHIFT, semis)) / 12);
    };
    const rl = shift(s.pitchL, s.detune);
    const rr = shift(s.pitchR, s.pitchR === s.pitchL ? s.detune : -s.detune);
    const seconds = Math.min(GEODE_MAX_SPLICE, Math.max(0.01, s.splice * stretch));
    const len = Math.max(4 * LEAST_FADE, Math.round(seconds * sr));
    const own = Math.min(len / 2, Math.max(LEAST_FADE, (s.fade * len) / 2));
    const fadeIn = Math.min(own, this.nextFade);
    if (this.live[prev]) {
      // (the one playing fades out over the same frames this one fades in over)
      const kp = this.k[prev] as number;
      this.outAt[prev] = Math.min(kp, (this.len[prev] as number) - fadeIn);
      this.fadeOut[prev] = Math.min(fadeIn, (this.len[prev] as number) - (this.outAt[prev] as number));
    }
    // how far back its middle reads: far enough for the faster (or the backwards) of its two voices
    const far = s.reverse ? Math.max(rl, rr) : Math.abs(rl - 1) > Math.abs(rr - 1) ? rl : rr;
    const lag = geodeLag(s.delay, len / sr, far, s.reverse) * sr + MARGIN;
    this.k[slot] = 0;
    this.len[slot] = len;
    this.fadeIn[slot] = this.live[prev] ? fadeIn : own;
    this.outAt[slot] = len - own;
    this.fadeOut[slot] = own;
    this.lag[slot] = lag;
    this.rateL[slot] = rl;
    this.rateR[slot] = rr;
    this.back[slot] = s.reverse ? 1 : 0;
    this.live[slot] = 1;
    this.last = slot;
    this.nextFade = own;
    this.until = len - own;
  }
  /** `d` frames before the write head, between frames (four-point). */
  private read(buf: Float32Array, d: number): number {
    const pos = this.w - 1 - d;
    const i = Math.floor(pos);
    const t = pos - i;
    const m = this.mask;
    const xm1 = buf[(i - 1) & m] as number;
    const x0 = buf[i & m] as number;
    const x1 = buf[(i + 1) & m] as number;
    const x2 = buf[(i + 2) & m] as number;
    const c = (x1 - xm1) * 0.5;
    const v = x0 - x1;
    const ww = c + v;
    const a = ww + v + (x2 - x0) * 0.5;
    return ((a * t - (ww + a)) * t + c) * t + x0;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const beat = this.host.beatSeconds();
    if (beat !== this.beat) {
      this.beat = beat;
      this.s = geodeShape(this.params, beat);
    }
    const s = this.s;
    const sr = this.host.sr;
    if (this.tone < 0) {
      this.tone = s.tone;
      this.mix = s.mix;
      this.recycle = s.recycle;
    }
    // Tone's corner glides a block at a time (a two-pole state-variable low pass, tuned by tan)
    this.tone += (s.tone - this.tone) * Math.min(1, (n / sr) * 30);
    const g = Math.tan((Math.PI * Math.min(this.tone, sr * 0.45)) / sr);
    const res = Math.SQRT2;
    const a1 = 1 / (1 + g * (g + res));
    const { bufL, bufR, mask, glide, hpK } = this;
    const { k, len, fadeIn, outAt, fadeOut, lag, rateL, rateR, back, live } = this;
    let { lp1L, lp2L, lp1R, lp2R, hpL, hpR, mix, recycle } = this;
    const mixTo = s.mix;
    const recTo = s.recycle;
    for (let i = 0; i < n; i++) {
      if (this.until <= 0) this.begin();
      this.until--;
      let yl = 0;
      let yr = 0;
      for (let j = 0; j < SLOTS; j++) {
        if (!live[j]) continue;
        const kk = k[j] as number;
        const L = len[j] as number;
        // its level: up over its fade in, down over its fade out (equal power: the two splices
        // are different sounds, mostly, so it's their powers that add to one)
        let env = 1;
        const fi = fadeIn[j] as number;
        if (kk < fi) env = quarter(kk / fi);
        const oa = outAt[j] as number;
        if (kk >= oa) {
          const fo = fadeOut[j] as number;
          const t = (kk - oa) / fo;
          if (t >= 1) {
            live[j] = 0;
            continue;
          }
          env *= quarter(1 - t);
        }
        const from = kk - L * 0.5;
        const lg = lag[j] as number;
        let dl: number;
        let dr: number;
        if (back[j]) {
          dl = lg + (1 + (rateL[j] as number)) * from;
          dr = lg + (1 + (rateR[j] as number)) * from;
        } else {
          dl = lg - ((rateL[j] as number) - 1) * from;
          dr = lg - ((rateR[j] as number) - 1) * from;
        }
        yl += env * this.read(bufL, dl < MARGIN ? MARGIN : dl);
        yr += env * this.read(bufR, dr < MARGIN ? MARGIN : dr);
        k[j] = kk + 1;
        if (kk + 1 >= L) live[j] = 0;
      }
      // Tone (a state-variable low pass, trapezoidal: v1 its band, v2 its low), then the rumble taken out
      let v1 = a1 * (lp1L + g * (yl - lp2L));
      let v2 = lp2L + g * v1;
      lp1L = 2 * v1 - lp1L;
      lp2L = 2 * v2 - lp2L;
      hpL += (v2 - hpL) * hpK;
      const ol = ceiling(v2 - hpL);
      v1 = a1 * (lp1R + g * (yr - lp2R));
      v2 = lp2R + g * v1;
      lp1R = 2 * v1 - lp1R;
      lp2R = 2 * v2 - lp2R;
      hpR += (v2 - hpR) * hpK;
      const or = ceiling(v2 - hpR);
      mix += (mixTo - mix) * glide;
      recycle += (recTo - recycle) * glide;
      const a = l[i] as number;
      const b = r[i] as number;
      const w = this.w;
      bufL[w] = a + softLimit(ol * recycle);
      bufR[w] = b + softLimit(or * recycle);
      this.w = (w + 1) & mask;
      const dry = mix < 0.5 ? 1 : 2 * (1 - mix);
      const wet = mix > 0.5 ? 1 : 2 * mix;
      l[i] = a * dry + ol * wet;
      r[i] = b * dry + or * wet;
    }
    const tiny = (x: number) => (Math.abs(x) < 1e-20 ? 0 : x);
    this.lp1L = tiny(lp1L);
    this.lp2L = tiny(lp2L);
    this.lp1R = tiny(lp1R);
    this.lp2R = tiny(lp2R);
    this.hpL = tiny(hpL);
    this.hpR = tiny(hpR);
    this.mix = mix;
    this.recycle = recycle;
  }
  reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.w = 0;
    this.live.fill(0);
    this.until = 0;
    this.last = 0;
    this.nextFade = LEAST_FADE;
    this.seed = 0x2545f491;
    this.lp1L = this.lp2L = this.lp1R = this.lp2R = this.hpL = this.hpR = 0;
    this.tone = -1;
  }
}
