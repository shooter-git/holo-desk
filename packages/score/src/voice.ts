/**
 * A voice request's take split into its words and its melodies: "add a vocal track to the second verse
 * with this melody (hum hum hum), then two harmonies" becomes the words with `[melody 1]` where the
 * humming was, and the melody's own stretch of the take.
 *
 * Three steps, each pure:
 *
 * 1. **The melodies, by pitch alone** (`findMelodies`). Sung or hummed notes hold their pitch and keep
 *    to one tuning (the singer's), each note a stretch long enough to be one; speech glides through each
 *    syllable, its syllables short, its pitches anywhere between the semitones. Each note of the take is
 *    looked at as the note detection found it (engine notes/detect.ts), with the pitch curve under it:
 *    steady when its held part (its scoop and its release left out) moves less than `DRIFT` cents. A run
 *    of notes mostly steady, at least `MIN_NOTES` of them, `MIN_SECONDS` long, whose median note lasts
 *    `MIN_NOTE` s and whose pitches sit on one tuning grid (`tuningOf`) is a melody.
 * 2. **The speech between them** (`speechStretches`): where there's sound outside the melodies, gathered
 *    into stretches. A service that writes out words without their times (OpenAI) is sent each stretch on
 *    its own, so the words keep their place among the melodies.
 * 3. **The words joined to the melodies** (`joinVoice`). Words heard inside a melody veto it, unless
 *    they're vocables ("mm", "la la", "doo") or the melody is plainly sung, when they're its lyrics. A
 *    sound the service marks as humming or singing confirms one. What's left is the request's text, each
 *    melody `[melody k]` where it was sung.
 */
import { tuningOf } from './melody.ts';

/** The note detection's curves (engine notes/detect.ts `NoteCurves`): a frame every `step` s from `t0`. */
export interface VoiceCurves {
  t0: number;
  step: number;
  /** The pitch (MIDI with cents), NaN where it isn't voiced. */
  midi: ArrayLike<number>;
  /** The power (mean square). */
  power: ArrayLike<number>;
}

/** A note as the detection found it: seconds, its pitch with cents (null: none), its consonant. */
export interface VoiceNote {
  t: number;
  d: number;
  p: number | null;
  u?: number;
}

/** A stretch of the take found to be a melody, and how sure each of its signs was. */
export interface MelodySpan {
  /** Seconds into the take. */
  start: number;
  end: number;
  /** How many notes it has. */
  notes: number;
  /** The share of its sung length (by note) that held its pitch (0–1). */
  steady: number;
  /** How well its pitches keep to one tuning (0–1: the notes' cents on a circle). */
  tuned: number;
  /** Its notes' median length (s). */
  median: number;
  /** How long its held notes last in all (s). */
  held: number;
}

/** A held part's movement, in cents, past which a note is a glide, not a held note. */
export const DRIFT = 70;
/** A note shorter than this (s, its consonant left out) can't be held: it counts as not steady. */
const SHORT = 0.12;
/**
 * What a melody is, from real singing against real speech (a private bench: singing from a choral
 * dataset between speech samples in four languages, and speech alone): at least `MIN_NOTES` notes (two
 * will do when they're long), `MIN_SECONDS` long with `MIN_HELD` s of it held, `MIN_STEADY` of it held in
 * all, its median note `MIN_NOTE` s. Speech never made a run of more than one held syllable. Keeping to one
 * tuning isn't asked: real singers wander ±50 cents (it's said, `tuned`, as a sign, and helps tell lyrics
 * from speech).
 */
export const MIN_NOTES = 3;
export const MIN_SECONDS = 1.5;
export const MIN_HELD = 1.2;
export const MIN_NOTE = 0.25;
const MIN_STEADY = 0.7;
/** Notes further apart than this (s) aren't one run, unless what's between is a silent rest of at most `REST`. */
const GAP = 1.2;
const REST = 2.5;
/** A pause this long (s) or longer ends a phrase: a run's first and last phrases are each judged on their own. */
const PAUSE = 0.35;
/** The neighbours either side a note's steadiness is weighed with (so a melody's one glide stays in it). */
const AROUND = 2;

/** The frames of the curves from `a` to `b` seconds. */
function frames(c: VoiceCurves, a: number, b: number): [number, number] {
  const from = Math.max(0, Math.ceil((a - c.t0) / c.step));
  const to = Math.min(c.midi.length, Math.floor((b - c.t0) / c.step));
  return [from, Math.max(from, to)];
}

/**
 * How much a note's held part moves (cents, a straight line fitted through it), or null where too little
 * of it has a pitch to say.
 */
export function noteDrift(c: VoiceCurves, n: VoiceNote): number | null {
  const beat = n.t + (n.u ?? 0);
  const length = n.t + n.d - beat;
  if (length <= 0) return null;
  // the held part: its scoop in and its release left out
  const [a, b] = frames(c, beat + length * 0.2, beat + length * 0.8);
  let k = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = a; i < b; i++) {
    const y = c.midi[i] as number;
    if (!Number.isFinite(y)) continue;
    const x = i * c.step;
    k++;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  if (k < 4 || k < (b - a) * 0.6) return null;
  const den = k * sxx - sx * sx;
  if (den <= 0) return 0;
  const slope = (k * sxy - sx * sy) / den;
  return Math.abs(slope) * (b - a) * c.step * 100;
}

/** Whether a note held its pitch (and was long enough to). */
function steadyNote(c: VoiceCurves, n: VoiceNote): boolean {
  if (n.d - (n.u ?? 0) < SHORT) return false;
  const drift = noteDrift(c, n);
  return drift !== null && drift <= DRIFT;
}

/** A run of notes measured as a melody might be. */
function measure(run: readonly (VoiceNote & { p: number })[], steady: readonly boolean[]): MelodySpan {
  const total = run.reduce((s, n) => s + n.d, 0);
  const held = run.reduce((s, n, i) => s + (steady[i] ? n.d : 0), 0);
  const lengths = run.map((n) => n.d).sort((a, b) => a - b);
  const first = run[0] as VoiceNote;
  const last = run[run.length - 1] as VoiceNote;
  return {
    start: first.t,
    end: last.t + last.d,
    notes: run.length,
    steady: total ? held / total : 0,
    tuned: tuningOf(run).consistency,
    median: lengths[Math.floor(lengths.length / 2)] ?? 0,
    held,
  };
}

/** Whether a measured run is a melody. */
export const isMelody = (m: MelodySpan): boolean =>
  (m.notes >= MIN_NOTES || (m.notes >= 2 && m.median >= 1)) &&
  m.end - m.start >= MIN_SECONDS &&
  m.held >= MIN_HELD &&
  m.median >= MIN_NOTE &&
  m.steady >= MIN_STEADY;

/** The loudness under which a frame is silence: 40 dB under the take's loudest, and never above −70 dBFS. */
function floorOf(c: VoiceCurves): number {
  let loudest = 0;
  for (let i = 0; i < c.power.length; i++) loudest = Math.max(loudest, c.power[i] as number);
  return Math.max(loudest * 1e-4, 1e-7);
}

/** Whether a stretch is a rest: next to nothing in it above `floor` (a breath's 0.2 s at most). */
function silentBetween(c: VoiceCurves, a: number, b: number, floor: number): boolean {
  const [from, to] = frames(c, a, b);
  let loud = 0;
  for (let i = from; i < to; i++) if ((c.power[i] as number) >= floor) loud++;
  return loud * c.step <= 0.2;
}

/**
 * The melodies in a take, by pitch alone: runs of notes that hold their pitch and keep to one tuning.
 * In order, none overlapping.
 */
export function findMelodies(c: VoiceCurves, notes: readonly VoiceNote[]): MelodySpan[] {
  return melodyRuns(c, notes).filter(isMelody);
}

/** Every run of mostly held notes in a take, measured, before it's judged a melody or not (`isMelody`). */
export function melodyRuns(c: VoiceCurves, notes: readonly VoiceNote[]): MelodySpan[] {
  const pitched = notes
    .filter((n): n is VoiceNote & { p: number } => n.p !== null && Number.isFinite(n.p) && n.d > 0)
    .slice()
    .sort((a, b) => a.t - b.t);
  const steady = pitched.map((n) => steadyNote(c, n));
  // each note weighed with its neighbours, by length: a melody's one slide, or speech's one held vowel,
  // doesn't change what its stretch is
  const score = pitched.map((_, i) => {
    let held = 0;
    let all = 0;
    for (let j = Math.max(0, i - AROUND); j <= Math.min(pitched.length - 1, i + AROUND); j++) {
      const n = pitched[j] as VoiceNote;
      // (a neighbour across a gap is another run's)
      const between =
        j < i
          ? (pitched[i] as VoiceNote).t - (n.t + n.d)
          : n.t - ((pitched[i] as VoiceNote).t + (pitched[i] as VoiceNote).d);
      if (j !== i && between > GAP) continue;
      all += n.d;
      if (steady[j]) held += n.d;
    }
    return all ? held / all : 0;
  });
  const floor = floorOf(c);
  const out: MelodySpan[] = [];
  let i = 0;
  while (i < pitched.length) {
    if ((score[i] as number) < 0.5) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < pitched.length) {
      const now = pitched[j] as VoiceNote;
      const next = pitched[j + 1] as VoiceNote;
      const gap = next.t - (now.t + now.d);
      // (a rest between two phrases keeps them one melody; anything said there doesn't)
      const apart = gap > GAP && !(gap <= REST && silentBetween(c, now.t + now.d, next.t, floor));
      if ((score[j + 1] as number) < 0.5 || apart) break;
      j++;
    }
    // a melody starts and ends on notes it holds: a syllable either side of it isn't part of it
    let a = i;
    let b = j;
    while (a < b && !steady[a]) a++;
    while (b > a && !steady[b]) b--;
    // nor is a phrase at either end, after a pause, that isn't sung itself (the speech before or after the
    // humming, its held vowels taken for notes): each phrase between pauses judged on its own
    const phraseEnd = (k: number) => {
      let e = k;
      while (
        e < b &&
        (pitched[e + 1] as VoiceNote).t - ((pitched[e] as VoiceNote).t + (pitched[e] as VoiceNote).d) < PAUSE
      )
        e++;
      return e;
    };
    const phraseStart = (k: number) => {
      let e = k;
      while (
        e > a &&
        (pitched[e] as VoiceNote).t - ((pitched[e - 1] as VoiceNote).t + (pitched[e - 1] as VoiceNote).d) < PAUSE
      )
        e--;
      return e;
    };
    const sung = (x: number, y: number) => {
      const run = pitched.slice(x, y + 1);
      const total = run.reduce((t, n) => t + n.d, 0);
      const held = run.reduce((t, n, k) => t + (steady[x + k] ? n.d : 0), 0);
      const lengths = run.map((n) => n.d).sort((p, q) => p - q);
      const median = lengths[Math.floor(lengths.length / 2)] ?? 0;
      return held >= 0.6 * total && (run.length >= 2 ? median >= 0.2 : median >= 0.4);
    };
    for (let e = phraseEnd(a); e < b && !sung(a, e); e = phraseEnd(a)) a = e + 1;
    for (let e = phraseStart(b); e > a && !sung(e, b); e = phraseStart(b)) b = e - 1;
    if (steady[a]) out.push(measure(pitched.slice(a, b + 1), steady.slice(a, b + 1)));
    i = j + 1;
  }
  return out;
}

/**
 * The stretches of the take with sound outside the melodies ([start, end] s, in order): what a service
 * that gives no times is sent, a stretch at a time. Sound is a frame within 40 dB of the take's loudest;
 * stretches closer than 0.4 s are one, and one shorter than 0.25 s is left out.
 */
export function speechStretches(
  c: VoiceCurves,
  melodies: readonly Pick<MelodySpan, 'start' | 'end'>[],
  seconds = c.t0 + c.power.length * c.step,
): [number, number][] {
  const floor = floorOf(c);
  const inMelody = (t: number) => melodies.some((m) => t >= m.start - 0.1 && t <= m.end + 0.1);
  const raw: [number, number][] = [];
  let open: number | null = null;
  for (let i = 0; i <= c.power.length; i++) {
    const t = c.t0 + i * c.step;
    const on = i < c.power.length && (c.power[i] as number) >= floor && !inMelody(t);
    if (on && open === null) open = t;
    if (!on && open !== null) {
      raw.push([open, t]);
      open = null;
    }
  }
  const merged: [number, number][] = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    // (two stretches with a melody between them stay two)
    if (last && s[0] - last[1] < 0.4 && !melodies.some((m) => m.start >= last[1] && m.end <= s[0])) last[1] = s[1];
    else merged.push([s[0], s[1]]);
  }
  return merged
    .filter(([a, b]) => b - a >= 0.25)
    .map(([a, b]) => {
      // a little either side, never into a melody
      let from = Math.max(0, a - 0.15);
      let to = Math.min(seconds, b + 0.15);
      for (const m of melodies) {
        if (m.end <= a && m.end > from) from = m.end;
        if (m.start >= b && m.start < to) to = m.start;
      }
      return [Math.round(from * 1000) / 1000, Math.round(to * 1000) / 1000] as [number, number];
    });
}

/** The words of a take, as speech to text gave them (@holo/agent/speech's `Heard`). */
export interface VoiceWords {
  segments: { start: number; end: number; text: string }[];
  timing: 'words' | 'stretches' | 'none';
  words?: { start: number; end: number; text: string }[];
  sounds?: { start: number; end: number; text: string }[];
}

/** A part of the request, in order: words, or a melody where it was sung. */
export type VoicePart =
  | { kind: 'words'; start: number; end: number; text: string }
  | { kind: 'melody'; start: number; end: number; index: number };

/** A melody kept, numbered as the text names it, with any words sung in it. */
export interface VoiceMelody extends MelodySpan {
  /** 1, 2, …: `[melody 1]` in the text. */
  index: number;
  /** Words sung in it (not vocables), when it was plainly sung. */
  lyrics?: string;
  /** Kept because a service heard humming or singing there. */
  heard?: string;
}

export interface VoiceSplit {
  /** The request's words with `[melody k]` where each was sung. */
  text: string;
  parts: VoicePart[];
  melodies: VoiceMelody[];
  /** Melodies the pitch suggested that words heard there showed to be speech. */
  vetoed: MelodySpan[];
}

/** What isn't a word but a sound sung on: "mm", "hmm", "la", "doo", "da da", "na", "ooh". */
const VOCABLE =
  /^(?:h?m+|hm+|mm+-?hm+|la+|lah|da+|dah|di+|dee|doo+|du+|dum|bum|ba+|bah|na+|nah|ta+|ooh*|oo+|oh+|ah+|aah+|uh+|um+|ya+|yeah|whoa)$/i;

/** The words of a text, lower case, without their punctuation. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s,.;:!?…"“”()[\]-]+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);

/** Whether a text is only sounds sung on, not words (at least 70% vocables). */
export function vocables(text: string): boolean {
  const w = wordsOf(text);
  if (!w.length) return true;
  return w.filter((x) => VOCABLE.test(x)).length / w.length >= 0.7;
}

/** Sounds a service marks that are a melody: humming, singing, whistling. */
const MELODIC_SOUND = /hum|sing|sung|whistl|melod|music|la la|vocaliz/i;
/** A melody plainly sung: words heard in it are its lyrics, not a veto. */
const plainlySung = (m: MelodySpan) => m.steady >= 0.75 && m.held >= 2 && (m.notes >= 4 || m.median >= 1);
/** Words this close to a melody's edge (s), over at most this share of it, are at its edge. */
const EDGE = 0.3;
const EDGE_SHARE = 1 / 3;

/** Two melodies this far apart (s) or less, with nothing said between them, are one. */
const JOIN = 3;

/** The overlap of two spans (s). */
const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Text from pieces, spaced, with nothing doubled. */
const join = (pieces: readonly string[]) =>
  pieces
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');

/**
 * The words joined to the melodies found: each melody kept, its words its lyrics, or vetoed as speech;
 * and the request's text with `[melody k]` in place. With no words (speech to text off, or it failed),
 * the melodies as found, and a text of their places only.
 */
export function joinVoice(found: readonly MelodySpan[], heard: VoiceWords | null): VoiceSplit {
  // the words with their times: each word's, else each stretch's
  const pieces =
    heard?.timing === 'words' && heard.words?.length
      ? heard.words.map((w) => ({ ...w }))
      : (heard?.segments ?? []).map((s) => ({ ...s }));
  const sounds = heard?.sounds ?? [];
  const kept: (MelodySpan & { lyrics?: string; heard?: string })[] = [];
  const vetoed: MelodySpan[] = [];
  const taken = new Set<number>();
  for (const found1 of found) {
    const m = { ...found1 };
    // the words inside it: most of a word's (or a stretch's) length within it
    let inside = pieces
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => overlap(p, m) >= 0.5 * Math.max(0.01, Math.min(p.end - p.start, m.end - m.start)));
    // words at its very edge, with none inside it but sounds sung on: the speech either side, run on into
    // the humming. They're speech again, and the melody starts (or ends) where they do
    const atEdge = ({ p }: (typeof inside)[number]) =>
      (p.start <= m.start + EDGE || p.end >= m.end - EDGE) && overlap(p, m) <= EDGE_SHARE * (m.end - m.start);
    const within = inside.filter((x) => !atEdge(x));
    if (vocables(join(within.map(({ p }) => p.text)))) {
      for (const x of inside.filter(atEdge)) {
        if (vocables(x.p.text)) continue;
        if (x.p.start <= m.start + EDGE) m.start = Math.max(m.start, x.p.end);
        else m.end = Math.min(m.end, x.p.start);
      }
      inside = inside.filter((x) => !atEdge(x) || vocables(x.p.text));
    }
    const text = join(inside.map(({ p }) => p.text));
    const sound = sounds.find((s) => MELODIC_SOUND.test(s.text) && overlap(s, m) >= 0.3 * (m.end - m.start));
    if (!text || vocables(text) || sound) {
      for (const { i } of inside) taken.add(i);
      kept.push({ ...m, ...(sound ? { heard: sound.text } : {}) });
    } else if (plainlySung(m)) {
      for (const { i } of inside) taken.add(i);
      kept.push({ ...m, lyrics: text });
    } else vetoed.push(m);
  }
  const said = pieces.filter((_, i) => !taken.has(i));
  // a melody runs from where the words before it end to where the words after it start: a held last vowel
  // of the speech either side isn't part of it
  for (const m of kept) {
    for (const p of said) {
      if (p.start < m.start && p.end > m.start && p.end < m.end) m.start = p.end;
      if (p.end > m.end && p.start < m.end && p.start > m.start) m.end = p.start;
    }
  }
  // two melodies with nothing said between them, a rest of at most `JOIN` s apart, are one (a phrase's breath)
  const joined: typeof kept = [];
  for (const m of kept) {
    const last = joined[joined.length - 1];
    const between = last ? said.some((p) => p.start < m.start && p.end > last.end && vocables(p.text) === false) : true;
    // (with no words at all, there's no knowing what was between them: they stay two)
    if (heard && last && !between && m.start - last.end <= JOIN) {
      const notes = last.notes + m.notes;
      joined[joined.length - 1] = {
        ...last,
        end: m.end,
        notes,
        steady: (last.steady * last.notes + m.steady * m.notes) / notes,
        tuned: Math.min(last.tuned, m.tuned),
        median: (last.median * last.notes + m.median * m.notes) / notes,
        held: last.held + m.held,
        ...(last.lyrics || m.lyrics ? { lyrics: join([last.lyrics ?? '', m.lyrics ?? '']) } : {}),
        ...(last.heard || m.heard ? { heard: last.heard ?? m.heard } : {}),
      };
    } else joined.push({ ...m });
  }
  const melodies: VoiceMelody[] = joined.map((m, k) => ({ ...m, index: k + 1 }));
  const parts: VoicePart[] = [
    ...said.map((p) => ({ kind: 'words' as const, start: p.start, end: p.end, text: p.text })),
    ...melodies.map((m) => ({ kind: 'melody' as const, start: m.start, end: m.end, index: m.index })),
  ].sort((a, b) => a.start - b.start || (a.kind === 'melody' ? 1 : -1));
  const text = join(parts.map((p) => (p.kind === 'melody' ? `[melody ${p.index}]` : p.text))).replace(
    /\s+([,.;:!?])/g,
    '$1',
  );
  return { text, parts, melodies, vetoed };
}
