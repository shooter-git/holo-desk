/**
 * The words around a request spoken into the bar's mic: the microphone's refusals said plainly, lengths as
 * the strip and the chips say them, the words put in where the caret was, and a melody's `[melody k]`
 * taken out with its chip.
 */
import { describe, expect, it } from 'vitest';
import {
  clock,
  lengthOf,
  melodyChipName,
  micError,
  withoutMelody,
  withoutWords,
  withWords,
} from '../src/app/voice-text.ts';

const refusal = (name: string, message = 'denied') => Object.assign(new Error(message), { name });

describe('the microphone refused', () => {
  it('says what to do for each refusal', () => {
    expect(micError(null, false)).toBe(
      'The microphone needs HO[LO] opened over https (Tailscale gives it that) or on its own computer',
    );
    expect(micError(refusal('NotAllowedError'))).toBe(
      'Allow the microphone for this site in the browser’s settings, then try again',
    );
    expect(micError(refusal('NotFoundError'))).toBe('No microphone was found');
    expect(micError(refusal('NotReadableError'))).toBe(
      'The microphone couldn’t be opened: another app may be using it',
    );
    expect(micError(refusal('AbortError', 'Starting audio failed'))).toBe(
      'The microphone couldn’t be opened (Starting audio failed)',
    );
  });
});

describe('lengths', () => {
  it('says minutes and seconds', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(7_900)).toBe('0:07');
    expect(clock(112_000)).toBe('1:52');
    expect(clock(120_000)).toBe('2:00');
    expect(clock(-5)).toBe('0:00');
    // (a file's length to the nearest second)
    expect(melodyChipName({ index: 2, start: 3.2, end: 7.1 })).toBe('Melody 2 · 0:04');
    expect(lengthOf(8.4)).toBe('0:08');
  });
});

describe('the words put in where the caret was', () => {
  it('fills an empty field, and goes after what’s typed with a space between', () => {
    expect(withWords('', 0, ' Add a vocal [melody 1] ')).toEqual({ text: 'Add a vocal [melody 1]', caret: 22 });
    expect(withWords('In the chorus,', 14, 'add this [melody 1]')).toEqual({
      text: 'In the chorus, add this [melody 1]',
      caret: 34,
    });
  });

  it('goes between words with a space either side, and none doubled', () => {
    expect(withWords('Make louder', 5, 'the melody')).toEqual({ text: 'Make the melody louder', caret: 15 });
    expect(withWords('Make  louder', 5, 'it')).toEqual({ text: 'Make it louder', caret: 7 });
  });

  it('leaves the field as it was when nothing was said', () => {
    expect(withWords('Typed', 5, '  ')).toEqual({ text: 'Typed', caret: 5 });
  });
});

describe('a melody taken off', () => {
  it('takes its `[melody k]` out, and only its own', () => {
    expect(withoutMelody('Add a vocal with this melody [melody 1], then harmonies.', 1)).toBe(
      'Add a vocal with this melody, then harmonies.',
    );
    expect(withoutMelody('Verse [melody 1] and chorus [melody 2] please', 2)).toBe(
      'Verse [melody 1] and chorus please',
    );
    expect(withoutMelody('[melody 1] in the bridge', 1)).toBe('in the bridge');
    expect(withoutMelody('Use [melody 12] here', 1)).toBe('Use [melody 12] here');
  });
});

describe('a take’s words taken back out, to record it again', () => {
  it('takes them out as they were put in, with the space beside them', () => {
    const said = 'Add a vocal track with this melody [melody 1]';
    // put in an empty field, after what was typed, and before it
    expect(withoutWords(said, said, [1])).toBe('');
    expect(withoutWords(`In the chorus: ${said}`, said, [1])).toBe('In the chorus:');
    expect(withoutWords(`${said} please`, said, [1])).toBe('please');
    expect(withoutWords(`Then ${said} and louder`, said, [1])).toBe('Then and louder');
  });

  it('takes out only its melodies where its words have been changed since', () => {
    expect(
      withoutWords(
        'Add a vocal track to the bridge with [melody 1] and [melody 2]',
        'Add a vocal [melody 1] and [melody 2]',
        [1, 2],
      ),
    ).toBe('Add a vocal track to the bridge with and');
  });
});
