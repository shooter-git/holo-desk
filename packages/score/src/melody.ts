/**
 * A sung or hummed line, read so it can go in a song: its notes as a singer means them (the singer's own
 * tuning, and its slow drift, taken out before each pitch is rounded to a semitone), then its tempo,
 * meter, pickup and key (`analyzePerformance`), and its notes in beats: snapped to the reading's grid,
 * and as sung along the same tempo (`rawTicks`), for a placing part way between.
 *
 * What it reads is a recording's notes as the studio's note detection finds them (engine notes/detect.ts):
 * seconds into the recording, a pitch with its cents (a breath has none), the consonant before each
 * note's beat, and how loud it was.
 */
import { PPQ } from '@holo/session';
import { analyzePerformance, type KeyCandidate, type PerformanceAnalysis, type PlayedNote } from './transcribe.ts';

/** A note of a sung line, as note detection gives it. */
export interface SungNote {
  /** Seconds into the recording, and how long (its consonant included). */
  t: number;
  d: number;
  /** MIDI pitch with its cents; null for a breath or a noise. */
  p: number | null;
  /** The consonant before the note's beat, in seconds: the beat is at `t + u`. */
  u?: number;
  /** How loud, in dBFS (a velocity is made from it: the loudest note 110). */
  db?: number;
}

export interface MelodyHints {
  /** The tempo it's meant to be near (the song's, quarter notes a minute): settles twice or half the speed. */
  bpm?: number;
  /** Only this meter ("3/4"): the song's, for a melody to go in it. */
  meter?: string;
  /** Write the reading's score text too (default false). */
  text?: boolean;
}

/** A note of the line in beats: as the reading snapped it, and as sung along the same tempo. */
export interface MelodyNote {
  pitch: number;
  velocity: number;
  ticks: number;
  durationTicks: number;
  rawTicks: number;
  rawDurationTicks: number;
}

export interface MelodyReading {
  /** How many notes were sung (breaths left out), and the seconds from the first beat to the last note's end. */
  notes: number;
  seconds: number;
  /** The recording's seconds where the first note's beat is (where beat 0 of the reading is, with no pickup). */
  start: number;
  /** The singer's tuning against A440, in cents (−50…50): taken out before rounding. */
  tuning: number;
  /** How far the tuning wandered over the line, in cents (the largest local offset less the smallest). */
  drift: number;
  /** The lowest and highest notes, as MIDI numbers. */
  range: [number, number];
  /** The likeliest key, and how sure (a correlation, −1…1); null with too few notes. */
  key: KeyCandidate | null;
  /** The reading: null with too few onsets to hear a beat (fewer than 4). */
  tempo: { quarterBpm: number; bpm: number; beat: 'quarter' | 'dotted quarter'; confidence: number } | null;
  meter: { time: string; num: number; den: number; pickup: number; confidence: number } | null;
  grid: 'sixteenths' | 'triplets' | 'mixed' | null;
  /**
   * The notes in beats from the reading's first bar line (a pickup before it is bar 0, as the song
   * has one). With no reading, as sung at `hints.bpm` (else 120) from the first beat, on no grid.
   */
  line: MelodyNote[];
  /** The reading's score text (with `hints.text`), else ''. */
  text: string;
  /** The analysis it came from, for whoever wants its other readings. */
  analysis: PerformanceAnalysis;
}

/** Notes shorter than this (seconds) are slides and scoops, not notes of the line. */
const SHORTEST = 0.06;
/** How many notes either side the singer's local tuning is read from. */
const AROUND = 6;
/** A pitch this far between two semitones (after the tuning) goes to the one in the key. */
const UNSURE_FROM = 0.35;

/** Cents (−50…50) as a point on a circle: so 49 and −49 cents are close, as they are. */
const angle = (cents: number) => (2 * Math.PI * cents) / 100;

/** The duration-weighted mean of the notes' cents on a circle, in cents (−50…50), and how consistent (0–1). */
export function tuningOf(notes: readonly { p: number; d: number }[]): { cents: number; consistency: number } {
  let x = 0;
  let y = 0;
  let w = 0;
  for (const n of notes) {
    const cents = (n.p - Math.round(n.p)) * 100;
    x += n.d * Math.cos(angle(cents));
    y += n.d * Math.sin(angle(cents));
    w += n.d;
  }
  if (w <= 0) return { cents: 0, consistency: 0 };
  return { cents: (Math.atan2(y, x) * 100) / (2 * Math.PI), consistency: Math.hypot(x, y) / w };
}

/** The pitch classes of a key's scale (major, or natural minor), from its key reading. */
function scaleOf(key: KeyCandidate): Set<number> {
  const majorTonic = (((key.fifths * 7) % 12) + 12) % 12;
  const tonic = key.mode === 'minor' ? (majorTonic + 9) % 12 : majorTonic;
  const steps = key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return new Set(steps.map((s) => (tonic + s) % 12));
}

/** A line's notes as a performance: in ms from its first beat, pitched as the singer means them. */
function performance(notes: readonly SungNote[], pitches: readonly number[]): PlayedNote[] {
  const loudest = Math.max(...notes.map((n) => n.db ?? Number.NEGATIVE_INFINITY));
  const first = Math.min(...notes.map((n) => n.t + (n.u ?? 0)));
  return notes.map((n, i) => {
    const beat = n.t + (n.u ?? 0);
    // the loudest note 110, 2 steps a dB below it (40 log10 of the level), never under 30
    const velocity =
      n.db !== undefined && Number.isFinite(loudest)
        ? Math.max(30, Math.min(127, Math.round(110 + 2 * (n.db - loudest))))
        : 100;
    return {
      time: (beat - first) * 1000,
      pitch: pitches[i] as number,
      velocity,
      length: Math.max(1, (n.d - (n.u ?? 0)) * 1000),
    };
  });
}

/** A tuning read note by note on a circle, followed along the line: no step of more than half a semitone. */
function unwrap(cents: readonly number[]): number[] {
  const out: number[] = [];
  for (const c of cents) {
    const last = out[out.length - 1];
    if (last === undefined) out.push(c);
    else out.push(c + Math.round((last - c) / 100) * 100);
  }
  return out;
}

/**
 * The notes' pitches as meant (their tuning taken out): rounded, and a pitch half way between two
 * semitones put on the one in the key the rounded notes are likeliest in.
 */
function toScale(notes: readonly SungNote[], meant: readonly number[]): number[] {
  const rounded = meant.map((p) => Math.round(p));
  const key = analyzePerformance(performance(notes, rounded), { text: false }).keys[0];
  if (!key) return rounded;
  const scale = scaleOf(key);
  return meant.map((p, i) => {
    const off = p - Math.floor(p);
    if (off < UNSURE_FROM || off > 1 - UNSURE_FROM) return rounded[i] as number;
    const low = Math.floor(p);
    const inLow = scale.has(((low % 12) + 12) % 12);
    const inHigh = scale.has((((low + 1) % 12) + 12) % 12);
    return inLow !== inHigh ? (inLow ? low : low + 1) : (rounded[i] as number);
  });
}

/**
 * A sung line read: its pitches as meant, its tempo, meter, pickup and key, and its notes in beats.
 * The same notes and hints always give the same reading.
 */
export function readMelody(sung: readonly SungNote[], hints: MelodyHints = {}): MelodyReading {
  const notes = sung
    .filter((n): n is SungNote & { p: number } => n.p !== null && Number.isFinite(n.p) && n.d - (n.u ?? 0) >= SHORTEST)
    .slice()
    .sort((a, b) => a.t - b.t);
  const empty = analyzePerformance([]);
  if (!notes.length)
    return {
      notes: 0,
      seconds: 0,
      start: 0,
      tuning: 0,
      drift: 0,
      range: [0, 0],
      key: null,
      tempo: null,
      meter: null,
      grid: null,
      line: [],
      text: '',
      analysis: empty,
    };

  // the singer's tuning, near each note: a whole line sung flat, and one that sinks as it goes. Read on
  // a circle (49 cents sharp and 49 flat are close), then followed along the line so a tuning that
  // sinks past half a semitone keeps sinking rather than jumping a semitone (`unwrap`).
  const local = unwrap(notes.map((_, i) => tuningOf(notes.slice(Math.max(0, i - AROUND), i + AROUND + 1)).cents));
  // the line's level: as a whole within half a semitone; where that's in doubt (sung right between
  // two semitones), the one whose notes sit better in a key
  const mean = local.reduce((a, b) => a + b, 0) / local.length;
  const levels = [-100, 0, 100].map((k) => k - Math.round(mean / 100) * 100).filter((k) => Math.abs(mean + k) <= 65);
  let level: { pitches: number[]; offsets: number[]; fit: number } | null = null;
  for (const k of levels.length ? levels : [0]) {
    const offsets = local.map((c) => c + k);
    const meant = notes.map((n, i) => n.p - (offsets[i] as number) / 100);
    const pitches = toScale(notes, meant);
    const fit = analyzePerformance(performance(notes, pitches), { text: false }).keys[0]?.score ?? -1;
    // (a level nearer the semitone wins a tie: a singer is more often a little off than a lot)
    const near = -Math.abs(mean + k) / 1000;
    if (!level || fit + near > level.fit) level = { pitches, offsets, fit: fit + near };
  }
  const { pitches, offsets } = level as { pitches: number[]; offsets: number[]; fit: number };
  const whole = offsets.reduce((a, b) => a + b, 0) / offsets.length;

  const played = performance(notes, pitches);
  const analysis = analyzePerformance(played, {
    ...(hints.bpm ? { bpm: hints.bpm } : {}),
    ...(hints.meter ? { meters: [hints.meter] } : {}),
    text: hints.text ?? false,
  });
  const best = analysis.best;
  const start = Math.min(...notes.map((n) => n.t + (n.u ?? 0)));
  let line: MelodyNote[];
  if (best)
    line = best.notes.map(({ pitch, velocity, ticks, durationTicks, rawTicks, rawDurationTicks }) => ({
      pitch,
      velocity,
      ticks,
      durationTicks,
      rawTicks,
      rawDurationTicks,
    }));
  else {
    // no beat to hear: as sung, at the tempo it's meant to be near
    const perTick = 60000 / ((hints.bpm ?? 120) * PPQ);
    line = played.map((n) => {
      const ticks = Math.round(n.time / perTick);
      const durationTicks = Math.max(1, Math.round((n.length ?? 0) / perTick));
      return {
        pitch: n.pitch,
        velocity: n.velocity,
        ticks,
        durationTicks,
        rawTicks: ticks,
        rawDurationTicks: durationTicks,
      };
    });
  }
  const reading = best?.reading ?? null;
  return {
    notes: notes.length,
    seconds: analysis.seconds,
    start,
    tuning: Math.round(whole * 10) / 10,
    drift: Math.round((Math.max(...offsets) - Math.min(...offsets)) * 10) / 10,
    range: [Math.min(...pitches), Math.max(...pitches)],
    key: best?.key ?? analysis.keys[0] ?? null,
    tempo: reading
      ? { quarterBpm: reading.quarterBpm, bpm: reading.bpm, beat: reading.beat, confidence: reading.confidence }
      : null,
    meter: reading
      ? {
          time: reading.time,
          num: reading.num,
          den: reading.den,
          pickup: reading.pickup,
          confidence: reading.confidence,
        }
      : null,
    grid: best?.grid ?? null,
    line,
    text: best?.text ?? '',
    analysis,
  };
}

/**
 * Where a note goes with a quantize strength (0–100): 100 on the reading's grid, 0 as sung (along the
 * same tempo), part way between.
 */
export function placed(note: MelodyNote, strength: number): { ticks: number; durationTicks: number } {
  const k = Math.max(0, Math.min(100, strength)) / 100;
  const ticks = Math.round(note.rawTicks + (note.ticks - note.rawTicks) * k);
  const end =
    note.rawTicks +
    note.rawDurationTicks +
    (note.ticks + note.durationTicks - (note.rawTicks + note.rawDurationTicks)) * k;
  return { ticks, durationTicks: Math.max(1, Math.round(end - ticks)) };
}
