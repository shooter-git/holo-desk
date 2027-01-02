/**
 * The mix check (`measure` `check`): one render of the song before its master, the master chain on it (and
 * on it 36 dB down, where nothing is squashed: what differs is distortion), and one pass over the loudest
 * section that keeps every strip apart. From those: loudness, tone and punch against a reference's own
 * loudest part, who makes what, the lead's and the returns' level, distortion moment by moment (as it is,
 * and through a phone's speaker), and moves towards the reference in numbers. What it means is said by
 * packages/agent/src/tools/check.ts.
 */
import { availableParallelism } from 'node:os';
import { encodeWav, hearAs, renderSession } from '@holo/engine';
import { LoudnessMeter } from '@holo/engine/analysis';
import { fft } from '@holo/engine/fft';
import { renderThreads, renderWorkersFor } from '@holo/engine/node';
import { type Channel, meterAt, type Project, secondsToTick, ticksPerBar, tickToSeconds } from '@holo/session';
import { measureStereo } from './analysis/stereo.ts';
import type { MeasureSource } from './source.ts';

type Pair = Float32Array[];
type Say = (fraction: number, text: string) => void;

export const CHECK_BANDS: readonly { name: string; lo: number; hi: number }[] = [
  { name: '25–45 Hz', lo: 22, hi: 45 },
  { name: '45–80 Hz', lo: 45, hi: 80 },
  { name: '80–140 Hz', lo: 80, hi: 140 },
  { name: '140–250 Hz', lo: 140, hi: 250 },
  { name: '250–400 Hz', lo: 250, hi: 400 },
  { name: '400–700 Hz', lo: 400, hi: 700 },
  { name: '0.7–1.2 kHz', lo: 700, hi: 1200 },
  { name: '1.2–2.2 kHz', lo: 1200, hi: 2200 },
  { name: '2.2–4 kHz', lo: 2200, hi: 4000 },
  { name: '4–7 kHz', lo: 4000, hi: 7000 },
  { name: '7–11 kHz', lo: 7000, hi: 11000 },
  { name: '11–17 kHz', lo: 11000, hi: 17000 },
];
/** Swing: how far a range's level jumps over its average (95th percentile of 10 ms), dB: punch in the lows. */
export const SWING_BANDS: readonly { name: string; lo: number; hi: number }[] = [
  { name: 'sub (25–55 Hz)', lo: 25, hi: 55 },
  { name: 'bass (55–220 Hz)', lo: 55, hi: 220 },
  { name: 'low mids (220–560 Hz)', lo: 220, hi: 560 },
  { name: 'mids (0.56–1.8 kHz)', lo: 560, hi: 1800 },
  { name: 'upper mids (1.8–5.6 kHz)', lo: 1800, hi: 5600 },
  { name: 'highs (5.6–11 kHz)', lo: 5600, hi: 11000 },
];

/** The picture's ranges: how much of each stands at the sides, and how far it lets go between hits. */
export const OPEN_BANDS: readonly { name: string; lo: number; hi: number }[] = [
  { name: '60–140 Hz', lo: 60, hi: 140 },
  { name: '140–300 Hz', lo: 140, hi: 300 },
  { name: '300–600 Hz', lo: 300, hi: 600 },
  { name: '0.6–1.2 kHz', lo: 600, hi: 1200 },
  { name: '1.2–2.5 kHz', lo: 1200, hi: 2500 },
  { name: '2.5–5 kHz', lo: 2500, hi: 5000 },
  { name: '5–10 kHz', lo: 5000, hi: 10000 },
  { name: '10–16 kHz', lo: 10000, hi: 16000 },
];
/** One kind of section against the reference's own like section. */
export interface CheckLike {
  name: string | null;
  from: number;
  to: number;
  lufs: number;
  /** Seconds into the reference, and its loudness there. */
  at: number;
  ref: number;
  /** Each against the reference's (dB): tone by CHECK_BANDS, the sides by OPEN_BANDS, and how little the four lowest ranges let go (above 0: less). */
  bands: number[];
  sides: number[];
  holds: number[];
  /** 200–500 Hz against 500 Hz–2 kHz, against the reference's (dB; above 0: a blanket over it). */
  blanket: number;
}
/** What a group's own dynamics do: the most they turn it down, and where. */
export interface CheckDuck {
  name: string;
  most: number;
  tick: number;
  plugins: string[];
}

/** Notches sweeping through a group, from copies of itself added to it: how much its fine tone ripples (dB; 0: none). */
export interface CheckPhase {
  name: string;
  ripple: number;
  plugins: string[];
}

export interface CheckMove {
  id: string;
  name: string;
  gain: number;
  eq: { type: 'low shelf' | 'bell' | 'high shelf'; freq: number; q: number; gain: number }[];
}
export interface CheckMoment {
  tick: number;
  db: number;
  phone: number;
  playing: string[];
}
export interface CheckShare {
  id: string;
  name: string;
  bus: boolean;
  into: string | null;
  lufs: number | null;
  /** Its share of each CHECK_BANDS band, dB under the mix. */
  bands: number[];
  /** Its own swing in 45–140 Hz. */
  lowSwing: number;
}
export interface CheckResult {
  kind: 'check';
  whole: boolean;
  from: number;
  to: number;
  /** The stretch read closely: the loudest section. */
  loud: { name: string | null; from: number; to: number; lufs: number; shortTerm: number; psr: number };
  integrated: number;
  truePeak: number;
  finish: { lufs: number } | null;
  sections: { name: string | null; from: number; to: number; lufs: number }[];
  bands: number[];
  swing: number[];
  side: number | null;
  lowSide: number | null;
  monoLoss: number | null;
  phoneLost: number;
  distortion: { average: number; worst: CheckMoment[] };
  lead: {
    name: string;
    level: number;
    low: { tick: number; level: number } | null /** Its own tone, by CHECK_BANDS, at one loudness (dB). */;
    tone: number[];
  } | null;
  reverb: number | null;
  shares: CheckShare[];
  reference: {
    name: string;
    integrated: number;
    loud: number;
    shortTerm: number;
    at: number;
    /** The mix against it, each at its own loudness (dB). */
    bands: number[];
    swing: number[];
    side: number | null;
    phoneLost: number;
    phoneBands: number[];
  } | null;
  /** `every`: each section of the song, against the reference's loudest part (full) or its quieter one. */
  like: { loud: CheckLike; quiet: CheckLike | null; every: (CheckLike & { full: boolean })[] } | null;
  ducks: CheckDuck[];
  phase: CheckPhase[];
  moves: CheckMove[];
  /** How far the tone would be from the reference after the moves (dB, RMS). */
  after: number | null;
  /** How far the strips' sum is from the mix, dB under it: the moves are worth trusting under about −15. */
  sum: number;
  errors: string[];
}

const N = 8192;
const db = (p: number) => 10 * Math.log10(p + 1e-15);
const r1 = (v: number) => Math.round(v * 10) / 10;
const slice = (c: Pair, a: number, b: number): Pair => c.map((x) => x.subarray(Math.max(0, a), Math.min(x.length, b)));

/** Mean power per FFT bin, both sides together. */
function spectrum(c: Pair): Float64Array {
  const out = new Float64Array(N / 2 + 1);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const len = c[0]?.length ?? 0;
  let frames = 0;
  for (let at = 0; at + N <= len; at += N / 2) {
    // (the two sides as one complex signal: |L|² + |R|² from its bins either side of zero)
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      re[i] = (c[0]?.[at + i] ?? 0) * w;
      im[i] = (c[1]?.[at + i] ?? c[0]?.[at + i] ?? 0) * w;
    }
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) {
      const m = (N - k) % N;
      out[k] =
        (out[k] as number) +
        ((re[k] as number) ** 2 + (im[k] as number) ** 2 + (re[m] as number) ** 2 + (im[m] as number) ** 2) / 2;
    }
    frames++;
  }
  for (let k = 0; k < out.length; k++) out[k] = (out[k] as number) / Math.max(1, frames);
  return out;
}
const between = (p: Float64Array, sr: number, lo: number, hi: number) => {
  let s = 0;
  for (let k = Math.max(1, Math.ceil((lo * N) / sr)); k < p.length && (k * sr) / N < hi; k++) s += p[k] as number;
  return s;
};
const bandsOf = (p: Float64Array, sr: number) => CHECK_BANDS.map((b) => db(between(p, sr, b.lo, b.hi)));

/** A two-pole high- or low-pass, run twice (24 dB an octave), in place. */
function pass(x: Float32Array, sr: number, f: number, high: boolean): void {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
  const al = Math.sin(w) / (2 * Math.SQRT1_2);
  const c = Math.cos(w);
  const a0 = 1 + al;
  const b1 = (high ? -(1 + c) : 1 - c) / a0;
  const b0 = (high ? (1 + c) / 2 : (1 - c) / 2) / a0;
  const a1 = (-2 * c) / a0;
  const a2 = (1 - al) / a0;
  for (let k = 0; k < 2; k++) {
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i] as number;
      const y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b0 * v - a2 * y;
      x[i] = y;
    }
  }
}
function swingOf(c: Pair, sr: number, lo: number, hi: number): number {
  const s = c.map((x) => {
    const y = Float32Array.from(x);
    pass(y, sr, lo, true);
    pass(y, sr, hi, false);
    return y;
  });
  const hop = Math.round(sr / 100);
  const e: number[] = [];
  for (let at = 0; at + hop <= (s[0]?.length ?? 0); at += hop) {
    let p = 0;
    for (const x of s) for (let i = at; i < at + hop; i++) p += (x[i] as number) ** 2;
    e.push(p);
  }
  const mean = e.reduce((a, b) => a + b, 0) / Math.max(1, e.length);
  if (mean <= 1e-12) return 0;
  e.sort((a, b) => a - b);
  return db((e[Math.floor(e.length * 0.95)] ?? 0) / mean);
}

/** A range on its own: a band pass 24 dB an octave each side. */
function ranged(c: Pair, sr: number, lo: number, hi: number): Pair {
  return c.map((x) => {
    const y = Float32Array.from(x);
    pass(y, sr, lo, true);
    pass(y, sr, hi, false);
    return y;
  });
}
/** How much of a range never lets go: its quietest tenth (50 ms) against its average, dB (nearer 0: a wall). */
function holdsOf(c: Pair, sr: number, lo: number, hi: number): number {
  const s = ranged(c, sr, lo, hi);
  const hop = Math.round(sr / 20);
  const e: number[] = [];
  for (let at = 0; at + hop <= (s[0]?.length ?? 0); at += hop) {
    let p = 0;
    for (const x of s) for (let i = at; i < at + hop; i++) p += (x[i] as number) ** 2;
    e.push(p + 1e-12);
  }
  const mean = e.reduce((a, b) => a + b, 0) / Math.max(1, e.length);
  e.sort((a, b) => a - b);
  return db((e[Math.floor(e.length * 0.1)] ?? mean) / mean);
}
/** The sides in each of OPEN_BANDS, against the whole sound's power (dB). */
function sidesOf(c: Pair, sr: number): number[] {
  const n = c[0]?.length ?? 0;
  const mid = new Float32Array(n);
  const side = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = c[0]?.[i] ?? 0;
    const r = c[1]?.[i] ?? l;
    mid[i] = (l + r) / 2;
    side[i] = (l - r) / 2;
  }
  const m = spectrum([mid, mid]);
  const s = spectrum([side, side]);
  const all = db(between(m, sr, 50, 16000) + between(s, sr, 50, 16000));
  return OPEN_BANDS.map((b) => Math.max(-70, db(between(s, sr, b.lo, b.hi)) - all));
}

/**
 * What of `post` isn't `clean` turned up or down: per third octave and 43 ms, the best complex gain from
 * one to the other, and what's left over. Power left over and in all, for each frame.
 */
function residue(clean: Float32Array, post: Float32Array, sr: number): { left: Float64Array; all: Float64Array } {
  const n = 2048;
  const hop = 1024;
  const frames = Math.max(0, Math.floor((clean.length - n) / hop) + 1);
  const left = new Float64Array(frames);
  const all = new Float64Array(frames);
  const edges: [number, number][] = [];
  for (let i = 0; i < 29; i++) {
    const a = Math.ceil((22 * 2 ** (i / 3) * n) / sr);
    const b = Math.ceil((22 * 2 ** ((i + 1) / 3) * n) / sr);
    if (b - a >= 2) edges.push([a, Math.min(b, n / 2)]);
  }
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let f = 0; f < frames; f++) {
    const at = f * hop;
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      re[i] = (clean[at + i] as number) * w;
      im[i] = (post[at + i] as number) * w;
    }
    fft(re, im);
    for (const [a, b] of edges) {
      let xr = 0;
      let xi = 0;
      let aa = 0;
      let bb = 0;
      for (let k = a; k < b; k++) {
        const m = n - k;
        const ar = ((re[k] as number) + (re[m] as number)) / 2;
        const ai = ((im[k] as number) - (im[m] as number)) / 2;
        const br = ((im[k] as number) + (im[m] as number)) / 2;
        const bi = ((re[m] as number) - (re[k] as number)) / 2;
        xr += ar * br + ai * bi;
        xi += ar * bi - ai * br;
        aa += ar * ar + ai * ai;
        bb += br * br + bi * bi;
      }
      left[f] = (left[f] as number) + Math.max(0, bb - (xr * xr + xi * xi) / (aa + 1e-20));
      all[f] = (all[f] as number) + bb;
    }
  }
  return { left, all };
}
const monoSum = (c: Pair) => {
  const out = new Float32Array(c[0]?.length ?? 0);
  for (let i = 0; i < out.length; i++) out[i] = ((c[0]?.[i] ?? 0) + (c[1]?.[i] ?? c[0]?.[i] ?? 0)) / 2;
  return out;
};

const FAKE = 'aud_mixcheck00';
/** The song before its master: every track and bus, the master bare. */
function beforeMaster(project: Project): Project {
  const p = structuredClone(project);
  p.master.inserts = [];
  p.master.volume = 0;
  p.master.automation = [];
  delete p.master.warmth;
  delete p.finish;
  delete p.loop;
  return p;
}
/** The master alone, on a recording of the song before it, `from` where it begins. */
function masterAlone(project: Project, from: number, to: number): Project {
  const p = structuredClone(project);
  const proto = p.tracks[0];
  if (!proto) throw new Error('The song has no tracks');
  p.tracks = [
    {
      ...proto,
      id: 'trk_mixcheck00',
      name: 'Before the master',
      kind: 'audio',
      instrument: { type: 'none' },
      articulations: [],
      armed: false,
      regions: [
        {
          id: 'rgn_mixcheck00',
          name: 'mix',
          start: from,
          length: to - from,
          muted: false,
          notes: [],
          cc: {},
          audio: { file: FAKE, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
        },
      ],
      channel: {
        volume: 0,
        pan: 0,
        mute: false,
        solo: false,
        inserts: [],
        sends: [],
        output: 'master',
        automation: [],
        warmth: 'off',
      },
    } as Project['tracks'][number],
  ];
  for (const t of p.tracks as unknown as Record<string, unknown>[]) {
    for (const k of ['stack', 'frozen', 'inactive']) delete t[k];
    t.midiFx = [];
  }
  p.buses = [];
  p.stacks = [];
  delete p.busOrder;
  delete p.finish;
  delete p.loop;
  return p;
}

/** A fader's level at a tick (dB): its lane where it has one. */
function faderAt(c: Channel, tick: number): number {
  const lane = c.automation?.find((a) => a.param === 'volume' && a.mode !== 'off');
  const pts = (lane?.points ?? []) as [number, number][];
  if (!pts.length) return c.volume;
  let before = pts[0] as [number, number];
  for (const p of pts) {
    if (p[0] > tick) {
      if (p === before) return p[1];
      return before[1] + ((p[1] - before[1]) * (tick - before[0])) / Math.max(1, p[0] - before[0]);
    }
    before = p;
  }
  return before[1];
}

const references = new Map<string, Promise<{ name: string; channels: Pair; sr: number }>>();

/** The loudest stretch of `seconds` (its start, s). */
function loudest(m: LoudnessMeter, seconds: number): number {
  let best = 0;
  let top = Number.NEGATIVE_INFINITY;
  for (let at = 0; at + seconds <= m.seconds; at += 1) {
    const l = m.integrated(at, at + seconds) ?? Number.NEGATIVE_INFINITY;
    if (l > top) {
      top = l;
      best = at;
    }
  }
  return best;
}

/** The plugins that add a shifted or delayed copy of a sound to itself. */
const COPIES = ['chorus', 'flanger', 'phaser', 'pitchshift', 'bandspread', 'rotary'];
/** How much `b`'s fine tone ripples against `a`'s, frame by frame, 150 Hz to 6 kHz, its steady tone and level taken away (dB RMS). */
function rippleOf(a: Float32Array, b: Float32Array, sr: number): number {
  const n = 4096;
  const k0 = Math.ceil((150 * n) / sr);
  const k1 = Math.floor((6000 * n) / sr);
  const rows: Float64Array[] = [];
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let at = 0; at + n <= Math.min(a.length, b.length); at += n / 2) {
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      re[i] = (a[at + i] as number) * w;
      im[i] = (b[at + i] as number) * w;
    }
    fft(re, im);
    const pa = new Float64Array(k1 - k0);
    const d = new Float64Array(k1 - k0);
    let top = 0;
    for (let k = k0; k < k1; k++) {
      const m = n - k;
      const A = (((re[k] as number) + (re[m] as number)) / 2) ** 2 + (((im[k] as number) - (im[m] as number)) / 2) ** 2;
      const B = (((im[k] as number) + (im[m] as number)) / 2) ** 2 + (((re[m] as number) - (re[k] as number)) / 2) ** 2;
      pa[k - k0] = A;
      d[k - k0] = db(B + 1e-12) - db(A + 1e-12);
      top = Math.max(top, A);
    }
    if (top < 1e-6) continue;
    const mid = [...d].sort((x, y) => x - y)[d.length >> 1] as number;
    rows.push(d.map((v, k) => ((pa[k] as number) > top * 1e-3 ? v - mid : Number.NaN)));
  }
  if (rows.length < 4) return 0;
  let sum = 0;
  let count = 0;
  for (let k = 0; k < k1 - k0; k++) {
    const col = rows.map((r) => r[k] as number).filter((v) => !Number.isNaN(v));
    if (col.length < 3) continue;
    const m = [...col].sort((x, y) => x - y)[col.length >> 1] as number;
    for (const v of col) {
      sum += Math.min(25, Math.abs(v - m)) ** 2;
      count++;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

/** The plugins that turn a group down as it plays. */
const DYNAMICS = [
  'compressor',
  'charcomp',
  'buscomp',
  'punchcomp',
  'limiter',
  'dyneq',
  'multiband',
  'expander',
  'gate',
];

// ---- moves: levels and broad EQ, solved within limits ----

const EQ: { type: CheckMove['eq'][number]['type']; freq: number; q: number }[] = [
  { type: 'low shelf', freq: 90, q: 0.7 },
  { type: 'bell', freq: 200, q: 1 },
  { type: 'bell', freq: 420, q: 1 },
  { type: 'bell', freq: 1000, q: 0.9 },
  { type: 'bell', freq: 2600, q: 0.9 },
  { type: 'high shelf', freq: 6500, q: 0.7 },
];
/** An EQ band's power gain at a frequency (the usual biquads', 48 kHz). */
function eqAt(b: (typeof EQ)[number], gain: number, f: number): number {
  const A = 10 ** (gain / 40);
  const w = (2 * Math.PI * b.freq) / 48000;
  const al = Math.sin(w) / (2 * b.q);
  const c = Math.cos(w);
  const s = 2 * Math.sqrt(A) * al;
  let n: number[];
  let d: number[];
  if (b.type === 'bell') {
    n = [1 + al * A, -2 * c, 1 - al * A];
    d = [1 + al / A, -2 * c, 1 - al / A];
  } else {
    const k = b.type === 'low shelf' ? 1 : -1;
    n = [A * (A + 1 - k * (A - 1) * c + s), 2 * k * A * (A - 1 - k * (A + 1) * c), A * (A + 1 - k * (A - 1) * c - s)];
    d = [A + 1 + k * (A - 1) * c + s, -2 * k * (A - 1 + k * (A + 1) * c), A + 1 + k * (A - 1) * c - s];
  }
  const p = (2 * Math.PI * f) / 48000;
  const mag = (q: number[]) => {
    const re = (q[0] as number) + (q[1] as number) * Math.cos(p) + (q[2] as number) * Math.cos(2 * p);
    const im = (q[1] as number) * Math.sin(p) + (q[2] as number) * Math.sin(2 * p);
    return re * re + im * im;
  };
  return mag(n) / mag(d);
}

interface Group {
  id: string;
  name: string;
  power: Float64Array;
  lead: boolean;
  fixed: boolean;
  swing: number;
}
const FINE = Array.from({ length: 57 }, (_, i) => 22 * 2 ** (i / 6));

/** Each group's level and EQ that bring the mix's tone to `want` (dB per band, any level), within limits. */
function solve(groups: Group[], want: number[], wall: boolean): { moves: CheckMove[]; after: number } {
  const free = groups.filter((g) => !g.fixed);
  const dims = free.length * 7;
  const share = (o: Float64Array[]) => {
    const bands = o.map((p) =>
      CHECK_BANDS.map((b) => FINE.reduce((s, f, k) => (f >= b.lo && f < b.hi ? s + (p[k] as number) : s), 1e-12)),
    );
    const total = CHECK_BANDS.map((_, k) => bands.reduce((s, b) => s + (b[k] as number), 0));
    return { bands, total };
  };
  const shaped = (x: number[]) =>
    groups.map((g) => {
      const i = free.indexOf(g);
      if (i < 0) return g.power;
      const q = x.slice(i * 7, i * 7 + 7);
      return g.power.map((p, k) =>
        EQ.reduce((v, b, j) => v * eqAt(b, q[j + 1] as number, FINE[k] as number), p * 10 ** ((q[0] as number) / 10)),
      );
    });
  const centred = (v: number[]) => {
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return v.map((y) => y - m);
  };
  const goal = centred(want);
  const start = share(shaped(new Array(dims).fill(0)));
  const lowShare = (s: ReturnType<typeof share>, i: number) =>
    db(((s.bands[i]?.[1] ?? 0) + (s.bands[i]?.[2] ?? 0)) / ((s.total[1] as number) + (s.total[2] as number)));
  // in the lows: the part that hits, and the part that holds
  const low = groups.map((g, i) => ({ g, i, share: lowShare(start, i) })).filter((l) => l.share > -13);
  const hits = [...low].sort((a, b) => b.g.swing - a.g.swing)[0];
  const holds = low.filter((l) => l !== hits).sort((a, b) => b.share - a.share)[0];
  const leadAt = groups.findIndex((g) => g.lead);
  const lead0 =
    leadAt < 0 ? [] : CHECK_BANDS.map((_, k) => db((start.bands[leadAt]?.[k] ?? 0) / (start.total[k] as number)));
  const lo: number[] = [];
  const hi: number[] = [];
  for (const g of free) {
    const holding = g === holds?.g;
    lo.push(holding ? -6 : -1.5, ...new Array(6).fill(-3));
    hi.push(
      g.lead ? 1 : holding ? 0 : g === hits?.g ? 3 : 1.5,
      ...new Array(5).fill(g.lead ? 1 : 2.5),
      g.lead ? 0.8 : 3.5,
    );
  }
  const cost = (x: number[]) => {
    const s = share(shaped(x));
    const t = centred(s.total.map(db));
    const e = t.map((v, k) => 2.2 * (v - (goal[k] as number)));
    if (wall && hits && holds) e.push(1.6 * Math.min(0, lowShare(s, hits.i) + 3.2));
    if (leadAt >= 0)
      for (let k = 5; k < 10; k++)
        e.push(0.8 * (db((s.bands[leadAt]?.[k] ?? 0) / (s.total[k] as number)) - (lead0[k] as number)));
    x.forEach((v, i) => {
      e.push(v * (i % 7 === 0 ? (free[Math.floor(i / 7)] === holds?.g ? 0.2 : 0.4) : 0.3));
    });
    return e;
  };
  let x = new Array(dims).fill(0) as number[];
  let r = cost(x);
  let sum = r.reduce((s, v) => s + v * v, 0);
  let damp = 0.1;
  for (let it = 0; it < 40; it++) {
    const J = x.map((v, i) => {
      const y = x.slice();
      const h = v + 0.05 > (hi[i] as number) ? -0.05 : 0.05;
      y[i] = v + h;
      return cost(y).map((c, k) => (c - (r[k] as number)) / h);
    });
    const A = J.map((a, i) =>
      J.map((b, j) => a.reduce((s, v, k) => s + v * (b[k] as number), 0) * (i === j ? 1 + damp : 1)),
    );
    const b = J.map((a) => -a.reduce((s, v, k) => s + v * (r[k] as number), 0));
    // (Gaussian elimination, the diagonal strong enough to need no pivoting)
    for (let i = 0; i < dims; i++) {
      const row = A[i] as number[];
      const p = (row[i] as number) || 1e-9;
      for (let j = i + 1; j < dims; j++) {
        const other = A[j] as number[];
        const m = (other[i] as number) / p;
        if (!m) continue;
        for (let k = i; k < dims; k++) other[k] = (other[k] as number) - m * (row[k] as number);
        b[j] = (b[j] as number) - m * (b[i] as number);
      }
    }
    const step = new Array(dims).fill(0) as number[];
    for (let i = dims - 1; i >= 0; i--) {
      let v = b[i] as number;
      for (let k = i + 1; k < dims; k++) v -= (A[i]?.[k] as number) * (step[k] as number);
      step[i] = v / ((A[i]?.[i] as number) || 1e-9);
    }
    const y = x.map((v, i) => Math.max(lo[i] as number, Math.min(hi[i] as number, v + (step[i] as number))));
    const ry = cost(y);
    const sy = ry.reduce((s, v) => s + v * v, 0);
    if (sy < sum) {
      const done = sum - sy < sum * 1e-4;
      x = y;
      r = ry;
      sum = sy;
      damp = Math.max(1e-4, damp / 3);
      if (done) break;
    } else {
      damp *= 4;
      if (damp > 1e4) break;
    }
  }
  // moves too small to matter are left out, so few things are touched
  const kept = x.map((v, i) => (Math.abs(v) < (i % 7 === 0 ? 0.5 : 0.7) ? 0 : Math.round(v * 2) / 2));
  const offBy = (v: number[]) => {
    const t = centred(share(shaped(v)).total.map(db));
    return Math.sqrt(t.slice(0, 11).reduce((s, y, k) => s + (y - (goal[k] as number)) ** 2, 0) / 11);
  };
  // then the least useful goes, one at a time, while the tone stays about as close
  const most = offBy(kept) + 0.25;
  for (;;) {
    let best = -1;
    let least = most;
    kept.forEach((v, i) => {
      if (!v || (i % 7 === 0 && free[Math.floor(i / 7)] === holds?.g)) return;
      const y = kept.slice();
      y[i] = 0;
      const o = offBy(y);
      if (o < least) {
        least = o;
        best = i;
      }
    });
    if (best < 0) break;
    kept[best] = 0;
  }
  const after = offBy(kept);
  return {
    moves: free
      .map((g, i) => ({
        id: g.id,
        name: g.name,
        gain: kept[i * 7] as number,
        eq: EQ.map((b, j) => ({ ...b, gain: kept[i * 7 + 1 + j] as number })).filter((b) => b.gain !== 0),
      }))
      .filter((m) => m.gain !== 0 || m.eq.length),
    after: r1(after),
  };
}

export interface CheckInput {
  project: Project;
  /** The stretch asked for (ticks); without it, the whole song. */
  from?: number;
  to?: number;
  /** The lead's track or bus. */
  lead?: string;
  /** Left out of the mix: the reference's own track. */
  without?: string;
}

export async function mixCheck(
  input: CheckInput,
  source: MeasureSource,
  sectionsOf: (p: Project, from: number, to: number) => { name: string | null; from: number; to: number }[],
  reference: { key: string; load: () => Promise<{ name: string; channels: Pair; sr: number }> } | null,
  end: number,
  say: Say,
): Promise<CheckResult> {
  const { project } = input;
  if (input.without) {
    const t = project.tracks.find((x) => x.id === input.without);
    if (t) t.inactive = true;
  }
  const sr = project.sampleRate ?? 48000;
  const sec = (tick: number) => tickToSeconds(project.tempo, tick);
  const errors: string[] = [];
  const whole = input.from === undefined && input.to === undefined;
  const from = input.from ?? 0;
  const to = input.to ?? end;
  const bare = beforeMaster(project);
  const split = renderThreads(renderWorkersFor(availableParallelism()));
  const wavOf = (c: Pair) => new Uint8Array(encodeWav(c, sr, 'float32'));

  /** The master on a recording of what comes before it: as it is, and 36 dB down. */
  const mastered = async (pre: Pair, a: number, b: number): Promise<{ post: Pair; clean: Pair }> => {
    const only = masterAlone(project, a, b);
    const one = async (c: Pair) => {
      const wav = wavOf(c);
      const out = await renderSession(
        only,
        { ...source, audio: async (f: string) => (f === FAKE ? wav : source.audio(f)) } as MeasureSource,
        { sampleRate: sr, from: a, to: b, tail: 0, finish: false, loop: false, onProgress: () => {} },
      );
      errors.push(...out.errors.slice(0, 2));
      return out.channels;
    };
    const down = pre.map((x) => x.map((v) => v * 10 ** (-36 / 20)));
    return { post: await one(pre), clean: await one(down) };
  };

  const stretches = sectionsOf(project, from, to);
  let pre: Pair | null = null;
  let post: Pair;
  let clean: Pair;
  let loud = { name: null as string | null, from, to };
  let sections: CheckResult['sections'] = [];
  let meter: LoudnessMeter;
  if (whole) {
    say(0.02, 'Rendering the song before its master');
    const out = await renderSession(bare, source, {
      sampleRate: sr,
      from,
      to,
      tail: 0,
      finish: false,
      loop: false,
      split,
      onProgress: (text) => {
        const pct = /(\d+)%/.exec(text);
        say(pct ? 0.05 + 0.45 * (Number(pct[1]) / 100) : 0.04, text);
      },
    });
    errors.push(...out.errors.slice(0, 4));
    pre = out.channels;
    say(0.52, 'Through the master');
    ({ post, clean } = await mastered(pre, from, to));
    meter = new LoudnessMeter(post, sr);
    sections = stretches.map((s) => ({
      ...s,
      lufs: r1(meter.integrated(sec(s.from) - sec(from), sec(s.to) - sec(from)) ?? -70),
    }));
    const long = sections.filter((s) => sec(s.to) - sec(s.from) >= 6);
    loud = [...(long.length ? long : sections)].sort((a, b) => b.lufs - a.lufs)[0] ?? loud;
  } else {
    post = [];
    clean = [];
    meter = new LoudnessMeter([new Float32Array(sr)], sr);
  }

  // every strip apart, over the loudest stretch (at most about 35 s of it), two bars early
  const bar = ticksPerBar(meterAt(project.meter, loud.from));
  let a = loud.from;
  let b = loud.to;
  // (bars asked for are checked as far as a minute of them goes, and the answer says how far that was)
  while (sec(b) - sec(a) > (whole ? 36 : 60) && b - a > bar) b -= bar;
  // (a longer section: where it's loudest, not how it begins)
  if (whole && b < loud.to) {
    const size = b - a;
    let most = Number.NEGATIVE_INFINITY;
    for (let t = loud.from; t + size <= loud.to; t += bar) {
      const l = meter.integrated(sec(t) - sec(from), sec(t + size) - sec(from)) ?? -70;
      if (l > most + 0.05) {
        most = l;
        a = t;
      }
    }
    b = a + size;
  }
  const early = Math.max(0, a - 2 * bar);
  const strips: { id: string; name: string; bus: boolean; into: string; channel: Channel }[] = [
    ...project.buses.map((x) => ({ id: x.id, name: x.name, bus: true, into: x.channel.output, channel: x.channel })),
    ...project.tracks
      .filter((t) => !t.inactive && !t.channel.mute && t.regions.some((g) => g.start < b && g.start + g.length > a))
      .map((t) => ({ id: t.id, name: t.name, bus: false, into: t.channel.output, channel: t.channel })),
  ];
  say(0.62, 'Every part of the loudest section apart');
  const apart = await renderSession(bare, source, {
    sampleRate: sr,
    from: early,
    to: b,
    tail: 0,
    finish: false,
    loop: false,
    taps: strips.map((s) => s.id),
    onProgress: (text) => {
      const pct = /(\d+)%/.exec(text);
      say(pct ? 0.64 + 0.22 * (Number(pct[1]) / 100) : 0.63, text);
    },
  });
  errors.push(...apart.errors.slice(0, 4));
  const skip = Math.round((sec(a) - sec(early)) * sr);
  if (!whole) {
    ({ post, clean } = await mastered(apart.channels, early, b));
    post = post.map((c) => c.subarray(skip));
    clean = clean.map((c) => c.subarray(skip));
    meter = new LoudnessMeter(post, sr);
  }
  say(0.88, 'Measuring');
  const zero = whole ? from : a;
  const at0 = Math.round((sec(a) - sec(zero)) * sr);
  const at1 = Math.round((sec(b) - sec(zero)) * sr);
  const part = slice(post, at0, at1);
  const mixPart = slice(apart.channels, skip, skip + (at1 - at0));

  // each strip as it reaches what it goes into: after its fader and its lane
  const frames = at1 - at0;
  const heard = strips.map((s) => {
    const t = apart.taps?.[s.id];
    const step = 2048;
    const c = [0, 1].map((k) => {
      const src = t?.[k]?.subarray(skip, skip + frames) ?? new Float32Array(frames);
      const out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i += step) {
        const g = s.channel.mute ? 0 : 10 ** (faderAt(s.channel, secondsToTick(project.tempo, sec(a) + i / sr)) / 20);
        for (let j = i; j < Math.min(src.length, i + step); j++) out[j] = (src[j] as number) * g;
      }
      return out;
    });
    return { ...s, c };
  });
  const sent = new Set(
    [...project.buses, ...project.tracks].flatMap((x) =>
      x.channel.sends.filter((d) => d.level > -144).map((d) => d.bus),
    ),
  );
  const outs = new Set(strips.map((s) => s.into));
  const returns = heard.filter((s) => s.bus && sent.has(s.id) && !outs.has(s.id));
  const groups = heard.filter((s) => s.into === 'master' && !returns.includes(s));
  const added = [0, 1].map((k) => {
    const out = new Float32Array(frames);
    for (const s of [...groups, ...returns.filter((r) => r.into === 'master')])
      for (let i = 0; i < frames; i++) out[i] = (out[i] as number) + (s.c[k]?.[i] ?? 0);
    return out;
  });
  const power = (c: Pair) => c.reduce((s, x) => s + x.reduce((t, v) => t + v * v, 0), 0);
  const off = mixPart.map((x, k) => x.map((v, i) => v - (added[k]?.[i] ?? 0)));
  const mixPower = spectrum(mixPart);
  const mixBands = bandsOf(mixPower, sr);
  const lufs = (c: Pair) => new LoudnessMeter(c, sr).integrated();
  const shares: CheckShare[] = heard.map((s) => {
    const p = bandsOf(spectrum(s.c), sr);
    const l = lufs(s.c);
    return {
      id: s.id,
      name: s.name,
      bus: s.bus,
      into: s.into === 'master' ? null : s.into,
      lufs: l === null ? null : r1(l),
      bands: p.map((v, k) => r1(Math.max(-60, v - (mixBands[k] as number)))),
      lowSwing: r1(swingOf(s.c, sr, 45, 140)),
    };
  });

  // the lead against the whole mix, where it sounds
  const leadStrip = input.lead ? heard.find((s) => s.id === input.lead) : undefined;
  let lead: CheckResult['lead'] = null;
  if (leadStrip) {
    const lm = new LoudnessMeter(leadStrip.c, sr);
    const mm = new LoudnessMeter(mixPart, sr);
    const top = lm.integrated();
    if (top !== null) {
      const rows: { at: number; level: number }[] = [];
      for (let t = 0; t + 1.5 <= lm.seconds; t += 0.75) {
        const x = lm.integrated(t, t + 1.5);
        const y = mm.integrated(t, t + 1.5);
        if (x !== null && y !== null && x > top - 8) rows.push({ at: t, level: x - y });
      }
      rows.sort((x, y) => x.level - y.level);
      const mid = rows[Math.floor(rows.length / 2)];
      const low = rows[0];
      if (mid)
        lead = {
          name: leadStrip.name,
          level: r1(mid.level),
          tone: bandsOf(spectrum(leadStrip.c), sr).map((v) => r1(v - top)),
          low:
            low && mid.level - low.level > 3
              ? { tick: Math.round(secondsToTick(project.tempo, sec(a) + low.at)), level: r1(low.level) }
              : null,
        };
    }
  }
  // what the groups' own dynamics do: the same stretch without them
  const ducks: CheckDuck[] = [];
  // (these two passes read the way in and about 16 s of it: enough, and half the wait)
  let short = b;
  while (sec(short) - sec(a) > 17 && short - a > bar) short -= bar;
  const worked = project.buses.filter(
    (x) => x.channel.inserts.some((i) => !i.bypass && DYNAMICS.includes(i.type)) && outs.has(x.id),
  );
  if (worked.length) {
    say(0.9, 'What the groups’ compressors do');
    const still = structuredClone(bare);
    for (const x of still.buses) x.channel.inserts = x.channel.inserts.filter((i) => !DYNAMICS.includes(i.type));
    const bareTaps = await renderSession(still, source, {
      sampleRate: sr,
      from: early,
      to: short,
      tail: 0,
      finish: false,
      loop: false,
      taps: worked.map((x) => x.id),
      onProgress: () => {},
    });
    const hop = Math.round(sr / 50);
    for (const x of worked) {
      const w = apart.taps?.[x.id];
      const o = bareTaps.taps?.[x.id];
      if (!w || !o) continue;
      const d: number[] = [];
      let top = 0;
      const level = (c: Pair, at: number) => {
        let p = 0;
        for (const ch of c) for (let i = at; i < at + hop; i++) p += (ch[i] ?? 0) ** 2;
        return p;
      };
      const n = Math.min(w[0]?.length ?? 0, o[0]?.length ?? 0);
      for (let at = 0; at + hop <= n; at += hop) top = Math.max(top, level(o, at));
      for (let at = 0; at + hop <= n; at += hop)
        d.push(level(o, at) > top * 1e-3 ? db(level(w, at) + 1e-12) - db(level(o, at) + 1e-12) : Number.NaN);
      const known = d.filter((v) => !Number.isNaN(v)).sort((p, q) => p - q);
      const rest = known[Math.floor(known.length * 0.9)] ?? 0;
      let most = 0;
      let where = 0;
      for (let i = 1; i < d.length - 1; i++) {
        // (three 20 ms steps together: a dip that's heard, not a click)
        const v = Math.max(d[i - 1] ?? 0, d[i] as number, d[i + 1] ?? 0);
        if (!Number.isNaN(v) && rest - v > most) {
          most = rest - v;
          where = i;
        }
      }
      if (most > 1)
        ducks.push({
          name: x.name,
          most: r1(most),
          tick: Math.round(secondsToTick(project.tempo, sec(early) + (where * hop) / sr)),
          plugins: x.channel.inserts.filter((i) => !i.bypass && DYNAMICS.includes(i.type)).map((i) => i.type),
        });
    }
    ducks.sort((p, q) => q.most - p.most);
  }
  // the groups with copies of themselves added: the same stretch without the copies
  const phase: CheckPhase[] = [];
  const copied = project.buses.filter(
    (x) => x.channel.inserts.some((i) => !i.bypass && COPIES.includes(i.type)) && outs.has(x.id),
  );
  if (copied.length) {
    say(0.91, 'Listening for phasing');
    const plain = structuredClone(bare);
    for (const x of plain.buses) x.channel.inserts = x.channel.inserts.filter((i) => !COPIES.includes(i.type));
    const own = await renderSession(plain, source, {
      sampleRate: sr,
      from: early,
      to: short,
      tail: 0,
      finish: false,
      loop: false,
      taps: copied.map((x) => x.id),
      onProgress: () => {},
    });
    for (const x of copied) {
      const w = apart.taps?.[x.id];
      const o = own.taps?.[x.id];
      if (!w?.[0] || !o?.[0]) continue;
      phase.push({
        name: x.name,
        ripple: r1(Math.max(rippleOf(o[0], w[0], sr), rippleOf(o[1] ?? o[0], w[1] ?? w[0], sr))),
        plugins: x.channel.inserts.filter((i) => !i.bypass && COPIES.includes(i.type)).map((i) => i.type),
      });
    }
    phase.sort((p, q) => q.ripple - p.ripple);
  }
  const wet = [0, 1].map((k) => {
    const out = new Float32Array(frames);
    for (const s of returns) for (let i = 0; i < frames; i++) out[i] = (out[i] as number) + (s.c[k]?.[i] ?? 0);
    return out;
  });
  const wetLufs = returns.length ? lufs(wet) : null;
  const mixLufs = lufs(mixPart) ?? -70;

  // distortion, a quarter second at a time
  say(0.93, 'Looking for distortion');
  const quarter = Math.max(1, Math.round((0.25 * sr) / 1024));
  const plain = residue(monoSum(clean), monoSum(post), sr);
  const small = residue(monoSum(hearAs(clean, sr, 'phone')), monoSum(hearAs(post, sr, 'phone')), sr);
  const total = plain.all.reduce((s, v) => s + v, 0) / Math.max(1, plain.all.length);
  const moments: { at: number; db: number; phone: number }[] = [];
  let sumLeft = 0;
  let sumAll = 0;
  // (the quarter seconds overlap, so a hit reads the same wherever the stretch began)
  const step = Math.max(1, Math.round(quarter / 6));
  for (let f = 0; f + quarter <= plain.all.length; f += step) {
    let l = 0;
    let t = 0;
    let pl = 0;
    let pt = 0;
    for (let k = f; k < f + quarter; k++) {
      l += plain.left[k] as number;
      t += plain.all[k] as number;
      pl += small.left[k] as number;
      pt += small.all[k] as number;
    }
    sumLeft += l;
    sumAll += t;
    // (near-silence, where a ratio says nothing, is passed over)
    if (t / quarter > total * 0.01)
      moments.push({ at: (f * 1024) / sr, db: r1(db(l / t)), phone: r1(db(pl / (pt + 1e-15))) });
  }
  const playing = (at: number): string[] => {
    const i0 = Math.round((sec(zero) + at - sec(a)) * sr);
    if (i0 < 0 || i0 >= frames) return [];
    return heard
      .filter((s) => !s.bus)
      .map((s) => ({ name: s.name, p: power(slice(s.c, i0, i0 + quarter * 1024)) }))
      .sort((x, y) => y.p - x.p)
      .slice(0, 3)
      .map((s) => s.name);
  };
  const worst: CheckMoment[] = [];
  for (const m of [...moments].sort((x, y) => Math.max(y.db, y.phone) - Math.max(x.db, x.phone))) {
    const tick = Math.round(secondsToTick(project.tempo, sec(zero) + m.at));
    if (worst.some((w) => Math.abs(sec(w.tick) - sec(tick)) < 0.8)) continue;
    worst.push({ tick, db: m.db, phone: m.phone, playing: playing(m.at) });
    if (worst.length === 6) break;
  }

  const partMeter = new LoudnessMeter(part, sr);
  const partLufs = partMeter.integrated() ?? -70;
  const shortTerm = partMeter.maxima().shortTerm ?? partLufs;
  const partPower = spectrum(part);
  const norm = (p: Float64Array) => db(between(p, sr, 50, 11000));
  const bands = bandsOf(partPower, sr).map((v) => v - norm(partPower));
  const swing = SWING_BANDS.map((x) => r1(swingOf(part, sr, x.lo, x.hi)));
  const stereo = measureStereo(part, sr);
  const lows = (stereo?.octaves ?? [])
    .filter((_, i) => i === 1 || i === 2)
    .map((o) => (o as { side?: number | null }).side ?? null);
  const phoneOf = (c: Pair, l: number) => (lufs(hearAs(c, sr, 'phone')) ?? -70) - l;
  const phonePower = spectrum(hearAs(part, sr, 'phone'));

  let like: CheckResult['like'] = null;
  let ref: CheckResult['reference'] = null;
  let solved: { moves: CheckMove[]; after: number } | null = null;
  if (reference) {
    say(0.96, 'Against the reference’s loudest part');
    let got = references.get(reference.key);
    if (!got) {
      got = reference.load();
      references.clear();
      references.set(reference.key, got);
    }
    const R = await got;
    const rm = new LoudnessMeter(R.channels, R.sr);
    const at = loudest(rm, Math.min(30, rm.seconds));
    const c = slice(R.channels, Math.round(at * R.sr), Math.round((at + 30) * R.sr));
    const p = spectrum(c);
    const inBand = (x: Float64Array) =>
      CHECK_BANDS.map((y) => db(between(x, R.sr, y.lo, y.hi)) - db(between(x, R.sr, 50, 11000)));
    const rb = inBand(p);
    const rl = new LoudnessMeter(c, R.sr);
    const loudL = rl.integrated() ?? -70;
    const rp = inBand(spectrum(hearAs(c, R.sr, 'phone')));
    ref = {
      name: R.name,
      integrated: r1(rm.integrated() ?? -70),
      loud: r1(loudL),
      shortTerm: r1(rl.maxima().shortTerm ?? loudL),
      at: r1(at),
      bands: bands.map((v, k) => r1(v - (rb[k] as number))),
      swing: SWING_BANDS.map((x, k) => r1((swing[k] as number) - swingOf(c, R.sr, x.lo, x.hi))),
      side: measureStereo(c, R.sr)?.side ?? null,
      phoneLost: r1((lufs(hearAs(c, R.sr, 'phone')) ?? -70) - loudL),
      phoneBands: CHECK_BANDS.map((y, k) =>
        r1(db(between(phonePower, sr, y.lo, y.hi)) - norm(phonePower) - (rp[k] as number)),
      ),
    };
    // like with like: the loudest part with the loudest, and a quieter section with the reference's own
    const against = (c0: Pair, name: string | null, f0: number, t0: number, rc: Pair, rat: number): CheckLike => {
      const p0 = spectrum(c0);
      const r0 = spectrum(rc);
      const q0 = inBand(r0);
      const s0 = sidesOf(c0, sr);
      const u0 = sidesOf(rc, R.sr);
      return {
        name,
        from: f0,
        to: t0,
        lufs: r1(new LoudnessMeter(c0, sr).integrated() ?? -70),
        at: r1(rat),
        ref: r1(new LoudnessMeter(rc, R.sr).integrated() ?? -70),
        bands: bandsOf(p0, sr).map((v, k) => r1(v - norm(p0) - (q0[k] as number))),
        sides: s0.map((v, k) => r1(v - (u0[k] as number))),
        blanket: r1(
          db(between(p0, sr, 200, 500) / between(p0, sr, 500, 2000)) -
            db(between(r0, R.sr, 200, 500) / between(r0, R.sr, 500, 2000)),
        ),
        holds: OPEN_BANDS.slice(0, 4).map((x) => r1(holdsOf(c0, sr, x.lo, x.hi) - holdsOf(rc, R.sr, x.lo, x.hi))),
      };
    };
    let quiet: CheckLike | null = null;
    const every: (CheckLike & { full: boolean })[] = [];
    if (whole) {
      // the song's first verse, or its quietest section that isn't its way in or out
      const inner = sections.filter(
        (x, i) => i > 0 && i < sections.length - 1 && sec(x.to) - sec(x.from) >= 8 && x.lufs > partLufs - 12,
      );
      const verse = inner.find((x) => /verse/i.test(x.name ?? '')) ?? [...inner].sort((x, y) => x.lufs - y.lufs)[0];
      if (verse) {
        const v0 = Math.round((sec(verse.from) - sec(from)) * sr);
        const v1 = Math.min(Math.round((sec(verse.to) - sec(from)) * sr), v0 + 30 * sr);
        // the reference's: a steady quarter minute, the quietest within 9 LU of its loudest, away from its ends
        let best = -1;
        let low = 0;
        for (let t = rm.seconds * 0.08; t + 15 < rm.seconds * 0.9; t += 1) {
          const l = rm.integrated(t, t + 15) ?? -70;
          if (l > loudL - 9 && l < low) {
            low = l;
            best = t;
          }
        }
        if (best >= 0)
          quiet = against(
            slice(post, v0, v1),
            verse.name,
            verse.from,
            verse.to,
            slice(R.channels, Math.round(best * R.sr), Math.round((best + 15) * R.sr)),
            best,
          );
      }
    }
    if (whole) {
      const qc = quiet ? slice(R.channels, Math.round(quiet.at * R.sr), Math.round((quiet.at + 15) * R.sr)) : null;
      for (const x of sections) {
        if (sec(x.to) - sec(x.from) < 7 || x.lufs < partLufs - 12) continue;
        const named = x.name ?? '';
        const full =
          /chorus|drop|hook|refrain/i.test(named) && !/pre|post/i.test(named)
            ? true
            : /verse|intro|bridge|break/i.test(named)
              ? false
              : x.lufs > partLufs - 3;
        const from0 = Math.round((sec(x.from) - sec(from)) * sr);
        const to0 = Math.min(Math.round((sec(x.to) - sec(from)) * sr), from0 + 30 * sr);
        if (full || !qc) every.push({ ...against(slice(post, from0, to0), x.name, x.from, x.to, c, at), full: true });
        else every.push({ ...against(slice(post, from0, to0), x.name, x.from, x.to, qc, quiet?.at ?? 0), full: false });
      }
    }
    like = { loud: against(part, loud.name, a, b, c, at), quiet, every };
    // what the master adds to the tone stays; the groups make up the rest
    const before = mixBands.map((v) => v - norm(mixPower));
    const want = before.map((v, k) => v - (ref?.bands[k] as number));
    const fine = (x: Float64Array) =>
      Float64Array.from(FINE.map((f) => between(x, sr, f * 2 ** (-1 / 12), f * 2 ** (1 / 12))));
    solved = solve(
      [
        ...groups.map((g) => ({
          id: g.id,
          name: g.name,
          power: fine(spectrum(g.c)),
          lead: g.id === input.lead || g.id === leadStrip?.into,
          fixed: false,
          swing: swingOf(g.c, sr, 45, 140),
        })),
        { id: '', name: 'returns', power: fine(spectrum(wet)), lead: false, fixed: true, swing: 0 },
      ].filter((g) => g.power.some((v) => v > 1e-9)),
      want,
      (ref.swing[0] as number) < -0.8 || (ref.swing[1] as number) < -0.8,
    );
  }
  return {
    kind: 'check',
    whole,
    from,
    to: whole ? to : b,
    loud: {
      name: loud.name,
      from: a,
      to: b,
      lufs: r1(partLufs),
      shortTerm: r1(shortTerm),
      psr: r1(20 * Math.log10(partMeter.truePeak + 1e-9) - shortTerm),
    },
    integrated: r1(meter.integrated() ?? -70),
    truePeak: r1(20 * Math.log10(meter.truePeak + 1e-9)),
    finish: project.finish ? { lufs: project.finish.lufs } : null,
    sections,
    bands: bands.map(r1),
    swing,
    side: stereo?.side ?? null,
    lowSide: lows.filter((v): v is number => v !== null).sort((x, y) => y - x)[0] ?? null,
    monoLoss: stereo?.monoLoss ?? null,
    phoneLost: r1(phoneOf(part, partLufs)),
    distortion: { average: r1(db(sumLeft / (sumAll + 1e-15))), worst },
    lead,
    reverb: wetLufs === null ? null : r1(wetLufs - mixLufs),
    shares,
    reference: ref,
    like,
    ducks,
    phase,
    moves: solved?.moves ?? [],
    after: solved?.after ?? null,
    sum: r1(db(power(off) / (power(mixPart) + 1e-15))),
    errors: [...new Set(errors)].slice(0, 5),
  };
}
