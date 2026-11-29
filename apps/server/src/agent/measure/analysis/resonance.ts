/**
 * Resonances: narrow peaks in a sound's spectrum that stay put while it plays (a boxy room, a ringing
 * drum, a harsh frequency in a voice or an amp), the ones an engineer notches with a narrow cut or a
 * Dynamic EQ band. Each frame's spectrum, on a 1/24-octave grid from 60 Hz to 12 kHz, is set against
 * itself smoothed over an octave; a resonance is a point that stands over its neighbours by the same
 * amount frame after frame (its median height), while the notes change around it. A peak at a
 * harmonic of a note the part plays a lot is said as such: it may be the music. Measuring only: it
 * lives with the host's measurements, out of HO[LO] Engine's code.
 */
import { fft } from '@holo/engine/fft';

export interface Resonance {
  /** Its frequency (Hz). */
  hz: number;
  /** How far it stands over its neighbours, as a median over the frames it sounds in (dB). */
  height: number;
  /** About how narrow (Q). */
  q: number;
  /** The share of the time the sound plays that it stands out (0–1). */
  share: number;
  /** A note (MIDI) the part plays a lot, of which it's a harmonic (1st–6th). */
  harmonicOf?: number;
}

const SIZE = 8192;
const HOP = 4096;
const LO = 60;
const HI = 12000;
const STEPS = 24;
const HALF = STEPS / 2;

/** The grid's frequencies: 1/24 octave apart, 60 Hz to 12 kHz. */
const GRID: number[] = (() => {
  const out: number[] = [];
  for (let f = LO; f <= HI; f *= 2 ** (1 / STEPS)) out.push(f);
  return out;
})();

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s[Math.floor(s.length / 2)] as number) : 0;
};

/**
 * A sound's resonances (at most `most`), strongest first. `notes` weighs how much of the time each
 * MIDI pitch plays (an instrument track's notes), to say when a peak may be one of them.
 */
export function findResonances(
  channels: readonly Float32Array[],
  sampleRate: number,
  notes: ReadonlyMap<number, number> = new Map(),
  most = 5,
): Resonance[] {
  const n = channels.reduce((m, c) => Math.max(m, c.length), 0);
  if (!n || !channels.length) return [];
  const w = new Float64Array(SIZE);
  for (let i = 0; i < SIZE; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE);
  const df = sampleRate / SIZE;
  // each grid point's bins: those within 1/48 octave of it, or the nearest one
  const bins = GRID.map((f) => {
    const a = Math.max(1, Math.round((f * 2 ** (-1 / 48)) / df));
    const b = Math.max(a + 1, Math.round((f * 2 ** (1 / 48)) / df) + 1);
    return [a, Math.min(b, SIZE / 2)] as const;
  });
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const frames: Float64Array[] = [];
  const energy: number[] = [];
  for (let at = 0; at + SIZE <= Math.max(n, SIZE); at += HOP) {
    for (let i = 0; i < SIZE; i++) {
      let v = 0;
      for (const c of channels) v += at + i < c.length ? (c[at + i] as number) : 0;
      re[i] = (v / channels.length) * (w[i] as number);
      im[i] = 0;
    }
    fft(re, im);
    const level = new Float64Array(GRID.length);
    let e = 0;
    for (let g = 0; g < GRID.length; g++) {
      const [a, b] = bins[g] as readonly [number, number];
      let p = 0;
      for (let k = a; k < b; k++) p += (re[k] as number) ** 2 + (im[k] as number) ** 2;
      p /= b - a;
      e += p;
      level[g] = 10 * Math.log10(p + 1e-20);
    }
    frames.push(level);
    energy.push(e);
    if (n <= SIZE) break;
  }
  // the frames it plays in: within 30 dB of its loudest (and not silence)
  const loud = Math.max(...energy);
  if (!(loud > 1e-12)) return [];
  const sounding = frames.filter((_, i) => (energy[i] as number) > loud * 1e-3);
  if (!sounding.length) return [];
  // each frame against itself smoothed over an octave
  const height: number[][] = GRID.map(() => []);
  for (const level of sounding) {
    for (let g = 0; g < GRID.length; g++) {
      let s = 0;
      let k = 0;
      for (let j = Math.max(0, g - HALF); j <= Math.min(GRID.length - 1, g + HALF); j++) {
        if (Math.abs(j - g) < 2) continue;
        s += level[j] as number;
        k++;
      }
      (height[g] as number[]).push((level[g] as number) - s / Math.max(1, k));
    }
  }
  const med = height.map(median);
  const out: Resonance[] = [];
  for (let g = 2; g < GRID.length - 2; g++) {
    const h = med[g] as number;
    if (h < 4 || h < (med[g - 1] as number) || h < (med[g + 1] as number)) continue;
    const share = (height[g] as number[]).filter((v) => v > 3).length / sounding.length;
    if (share < 0.5) continue;
    // its width where it falls to half its height either side, as a Q
    let lo = g;
    let hi = g;
    while (lo > 0 && (med[lo] as number) > h / 2) lo--;
    while (hi < GRID.length - 1 && (med[hi] as number) > h / 2) hi++;
    const octaves = Math.max(1, hi - lo) / STEPS;
    const r = 2 ** octaves;
    const q = Math.sqrt(r) / (r - 1);
    const hz = GRID[g] as number;
    const found: Resonance = {
      hz: Math.round(hz),
      height: Math.round(h * 10) / 10,
      q: Math.round(q * 10) / 10,
      share: Math.round(share * 100) / 100,
    };
    // a harmonic of a note it plays a fifth of the time or more
    const total = [...notes.values()].reduce((a, b) => a + b, 0);
    for (const [pitch, time] of notes) {
      if (!total || time / total < 0.15) continue;
      const f0 = 440 * 2 ** ((pitch - 69) / 12);
      for (let k = 1; k <= 6; k++)
        if (Math.abs(1200 * Math.log2(hz / (f0 * k))) < 40) {
          found.harmonicOf = pitch;
          break;
        }
      if (found.harmonicOf !== undefined) break;
    }
    out.push(found);
  }
  return out.sort((a, b) => b.height - a.height).slice(0, most);
}
