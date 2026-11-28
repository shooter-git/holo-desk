/**
 * Pitch Shifter: the sound played back higher or lower without getting shorter or longer. It keeps
 * the last moment of the sound and reads it with two heads that move faster (up) or slower (down)
 * than it's written, each fading out as it runs out of room and coming back in somewhere fresh while
 * the other is at full level. Where a head comes back in is chosen so its wave lines up with the
 * other head's, which is what keeps a held note from wobbling.
 */
import { paramValue } from '@holo/session';
import type { Effect, Host } from './fx.ts';

/** A head's run, in seconds, for each grain size: short keeps a drum's hit sharp, long keeps a chord smooth. */
const GRAIN_SECONDS = [0.022, 0.045, 0.085];
/** How far around its place a head may come back in to line up (seconds: a low note's period and a bit). */
const SEARCH_SECONDS = 0.014;
/** The stretch compared when lining up (seconds), read every `HOP`th frame, tried every `HOP`th place. */
const MATCH_SECONDS = 0.008;
const HOP = 3;

/** One side: its memory and its two heads. */
class Shifter {
  private readonly buf: Float32Array;
  private readonly mask: number;
  private w = 0;
  /** Each head's distance behind the write head (frames), and where it is in its run (0–1). */
  private d0 = 0;
  private d1 = 0;
  private p0 = 0;
  private p1 = 0.5;
  constructor(size: number) {
    let s = 1024;
    while (s < size) s <<= 1;
    this.buf = new Float32Array(s);
    this.mask = s - 1;
  }
  private at(d: number): number {
    const pos = this.w - 1 - d;
    const i = Math.floor(pos);
    const t = pos - i;
    const { buf, mask } = this;
    const xm1 = buf[(i - 1) & mask] as number;
    const x0 = buf[i & mask] as number;
    const x1 = buf[(i + 1) & mask] as number;
    const x2 = buf[(i + 2) & mask] as number;
    const c = (x1 - xm1) * 0.5;
    const v = x0 - x1;
    const ww = c + v;
    const a = ww + v + (x2 - x0) * 0.5;
    return ((a * t - (ww + a)) * t + c) * t + x0;
  }
  /**
   * Where a head comes back in: near `want` frames behind, at the place within `search` of it whose
   * wave best matches what the other head (at `other` behind) is about to play.
   */
  private align(want: number, other: number, search: number, match: number, least: number): number {
    const { buf, mask } = this;
    const base = this.w - 1;
    let best = want;
    let bestScore = -Infinity;
    // (never nearer than `least`: going up, that is as far back as the head will travel in its run)
    const from = Math.max(least, want - search);
    const to = Math.max(from, want + search);
    const ref = Math.round(base - other);
    for (let d = from; d <= to; d += HOP) {
      const cand = Math.round(base - d);
      let dot = 0;
      let power = 1e-9;
      for (let k = 0; k < match; k += HOP) {
        const x = buf[(cand - k) & mask] as number;
        dot += x * (buf[(ref - k) & mask] as number);
        power += x * x;
      }
      // (the best match for its size: a loud stretch isn't chosen for being loud)
      const score = dot / Math.sqrt(power);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }
  /** One sample in, one out: `ratio` the pitch (2 an octave up), `grain` a head's run in frames. */
  run(x: number, ratio: number, grain: number, search: number, match: number): number {
    this.buf[this.w] = x;
    this.w = (this.w + 1) & this.mask;
    // a head's distance behind changes by (1 - ratio) a frame: going up it catches the write head,
    // going down it falls behind
    const drift = 1 - ratio;
    const span = Math.abs(drift) * grain;
    const step = 1 / grain;
    const least = 4;
    // going up a run starts far back and ends near; going down the other way round
    const start = drift < 0 ? span + least + match : least + match;
    // (the nearest it may start: with room to play its whole run without catching the write head)
    const nearest = drift < 0 ? span + least + 2 : least;
    this.p0 += step;
    this.p1 += step;
    this.d0 += drift;
    this.d1 += drift;
    if (this.p0 >= 1) {
      this.p0 -= 1;
      this.d0 = span > 1 ? this.align(start, this.d1, search, match, nearest) : start;
    }
    if (this.p1 >= 1) {
      this.p1 -= 1;
      this.d1 = span > 1 ? this.align(start, this.d0, search, match, nearest) : start;
    }
    if (this.d0 < least) this.d0 = least;
    if (this.d1 < least) this.d1 = least;
    // each head's level: up and down over its run, the two always adding to one
    const g0 = 0.5 - 0.5 * Math.cos(2 * Math.PI * this.p0);
    return this.at(this.d0) * g0 + this.at(this.d1) * (1 - g0);
  }
  reset(): void {
    this.buf.fill(0);
    this.w = 0;
    this.d0 = this.d1 = 0;
    this.p0 = 0;
    this.p1 = 0.5;
  }
}

/**
 * Semitones and Cents set the pitch; Spread tunes the left a little under it and the right a little
 * over (with no shift at all, that alone is the classic thickener). Delay and Feedback send what
 * comes out round again, each time shifted once more: a rising or falling echo. Grain is how long
 * each piece of the sound is: Short for drums, Long for chords.
 */
export class PitchShifter implements Effect {
  gr = 0;
  private ratioL = 1;
  private ratioR = 1;
  private grain = 2048;
  private search = 600;
  private match = 380;
  private mix = 1;
  private feedback = 0;
  private delay = 0;
  private readonly a: Shifter;
  private readonly b: Shifter;
  private readonly fbL: Float32Array;
  private readonly fbR: Float32Array;
  private readonly dryL: Float32Array;
  private readonly dryR: Float32Array;
  private fw = 0;
  private dw = 0;
  private hold = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    const room = Math.ceil((GRAIN_SECONDS[2] as number) * sr * 4 + SEARCH_SECONDS * sr * 2 + 4096);
    this.a = new Shifter(room);
    this.b = new Shifter(room);
    let size = 1024;
    while (size < 0.52 * sr) size <<= 1;
    this.fbL = new Float32Array(size);
    this.fbR = new Float32Array(size);
    this.dryL = new Float32Array(size);
    this.dryR = new Float32Array(size);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('pitchshift', p, id);
    const sr = this.host.sr;
    const semis = v('semitones') + v('cents') / 100;
    const spread = v('spread') / 100;
    this.ratioL = 2 ** ((semis - spread) / 12);
    this.ratioR = 2 ** ((semis + spread) / 12);
    this.grain = Math.round((GRAIN_SECONDS[Math.round(v('grain'))] ?? 0.045) * sr);
    this.search = Math.round(SEARCH_SECONDS * sr);
    this.match = Math.round(MATCH_SECONDS * sr);
    this.mix = v('mix') / 100;
    this.feedback = v('feedback') / 100;
    this.delay = Math.max(1, Math.round((v('delay') / 1000) * sr));
    // the untouched sound is held back by as much as the shifted one is, about (the middle of a
    // head's run), so the two stay together when they're mixed
    this.hold = Math.round(this.grain * 0.5 * Math.abs(1 - 2 ** (semis / 12)) + 4 + this.match);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { ratioL, ratioR, grain, search, match, mix, feedback, delay, hold, fbL, fbR, dryL, dryR } = this;
    const mask = fbL.length - 1;
    let { fw, dw } = this;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      dryL[dw] = a;
      dryR[dw] = b;
      const da = dryL[(dw - hold) & mask] as number;
      const db = dryR[(dw - hold) & mask] as number;
      dw = (dw + 1) & mask;
      let xa = a;
      let xb = b;
      if (feedback > 0) {
        xa += (fbL[(fw - delay) & mask] as number) * feedback;
        xb += (fbR[(fw - delay) & mask] as number) * feedback;
      }
      const ya = this.a.run(xa, ratioL, grain, search, match);
      const yb = this.b.run(xb, ratioR, grain, search, match);
      // (what goes round again is kept under full scale)
      fbL[fw] = ya > 1 ? 1 : ya < -1 ? -1 : ya;
      fbR[fw] = yb > 1 ? 1 : yb < -1 ? -1 : yb;
      fw = (fw + 1) & mask;
      l[i] = mix >= 1 ? ya : da + (ya - da) * mix;
      r[i] = mix >= 1 ? yb : db + (yb - db) * mix;
    }
    this.fw = fw;
    this.dw = dw;
  }
  reset(): void {
    this.a.reset();
    this.b.reset();
    this.fbL.fill(0);
    this.fbR.fill(0);
    this.dryL.fill(0);
    this.dryR.fill(0);
  }
}
