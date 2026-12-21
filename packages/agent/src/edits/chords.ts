/**
 * The song's chord symbols, as the Chords lane and the agent's `chords` write them: one at a tick,
 * set, changed, moved or removed. They're the same list the Score writes over its staves (its own
 * `setChordSymbol` makes the same change), so a chord typed in either place shows in both.
 */
import {
  type ChordNote,
  chordSymbolText,
  letterOf,
  parseChordSymbol,
  pitchOf,
  spellInKey,
  transposeSpelling,
} from '@holo/score';
import type { ChordMark, KeyMode, Op, Project } from '@holo/session';

/** The chords with the one at `tick` set to `symbol` (empty: removed); the same list when nothing changes. */
export function withChord(chords: readonly ChordMark[], tick: number, symbol: string): ChordMark[] {
  const text = symbol.trim();
  const others = chords.filter((c) => c.tick !== tick);
  const there = chords.find((c) => c.tick === tick);
  if (!text) return others.length === chords.length ? (chords as ChordMark[]) : others;
  if (there?.symbol === text && others.length === chords.length - 1) return chords as ChordMark[];
  return [...others, { tick, symbol: text }].sort((a, b) => a.tick - b.tick);
}

/** A chord set at a tick (or, with an empty symbol, removed): the operation, or none when nothing changes. */
export function chordOps(project: Pick<Project, 'chords'>, tick: number, symbol: string): Op[] {
  const chords = withChord(project.chords, tick, symbol);
  return chords === project.chords ? [] : [{ op: 'setProject', patch: { chords } }];
}

/** A chord moved to another tick (taking the place of one there): the operation, or none. */
export function moveChordOps(project: Pick<Project, 'chords'>, from: number, to: number): Op[] {
  const chord = project.chords.find((c) => c.tick === from);
  if (!chord || to === from) return [];
  const chords = withChord(withChord(project.chords, from, ''), to, chord.symbol);
  return [{ op: 'setProject', patch: { chords } }];
}

// ---- a chord symbol moved to another key ----

const LETTERS = 'CDEFGAB';

/**
 * A note of a chord moved by `semitones` and `letters` (the letter steps the key moved by: +2 semitones
 * from C major to D major is one), so it keeps its place in the key: B♭ in C (its ♭VII) becomes C in
 * D. Where that would need a double sharp or flat, it's spelled as the new key spells it.
 */
function moveChordNote(n: ChordNote, semitones: number, letters: number, key: KeyLike | null): ChordNote {
  const step = LETTERS.indexOf(n.step);
  const moved = transposeSpelling({ step, alter: n.alter, octave: 4 }, semitones, letters);
  if (Math.abs(moved.alter) <= 1) return { step: letterOf(moved.step), alter: moved.alter };
  const s = spellInKey(pitchOf(moved), key?.fifths ?? 0, key?.mode ?? 'major');
  return { step: letterOf(s.step), alter: s.alter };
}

type KeyLike = { fifths: number; mode: KeyMode };

/**
 * A chord symbol moved by `semitones`, its root and its bass spelled for the new key: C/E +2 into D
 * major is D/F#, Bb7 −2 into F is Ab7. `letters`: the letter steps the key moved by (see
 * `keyLetters`). The quality stays as written. Text that isn't a chord symbol (N.C., "%", words)
 * gives null: it's left as it is.
 */
export function transposeChord(
  symbol: string,
  semitones: number,
  letters: number,
  key: KeyLike | null = null,
): string | null {
  const c = parseChordSymbol(symbol);
  if (!c) return null;
  return chordSymbolText({
    root: moveChordNote(c.root, semitones, letters, key),
    quality: c.quality,
    bass: c.bass ? moveChordNote(c.bass, semitones, letters, key) : null,
  });
}

/** The letter steps a transpose of `semitones` takes when the key's signature moves by `fifths`. */
export const keyLetters = (semitones: number, fifths: number): number => (7 * semitones - fifths) / 12;
