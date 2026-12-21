/** One grammar for chord symbols: MusicXML's harmony in and out, and a transpose, read a symbol alike. */
import { describe, expect, it } from 'vitest';
import { chordSymbolText, parseChordSymbol } from '../src/chord-symbol.ts';

describe('a chord symbol', () => {
  it('reads its root, quality and bass', () => {
    expect(parseChordSymbol('Bb7/D')).toEqual({
      root: { step: 'B', alter: -1 },
      quality: '7',
      bass: { step: 'D', alter: 0 },
    });
    expect(parseChordSymbol('F#m7b5')).toEqual({ root: { step: 'F', alter: 1 }, quality: 'm7b5', bass: null });
    // a slash with no letter after it is part of the quality
    expect(parseChordSymbol('C6/9')).toEqual({ root: { step: 'C', alter: 0 }, quality: '6/9', bass: null });
    // ♯ and ♭ as typed
    expect(parseChordSymbol('E♭maj7/G♭')).toEqual({
      root: { step: 'E', alter: -1 },
      quality: 'maj7',
      bass: { step: 'G', alter: -1 },
    });
  });

  it('is none for what is not a chord', () => {
    for (const text of ['N.C.', '%', 'tacet', '', 'x']) expect(parseChordSymbol(text)).toBeNull();
  });

  it('writes itself back out as it was read', () => {
    for (const text of ['C', 'Am', 'Bb7/D', 'F#m7b5', 'C6/9', 'Ebmaj7#11/G'])
      expect(chordSymbolText(parseChordSymbol(text) as never)).toBe(text);
  });
});
