/**
 * A sung line read so it can go in a song: the singer's tuning and drift taken out, then its tempo,
 * meter, pickup and key, and its notes in beats. Sung here by a stand-in singer: a melody as written,
 * sung with its tempo swaying, each note early or late, flat and getting flatter, scooped, with a
 * consonant before each beat and breaths between phrases.
 */
import { PPQ, parseNoteName } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type MelodyNote, placed, readMelody, type SungNote, tuningOf } from '../src/index.ts';

/** A note of a written melody: [start, length] in quarter notes, its pitch, and how accented (0–2). */
type Written = [number, number, string, number];

function part(text: string, accent: (beat: number) => number = () => 0, start = 0): Written[] {
  const out: Written[] = [];
  let t = start;
  for (const token of text.split(/\s+/)) {
    if (!token || token === '|') continue;
    const [pitch = 'r', length = '1'] = token.split(':');
    const [a, b] = length.split('/').map(Number);
    const beats = b ? (a as number) / b : (a as number);
    if (pitch !== 'r') out.push([t, beats, pitch, accent(t)]);
    t += beats;
  }
  return out;
}

interface Singer {
  /** Each beat up to this many ms early or late. */
  jitter?: number;
  /** The tempo swaying this much either way, over `period` quarters. */
  sway?: number;
  period?: number;
  /** Flat (or sharp) by this many cents at the start, and this many more by the end. */
  tuning?: number;
  sink?: number;
  /** Each note's pitch off by up to this many cents (a scoop, a wobble). */
  wobble?: number;
  /** Breaths in each rest. */
  breaths?: boolean;
  seed?: number;
}

/** A stand-in singer: the melody sung as note detection would find it, in seconds from `lead` in. */
function sing(
  written: Written[],
  bpm: number,
  { jitter = 25, sway = 0.03, period = 16, tuning = 0, sink = 0, wobble = 12, breaths = true, seed = 1 }: Singer = {},
  lead = 0.6,
): SungNote[] {
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const STEPS = 48;
  const end = Math.max(...written.map(([t, d]) => t + d)) + 1;
  const table = [0];
  for (let k = 0; k < end * STEPS; k++) {
    const b = (k + 0.5) / STEPS;
    table.push((table[k] as number) + 60 / STEPS / (bpm * (1 + sway * Math.sin((2 * Math.PI * b) / period))));
  }
  const at = (beats: number) => {
    const x = beats * STEPS;
    const k = Math.floor(x);
    return (table[k] as number) + ((table[k + 1] as number) - (table[k] as number)) * (x - k);
  };
  const total = at(end - 1);
  const out: SungNote[] = [];
  written.forEach(([t, d, p, accent], i) => {
    const beat = lead + at(t) + ((random() * 2 - 1) * jitter) / 1000;
    const u = 0.02 + random() * 0.04;
    const cents = tuning + (sink * at(t)) / total + (random() * 2 - 1) * wobble;
    out.push({
      t: beat - u,
      d: u + (at(t + d) - at(t)) * 0.9,
      p: parseNoteName(p) + cents / 100,
      u,
      db: -18 + accent * 5 + (random() * 2 - 1),
    });
    // a breath in a rest before the next note
    const next = written[i + 1];
    if (breaths && next && next[0] - (t + d) >= 0.9) out.push({ t: lead + at(t + d) + 0.05, d: 0.2, p: null });
  });
  return out;
}

// (the last note's length is the singer's to hold: nothing after it says where it ends)
const asTicks = (written: Written[], shift = 0) =>
  written.map(([t, d, p], i) => [
    Math.round((t + shift) * PPQ),
    i === written.length - 1 ? 'held' : Math.round(d * PPQ),
    parseNoteName(p),
  ]);
const heard = (line: MelodyNote[]) =>
  line.map((n, i) => [n.ticks, i === line.length - 1 ? 'held' : n.durationTicks, n.pitch]);

const fourFour = (start: number) => (t: number) => {
  const x = (t - start + 40) % 4;
  return x === 0 ? 1.6 : x === 2 ? 0.9 : 0.2;
};
// a hymn tune in 4/4 from a quarter-note pickup
const hymn = part(
  'g4:1 | c5:1 c5:1 e5:1 g5:1 | a5:2 g5:2 | f5:1 f5:1 e5:1 e5:1 | d5:4 | e5:1 e5:1 d5:1 c5:1 | ' +
    'b4:3/2 a4:1/2 g4:2 | a4:1 b4:1 c5:1 d5:1 | c5:3',
  fourFour(1),
);
// a waltz tune: long-short in each bar
const waltz = part('e5:2 g5:1 | c6:3 | b5:2 a5:1 | g5:3 | f5:2 a5:1 | d6:3 | c6:1 b5:1 a5:1 | g5:3', (t) =>
  t % 3 === 0 ? 1.5 : 0.5,
);
// a jig in 6/8 from an eighth-note pickup
const jig = part(
  'b3:1/2 | e4:1 g4:1/2 b4:1 a4:1/2 | g4:3/2 e4:1 b3:1/2 | e4:1 g4:1/2 b4:1 d5:1/2 | e5:3/2 r:1 b4:1/2 | ' +
    'c5:1 b4:1/2 a4:1 g4:1/2 | f#4:3/2 d4:1 f#4:1/2 | g4:1 f#4:1/2 e4:1 d#4:1/2 | e4:3',
  (t) => {
    const x = (t - 0.5 + 30) % 3;
    return x === 0 ? 1.6 : x === 1.5 ? 1 : 0;
  },
);

describe('reading a sung line', () => {
  it('hears a hymn tune sung flat and sinking, in 4/4 from its pickup, every note where it was written', () => {
    const r = readMelody(sing(hymn, 96, { tuning: -40, sink: -20 }));
    expect(r.meter).toMatchObject({ time: '4/4', pickup: PPQ });
    expect(Math.abs((r.tempo?.quarterBpm ?? 0) - 96)).toBeLessThanOrEqual(3);
    expect(r.key?.key).toBe('C major');
    expect(heard(r.line)).toEqual(asTicks(hymn, 3));
    // its tuning, taken out: about −40 cents to −60
    expect(r.tuning).toBeLessThan(-35);
    expect(r.tuning).toBeGreaterThan(-65);
    expect(r.drift).toBeGreaterThan(5);
    expect(r.range).toEqual([parseNoteName('g4'), parseNoteName('a5')]);
    expect(r.notes).toBe(hymn.length);
    // the first beat, a little past where the singer started
    expect(r.start).toBeGreaterThan(0.5);
    expect(r.start).toBeLessThan(0.7);
  });

  it('hears a waltz tune in 3/4, and a jig in 6/8 from its eighth-note pickup', () => {
    // (a short tune of long notes gives the beat little to go on: sung steadier than the others)
    const w = readMelody(sing(waltz, 108, { tuning: 20, sway: 0.02, jitter: 15 }));
    expect(w.meter?.time).toBe('3/4');
    expect(heard(w.line)).toEqual(asTicks(waltz));
    const j = readMelody(sing(jig, 108, { tuning: -15 }));
    expect(j.meter).toMatchObject({ time: '6/8', pickup: PPQ / 2 });
    expect(j.key?.key).toBe('E minor');
    expect(heard(j.line)).toEqual(asTicks(jig, 2.5));
  });

  it('reads a line at the song’s speed, twice or half, when told what tempo it’s near', () => {
    // a tune of quarters and halves hummed at 70: quarters at 70, or eighths and quarters at 140
    const slow = part('c5:1 d5:1 e5:2 | e5:1 f5:1 g5:2 | g5:1 a5:1 g5:1 f5:1 | e5:4', fourFour(0));
    const notes = sing(slow, 70, { sway: 0.02 });
    const at70 = readMelody(notes, { bpm: 70 });
    const at140 = readMelody(notes, { bpm: 140 });
    expect(Math.abs((at70.tempo?.quarterBpm ?? 0) - 70)).toBeLessThanOrEqual(3);
    expect(Math.abs((at140.tempo?.quarterBpm ?? 0) - 140)).toBeLessThanOrEqual(5);
    // read at 140 its notes are twice as long in beats
    expect(at140.line[2]?.durationTicks).toBe(2 * (at70.line[2]?.durationTicks ?? 0));
    // and a hint doesn't move a tempo the singing doesn't have: hummed at 96, near 100, it stays near 96
    const hummed = readMelody(sing(hymn, 96), { bpm: 100 });
    expect(Math.abs((hummed.tempo?.quarterBpm ?? 0) - 96)).toBeLessThanOrEqual(3);
  });

  it('reads the same tunes sung twenty ways, flat or sharp: every note where it was written', () => {
    // (a singer steadier than this, or less, reads less surely: the PR says how much)
    for (const [w, bpm, shift] of [
      [hymn, 96, 3],
      [jig, 108, 2.5],
    ] as const) {
      let exact = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const r = readMelody(sing(w, bpm, { seed, tuning: -30 + (seed % 10) * 7, sink: -10 }));
        if (JSON.stringify(heard(r.line)) === JSON.stringify(asTicks(w, shift))) exact++;
      }
      expect(exact).toBeGreaterThanOrEqual(19);
    }
  });

  it('hears even notes as quarters in 4/4, not dotted quarters in 6/8 at half again the speed', () => {
    // (eight even notes fit both: compound time needs notes inside its beats to show it, and the 6/8
    // pulse's own timing is read with its beat as a quarter too, so the two are weighed on equal terms)
    const even = part('c5:1 d5:1 e5:1 f5:1 | g5:1 f5:1 e5:1 d5:1', fourFour(0));
    for (const bpm of [80, 100, 120])
      for (let seed = 1; seed <= 40; seed++) {
        const r = readMelody(sing(even, bpm, { seed, tuning: -25, breaths: false }));
        const said = `${bpm} bpm, sung the ${seed}th way: ${r.meter?.time} at ${r.tempo?.quarterBpm}`;
        expect(r.meter?.time, said).toBe('4/4');
        expect(Math.abs((r.tempo?.quarterBpm ?? 0) / bpm - 1), said).toBeLessThan(0.05);
      }
  });

  it('weighs only the song’s meter when told it', () => {
    const r = readMelody(sing(waltz, 108), { meter: '4/4' });
    expect(r.meter?.time).toBe('4/4');
  });

  it('rounds a pitch half way between two semitones to the one in the key', () => {
    // C major; the F sung 50 cents sharp (half way to F#) is an F
    const tune = part('c5:1 d5:1 e5:1 f5:1 | g5:1 f5:1 e5:1 d5:1 | c5:1 e5:1 g5:1 e5:1 | c5:4', fourFour(0));
    const notes = sing(tune, 100, { wobble: 0 }).map((n) =>
      n.p !== null && Math.round(n.p) === parseNoteName('f5') ? { ...n, p: n.p + 0.5 } : n,
    );
    const r = readMelody(notes);
    expect(r.line.filter((n) => n.pitch === parseNoteName('f#5'))).toEqual([]);
    expect(r.line.filter((n) => n.pitch === parseNoteName('f5'))).toHaveLength(2);
  });

  it('places each note part way between the grid and as sung, with a quantize strength', () => {
    const r = readMelody(sing(hymn, 96, { jitter: 60 }));
    const moved = r.line.find((n) => Math.abs(n.rawTicks - n.ticks) >= 20) as MelodyNote;
    expect(moved).toBeDefined();
    expect(placed(moved, 100).ticks).toBe(moved.ticks);
    expect(placed(moved, 0).ticks).toBe(moved.rawTicks);
    const half = placed(moved, 50).ticks;
    expect(Math.abs(half - (moved.ticks + moved.rawTicks) / 2)).toBeLessThanOrEqual(1);
    expect(placed(moved, 100).durationTicks).toBe(moved.durationTicks);
  });

  it('places too few notes as sung, at the tempo it’s near; and nothing when there’s nothing', () => {
    const three = readMelody(
      [
        { t: 1, d: 0.5, p: 60 },
        { t: 1.5, d: 0.5, p: 62 },
        { t: 2, d: 1, p: 64 },
      ],
      { bpm: 120 },
    );
    expect(three.tempo).toBeNull();
    expect(three.line.map((n) => [n.ticks, n.durationTicks, n.pitch])).toEqual([
      [0, PPQ, 60],
      [PPQ, PPQ, 62],
      [2 * PPQ, 2 * PPQ, 64],
    ]);
    const none = readMelody([{ t: 0, d: 0.3, p: null }]);
    expect(none).toMatchObject({ notes: 0, line: [], tempo: null, key: null });
  });

  it('gives the same reading every time, and finds a tuning across the semitone line', () => {
    const notes = sing(jig, 108, { seed: 9, tuning: -45 });
    expect(readMelody(notes.slice().reverse())).toEqual(readMelody(notes));
    // 49 cents sharp and 49 flat are 2 cents apart: their mean is the semitone line, not 0
    const t = tuningOf([
      { p: 60.49, d: 1 },
      { p: 61.51 - 1, d: 1 },
    ]);
    expect(Math.abs(Math.abs(t.cents) - 50)).toBeLessThan(2);
  });
});
