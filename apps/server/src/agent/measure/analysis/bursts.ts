/**
 * Esses and plosives in a recording: the sibilance a De-esser takes down (bursts of 5–10 kHz standing
 * over the voice's body, 300 Hz–3 kHz) and the pops a low cut or a de-plosive edit takes out (short
 * bursts under 150 Hz). Frames of about 5 ms; a burst is where the band jumps over its own usual level
 * for a while and stands over the body. Measuring only: it lives with the host's measurements, out of
 * HO[LO] Engine's code.
 */
import { fft } from '@holo/engine/fft';

export interface Burst {
  /** Seconds in. */
  at: number;
  /** How long (s). */
  length: number;
  /** The band's level at its loudest (dBFS) and how far it stands over the body (dB). */
  level: number;
  over: number;
}

export interface Bursts {
  esses: Burst[];
  plosives: Burst[];
  /** The esses' usual level (dBFS, the median of their loudest frames); null with none. */
  essLevel: number | null;
}

const SIZE = 1024;
const HOP = 256;

/** A recording's esses and plosives, each list in time order. */
export function findBursts(channels: readonly Float32Array[], sampleRate: number): Bursts {
  const n = channels.reduce((m, c) => Math.max(m, c.length), 0);
  const none: Bursts = { esses: [], plosives: [], essLevel: null };
  if (n < SIZE || !channels.length) return none;
  const w = new Float64Array(SIZE);
  let w2 = 0;
  for (let i = 0; i < SIZE; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE);
    w2 += (w[i] as number) ** 2;
  }
  const scale = 2 / (SIZE * w2);
  const df = sampleRate / SIZE;
  const band = (lo: number, hi: number) =>
    [Math.max(1, Math.round(lo / df)), Math.min(SIZE / 2, Math.round(hi / df))] as const;
  const [sa, sb] = band(5000, 10000);
  const [ba, bb] = band(300, 3000);
  const [la, lb] = band(20, 150);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const sib: number[] = [];
  const body: number[] = [];
  const low: number[] = [];
  const db = (p: number) => 10 * Math.log10(p + 1e-20);
  for (let at = 0; at + SIZE <= n; at += HOP) {
    for (let i = 0; i < SIZE; i++) {
      let v = 0;
      for (const c of channels) v += at + i < c.length ? (c[at + i] as number) : 0;
      re[i] = (v / channels.length) * (w[i] as number);
      im[i] = 0;
    }
    fft(re, im);
    const sum = (a: number, b: number) => {
      let p = 0;
      for (let k = a; k < b; k++) p += (re[k] as number) ** 2 + (im[k] as number) ** 2;
      return p * scale;
    };
    sib.push(db(sum(sa, sb)));
    body.push(db(sum(ba, bb)));
    low.push(db(sum(la, lb)));
  }
  const hop = HOP / sampleRate;
  const frames = sib.length;
  // where the voice sounds: its body within 40 dB of its loudest
  const loudest = Math.max(...body);
  const sounding = body.map((v) => v > loudest - 40 && v > -80);
  const usual = (v: number[]) => {
    const s = v.filter((_, i) => sounding[i]).sort((a, b) => a - b);
    return s.length ? (s[Math.floor(s.length / 2)] as number) : -120;
  };
  /** Runs of frames where `hit` holds, `min`–`max` seconds long, as bursts. */
  const runs = (hit: (i: number) => boolean, level: number[], min: number, max: number): Burst[] => {
    const out: Burst[] = [];
    for (let i = 0; i < frames; i++) {
      if (!hit(i)) continue;
      let j = i;
      while (j + 1 < frames && hit(j + 1)) j++;
      const length = (j - i + 1) * hop;
      if (length >= min && length <= max) {
        let top = i;
        for (let k = i; k <= j; k++) if ((level[k] as number) > (level[top] as number)) top = k;
        out.push({
          at: Math.round(((i * HOP + SIZE / 2) / sampleRate) * 1000) / 1000,
          length: Math.round(length * 1000) / 1000,
          level: Math.round((level[top] as number) * 10) / 10,
          over: Math.round(((level[top] as number) - (body[top] as number)) * 10) / 10,
        });
      }
      i = j;
    }
    return out;
  };
  // an ess: the top band 6 dB over its usual level, within 6 dB of the body or over it, and loud enough
  const sibUsual = usual(sib);
  const esses = runs(
    (i) =>
      (sib[i] as number) > sibUsual + 6 &&
      (sib[i] as number) > (body[i] as number) - 6 &&
      (sib[i] as number) > loudest - 30,
    sib,
    0.02,
    0.3,
  );
  // a plosive: the lows jumping 12 dB over the 300 ms before, over the body, briefly
  const back = Math.max(1, Math.round(0.3 / hop));
  const lowBefore = low.map((_, i) => {
    const s = low.slice(Math.max(0, i - back), Math.max(0, i - 2)).sort((a, b) => a - b);
    return s.length ? (s[Math.floor(s.length / 2)] as number) : -120;
  });
  const plosives = runs(
    (i) =>
      (low[i] as number) > (lowBefore[i] as number) + 12 &&
      (low[i] as number) > (body[i] as number) &&
      (low[i] as number) > loudest - 30,
    low,
    0.01,
    0.08,
  );
  const top = esses.map((e) => e.level).sort((a, b) => a - b);
  return { esses, plosives, essLevel: top.length ? (top[Math.floor(top.length / 2)] as number) : null };
}
