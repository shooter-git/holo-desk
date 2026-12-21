/**
 * A recording's tempo, where its bars begin, its key and its tuning, for matching a song to it
 * (docs/agent.md, "Measuring"). It reads any recording: a voice, a guitar, a loop, a whole band.
 *
 * - The beats. How sharply the sound's spectrum rises, frame by frame (spectral flux of the log
 *   spectrum, in bands), is compared with itself at every spacing from 40 to 240 a minute, leaning to
 *   the spacings people tap (a wide bell around 110). The beats are then the path through the rises
 *   that keeps that spacing best (Ellis, "Beat Tracking by Dynamic Programming", 2007). A straight line
 *   through the beats that have an attack says the exact tempo, and how far they stray from it says
 *   whether it was played to a click.
 * - The bars. The beat of the bar with the most low sound beginning on it (kick and bass) is the first.
 * - The key. The spectrum's steady peaks, tuned first (a recording can sit between the keys), are added
 *   up by pitch class and compared with a published key profile (Albrecht and Shanahan, 2013).
 *
 * It's beside the engine, not in it: nothing here plays. Plain arithmetic in a fixed order: the same
 * recording always gives the same reading.
 */
import type { KeyReading, TempoChoice, TempoReading } from '@holo/agent/edits';
import { classifyRecording, resample } from '@holo/engine';
import { fft } from '@holo/engine/fft';
import { keyText, parseKey } from '@holo/session';

const RATE = 22_050;
/** Raised when the reading changes, so one kept from before is read again. */
export const TEMPO_VERSION = 1;
/** Only so much of a long recording is read (s): its tempo and key are in its first minutes. */
export const READ_S = 240;
const FRAME = 2048;
const HOP = 256;
const FPS = RATE / HOP;
export const BPM_LOW = 40;
export const BPM_HIGH = 240;
/** Beats this close to a straight line (s, as a spread) were played to something steady. */
const STEADY_S = 0.03;
/** The share of the attacks within a tenth of a beat of an even grid, over which they keep to it. */
const ON_GRID = 0.6;

const median = (list: readonly number[]): number => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? ((s[(s.length - 1) >> 1] as number) + (s[s.length >> 1] as number)) / 2 : 0;
};

function hann(n: number): Float64Array {
  return Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
}

/** The magnitude spectrum of each frame (centered on hop multiples), handed to `each` in turn. */
function spectra(x: Float32Array, size: number, hop: number, each: (mag: Float64Array, frame: number) => void): number {
  const w = hann(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const mag = new Float64Array(size / 2 + 1);
  const frames = Math.floor(x.length / hop) + 1;
  for (let f = 0; f < frames; f++) {
    const from = f * hop - size / 2;
    for (let i = 0; i < size; i++) {
      re[i] = (x[from + i] ?? 0) * (w[i] as number);
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= size / 2; k++) mag[k] = Math.sqrt((re[k] as number) ** 2 + (im[k] as number) ** 2);
    each(mag, f);
  }
  return frames;
}

// ---- the beats ----

interface Rises {
  /** How sharply the sound rises at each frame, its slow level taken away. */
  all: Float64Array;
  /** The same below 200 Hz: kick and bass. */
  low: Float64Array;
}

/** What stands out of a curve: each point less the mean around it, nothing below it, to a spread of 1. */
function standsOut(raw: Float64Array): Float64Array {
  const half = Math.round(FPS * 0.4);
  const sums = new Float64Array(raw.length + 1);
  for (let i = 0; i < raw.length; i++) sums[i + 1] = (sums[i] as number) + (raw[i] as number);
  const out = new Float64Array(raw.length);
  let power = 0;
  for (let i = 0; i < raw.length; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(raw.length, i + half + 1);
    const v = Math.max(0, (raw[i] as number) - ((sums[b] as number) - (sums[a] as number)) / (b - a));
    out[i] = v;
    power += v * v;
  }
  const scale = Math.sqrt(power / Math.max(1, raw.length));
  if (scale > 0) for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) / scale;
  return out;
}

function rises(x: Float32Array): Rises {
  // third-octave-ish bands from 40 Hz up, each in log level: a quiet hat's rise counts beside a loud kick's
  const edges: number[] = [];
  for (let hz = 40; hz < RATE / 2; hz *= 2 ** (1 / 3)) edges.push(Math.max(1, Math.round((hz * FRAME) / RATE)));
  const bands: [number, number][] = [];
  for (let i = 0; i + 1 < edges.length; i++)
    if ((edges[i + 1] as number) > (edges[i] as number)) bands.push([edges[i] as number, edges[i + 1] as number]);
  const lowBands = bands.filter(([a]) => (a * RATE) / FRAME < 200).length;
  const all: number[] = [];
  const low: number[] = [];
  let before = new Float64Array(bands.length);
  let loudest = 1e-9;
  for (let i = 0; i < x.length; i++) loudest = Math.max(loudest, Math.abs(x[i] as number));
  const floor = loudest * FRAME * 0.0005;
  spectra(x, FRAME, HOP, (mag, f) => {
    const now = new Float64Array(bands.length);
    let sum = 0;
    let deep = 0;
    for (const [b, [from, to]] of bands.entries()) {
      let e = 0;
      for (let k = from; k < to; k++) e += mag[k] as number;
      now[b] = Math.log(1 + e / floor);
      if (!f) continue;
      const up = Math.max(0, (now[b] as number) - (before[b] as number));
      sum += up;
      if (b < lowBands) deep += up * (now[b] as number);
    }
    before = now;
    all.push(sum);
    low.push(deep);
  });
  return { all: standsOut(Float64Array.from(all)), low: standsOut(Float64Array.from(low)) };
}

/** A curve read between its points. */
function at(curve: Float64Array, i: number): number {
  const k = Math.floor(i);
  const f = i - k;
  return (curve[k] ?? 0) * (1 - f) + (curve[k + 1] ?? 0) * f;
}

/** How much the rises repeat at each spacing (frames), 0–1. */
function repeats(o: Float64Array, most: number): Float64Array {
  const out = new Float64Array(most + 2);
  let zero = 0;
  for (let i = 0; i < o.length; i++) zero += (o[i] as number) ** 2;
  if (zero <= 0) return out;
  for (let lag = 1; lag < out.length && lag < o.length; lag++) {
    let s = 0;
    for (let i = lag; i < o.length; i++) s += (o[i] as number) * (o[i - lag] as number);
    out[lag] = (s / zero) * (o.length / (o.length - lag));
  }
  return out;
}

/** How strongly a tempo's beat repeats: at one beat, and at 2, 3 and 4 of them. */
function strength(ac: Float64Array, bpm: number): number {
  const lag = (60 * FPS) / bpm;
  let sum = 0;
  let weight = 0;
  for (const [n, w] of [
    [1, 1],
    [2, 0.7],
    [3, 0.35],
    [4, 0.6],
  ] as const) {
    if (n * lag >= ac.length - 1) continue;
    sum += w * at(ac, n * lag);
    weight += w;
  }
  return weight ? sum / weight : 0;
}

const leaning = (bpm: number) => Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);

/** The beats (frames) that keep nearest a spacing while landing on the strongest rises. */
function trackBeats(o: Float64Array, period: number): number[] {
  const n = o.length;
  // a rise is heard a little either side of its frame
  const smooth = new Float64Array(n);
  const s = Math.max(1, period / 32);
  const reach = Math.ceil(3 * s);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let j = -reach; j <= reach; j++) v += (o[i + j] ?? 0) * Math.exp(-0.5 * (j / s) ** 2);
    smooth[i] = v;
  }
  const score = new Float64Array(n);
  const from = new Int32Array(n).fill(-1);
  const near = Math.max(1, Math.round(period / 2));
  const far = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let best = Number.NEGATIVE_INFINITY;
    let where = -1;
    for (let j = i - far; j <= i - near; j++) {
      if (j < 0) continue;
      const v = (score[j] as number) - 100 * Math.log((i - j) / period) ** 2;
      if (v > best) {
        best = v;
        where = j;
      }
    }
    score[i] = (smooth[i] as number) + Math.max(0, best);
    if (best > 0) from[i] = where;
  }
  let end = n - 1;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++)
    if ((score[i] as number) > (score[end] as number)) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = from[i] as number) beats.push(i);
  return beats.reverse();
}

/** The level's rises at a finer grain (3 ms), to say where an attack begins. */
const FINE = 64;
function fineRises(x: Float32Array): Float64Array {
  const n = Math.floor(x.length / FINE);
  const db = new Float64Array(n);
  let loudest = 1e-12;
  for (let f = 0; f < n; f++) {
    let e = 0;
    // (a difference first: an attack is in the highs before a low note's swell is)
    for (let i = f * FINE; i < (f + 1) * FINE; i++) e += ((x[i] ?? 0) - 0.9 * (x[i - 1] ?? 0)) ** 2;
    db[f] = e;
    loudest = Math.max(loudest, e);
  }
  for (let f = 0; f < n; f++) db[f] = Math.log((db[f] as number) / loudest + 1e-6);
  const out = new Float64Array(n);
  for (let f = 3; f < n; f++) {
    const before = Math.max(db[f - 1] as number, db[f - 2] as number, db[f - 3] as number);
    out[f] = Math.max(0, (db[f] as number) - before);
  }
  return out;
}

interface Line {
  /** Seconds of beat 0, and seconds a beat. */
  start: number;
  beat: number;
}

/** A straight line through beats (index, time), each with a weight: strays count less each time round. */
function fitLine(points: readonly { i: number; t: number; w: number }[]): Line & { spread: number } {
  let weights = points.map((p) => p.w);
  let line = { start: 0, beat: 0 };
  let spread = 0;
  for (let round = 0; round < 8; round++) {
    let w = 0;
    let mi = 0;
    let mt = 0;
    for (const [k, p] of points.entries()) {
      const v = weights[k] as number;
      w += v;
      mi += v * p.i;
      mt += v * p.t;
    }
    mi /= w;
    mt /= w;
    let num = 0;
    let den = 0;
    for (const [k, p] of points.entries()) {
      const v = weights[k] as number;
      num += v * (p.i - mi) * (p.t - mt);
      den += v * (p.i - mi) ** 2;
    }
    const beat = den > 0 ? num / den : 0;
    line = { start: mt - beat * mi, beat };
    const strays = points.map((p) => Math.abs(p.t - (line.start + line.beat * p.i)));
    spread = median(strays) * 1.4826;
    const reach = Math.max(0.004, 2.5 * spread);
    weights = points.map((p, k) => p.w / (1 + ((strays[k] as number) / reach) ** 4));
  }
  return { ...line, spread };
}

/**
 * The even grid the attacks sit on best near a tempo: every spacing within 4% of it is tried, and the
 * attacks taken as directions round one beat (all together on an even grid, every way on none). A beat
 * tracker that slips half a beat somewhere doesn't spoil it, as it would a line through its beats.
 */
function findGrid(heard: readonly { t: number; w: number }[], beat: number, seconds: number): Line & { sure: number } {
  let best = { start: 0, beat, sure: 0 };
  let whole = 0;
  for (const h of heard) whole += h.w;
  // (fine enough that the last beat moves by a twentieth of one between tries)
  const step = (0.05 * beat * beat) / Math.max(beat, seconds);
  for (let b = beat * 0.96; b <= beat * 1.04; b += step) {
    let re = 0;
    let im = 0;
    for (const h of heard) {
      const a = (2 * Math.PI * h.t) / b;
      re += h.w * Math.cos(a);
      im += h.w * Math.sin(a);
    }
    const sure = Math.hypot(re, im) / whole;
    if (sure > best.sure) best = { start: (Math.atan2(im, re) / (2 * Math.PI)) * b, beat: b, sure };
  }
  return best;
}

interface Beats {
  bpm: number;
  /** How strongly it repeats at the tempo found, its half and its double (`times` it). */
  choices: { times: number; score: number }[];
  steady: boolean;
  spreadMs: number;
  range: [number, number] | null;
  line: Line;
  /** The rises in the lows, for the bars. */
  low: Float64Array;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

function findBeats(x: Float32Array): Beats | null {
  if (x.length < RATE * 3) return null;
  const { all, low } = rises(x);
  const ac = repeats(all, Math.ceil((4 * 60 * FPS) / BPM_LOW));
  let best = 0;
  let bpm = 0;
  for (let b = BPM_LOW; b <= BPM_HIGH; b *= 1.0025) {
    const v = strength(ac, b) * leaning(b);
    if (v > best) {
      best = v;
      bpm = b;
    }
  }
  // (nothing that repeats: a held pad, a voice speaking)
  if (!bpm || strength(ac, bpm) < 0.08) return null;
  const beats = trackBeats(all, (60 * FPS) / bpm);
  if (beats.length < 6) return null;

  // each beat on the attack nearest it, where there is one: a beat nothing plays on says nothing
  const fine = fineRises(x);
  const reach = Math.round((0.07 * RATE) / FINE);
  const heard: { i: number; t: number; w: number }[] = [];
  for (const [i, f] of beats.entries()) {
    const middle = Math.round((f * HOP) / FINE);
    let top = 0;
    let where = -1;
    for (let k = middle - reach; k <= middle + reach; k++) {
      const v = (fine[k] ?? 0) * (1 - (0.5 * Math.abs(k - middle)) / reach);
      if (v > top) {
        top = v;
        where = k;
      }
    }
    if (where >= 0 && top > 0.7) heard.push({ i, t: (where * FINE) / RATE, w: Math.min(3, top) });
  }
  const enough = heard.length >= Math.max(6, beats.length * 0.25);
  const points = enough ? heard : beats.map((f, i) => ({ i, t: (f * HOP) / RATE, w: 1 }));

  // an even grid the attacks keep to, one tempo from end to end: then the beats are the grid's
  const grid = findGrid(points, 60 / bpm, x.length / RATE);
  const onGrid = points.map((p) => ({ ...p, i: Math.round((p.t - grid.start) / grid.beat) }));
  const even = fitLine(onGrid);
  const near = onGrid.filter((p) => Math.abs(p.t - (even.start + even.beat * p.i)) <= 0.1 * even.beat);
  const kept = near.reduce((s, p) => s + p.w, 0) / onGrid.reduce((s, p) => s + p.w, 0);
  const exactly = near.length >= 6 ? fitLine(near) : null;
  // (by thirds, so a tempo that creeps isn't taken for an even one)
  const thirds = [0, 1, 2].map((k) => near.filter((p) => Math.floor((3 * p.t * RATE) / x.length) === k));
  const slopes = thirds.filter((h) => h.length >= 6).map((h) => fitLine(h).beat);
  const drift = slopes.length ? Math.max(...slopes) / Math.min(...slopes) - 1 : 1;
  const steady = exactly !== null && kept >= ON_GRID && exactly.spread <= STEADY_S && drift <= 0.03;
  // (hardly a beat, and not an even one: speech, a rubato line. A tempo for it would be a guess)
  if (!steady && strength(ac, bpm) < 0.2) return null;
  const line = steady ? exactly : fitLine(points);
  if (!(line.beat > 0)) return null;

  // played freely: the tempo over each run of four beats, all but its extremes
  let range: [number, number] | null = null;
  if (!steady) {
    const local: number[] = [];
    for (let i = 4; i < beats.length; i++)
      local.push((4 * 60 * FPS) / ((beats[i] as number) - (beats[i - 4] as number)));
    local.sort((a, b) => a - b);
    const pick = (q: number) => local[Math.min(local.length - 1, Math.floor(q * local.length))] as number;
    if (local.length) range = [Math.round(pick(0.1)), Math.round(pick(0.9))];
  }
  // (a whole number, or a half, when the beats can't tell it from one: a song at 84, not 84.01)
  const found = 60 / line.beat;
  const whole = Math.round(found * 2) / 2;
  const exact = steady && (Math.abs(found / whole - 1) * x.length) / RATE < 0.015 ? whole : found;
  return {
    bpm: exact,
    choices: [0.5, 1, 2]
      .filter((k) => exact * k >= 30 && exact * k <= 300)
      .map((times) => ({ times, score: r2(Math.max(0, Math.min(1, strength(ac, exact * times)))) })),
    steady,
    spreadMs: Math.round(Math.min(1, line.spread) * 10_000) / 10,
    range,
    line,
    low,
  };
}

/**
 * Which place in the bar has the most low sound beginning on it: where the first full bar begins, and how
 * surely. `beats` a bar, counted at `times` the tempo found (½ its half, 2 its double).
 */
function findDownbeat(b: Beats, beats: number, times: number, seconds: number): { at: number; sure: number } | null {
  // (the finest beats either way, a whole number of them to a bar)
  const step = b.line.beat / Math.max(1, times);
  const n = Math.round((beats * b.line.beat) / times / step);
  // (at half the tempo only every other of the beats found is one, and either could be)
  if (n < 2) return null;
  const sums = new Float64Array(n);
  const counts = new Float64Array(n);
  const first = Math.ceil((-0.05 - b.line.start) / step);
  for (let i = first; b.line.start + i * step < seconds; i++) {
    const f = Math.round(((b.line.start + i * step) * RATE) / HOP);
    let top = 0;
    for (let k = f - 4; k <= f + 4; k++) top = Math.max(top, b.low[k] ?? 0);
    const phase = ((i % n) + n) % n;
    sums[phase] = (sums[phase] as number) + top;
    counts[phase] = (counts[phase] as number) + 1;
  }
  const order = [...sums]
    .map((s, i) => ({ v: s / Math.max(1, counts[i] as number), i }))
    .sort((p, q) => q.v - p.v || p.i - q.i);
  const [top, next] = order;
  if (!top || !next || top.v <= 0) return null;
  let i = first;
  while (((i % n) + n) % n !== top.i) i++;
  return { at: Math.max(0, b.line.start + i * step), sure: r2(1 - next.v / top.v) };
}

// ---- the key ----

/**
 * How much each note of a key is used in it, tonic first: Albrecht and Shanahan's, from 982 pieces ("The
 * Use of Large Corpora to Train a New Type of Key-Finding Algorithm", 2013). Tried beside Krumhansl and
 * Kessler's and Temperley's on songs rendered here, alone and averaged, it read the most keys right.
 */
const PROFILE: Record<'major' | 'minor', readonly number[]> = {
  major: [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.08, 0.008, 0.081],
  minor: [0.22, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052],
};
const NAMES = {
  major: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  minor: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
};
/**
 * The best key has to beat the next by this much to be called clear. Past it, the only wrong ones among
 * the songs it was tried on were the relative key (the same notes with another home), which is always named.
 */
const KEY_CLEAR = 0.08;

function correlate(a: readonly number[], b: readonly number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const p = (a[i] as number) - ma;
    const q = (b[i] as number) - mb;
    ab += p * q;
    aa += p * p;
    bb += q * q;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/** The 24 keys by how well twelve pitch classes' weights fit them, best first. */
export function rankKeys(chroma: readonly number[]): KeyReading[] {
  const out: KeyReading[] = [];
  for (const mode of ['major', 'minor'] as const)
    for (let tonic = 0; tonic < 12; tonic++) {
      const turned = chroma.map((_, i) => chroma[(i + tonic) % 12] as number);
      const score = correlate(turned, PROFILE[mode]);
      const k = parseKey(`${NAMES[mode][tonic]} ${mode}`);
      if (k) out.push({ text: keyText(k), fifths: k.fifths, mode, score: Math.round(score * 1000) / 1000 });
    }
  return out.sort((a, b) => b.score - a.score);
}

const KEY_FRAME = 8192;
const KEY_HOP = 4096;
/** The share of the peaks still sounding two looks later, over which there's something held to read. */
const HELD = 0.35;

/**
 * Overtones that name another note (the fifth, seventh, ninth and tenth partials: a note's fifth is its
 * major third, which would make every minor chord sound major) count this much. The third partial is a
 * chord's own fifth as often as not, and keeps its weight.
 */
const OVERTONE = 0.3;
const PARTIALS = [5, 7, 9, 10].map((h) => 12 * Math.log2(h));

interface Peak {
  note: number;
  w: number;
}

/** Twelve pitch classes' share of the peaks, once moved by `off` to sit on the keys. */
function pitchClasses(frames: readonly (readonly Peak[])[], off: number): number[] {
  const chroma = new Array<number>(12).fill(0);
  for (const peaks of frames) {
    const one = new Array<number>(12).fill(0);
    for (const p of peaks) {
      const n = p.note - off;
      const near = Math.round(n);
      // (a peak between two keys belongs to neither)
      const fit = Math.max(0, 1 - 2.5 * Math.abs(n - near));
      const pc = ((near % 12) + 12) % 12;
      one[pc] = (one[pc] as number) + p.w * fit;
    }
    const sum = one.reduce((s, v) => s + v, 0);
    if (sum > 0) for (let i = 0; i < 12; i++) chroma[i] = (chroma[i] as number) + (one[i] as number) / sum;
  }
  const sum = chroma.reduce((s, v) => s + v, 0);
  return sum > 0 ? chroma.map((v) => v / sum) : chroma;
}

/**
 * The spectrum's peaks from 45 Hz to 2 kHz by pitch class, once the recording is tuned: what's held
 * (a drum's ring is gone by the next look), and notes over their overtones.
 */
function findKey(x: Float32Array): { ranked: KeyReading[]; cents: number; pitched: boolean } | null {
  const lo = Math.ceil((45 * KEY_FRAME) / RATE);
  const hi = Math.floor((2000 * KEY_FRAME) / RATE);
  const looks: Float32Array[] = [];
  spectra(x, KEY_FRAME, KEY_HOP, (mag) => {
    looks.push(Float32Array.from(mag.subarray(0, hi + 2)));
  });
  let loudest = 0;
  const tops = looks.map((m) => {
    let top = 0;
    for (let k = lo; k <= hi; k++) top = Math.max(top, m[k] as number);
    loudest = Math.max(loudest, top);
    return top;
  });
  if (loudest < 1) return null;
  const kept: Peak[][] = [];
  let held = 0;
  let whole = 0;
  for (const [f, m] of looks.entries()) {
    const top = tops[f] as number;
    // (quiet moments are the room, not the music)
    if (top < loudest * 0.02) continue;
    // two looks on or back, none of the same sound is in both frames: what's still there is held
    const before = looks[f - 2];
    const after = looks[f + 2];
    const peaks: Peak[] = [];
    for (let k = lo; k <= hi; k++) {
      const v = m[k] as number;
      const a = m[k - 1] as number;
      const b = m[k + 1] as number;
      if (v <= a || v < b || v < top * 0.03) continue;
      const stays = Math.min(
        v,
        Math.max(
          before ? Math.max(before[k - 1] as number, before[k] as number, before[k + 1] as number) : 0,
          after ? Math.max(after[k - 1] as number, after[k] as number, after[k + 1] as number) : 0,
        ),
      );
      held += stays;
      whole += v;
      // where the peak really is, between its bins
      const [la, lm, lb] = [Math.log(a + 1e-9), Math.log(v + 1e-9), Math.log(b + 1e-9)];
      const off = (0.5 * (la - lb)) / (la - 2 * lm + lb || 1);
      const hz = ((k + Math.max(-0.5, Math.min(0.5, off))) * RATE) / KEY_FRAME;
      peaks.push({ note: 69 + 12 * Math.log2(hz / 440), w: Math.sqrt((0.2 * v + 0.8 * stays) / top) });
    }
    const notes = peaks.map((p) => {
      const under = PARTIALS.some((h) => peaks.some((q) => Math.abs(p.note - h - q.note) < 0.35 && q.w > p.w * 0.6));
      return under ? { ...p, w: p.w * OVERTONE } : p;
    });
    if (!notes.length) continue;
    kept.push(notes);
  }
  if (kept.length < 2) return null;
  // the tuning: where the peaks sit between the keys, as a direction round a semitone
  let re = 0;
  let im = 0;
  for (const peaks of kept)
    for (const p of peaks) {
      re += p.w * Math.cos(2 * Math.PI * p.note);
      im += p.w * Math.sin(2 * Math.PI * p.note);
    }
  const off = Math.atan2(im, re) / (2 * Math.PI);
  const all = pitchClasses(kept, off);
  // pitched: sounds held, on more than a note or two (a kick's own pitch isn't a key)
  const most = Math.max(...all);
  const notes = all.filter((v) => v > most * 0.2).length;
  return {
    ranked: rankKeys(all),
    cents: Math.round(off * 100),
    pitched: held / Math.max(1e-9, whole) > HELD && notes >= 3,
  };
}

// ---- the reading ----

/**
 * A recording read (its channels at their own rate). `beatsPerBar`: how many quarter notes the song's
 * bars have, for finding where they begin; left out (or not a whole number), the bars aren't looked for.
 */
export function readTempoKey(
  channels: readonly Float32Array[],
  rate: number,
  beatsPerBar?: number,
  progress: (fraction: number) => void = () => undefined,
): TempoReading {
  const length = channels[0]?.length ?? 0;
  const seconds = length / rate;
  const n = Math.min(length, Math.round(READ_S * rate));
  const mono = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) mono[i] = (mono[i] as number) + (c[i] ?? 0) / channels.length;
  const x = rate === RATE ? mono : resample(mono, rate, RATE);
  progress(0.3);
  const looks = classifyRecording([x.subarray(0, 40 * RATE)], RATE).mode;
  progress(0.4);
  const beats = findBeats(x);
  progress(0.7);
  const bars = beatsPerBar !== undefined && Number.isInteger(beatsPerBar) ? beatsPerBar : 0;
  const alternatives = (beats?.choices ?? []).map(({ times, score }): TempoChoice => {
    const down = beats && bars ? findDownbeat(beats, bars, times, n / rate) : null;
    return {
      bpm: r2((beats?.bpm ?? 0) * times),
      score,
      firstDownbeat: down ? Math.round(down.at * 1000) / 1000 : null,
      downbeatSure: down?.sure ?? 0,
    };
  });
  const found = alternatives.find((a) => beats && a.bpm === r2(beats.bpm));
  const tones = findKey(x);
  const [key = null, next = null] = tones?.ranked ?? [];
  const pitched = key !== null && !!tones?.pitched && key.score >= 0.45;
  progress(1);
  return {
    bpm: beats ? r2(beats.bpm) : null,
    alternatives,
    steady: beats?.steady ?? false,
    spreadMs: beats?.spreadMs ?? 0,
    range: beats?.range ?? null,
    firstDownbeat: found?.firstDownbeat ?? null,
    downbeatSure: found?.downbeatSure ?? 0,
    key: pitched ? key : null,
    keyRunnerUp: pitched ? next : null,
    keySure: pitched && key.score - (next?.score ?? 0) >= KEY_CLEAR,
    tuningCents: pitched && tones ? tones.cents : null,
    looks,
    seconds: r2(seconds),
    readSeconds: r2(n / rate),
  };
}
