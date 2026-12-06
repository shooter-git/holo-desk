import { describe, expect, it } from 'vitest';
import { BROKE_MS, type Playback, type PlaybackReading, PlaybackWatch } from '../src/ui/playback-watch.ts';

const quiet: PlaybackReading = { load: 0.2, breaks: [0, 0, 0], heard: true };

/** Readings ten times a second from `from` (ms) to `to`, each one as `at` gives it; the last state. */
function run(w: PlaybackWatch, from: number, to: number, at: (t: number) => PlaybackReading): Playback {
  let state: Playback = 'fine';
  for (let t = from; t <= to; t += 100) state = w.read(t, at(t));
  return state;
}

describe('playback watch', () => {
  it('is fine while the load leaves room', () => {
    const w = new PlaybackWatch();
    expect(run(w, 0, 10_000, () => ({ ...quiet, load: 0.75 }))).toBe('fine');
  });

  it('is near the limit once the load has stayed high for a second, not for a moment', () => {
    const w = new PlaybackWatch();
    run(w, 0, 1000, () => quiet);
    // a rise for half a second: no warning
    expect(run(w, 1100, 1600, () => ({ ...quiet, load: 0.9 }))).toBe('fine');
    expect(run(w, 1700, 2000, () => quiet)).toBe('fine');
    // held for a second: near
    expect(run(w, 2100, 3000, () => ({ ...quiet, load: 0.85 }))).toBe('fine');
    expect(w.read(3100, { ...quiet, load: 0.85 })).toBe('near');
  });

  it('stays near until the load has been well under the line for two seconds', () => {
    const w = new PlaybackWatch();
    run(w, 0, 1500, () => ({ ...quiet, load: 0.9 }));
    // wavering about the line is still near: no flicker
    expect(run(w, 1600, 6000, (t) => ({ ...quiet, load: t % 200 ? 0.78 : 0.82 }))).toBe('near');
    expect(run(w, 6100, 7900, () => ({ ...quiet, load: 0.5 }))).toBe('near');
    expect(w.read(8100, { ...quiet, load: 0.5 })).toBe('fine');
  });

  it('shows a break up for a few seconds after the last one', () => {
    const w = new PlaybackWatch();
    w.read(0, quiet);
    // the song waited for its threads twice
    expect(w.read(100, { ...quiet, breaks: [0, 2, 0] })).toBe('broke');
    expect(run(w, 200, 100 + BROKE_MS - 100, () => ({ ...quiet, breaks: [0, 2, 0] }))).toBe('broke');
    expect(w.read(100 + BROKE_MS, { ...quiet, breaks: [0, 2, 0] })).toBe('fine');
    // the sound card ran short: again
    expect(w.read(6000, { ...quiet, breaks: [0, 2, 1] })).toBe('broke');
  });

  it('shows a wait for the device’s storage as a break up too (recordings played from there)', () => {
    const w = new PlaybackWatch();
    // the meter's four counters: overruns, waits for the threads, the sound card, waits for the storage
    w.read(0, { ...quiet, breaks: [0, 0, 0, 0] });
    expect(w.read(100, { ...quiet, breaks: [0, 0, 0, 1] })).toBe('broke');
    expect(w.read(100 + BROKE_MS, { ...quiet, breaks: [0, 0, 0, 1] })).toBe('fine');
    // its count started again (Reset, or the audio started again): nothing broke
    expect(w.read(6000, { ...quiet, breaks: [0, 0, 0, 0] })).toBe('fine');
  });

  it('a break up outranks near', () => {
    const w = new PlaybackWatch();
    run(w, 0, 1500, () => ({ ...quiet, load: 0.95 }));
    expect(w.read(1600, { ...quiet, load: 0.95, breaks: [1, 0, 0] })).toBe('broke');
    expect(run(w, 1700, 7000, () => ({ ...quiet, load: 0.95, breaks: [1, 0, 0] }))).toBe('near');
  });

  it('counts nothing nobody heard: a block that overran while a song arrived, stopped and silent', () => {
    const w = new PlaybackWatch();
    w.read(0, { ...quiet, heard: false });
    expect(w.read(100, { ...quiet, heard: false, breaks: [3, 0, 0] })).toBe('fine');
    // (and those aren't held over to the next reading that is heard)
    expect(w.read(200, { ...quiet, breaks: [3, 0, 0] })).toBe('fine');
  });

  it('starts counting where it first looks, and again where a counter starts over', () => {
    const w = new PlaybackWatch();
    // what broke before the studio looked (a song opened earlier) isn't news
    expect(w.read(0, { ...quiet, breaks: [5, 9, 2] })).toBe('fine');
    // Reset in Settings, HO[LO] Engine reopening its device: back to zero is no break
    expect(w.read(100, { ...quiet, breaks: [0, 0, 0] })).toBe('fine');
    expect(w.read(200, { ...quiet, breaks: [0, 0, 1] })).toBe('broke');
  });
});
