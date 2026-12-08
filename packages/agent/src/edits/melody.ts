/**
 * A sung or played line put in a song as notes (the import tool's `as: "notes"`). Its notes are read as
 * a melody (@holo/score's `readMelody`: the singer's tuning taken out, its tempo, meter, pickup and key
 * heard), then written as a song of one track and merged as a MIDI file is (`mergeOps`): its first full
 * bar where it's put, its pickup just before. Each note goes on the reading's grid as far as the
 * quantize strength says, and the line moves into the song's key when asked.
 */
import { type KeyCandidate, type MelodyNote, type MelodyReading, placed } from '@holo/score';
import {
  DEFAULT_SYNTH,
  type MeterPoint,
  type Note,
  newProject,
  newRegion,
  newTrack,
  type Project,
  ticksPerBar,
} from '@holo/session';

/** The pitch classes of a key signature's scale (its major scale: every mode of it has the same notes). */
function signatureScale(fifths: number): Set<number> {
  const tonic = (((fifths * 7) % 12) + 12) % 12;
  return new Set([0, 2, 4, 5, 7, 9, 11].map((s) => (tonic + s) % 12));
}

/** −6…5 semitones, the nearer way round. */
const nearest = (k: number) => ((((k + 6) % 12) + 12) % 12) - 6;

/** The share of a line (by length) in a key signature's scale, moved `k` semitones. */
function inScale(line: readonly Pick<MelodyNote, 'pitch' | 'durationTicks'>[], fifths: number, k: number): number {
  const scale = signatureScale(fifths);
  const total = line.reduce((s, n) => s + n.durationTicks, 0);
  if (total <= 0) return 1;
  const inside = line.reduce((s, n) => s + (scale.has((((n.pitch + k) % 12) + 12) % 12) ? n.durationTicks : 0), 0);
  return inside / total;
}

/** A line nearly all in the song's key already stays as sung: a note or two outside it is meant. */
const IN_KEY = 0.9;
/** A move has to put this much more of the line in the key to be worth making. */
const BETTER_BY = 0.1;
/** The sung key's fit (a correlation) from which it decides the move, rather than the notes alone. */
const SURE_KEY = 0.55;

export interface KeyMove {
  /** Semitones, −6…5 (0: stays as sung). */
  shift: number;
  /** The share of the line (by length) in the song's key, as sung and as moved. */
  before: number;
  after: number;
}

/**
 * How far to move a line into a key signature: by the interval between its own key and the song's when
 * its key is clear, else by whichever move puts the most of it in the song's scale (the nearer move on
 * a tie); not at all when it's nearly all in the key already, or no move does much better.
 */
export function keyMove(
  line: readonly Pick<MelodyNote, 'pitch' | 'durationTicks'>[],
  fifths: number,
  sung: KeyCandidate | null,
): KeyMove {
  const before = inScale(line, fifths, 0);
  const stay = { shift: 0, before, after: before };
  if (before >= IN_KEY) return stay;
  let best = stay;
  for (const k of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, -6]) {
    const after = inScale(line, fifths, k);
    if (after > best.after + 1e-9) best = { shift: k, before, after };
  }
  if (sung && sung.score >= SURE_KEY) {
    // from its key signature to the song's: a tune in D major into F major goes up a minor third
    const k = nearest((fifths - sung.fifths) * 7);
    const after = inScale(line, fifths, k);
    if (after >= best.after - 0.05 && after - before >= BETTER_BY) return { shift: k, before, after };
  }
  return best.after - before >= BETTER_BY ? best : stay;
}

export interface MelodySongOptions {
  /** The quantize strength, 0–100 (100: on the reading's grid; 0: as sung, along its tempo). */
  strength: number;
  /** Semitones to move it. */
  shift: number;
  /** The track's (and its region's) name. */
  name: string;
  /** Where there's no reading (too few notes to hear a beat): the tempo and meter it's laid out in. */
  bpm: number;
  meter: Pick<MeterPoint, 'num' | 'den'>;
}

/** Where a line's notes go: placed with the strength, moved, each ending by the next one's start (a line is one note at a time). */
export function lineNotes(line: readonly MelodyNote[], strength: number, shift: number): Note[] {
  const notes = line
    .map((n) => {
      const at = placed(n, strength);
      return {
        t: Math.max(0, at.ticks),
        d: at.durationTicks,
        p: Math.max(0, Math.min(127, n.pitch + shift)),
        v: Math.max(1, Math.min(127, n.velocity)),
      };
    })
    .sort((a, b) => a.t - b.t || a.p - b.p);
  notes.forEach((n, i) => {
    const next = notes[i + 1];
    if (next && next.t > n.t && n.t + n.d > next.t) n.d = next.t - n.t;
  });
  return notes.filter((n, i) => n.d >= 1 && !(i > 0 && notes[i - 1]?.t === n.t));
}

/**
 * A reading as a song of one track, to merge (`mergeOps`): its tempo and meter (a pickup in bar 0, as
 * the song has one), its notes in one region from the first bar, played by the stand-in synth.
 */
export function melodySong(reading: MelodyReading, o: MelodySongOptions): Project {
  const song = newProject(o.name);
  const m = reading.meter;
  const point: MeterPoint = m
    ? { tick: 0, num: m.num, den: m.den, ...(m.pickup ? { pickup: m.pickup } : {}) }
    : { tick: 0, num: o.meter.num, den: o.meter.den };
  song.tempo = [{ tick: 0, bpm: reading.tempo?.quarterBpm ?? o.bpm }];
  song.meter = [point];
  const notes = lineNotes(reading.line, o.strength, o.shift);
  const end = Math.max(1, ...notes.map((n) => n.t + n.d));
  const bar = ticksPerBar(point);
  const region = newRegion(0, Math.ceil(end / bar) * bar, o.name);
  region.notes = notes;
  const track = newTrack(o.name, DEFAULT_SYNTH);
  track.regions = [region];
  song.tracks = [track];
  // (nothing to send to: the song's own buses stay as they are)
  song.buses = [];
  return song;
}

/**
 * What was heard poorly in a recording, for the agent to pass on: it carries on with what was heard, and
 * the user decides whether to record it again (docs/agent.md, "How clearly it was heard").
 */
export const heardPoorlyLine = (heard: string) =>
  `${heard} So its notes may not be all that was sung: carry on with them, and say in your reply, in a sentence, what was wrong with the recording and that they can record it again (closer to the microphone, somewhere quieter, a phone's or computer's own microphone rather than a headset's) if it isn't what they meant.`;
