/**
 * Whether playback keeps up, in one word anyone can read at a glance: fine; near this device's limit
 * (the engine has taken most of each block's time for a while, so the sound may soon crackle or the
 * song slow down); or broke up just now (the sound did break: a block overran its time, the song
 * waited for the threads that play it ahead or for the device's storage its recordings play from, or
 * HO[LO] Engine's sound card ran short). The DSP meter
 * takes its colour from it, and where there's no meter (a phone, a narrow window, a tablet) a sign
 * shows it, and only while it isn't fine.
 */
export type Playback = 'fine' | 'near' | 'broke';

/** The load that counts as near the limit: the busier of the audio thread and the busiest worker, averaged. */
export const NEAR_AT = 0.8;
/** How long the load has to stay there before it counts (ms): a moment's rise is no warning. */
export const NEAR_AFTER_MS = 1000;
/** Back to fine once the load has stayed under this for a while (a little lower: no flicker at the line). */
export const CALM_AT = 0.7;
export const CALM_AFTER_MS = 2000;
/** How long a break up shows after the last one (ms): long enough to tie it to what was heard. */
export const BROKE_MS = 5000;

export interface PlaybackReading {
  /** The busier of the audio thread's and the busiest worker's average share of each block's time. */
  load: number;
  /**
   * The counts of what broke the sound, each from its own counter: they only grow, but a counter
   * can start again from zero (Reset in Settings, HO[LO] Engine reopening its device).
   */
  breaks: readonly number[];
  /**
   * Whether a break would have been heard: the song playing, or the mix sounding. A block that
   * overran while a song arrived, stopped and silent, broke nothing anyone heard.
   */
  heard: boolean;
}

export class PlaybackWatch {
  private seen: number[] = [];
  private brokeAt = Number.NEGATIVE_INFINITY;
  /** Since when the load has been at NEAR_AT or over (-1: it isn't). */
  private overSince = -1;
  /** Since when it has been under CALM_AT (-1: it isn't). */
  private calmSince = -1;
  private near = false;

  read(now: number, r: PlaybackReading): Playback {
    for (let i = 0; i < r.breaks.length; i++) {
      const count = r.breaks[i] as number;
      const was = this.seen[i];
      // (the first reading of a counter, or one that started again, is where counting starts)
      if (was !== undefined && count > was && r.heard) this.brokeAt = now;
      this.seen[i] = count;
    }
    if (r.load >= NEAR_AT) {
      if (this.overSince < 0) this.overSince = now;
      if (now - this.overSince >= NEAR_AFTER_MS) this.near = true;
    } else this.overSince = -1;
    if (r.load < CALM_AT) {
      if (this.calmSince < 0) this.calmSince = now;
      if (now - this.calmSince >= CALM_AFTER_MS) this.near = false;
    } else this.calmSince = -1;
    if (now - this.brokeAt < BROKE_MS) return 'broke';
    return this.near ? 'near' : 'fine';
  }
}
