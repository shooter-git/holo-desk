/**
 * A chord symbol's root, quality and bass, as written over the music ("C", "F#m7", "Bb7/D", "C6/9").
 * One grammar for every place that reads one: MusicXML's harmony in and out, and a transpose that
 * moves the root and the bass and leaves the quality as written. Anything else (N.C., "%", words)
 * isn't a chord symbol here, and is left as it is.
 */

export interface ChordNote {
  /** The letter, "A"…"G". */
  step: string;
  /** Semitones: −2 double flat … 2 double sharp. */
  alter: number;
}

export interface ChordSymbol {
  root: ChordNote;
  /** Everything between the root and the bass, as written ("m7", "maj7#11", "6/9", ""). */
  quality: string;
  /** The note after a slash ("/F#"), or none. */
  bass: ChordNote | null;
}

// a root with its sharps or flats, the quality as written, and a slash with a letter at the end
const GRAMMAR = /^([A-G])([#b♯♭]*)(.*?)(?:\/([A-G])([#b♯♭]*))?$/;

const alterOf = (accidentals: string): number =>
  [...accidentals].reduce((n, c) => n + (c === '#' || c === '♯' ? 1 : -1), 0);

/** A chord symbol's parts, or null for text that isn't one (N.C., "%", words). */
export function parseChordSymbol(text: string): ChordSymbol | null {
  const m = GRAMMAR.exec(text.trim());
  if (!m) return null;
  const [, step = 'C', acc = '', quality = '', bassStep, bassAcc = ''] = m;
  return {
    root: { step, alter: alterOf(acc) },
    quality,
    bass: bassStep ? { step: bassStep, alter: alterOf(bassAcc) } : null,
  };
}

/** A note of a chord as written: "F#", "Bb", "C". */
export const chordNoteText = (n: ChordNote): string =>
  n.step + (n.alter > 0 ? '#'.repeat(n.alter) : 'b'.repeat(-n.alter));

/** A chord symbol written out: "Bb7/D". */
export const chordSymbolText = (c: ChordSymbol): string =>
  `${chordNoteText(c.root)}${c.quality}${c.bass ? `/${chordNoteText(c.bass)}` : ''}`;
