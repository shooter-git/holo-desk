/**
 * Bus Compressor: the console's mix-bus compressor, made to glue a mix together. Both sides are
 * heard at once (the louder one leads), so the stereo picture holds still; its threshold sits 16 dB
 * under full scale at 0 (−15 to +15 around that); a soft knee that tightens as the ratio rises (2, 4
 * or 10 to 1); the attack and release in a console's steps, and Auto release: two times at once, a
 * short one (≈80 ms) for a passing peak and a long one (seconds) that only builds up under steady
 * compression, so a mix breathes on its hits and doesn't pump between them. The side chain's
 * high-pass (12 dB an octave) keeps the kick from driving it. Make-up after; Mix blends it with the
 * sound that wasn't compressed.
 *
 * Auto Fade: switched on, the output fades away over Rate seconds along a fader's curve (slow at first,
 * faster near the bottom); switched off, it comes back up at the same rate. Automate it at the end of
 * a song for a fade-out every bounce plays the same.
 */
import { paramValue } from '@holo/session';
import { settle } from './charcomp.ts';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

export const BUS_ATTACKS = [0.1, 0.3, 1, 3, 10, 30];
export const BUS_RELEASES = [0.1, 0.3, 0.6, 1.2];
export const BUS_RATIOS = [2, 4, 10];
/** Threshold 0 is this far under full scale (dB). */
export const BUS_REFERENCE = -16;
/** Auto release's two times (90% of a step, ms), and how long steady compression takes to load the long one. */
const AUTO_SHORT = 80;
const AUTO_LONG = 6000;
const AUTO_LOAD = 900;

/** The knee's width at a ratio (dB): wide and gentle at 2:1, tight at 10:1. */
export function busKnee(ratio: number): number {
  return 12 / Math.sqrt(ratio);
}

/** How far (dB, ≥ 0) a level `x` dB over the threshold is held down, at a ratio. */
export function busReduction(over: number, ratio: number): number {
  const w = busKnee(ratio);
  const slope = 1 - 1 / ratio;
  if (over <= -w / 2) return 0;
  if (over >= w / 2) return slope * over;
  return (slope * (over + w / 2) ** 2) / (2 * w);
}

export class BusCompressor implements Effect {
  gr = 0;
  private readonly host: Host;
  private threshold = BUS_REFERENCE;
  private ratio = 4;
  private att = 0.1;
  private rel = 0.001;
  private auto = true;
  private autoShort = 0.01;
  private autoLong = 0.0001;
  private autoLoad = 0.001;
  private makeup = 1;
  private mix = 1;
  private useFilter = false;
  private readonly filter = new Biquad();
  /** The reduction now (dB, ≥ 0), and Auto release's long one. */
  private red = 0;
  private slow = 0;
  /** Auto Fade: where the fade is (0 up, 1 gone), and its step a frame (signed by the way it goes). */
  private fade = 0;
  private fadeStep = 0;
  private fadeOn = false;
  private rate = 10;
  private started = false;
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private keyL = new Float32Array(128);
  private keyR = new Float32Array(128);
  constructor(host: Host) {
    this.host = host;
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('buscomp', p, id);
    const sr = this.host.sr;
    this.threshold = BUS_REFERENCE + v('threshold');
    this.ratio = BUS_RATIOS[Math.round(v('ratio'))] ?? 4;
    this.att = settle(BUS_ATTACKS[Math.round(v('attack'))] ?? 30, sr);
    const release = Math.round(v('release'));
    this.auto = release >= BUS_RELEASES.length;
    this.rel = settle((BUS_RELEASES[release] ?? 0.6) * 1000, sr);
    this.autoShort = settle(AUTO_SHORT, sr);
    this.autoLong = settle(AUTO_LONG, sr);
    this.autoLoad = settle(AUTO_LOAD, sr);
    this.makeup = dbToGain(v('makeup'));
    this.mix = v('mix') / 100;
    const cut = v('scFilter');
    this.useFilter = cut > 20.5;
    if (this.useFilter) this.filter.set('highpass', cut, Math.SQRT1_2, 0, sr);
    this.rate = v('rate');
    const on = v('fade') >= 0.5;
    if (!this.started) {
      // (a song that starts faded, or is played from after its fade, starts where the fade left it)
      this.started = true;
      this.fadeOn = on;
      this.fade = on ? 1 : 0;
      this.fadeStep = 0;
    } else if (on !== this.fadeOn || this.fadeStep !== 0) {
      this.fadeOn = on;
      const step = 1 / (this.rate * sr);
      this.fadeStep = on ? step : -step;
      if (!on && this.fade <= 0) this.fadeStep = 0;
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.keyL.length < n) {
      this.keyL = new Float32Array(n);
      this.keyR = new Float32Array(n);
    }
    // what it hears: its own sound, or the side chain's; through the high-pass
    const hl = this.keyL;
    const hr = this.keyR;
    const keyed = this.kl !== null && this.kr !== null;
    for (let i = 0; i < n; i++) {
      hl[i] = keyed ? ((this.kl as Float32Array)[i] as number) : (l[i] as number);
      hr[i] = keyed ? ((this.kr as Float32Array)[i] as number) : (r[i] as number);
    }
    if (this.useFilter) this.filter.process(hl, hr, n);
    const { threshold, ratio, att, rel, auto, autoShort, autoLong, autoLoad, makeup, mix } = this;
    let { red, slow, fade } = this;
    let most = 0;
    const step = this.fadeStep;
    for (let i = 0; i < n; i++) {
      // the louder side's peak, in dB over the threshold, and how far that asks to hold it down
      const peak = Math.max(Math.abs(hl[i] as number), Math.abs(hr[i] as number));
      const over = 20 * Math.log10(peak + 1e-12) - threshold;
      const want = busReduction(over, ratio);
      if (want > red) red += (want - red) * att;
      else if (auto) {
        // two times at once: the short one lets a peak go quickly; the long one, loaded by steady
        // compression, holds the floor the short one can't fall below
        red += (want - red) * autoShort;
        slow += (red - slow) * (red > slow ? autoLoad : autoLong);
        if (red < slow) red = slow;
      } else red += (want - red) * rel;
      if (red > most) most = red;
      let g = dbToGain(-red) * makeup;
      // Auto Fade: a fader's curve, (1 − fade)³
      if (step !== 0) {
        fade = Math.min(1, Math.max(0, fade + step));
        if ((step < 0 && fade <= 0) || (step > 0 && fade >= 1)) this.fadeStep = 0;
      }
      if (fade > 0) {
        const k = 1 - fade;
        g *= k * k * k;
      }
      const a = l[i] as number;
      const b = r[i] as number;
      const dryGain = fade > 0 ? (1 - fade) ** 3 : 1;
      l[i] = a * dryGain * (1 - mix) + a * g * mix;
      r[i] = b * dryGain * (1 - mix) + b * g * mix;
    }
    if (red < 1e-6) red = 0;
    if (slow < 1e-6) slow = 0;
    this.red = red;
    this.slow = slow;
    this.fade = fade;
    this.gr = -most;
  }
  reset(): void {
    this.red = 0;
    this.slow = 0;
    this.filter.reset();
    this.gr = 0;
    // (played again from somewhere: the fade where its setting says, not halfway)
    this.fade = this.fadeOn ? 1 : 0;
    this.fadeStep = 0;
  }
}
