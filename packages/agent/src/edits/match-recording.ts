/**
 * The song matched to a recording: its tempo, its key, and the recording moved so its bars fall on the
 * song's. The host reads the recording (measure's "tempo", analysis/tempo-key.ts); the studio's dialog,
 * the agent's `regions` match and import, and `holo match` make the change here, so it's the same one.
 *
 * The recording keeps its sound and its length in seconds. The song's other recordings keep their time
 * too (refit.ts); notes keep their bars and beats, which is what a tempo change means for them.
 */
import {
  type AudioNotesMode,
  barToTick,
  type KeyMode,
  keysOf,
  keyText,
  type Op,
  type Project,
  parseKey,
  type Region,
  secondsToTick,
  type TempoPoint,
  type Track,
  tickToBarBeat,
  tickToSeconds,
} from '@holo/session';
import { keepRecordingsOps } from './refit.ts';
import { writtenTempo } from './tempo.ts';

/** One way of counting a recording's beats. */
export interface TempoChoice {
  bpm: number;
  /** How strongly the recording repeats at it (0–1). */
  score: number;
  /** Where its first full bar begins (s into the file); null when the bars weren't looked for. */
  firstDownbeat: number | null;
  /** How much stronger that beat is than the next candidate (0–1). */
  downbeatSure: number;
}

export interface KeyReading {
  /** "A minor". */
  text: string;
  fifths: number;
  mode: KeyMode;
  /** How well the sound fits it (a correlation, −1 to 1). */
  score: number;
}

/** What a recording says of its tempo, bars, key and tuning. */
export interface TempoReading {
  /** Quarter notes a minute, to a hundredth; null when no beat was found. */
  bpm: number | null;
  /** The tempo and its half and double. */
  alternatives: TempoChoice[];
  /** The beats keep to one tempo (played to a click, a machine, or very evenly). */
  steady: boolean;
  /** How far its beats stray from even ones (ms, as a spread). */
  spreadMs: number;
  /** Played freely: the tempos it moves between. */
  range: [number, number] | null;
  firstDownbeat: number | null;
  downbeatSure: number;
  /** Its key and the next nearest; null for hits alone, or with nothing pitched. */
  key: KeyReading | null;
  keyRunnerUp: KeyReading | null;
  /** The key is clear of the runner-up. */
  keySure: boolean;
  /** How far from A = 440 it's tuned (cents, −50 to 50); null with nothing pitched. */
  tuningCents: number | null;
  looks: AudioNotesMode;
  /** How long the recording is, and how much of it was read (s). */
  seconds: number;
  readSeconds: number;
}

/** A downbeat this much stronger than the next is one to line up on, unless told otherwise. */
export const DOWNBEAT_CLEAR = 0.15;
/** A recording this short (s) isn't offered: a hit or a phrase says too little. */
const OFFER_FROM_S = 10;
/** Tuning worth saying (cents). */
export const TUNING_SAID = 10;

export interface MatchChoice {
  /** The song's new tempo, as the recording is counted; null leaves the tempo. */
  bpm: number | null;
  /** The song's new key ("A minor"); null leaves the key. */
  key: string | null;
  /** Move the recording (half a bar at most) so its first full bar begins on a bar line. */
  lineUp: boolean;
}

export interface Match {
  ops: Op[];
  /** The undo step's name. */
  label: string;
  /** What changes, in words. */
  said: string;
}

/** Quarter notes to a bar of the song, where it's a whole number (4/4: 4, 6/8: 3; 7/8: none). */
export function beatsPerBar(project: Pick<Project, 'meter'>): number | undefined {
  const m = project.meter[0];
  const beats = m ? (m.num * 4) / m.den : 4;
  return Number.isInteger(beats) && beats >= 2 ? beats : undefined;
}

/** The song has one tempo throughout, so it can be set to a recording's. */
export const oneTempo = (project: Pick<Project, 'tempo'>): boolean => writtenTempo(project.tempo).length <= 1;

/** The tempo a recording counted at `bpm` plays at in its region (a stretched one, slower or faster). */
const playedBpm = (bpm: number, region: Region): number => Math.round((bpm / (region.audio?.stretch || 1)) * 100) / 100;

/** A region that plays a recording, by its id. */
export function recordingRegion(project: Project, id: string): { track: Track; region: Region } {
  for (const track of project.tracks) {
    const region = track.regions.find((r) => r.id === id);
    if (region?.audio) return { track, region };
    if (region) throw new Error(`${region.name || 'That region'} is notes: the song is matched to a recording`);
  }
  throw new Error(`No region "${id}"`);
}

/** The tick of the bar line nearest a tick. */
function nearestBar(project: Project, tick: number): number {
  const bar = tickToBarBeat(project.meter, Math.max(0, tick)).bar;
  const before = barToTick(project.meter, bar);
  const after = barToTick(project.meter, bar + 1);
  return tick - before <= after - tick ? before : after;
}

/**
 * The song matched to a recording on it (`regionId`), as chosen from its reading: one change. Throws an
 * Error, in words, for a choice that can't be made or changes nothing.
 */
export function matchRecording(project: Project, regionId: string, reading: TempoReading, choice: MatchChoice): Match {
  const { track, region } = recordingRegion(project, regionId);
  const audio = region.audio as NonNullable<Region['audio']>;
  const name = region.name || track.name;
  const ops: Op[] = [];
  const said: string[] = [];
  const patch: { tempo?: TempoPoint[]; key?: string } = {};
  const before = project.tempo;
  let after = before;
  if (choice.bpm !== null) {
    if (!oneTempo(project))
      throw new Error('The song changes tempo, so it can’t take one from a recording: match its key alone');
    const bpm = playedBpm(choice.bpm, region);
    if (!(bpm >= 20 && bpm <= 400)) throw new Error(`${bpm} BPM is past what a song can have (20 to 400)`);
    if (Math.abs(bpm - (before[0]?.bpm ?? 120)) >= 0.005) {
      after = [{ ...(before[0] as TempoPoint), tick: 0, bpm }];
      patch.tempo = after;
      said.push(`${bpm} BPM`);
    }
  }
  if (choice.key !== null) {
    const k = parseKey(choice.key);
    if (!k) throw new Error(`"${choice.key}" isn’t a key: use e.g. "A minor"`);
    const now = keysOf(project)[0];
    if (!now || now.tick > 0 || now.fifths !== k.fifths || now.mode !== k.mode) {
      patch.key = choice.key;
      said.push(`in ${choice.key}`);
    }
  }
  if (Object.keys(patch).length) ops.push({ op: 'setProject', patch });

  // the recording: its length in seconds as it was, moved so its first full bar is on a bar line
  const from = tickToSeconds(before, region.start);
  const seconds = tickToSeconds(before, region.start + region.length) - from;
  let start = Math.max(0, Math.round(secondsToTick(after, from)));
  let lined: number | null = null;
  const counted = choice.bpm ?? reading.bpm;
  const way = reading.alternatives.find((a) => counted !== null && Math.abs(a.bpm / counted - 1) < 0.01);
  if (choice.lineUp && counted !== null && way?.firstDownbeat != null) {
    // (a region that starts part-way through its recording: the first bar it plays the start of)
    const bar = ((beatsPerBar(project) ?? 4) * 60) / counted;
    let down = way.firstDownbeat;
    while (down < audio.offset - 1e-6) down += bar;
    const into = (down - audio.offset) * (audio.stretch || 1);
    const at = secondsToTick(after, tickToSeconds(after, start) + into);
    let line = nearestBar(project, at);
    let moved = Math.round(start + line - at);
    while (moved < 0) {
      line = barToTick(project.meter, tickToBarBeat(project.meter, line).bar + 1);
      moved = Math.round(start + line - at);
    }
    start = moved;
    lined = tickToBarBeat(project.meter, line).bar;
  }
  const end = secondsToTick(after, tickToSeconds(after, start) + seconds);
  const length = Math.max(1, Math.round(end) - start);
  if (start !== region.start || length !== region.length)
    ops.push({ op: 'updateRegion', track: track.id, region: region.id, patch: { start, length } });
  // the others keep their time (one stretched to the bars moves with them, as with any change of tempo)
  if (after !== before)
    ops.push(...keepRecordingsOps(project, before, after).filter((o) => !('region' in o) || o.region !== region.id));
  if (!ops.length) throw new Error(`The song matches ${name} already`);

  const song = said.length ? `The song becomes ${said.join(' ')}. ` : '';
  const line = lined !== null ? ` and lines up with bar ${lined}` : '';
  const rest = after !== before ? '; the other parts keep their bars and beats' : '';
  return { ops, label: `Match the song to ${name}`, said: `${song}${name} keeps its sound${line}${rest}.` };
}

/** Whether the lines up with the bars is worth doing by default: the reading is clear which beat is the first. */
export const linesUpClearly = (reading: TempoReading, bpm: number | null): boolean => {
  const way = reading.alternatives.find((a) => bpm !== null && Math.abs(a.bpm / bpm - 1) < 0.01);
  return !!way && way.firstDownbeat !== null && way.downbeatSure >= DOWNBEAT_CLEAR;
};

/**
 * What's worth offering of a reading for the song as it is: its tempo (a steady one, over 1% from the
 * song's however the beats are counted) and its key (a clear one the song isn't in). Null when nothing is.
 */
export function matchOffer(project: Project, region: Region, r: TempoReading): MatchChoice | null {
  if (r.seconds < OFFER_FROM_S) return null;
  const song = project.tempo[0]?.bpm ?? 120;
  const same = r.alternatives.some((a) => Math.abs(playedBpm(a.bpm, region) / song - 1) <= 0.01);
  const bpm = r.steady && r.bpm !== null && oneTempo(project) && !same ? r.bpm : null;
  const now = keysOf(project)[0];
  const key =
    r.key && r.keySure && (!now || now.fifths !== r.key.fifths || now.mode !== r.key.mode) ? r.key.text : null;
  if (bpm === null && key === null) return null;
  return { bpm, key, lineUp: linesUpClearly(r, bpm ?? r.bpm) };
}

/** "92 BPM, in A minor", for the notice that offers a match. */
export const offerWords = (c: MatchChoice): string =>
  [c.bpm !== null ? `${c.bpm} BPM` : '', c.key ? `in ${c.key}` : ''].filter(Boolean).join(', ');

/** The key with the same notes and another home ("A minor" and "C major"): what a key is most often mistaken for. */
export function relativeKey(k: Pick<KeyReading, 'fifths' | 'mode'>): string {
  return keyText({ fifths: k.fifths, mode: k.mode === 'minor' ? 'major' : 'minor' });
}

/** A reading in a line, as the agent and `holo measure tempo` say it. */
export function readingWords(r: TempoReading): string {
  const out: string[] = [];
  if (r.bpm === null) out.push('no steady beat to read a tempo from');
  else if (r.steady) out.push(`${r.bpm} BPM, steady (beats within ${Math.max(1, Math.round(r.spreadMs))} ms)`);
  else out.push(`played freely, about ${r.range ? `${r.range[0]}–${r.range[1]}` : Math.round(r.bpm)} BPM`);
  const others = r.alternatives.filter((a) => a.bpm !== r.bpm).map((a) => a.bpm);
  if (r.bpm !== null && others.length) out.push(`or counted at ${others.join(' or ')}`);
  if (r.bpm !== null && r.firstDownbeat !== null)
    out.push(
      `first downbeat at ${r.firstDownbeat.toFixed(2)} s${r.downbeatSure >= DOWNBEAT_CLEAR ? '' : ' (a guess: no beat stands out as the first)'}`,
    );
  if (r.key) {
    const beside = !r.keySure && r.keyRunnerUp ? `; ${r.keyRunnerUp.text} close behind` : '';
    out.push(
      `${r.keySure ? '' : 'perhaps '}${r.key.text} (or its relative ${relativeKey(r.key)}, the same notes${beside})`,
    );
  } else out.push('no key (nothing pitched is held long enough)');
  if (r.tuningCents !== null)
    out.push(
      Math.abs(r.tuningCents) < 3
        ? 'tuned to A = 440'
        : `tuned ${Math.abs(r.tuningCents)} cents ${r.tuningCents > 0 ? 'sharp' : 'flat'}`,
    );
  if (r.readSeconds < r.seconds - 1) out.push(`read from its first ${Math.round(r.readSeconds / 60)} minutes`);
  return `${out.join('; ')}.`;
}
