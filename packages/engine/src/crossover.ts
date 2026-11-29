/**
 * Crossovers: where the band effects (the Multiband Compressor, the De-esser, the Imager) split the
 * sound by frequency.
 */
import { Biquad } from './dsp.ts';

/**
 * A crossover point: the sound below it and the sound above it, each through a fourth-order
 * Linkwitz-Riley filter (two Butterworth sections), so the two add back up flat. `ap` is what the
 * two sum to (an all-pass with the crossover's phase), for a band that didn't go through it.
 */
export class Split {
  private readonly lp = [new Biquad(), new Biquad()];
  private readonly hp = [new Biquad(), new Biquad()];
  readonly ap = new Biquad();
  set(freq: number, sr: number): void {
    for (const f of this.lp) f.set('lowpass', freq, Math.SQRT1_2, 0, sr);
    for (const f of this.hp) f.set('highpass', freq, Math.SQRT1_2, 0, sr);
    this.ap.set('allpass', freq, Math.SQRT1_2, 0, sr);
  }
  /** `l`, `r` become what's below the point; `hl`, `hr` what's above. */
  run(l: Float32Array, r: Float32Array, hl: Float32Array, hr: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      hl[i] = l[i] as number;
      hr[i] = r[i] as number;
    }
    for (const f of this.lp) f.process(l, r, n);
    for (const f of this.hp) f.process(hl, hr, n);
  }
  reset(): void {
    for (const f of [...this.lp, ...this.hp, this.ap]) f.reset();
  }
}
