/**
 * A voice request's take split into its words and its melodies (voice.ts), on stand-in takes built as
 * the note detection sees a voice: speech as syllables that glide, their pitches anywhere between the
 * semitones; a hum or a sung line as held notes on one tuning (a little flat, a little vibrato, a scoop
 * into each). Then the words, as each speech-to-text engine gives them, joined to what the pitch found.
 */
import { describe, expect, it } from 'vitest';
import {
  findMelodies,
  joinVoice,
  noteDrift,
  speechStretches,
  type VoiceCurves,
  type VoiceNote,
  type VoiceWords,
  vocables,
} from '../src/index.ts';

const STEP = 0.005;

/** A take being built: its curves frame by frame, and its notes as the detection gives them. */
class Take {
  midi: number[] = [];
  power: number[] = [];
  notes: VoiceNote[] = [];
  private seed: number;
  constructor(seed = 7) {
    this.seed = seed;
  }
  random(): number {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }
  get seconds(): number {
    return this.midi.length * STEP;
  }
  /** Frames of a pitch curve (`at(x)`, x 0–1 over the stretch), at a level. */
  private sound(seconds: number, at: (x: number) => number, power = 0.01) {
    const n = Math.round(seconds / STEP);
    for (let i = 0; i < n; i++) {
      this.midi.push(at(i / n));
      this.power.push(power);
    }
  }
  silence(seconds: number): this {
    const n = Math.round(seconds / STEP);
    for (let i = 0; i < n; i++) {
      this.midi.push(Number.NaN);
      this.power.push(1e-9);
    }
    return this;
  }
  /** Speech: syllables of 0.12–0.26 s gliding 1.5–4 semitones up or down, pitched anywhere, short gaps. */
  speak(seconds: number, around = 52): this {
    const until = this.seconds + seconds;
    while (this.seconds < until) {
      const d = 0.12 + this.random() * 0.14;
      const from = around + (this.random() * 2 - 1) * 3;
      const glide = (1.5 + this.random() * 2.5) * (this.random() < 0.5 ? -1 : 1);
      const t = this.seconds;
      this.sound(d, (x) => from + glide * x);
      // as the detection reports it: one note at the syllable's mean pitch
      this.notes.push({ t, d, p: from + glide / 2 });
      this.silence(0.03 + this.random() * 0.09);
    }
    return this;
  }
  /** A hummed or sung line: MIDI pitches with lengths (s), `cents` off, a scoop into each, a little vibrato. */
  sing(line: [number, number][], cents = -20, gap = 0.04): this {
    for (const [p, d] of line) {
      const t = this.seconds;
      const meant = p + cents / 100;
      const wobble = (this.random() * 2 - 1) * 0.06;
      this.sound(d, (x) => {
        const scoop = x < 0.12 ? -0.6 * (1 - x / 0.12) : 0;
        const vibrato = 0.15 * Math.sin(2 * Math.PI * 5.5 * x * d);
        return meant + wobble + scoop + vibrato;
      });
      this.notes.push({ t, d, p: meant + wobble });
      this.silence(gap);
    }
    return this;
  }
  curves(): VoiceCurves {
    return { t0: 0, step: STEP, midi: Float32Array.from(this.midi), power: Float32Array.from(this.power) };
  }
}

// a tune hummed: quarter notes at about 100 bpm, with a longer one at its end
const TUNE: [number, number][] = [
  [60, 0.55],
  [62, 0.55],
  [64, 0.55],
  [65, 0.55],
  [67, 1.1],
  [65, 0.55],
  [64, 0.55],
  [62, 1.1],
];

describe('the melodies in a take, by pitch alone', () => {
  it('finds the hummed tune between two stretches of speech, and nothing in the speech', () => {
    const take = new Take().silence(0.3).speak(3.5).silence(0.4);
    const at = take.seconds;
    take.sing(TUNE).silence(0.5);
    const after = take.seconds;
    take.speak(3).silence(0.3);
    const found = findMelodies(take.curves(), take.notes);
    expect(found).toHaveLength(1);
    const m = found[0];
    expect(Math.abs((m?.start ?? 0) - at)).toBeLessThan(0.05);
    expect(Math.abs((m?.end ?? 0) - (after - 0.5 - 0.04))).toBeLessThan(0.05);
    expect(m?.notes).toBe(TUNE.length);
    expect(m?.steady).toBeGreaterThan(0.9);
    expect(m?.tuned).toBeGreaterThan(0.9);
  });

  it('finds no melody in speech alone, over several speakers', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const take = new Take(seed).speak(12, 48 + seed);
      expect(findMelodies(take.curves(), take.notes), `seed ${seed}`).toEqual([]);
    }
  });

  it('finds a hum straight after the words, with no pause, starting where the humming does', () => {
    const take = new Take(3).speak(2.5);
    const at = take.seconds;
    take.sing(TUNE, 10).silence(0.3);
    const found = findMelodies(take.curves(), take.notes);
    expect(found).toHaveLength(1);
    expect(Math.abs((found[0]?.start ?? 0) - at)).toBeLessThan(0.3);
  });

  it('keeps one melody through a slide between two of its notes', () => {
    const take = new Take(9).silence(0.2).sing(TUNE.slice(0, 4));
    // a slide up a fourth, as a singer might between phrases
    const t = take.seconds;
    for (let i = 0; i < 40; i++) {
      take.midi.push(65 + (5 * i) / 40);
      take.power.push(0.01);
    }
    take.notes.push({ t, d: 0.2, p: 67.5 });
    take.sing(TUNE.slice(4));
    const found = findMelodies(take.curves(), take.notes);
    expect(found).toHaveLength(1);
    expect(found[0]?.notes).toBe(TUNE.length + 1);
  });

  it('leaves out what’s too short or too few notes to be a melody', () => {
    const two = new Take().sing(TUNE.slice(0, 2));
    expect(findMelodies(two.curves(), two.notes)).toEqual([]);
    // three held notes are a melody; two are only when they're long (a slow hymn's)
    const three = new Take().sing(TUNE.slice(0, 3));
    expect(findMelodies(three.curves(), three.notes)).toHaveLength(1);
    const slow = new Take().sing([
      [60, 1.4],
      [62, 1.6],
    ]);
    expect(findMelodies(slow.curves(), slow.notes)).toHaveLength(1);
    const quick = new Take().sing(TUNE.map(([p]) => [p, 0.1] as [number, number]));
    expect(findMelodies(quick.curves(), quick.notes)).toEqual([]);
  });

  it('measures a held note as steady and a glide as moving', () => {
    const take = new Take().sing([[60, 0.6]]).speak(0.2);
    const c = take.curves();
    expect(noteDrift(c, take.notes[0] as VoiceNote)).toBeLessThan(40);
    const glide = take.notes[1] as VoiceNote;
    expect(noteDrift(c, glide)).toBeGreaterThan(70);
  });
});

describe('the speech between the melodies', () => {
  it('gives each stretch of sound outside the melodies, a little either side, never into one', () => {
    const take = new Take().silence(0.5).speak(2).silence(0.3);
    const before = take.seconds;
    take.sing(TUNE).silence(1);
    const back = take.seconds;
    take.speak(1.5).silence(0.5);
    const c = take.curves();
    const found = findMelodies(c, take.notes);
    const stretches = speechStretches(c, found);
    expect(stretches).toHaveLength(2);
    const [a, b] = stretches as [[number, number], [number, number]];
    expect(a[0]).toBeCloseTo(0.35, 1);
    expect(a[1]).toBeLessThanOrEqual(found[0]?.start ?? 0);
    expect(a[1]).toBeGreaterThan(before - 0.5);
    expect(b[0]).toBeGreaterThanOrEqual(found[0]?.end ?? 0);
    expect(b[0]).toBeCloseTo(back - 0.15, 1);
    // nothing to say in silence
    expect(speechStretches(new Take().silence(2).curves(), [])).toEqual([]);
  });
});

describe('the words joined to the melodies', () => {
  const melody = (start: number, end: number, sure = 0.95) => ({
    start,
    end,
    notes: 8,
    steady: sure,
    tuned: sure,
    median: 0.55,
    held: (end - start) * sure,
  });

  it('puts each melody in the words where it was sung (HO[LO]’s engine: its stretches of speech)', () => {
    const heard: VoiceWords = {
      timing: 'stretches',
      segments: [
        { start: 0.3, end: 3.6, text: 'Add a vocal track to the second verse with this melody,' },
        { start: 9.6, end: 12.4, text: 'then add two tracks with supporting harmonies.' },
      ],
    };
    const split = joinVoice([melody(4.2, 9.1)], heard);
    expect(split.text).toBe(
      'Add a vocal track to the second verse with this melody, [melody 1] then add two tracks with supporting harmonies.',
    );
    expect(split.melodies.map((m) => [m.index, m.start, m.end])).toEqual([[1, 4.2, 9.1]]);
    expect(split.parts.map((p) => p.kind)).toEqual(['words', 'melody', 'words']);
    expect(split.vetoed).toEqual([]);
  });

  it('numbers two melodies in order, and gives only their places with no words at all', () => {
    expect(joinVoice([melody(1, 4), melody(6, 9)], null).text).toBe('[melody 1] [melody 2]');
    // nothing said between two phrases a breath apart: one melody
    const one = joinVoice([melody(1, 4), melody(5.5, 9)], { timing: 'stretches', segments: [] });
    expect(one.text).toBe('[melody 1]');
    expect(one.melodies.map((m) => [m.start, m.end, m.notes])).toEqual([[1, 9, 16]]);
    const split = joinVoice(
      [melody(6, 9), melody(1, 4)].sort((a, b) => a.start - b.start),
      {
        timing: 'stretches',
        segments: [{ start: 4.2, end: 5.8, text: 'and then this one' }],
      },
    );
    expect(split.text).toBe('[melody 1] and then this one [melody 2]');
  });

  it('keeps a melody whose words are only sounds sung on, and leaves them out of the text', () => {
    const split = joinVoice([melody(3, 7, 0.7)], {
      timing: 'stretches',
      segments: [
        { start: 0.5, end: 2.8, text: 'Use this for the chorus.' },
        { start: 3.1, end: 6.9, text: 'Mm, hmm, la la la, doo.' },
      ],
    });
    expect(split.text).toBe('Use this for the chorus. [melody 1]');
    expect(split.melodies[0]?.lyrics).toBeUndefined();
  });

  it('takes words in a stretch it thought was a melody as speech, unless it was plainly sung', () => {
    const words: VoiceWords = {
      timing: 'stretches',
      segments: [{ start: 2, end: 6, text: 'and make the bass louder in the bridge' }],
    };
    const doubtful = joinVoice([melody(2.2, 5.8, 0.65)], words);
    expect(doubtful.melodies).toEqual([]);
    expect(doubtful.vetoed).toHaveLength(1);
    expect(doubtful.text).toBe('and make the bass louder in the bridge');
    // sung, with words: they're its lyrics
    const sung = joinVoice([melody(2.2, 5.8, 0.92)], words);
    expect(sung.melodies[0]?.lyrics).toBe('and make the bass louder in the bridge');
    expect(sung.text).toBe('[melody 1]');
  });

  it('reads each word’s time where the service gives them, and a sound it marks as humming', () => {
    const heard: VoiceWords = {
      timing: 'words',
      segments: [],
      words: [
        { start: 0.4, end: 0.6, text: 'Add' },
        { start: 0.62, end: 0.7, text: 'a' },
        { start: 0.72, end: 1.1, text: 'harmony' },
        { start: 1.12, end: 1.5, text: 'here:' },
        // what it made of the start of the humming
        { start: 1.9, end: 2.1, text: 'mm' },
        { start: 6.5, end: 6.8, text: 'thanks.' },
      ],
      sounds: [{ start: 1.8, end: 6.2, text: '(humming)' }],
    };
    const split = joinVoice([melody(1.9, 6.1, 0.7)], heard);
    expect(split.text).toBe('Add a harmony here: [melody 1] thanks.');
    expect(split.melodies[0]?.heard).toBe('(humming)');
  });

  it('knows sounds sung on from words', () => {
    for (const t of ['mm', 'Hmm.', 'la la la', 'doo doo, doo', 'da da da dum', 'ooh, ah', 'Mm-hmm', ''])
      expect(vocables(t), t).toBe(true);
    for (const t of ['add a harmony', 'la la land is a film', 'make it louder', 'second verse'])
      expect(vocables(t), t).toBe(false);
  });
});
