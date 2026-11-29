/**
 * Listening as something else (the studio's Listen): the mix after the master, as one speaker, as
 * only its side, or through rough stand-ins for where it will be heard (a phone's speaker, a laptop's,
 * earbuds, a car). For hearing only: it comes after the master and its meters, before the click, and
 * a bounce, a stem or a measurement never goes through it. The agent's measurements run the same
 * curves (`hearAs`), so a "phone" is the same to both.
 *
 * The stand-ins are deliberately rough, from what's typical, not any device: a phone's one small
 * speaker plays little under 500 Hz and leans on 2–3 kHz; a laptop's two are close together, with
 * little under 200 Hz; earbuds keep the lows but bring the upper mids close; a car's cabin lifts the
 * lows and its seat hears the stereo narrowed.
 */
import { Biquad, type BiquadKind } from './dsp.ts';

export const MONITOR_MODES = ['off', 'mono', 'side', 'phone', 'laptop', 'earbuds', 'car'] as const;
export type MonitorMode = (typeof MONITOR_MODES)[number];

/** Each mode's name, as the studio and the agent say it. */
export const MONITOR_NAMES: Record<MonitorMode, string> = {
  off: 'Off',
  mono: 'Mono',
  side: 'Side only',
  phone: 'Phone speaker',
  laptop: 'Laptop',
  earbuds: 'Earbuds',
  car: 'Car',
};

interface Shape {
  /** What the two sides become first: as they are, one (mono), only what differs (side), or narrowed to a width (0–1). */
  fold: 'none' | 'mono' | 'side' | number;
  filters: [BiquadKind, number, number, number][];
}

const SHAPES: Record<Exclude<MonitorMode, 'off'>, Shape> = {
  mono: { fold: 'mono', filters: [] },
  side: { fold: 'side', filters: [] },
  phone: {
    fold: 'mono',
    filters: [
      ['highpass', 550, 0.7, 0],
      ['highpass', 550, 0.7, 0],
      ['peak', 2500, 1.2, 3],
      ['lowpass', 11000, 0.7, 0],
      ['lowpass', 11000, 0.7, 0],
    ],
  },
  laptop: {
    fold: 0.3,
    filters: [
      ['highpass', 220, 0.7, 0],
      ['highpass', 220, 0.7, 0],
      ['peak', 3000, 1, 2],
      ['lowpass', 15000, 0.7, 0],
    ],
  },
  earbuds: {
    fold: 'none',
    filters: [
      ['highpass', 90, 0.7, 0],
      ['peak', 3500, 1.5, 4],
      ['highshelf', 10000, 0.7, -2],
    ],
  },
  car: {
    fold: 0.6,
    filters: [
      ['highpass', 35, 0.7, 0],
      ['lowshelf', 80, 0.7, 5],
      ['peak', 400, 0.8, -2.5],
      ['lowpass', 12000, 0.7, 0],
    ],
  },
};

const isMode = (m: string): m is MonitorMode => (MONITOR_MODES as readonly string[]).includes(m);

/** The two sides folded as a mode asks, in place. */
function fold(l: Float32Array, r: Float32Array, n: number, how: Shape['fold']): void {
  if (how === 'none') return;
  for (let i = 0; i < n; i++) {
    const a = l[i] as number;
    const b = r[i] as number;
    const m = (a + b) * 0.5;
    const s = (a - b) * 0.5;
    if (how === 'mono') {
      l[i] = m;
      r[i] = m;
    } else if (how === 'side') {
      // only what differs, the same in both ears (heard as it is, not as two halves fighting)
      l[i] = s;
      r[i] = s;
    } else {
      l[i] = m + s * how;
      r[i] = m - s * how;
    }
  }
}

/** The studio's Listen, after the master: off (nothing done) or a mode, as it plays. */
export class Monitor {
  private shape: Shape | null = null;
  private filters: Biquad[] = [];
  private readonly sr: number;
  constructor(sr: number) {
    this.sr = sr;
  }
  get mode(): MonitorMode {
    return (Object.entries(SHAPES).find(([, s]) => s === this.shape)?.[0] as MonitorMode | undefined) ?? 'off';
  }
  set(mode: string): void {
    const shape = isMode(mode) && mode !== 'off' ? SHAPES[mode] : null;
    if (shape === this.shape) return;
    this.shape = shape;
    this.filters = (shape?.filters ?? []).map(([kind, f, q, g]) => {
      const b = new Biquad();
      b.set(kind, f, q, g, this.sr);
      return b;
    });
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const shape = this.shape;
    if (!shape) return;
    fold(l, r, n, shape.fold);
    for (const f of this.filters) f.process(l, r, n);
  }
}

/** A recording as a mode would play it (a copy): for measuring what's left of it there. */
export function hearAs(channels: readonly Float32Array[], sampleRate: number, mode: MonitorMode): Float32Array[] {
  const l = (channels[0] ?? new Float32Array(0)).slice();
  const r = (channels[1] ?? channels[0] ?? new Float32Array(0)).slice();
  const m = new Monitor(sampleRate);
  m.set(mode);
  for (let at = 0; at < l.length; at += 4096) {
    const n = Math.min(4096, l.length - at);
    m.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return [l, r];
}
