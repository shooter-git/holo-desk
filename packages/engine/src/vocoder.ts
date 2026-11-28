/**
 * Vocoder: one sound speaking through another. The voice is split into bands and each band's level
 * followed; the carrier (a synth, a pad, a buzz) is split into the same bands and each one played at
 * the level the voice has there. So the carrier keeps its notes and takes on the voice's words.
 */
import { paramValue, VOCODER_BANDS } from '@holo/session';
import { dbToGain, Noise } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

export const VOCODER_MAX = 32;

const toward = (seconds: number, sr: number): number => 1 - Math.exp(-1 / Math.max(1, seconds * sr));

/** A bank of band-pass filters (two in a row for each band: steep skirts), mono, its state in flat arrays. */
class Bank {
  count = 0;
  /** b0 (b1 is 0, b2 is -b0), a1, a2 for each band. */
  private readonly b0 = new Float64Array(VOCODER_MAX);
  private readonly a1 = new Float64Array(VOCODER_MAX);
  private readonly a2 = new Float64Array(VOCODER_MAX);
  private readonly z = new Float64Array(VOCODER_MAX * 4);
  /** Each band's output for the last sample in. */
  readonly out = new Float64Array(VOCODER_MAX);
  set(count: number, low: number, high: number, q: number, shift: number, sr: number): void {
    this.count = count;
    for (let b = 0; b < count; b++) {
      const f = Math.min(sr * 0.45, low * (high / low) ** (count > 1 ? b / (count - 1) : 0) * shift);
      const w = (2 * Math.PI * f) / sr;
      const alpha = Math.sin(w) / (2 * q);
      const a0 = 1 + alpha;
      this.b0[b] = alpha / a0;
      this.a1[b] = (-2 * Math.cos(w)) / a0;
      this.a2[b] = (1 - alpha) / a0;
    }
  }
  run(x: number): void {
    const { count, b0, a1, a2, z, out } = this;
    for (let b = 0; b < count; b++) {
      const g = b0[b] as number;
      const p = a1[b] as number;
      const q = a2[b] as number;
      const o = b * 4;
      // (a band-pass: b1 is nothing and b2 is b0 turned over)
      const y1 = g * x + (z[o] as number);
      z[o] = -p * y1 + (z[o + 1] as number);
      z[o + 1] = -g * x - q * y1;
      const y2 = g * y1 + (z[o + 2] as number);
      z[o + 2] = -p * y2 + (z[o + 3] as number);
      z[o + 3] = -g * y1 - q * y2;
      out[b] = y2;
    }
  }
  flush(): void {
    const z = this.z;
    for (let i = 0; i < this.count * 4; i++) if (Math.abs(z[i] as number) < 1e-25) z[i] = 0;
  }
  reset(): void {
    this.z.fill(0);
    this.out.fill(0);
  }
}

/**
 * The plugin sits on one track and listens to another (its side chain). By default the side chain
 * is the voice and this track the carrier: put it on a pad, point it at the vocal. With no side
 * chain the track is its own voice and the carrier is made here: Noise (a whisper) or Buzz (a
 * sawtooth on one note: the robot). Formant moves the carrier's bands against the voice's (up:
 * smaller, down: larger). Sibilance lets the voice's own "s" and "t" through, which no carrier has.
 *
 * Its window's readings (scope): how many bands, then each band's level (0–1).
 */
export class Vocoder implements Effect {
  gr = 0;
  readonly scope = new Float32Array(1 + VOCODER_MAX);
  private readonly hear = new Bank();
  private readonly playL = new Bank();
  private readonly playR = new Bank();
  private readonly env = new Float64Array(VOCODER_MAX);
  private voice = 0;
  private carrier = 0;
  private att = 0;
  private rel = 0;
  private sib = 0;
  private dry = 0;
  private out = 1;
  private makeup = 1;
  private buzzStep = 0;
  private buzz = 0;
  private sibL = 0;
  private sibR = 0;
  private sibCoef = 0;
  /** The voice's level over all its bands, lately (what evens out a loud word and a quiet one). */
  private level = 0;
  private even = 0;
  /** What holds its own sound under full scale (a voice all on one note fills one band to the brim). */
  private limit = 1;
  private limitBack = 0;
  private readonly noise = new Noise(77003);
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('vocoder', p, id);
    const sr = this.host.sr;
    const count = VOCODER_BANDS[Math.round(v('bands'))] ?? 16;
    const low = v('low');
    const high = Math.max(v('high'), low * 2);
    // each band as wide as its share of the range, narrowed by Resonance
    const octaves = Math.log2(high / low) / Math.max(1, count - 1);
    const q = (1 / (2 * Math.sinh((Math.LN2 / 2) * octaves))) * (0.6 + (v('resonance') / 100) * 1.8);
    this.hear.set(count, low, high, q, 1, sr);
    const shift = 2 ** (v('formant') / 12);
    this.playL.set(count, low, high, q, shift, sr);
    this.playR.set(count, low, high, q, shift, sr);
    this.voice = Math.round(v('voice'));
    this.carrier = Math.round(v('carrier'));
    this.att = toward(v('attack') / 1000, sr);
    this.rel = toward(v('release') / 1000, sr);
    this.sib = v('sibilance') / 100;
    // (Dry all the way down is off)
    this.dry = v('dry') <= -60 ? 0 : dbToGain(v('dry'));
    this.out = dbToGain(v('output'));
    // (what brings the bands' sum back to about the carrier's own level under an ordinary voice)
    this.makeup = 37 * (0.8 + q * 0.12) * (count / 16) ** 0.25;
    this.buzzStep = (440 * 2 ** ((v('note') - 69) / 12)) / sr;
    this.sibCoef = 1 - Math.exp((-2 * Math.PI * 5200) / sr);
    this.even = toward(0.03, sr);
    this.limitBack = toward(0.08, sr);
    this.scope[0] = count;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { kl, kr, hear, playL, playR, env, att, rel, sib, dry, out, makeup, noise, buzzStep, sibCoef } = this;
    const keyed = kl !== null && kr !== null;
    // without a side chain the track is the voice, and a carrier that would be the track or the
    // side chain is the buzz instead (the plugin alone on a vocal: the robot)
    const voiceKey = keyed && this.voice === 0;
    let carrier = this.carrier;
    if (!keyed && carrier < 2) carrier = 3;
    else if (keyed && carrier === 1 && voiceKey) carrier = 0;
    else if (keyed && carrier === 0 && !voiceKey) carrier = 1;
    const count = hear.count;
    let { buzz, sibL, sibR, level, limit } = this;
    const { even, limitBack } = this;
    let held = 1;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const va = voiceKey ? (kl[i] as number) : a;
      const vb = voiceKey ? (kr[i] as number) : b;
      let ca: number;
      let cb: number;
      if (carrier === 0) {
        ca = a;
        cb = b;
      } else if (carrier === 1 && keyed) {
        ca = kl[i] as number;
        cb = kr[i] as number;
      } else if (carrier === 2) {
        noise.step();
        ca = noise.value * 0.5;
        noise.step();
        cb = noise.value * 0.5;
      } else {
        // a sawtooth, its corner rounded where it falls (so it doesn't alias harshly)
        buzz += buzzStep;
        if (buzz >= 1) buzz -= 1;
        let s = 2 * buzz - 1;
        if (buzz < buzzStep) {
          const t = buzz / buzzStep;
          s -= t + t - t * t - 1;
        } else if (buzz > 1 - buzzStep) {
          const t = (buzz - 1) / buzzStep;
          s -= t * t + t + t + 1;
        }
        ca = cb = s * 0.5;
      }
      hear.run((va + vb) * 0.5);
      playL.run(ca);
      playR.run(cb);
      let yl = 0;
      let yr = 0;
      let total = 0;
      const ho = hear.out;
      const lo = playL.out;
      const ro = playR.out;
      for (let k = 0; k < count; k++) {
        const x = Math.abs(ho[k] as number);
        let e = env[k] as number;
        e += (x - e) * (x > e ? att : rel);
        env[k] = e;
        total += e;
        yl += (lo[k] as number) * e;
        yr += (ro[k] as number) * e;
      }
      // a voice twice as loud comes out half again as loud, not twice: every word carries, and a
      // shout doesn't run off the meters
      level += (total - level) * even;
      const g = makeup / Math.sqrt(level + 1e-5);
      yl *= g;
      yr *= g;
      const peak = Math.abs(yl) > Math.abs(yr) ? Math.abs(yl) : Math.abs(yr);
      const need = peak > 0.9 ? 0.9 / peak : 1;
      limit = need < limit ? need : limit + (need - limit) * limitBack;
      if (limit < held) held = limit;
      // the voice's own top end (above 5 kHz), for its consonants
      sibL += (va - sibL) * sibCoef;
      sibR += (vb - sibR) * sibCoef;
      l[i] = (yl * limit + (va - sibL) * sib) * out + a * dry;
      r[i] = (yr * limit + (vb - sibR) * sib) * out + b * dry;
    }
    hear.flush();
    playL.flush();
    playR.flush();
    this.buzz = buzz;
    this.level = level < 1e-12 ? 0 : level;
    this.limit = limit > 0.999999 ? 1 : limit;
    this.gr = held >= 1 ? 0 : 20 * Math.log10(held);
    this.sibL = Math.abs(sibL) < 1e-20 ? 0 : sibL;
    this.sibR = Math.abs(sibR) < 1e-20 ? 0 : sibR;
    for (let k = 0; k < count; k++) {
      const e = env[k] as number;
      if (e < 1e-12) env[k] = 0;
      // (shown on a scale where an ordinary voice fills the bars)
      this.scope[1 + k] = Math.min(1, Math.sqrt(e * 6));
    }
  }
  reset(): void {
    this.hear.reset();
    this.playL.reset();
    this.playR.reset();
    this.env.fill(0);
    this.sibL = this.sibR = 0;
    this.level = 0;
    this.limit = 1;
    this.buzz = 0;
    this.scope.fill(0, 1);
  }
}
