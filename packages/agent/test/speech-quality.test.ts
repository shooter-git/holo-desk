/**
 * How clearly a take was heard (speech/quality.ts), on made-up takes: a hum over a room's hiss, then the
 * same quiet, in a noisy room, over a rumble, through a headset's microphone (nothing above 8 kHz), with
 * the microphone cutting out (a scrap of sound now and then), and too loud; what's thin among its
 * melodies said only when it was heard poorly; and the words the bar shows.
 */
import { describe, expect, it } from 'vitest';
import {
  heardPoorly,
  qualityWords,
  type TakeQuality,
  takeQuality,
  withLine,
  withMelodies,
} from '../src/speech/index.ts';

const RATE = 44100;
const SECONDS = 4;
/** The hum: 1 s to 3.5 s. */
const HUM: [number, number] = [1, 3.5];

/** Noise that has no pitch (xorshift: a weak generator's repeats are heard as one). */
function noise(seed = 7): () => number {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/** Noise with nothing above `top` Hz: many sines at random pitches under it. */
function bandNoise(n: number, top: number, level: number): Float32Array {
  const r = noise(11);
  const out = new Float32Array(n);
  const count = 300;
  for (let k = 0; k < count; k++) {
    const f = 20 + ((r() + 1) / 2) * (top - 20);
    const phase = r() * Math.PI;
    const w = (2 * Math.PI * f) / RATE;
    for (let i = 0; i < n; i++) out[i] = (out[i] as number) + Math.sin(w * i + phase);
  }
  const g = level / Math.sqrt(count / 2);
  for (let i = 0; i < n; i++) out[i] = (out[i] as number) * g;
  return out;
}

interface Take {
  /** The hum's peak (0–1+: over 1 is clipped), and the room's RMS. */
  hum?: number;
  room?: number;
  /** A rumble at 35 Hz, its amplitude. */
  rumble?: number;
  /** A headset's microphone: nothing above 8 kHz. */
  headset?: boolean;
  /** Where the microphone gives nothing ([start, end] s), a scrap of sound every 0.3 s within. */
  cut?: [number, number];
}

/** A take and its curves, as the note detection gives them: 10 ms frames, a pitch where the hum is. */
function record(o: Take = {}): {
  samples: Float32Array;
  curves: { t0: number; step: number; midi: Float32Array; power: Float32Array };
} {
  const n = RATE * SECONDS;
  const hum = o.hum ?? 0.4;
  const room = o.room ?? 0.0005;
  const x = o.headset ? bandNoise(n, 7900, room) : new Float32Array(n);
  if (!o.headset) {
    const r = noise();
    for (let i = 0; i < n; i++) x[i] = r() * room * Math.sqrt(3);
  }
  // a hummed A3, with its overtones up to 20 kHz (a headset hears none over 8 kHz)
  const top = o.headset ? 7900 : 20000;
  for (let i = Math.round(HUM[0] * RATE); i < HUM[1] * RATE; i++) {
    let v = 0;
    for (let k = 1; 220 * k < top; k++) v += Math.sin((2 * Math.PI * 220 * k * i) / RATE) / k;
    x[i] = (x[i] as number) + (v / 1.6) * hum;
  }
  if (o.rumble)
    for (let i = 0; i < n; i++) x[i] = (x[i] as number) + Math.sin((2 * Math.PI * 35 * i) / RATE) * o.rumble;
  for (let i = 0; i < n; i++) x[i] = Math.max(-1, Math.min(1, x[i] as number));
  if (o.cut) {
    const [a, b] = o.cut;
    for (let i = Math.round(a * RATE); i < b * RATE; i++) if ((i / RATE - a) % 0.3 > 0.01) x[i] = 0;
  }
  const step = 0.01;
  const per = Math.round(step * RATE);
  const frames = Math.floor(n / per);
  const power = new Float32Array(frames);
  const midi = new Float32Array(frames).fill(Number.NaN);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * per; i < (f + 1) * per; i++) sum += (x[i] as number) ** 2;
    power[f] = sum / per;
    const t = (f + 0.5) * step;
    if (t >= HUM[0] && t < HUM[1] && (power[f] as number) > 0) midi[f] = 57;
  }
  return { samples: x, curves: { t0: step / 2, step, midi, power } };
}

const heard = (o: Take = {}): TakeQuality => {
  const { samples, curves } = record(o);
  return takeQuality(samples, RATE, curves);
};
const kinds = (q: TakeQuality) => q.issues.map((i) => i.kind);

describe('how clearly a take was heard', () => {
  it('says nothing of a hum heard clearly, and gives its levels', () => {
    const q = heard();
    expect(q.issues).toEqual([]);
    expect(q.words).toBe('');
    expect(heardPoorly(q)).toBe(false);
    expect(q.voice).toBeGreaterThan(-20);
    expect(q.room).toBeLessThan(-60);
    expect(q.narrow).toBe(false);
    expect(q.cutOut).toEqual([]);
    expect(q.clipped).toBe(0);
  });

  it('hears a take that’s very quiet, and one whose background is nearly as loud as the voice', () => {
    expect(kinds(heard({ hum: 0.004, room: 0.000005 }))).toEqual(['quiet']);
    expect(kinds(heard({ hum: 0.4, room: 0.05 }))).toEqual(['noisy']);
    const both = heard({ hum: 0.004, room: 0.0005 });
    expect(kinds(both)).toEqual(['quiet', 'noisy']);
    expect(both.words).toBe('Hard to hear: very quiet and noisy.');
    expect(heardPoorly(both)).toBe(true);
  });

  it('hears a rumble under the voice, and not a faint one', () => {
    const q = heard({ rumble: 0.05 });
    expect(q.rumble).toBeGreaterThan(-20);
    expect(kinds(q)).toContain('rumble');
    expect(q.words).toContain('a low rumble');
    expect(heard({ rumble: 0.005 }).issues).toEqual([]);
  });

  it('says a headset’s microphone may be why, only when the take was faint', () => {
    const faint = heard({ headset: true, hum: 0.004, room: 0.0005 });
    expect(faint.narrow).toBe(true);
    expect(kinds(faint)).toEqual(['quiet', 'noisy', 'headset']);
    expect(faint.words).toBe('Hard to hear: very quiet and noisy. Sounds like a Bluetooth or headset microphone.');
    // heard clearly through one: nothing to say
    const clear = heard({ headset: true });
    expect(clear.narrow).toBe(true);
    expect(clear.issues).toEqual([]);
  });

  it('hears the microphone cutting out as one stretch, its scraps of sound and all', () => {
    const q = heard({ cut: [1.6, 3.1] });
    expect(q.cutOut).toHaveLength(1);
    expect(q.cutOut[0]?.[0]).toBeCloseTo(1.6, 1);
    expect(q.cutOut[0]?.[1]).toBeCloseTo(3.1, 1);
    expect(q.issues[0]).toEqual({ kind: 'cut-out', text: 'the microphone cut out for 1.5 s from 0:01' });
    expect(heardPoorly(q)).toBe(true);
    // a moment's silence isn't one, nor one the take ends in
    expect(heard({ cut: [1.6, 2.2] }).issues).toEqual([]);
    expect(heard({ cut: [2.5, 4] }).cutOut).toEqual([]);
  });

  it('takes a made recording’s silences for neither a cut-out nor a quiet room', () => {
    // a hum with digital silence around it and between its notes, as a recording made by a program has
    const { samples, curves } = record({ room: 0 });
    for (let i = 0; i < samples.length; i++) {
      const t = i / 44100;
      if (t < 1 || t > 3.5 || (t - 1) % 0.5 > 0.42) samples[i] = 0;
    }
    for (let f = 0; f < curves.power.length; f++) {
      let sum = 0;
      for (let i = f * 441; i < (f + 1) * 441; i++) sum += (samples[i] as number) ** 2;
      curves.power[f] = sum / 441;
      if (!(sum > 0)) curves.midi[f] = Number.NaN;
    }
    const q = takeQuality(samples, 44100, curves);
    expect(q.cutOut).toEqual([]);
    expect(q.room).toBeNull();
    expect(q.issues).toEqual([]);
  });

  it('hears a take too loud, which loses no notes', () => {
    const q = heard({ hum: 1.6 });
    expect(kinds(q)).toEqual(['clipped']);
    expect(q.words).toBe('Hard to hear: distorted (too loud).');
    expect(heardPoorly(q)).toBe(false);
  });
});

describe('what’s thin', () => {
  const notes = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => ({ t: from + i * 0.4, d: 0.35, p: 57 + i }));

  it('says a melody of few notes, or none at all, only in a take heard poorly', () => {
    const faint = heard({ hum: 0.004, room: 0.0005 });
    const two = withMelodies(
      faint,
      [...notes(4), ...notes(8, 3)],
      [
        { index: 1, start: 1, end: 2.6, notes: 4 },
        { index: 2, start: 3, end: 6.2, notes: 8 },
      ],
    );
    expect(two.issues.filter((i) => i.kind === 'thin')).toEqual([
      { kind: 'thin', melody: 1, text: 'only 4 notes came through' },
    ]);
    expect(two.words).toBe('Hard to hear: very quiet and noisy. Melody 1: only 4 notes came through.');
    expect(withMelodies(faint, [], []).words).toBe('Hard to hear: very quiet and noisy. No melody came through.');
    // a melody whose pitch was heard for less than half of it
    expect(withMelodies(faint, notes(6), [{ index: 1, start: 1, end: 8, notes: 6 }]).issues.at(-1)).toEqual({
      kind: 'thin',
      melody: 1,
      text: 'its pitch came through in less than half of it',
    });
    // heard clearly, a short melody is meant
    const clear = heard();
    expect(withMelodies(clear, notes(3), [{ index: 1, start: 1, end: 2.2, notes: 3 }]).issues).toEqual([]);
    expect(withMelodies(clear, [], []).issues).toEqual([]);
  });

  it('says a recording brought in as notes had few, in one heard poorly', () => {
    const faint = heard({ hum: 0.004, room: 0.0005 });
    expect(withLine(faint, notes(3)).words).toBe('Hard to hear: very quiet and noisy. Only 3 notes came through.');
    expect(withLine(faint, [{ t: 1, d: 0.3, p: null }]).words).toMatch(/No notes came through\.$/);
    expect(withLine(faint, notes(12)).words).toBe('Hard to hear: very quiet and noisy.');
    expect(withLine(heard(), notes(2)).issues).toEqual([]);
  });

  it('puts the take’s own first, then the microphone, then the melodies', () => {
    expect(
      qualityWords([
        { kind: 'thin', melody: 2, text: 'only 5 notes came through' },
        { kind: 'headset', text: 'sounds like a headset' },
        { kind: 'cut-out', text: 'the microphone cut out for 1:24 from 0:14' },
        { kind: 'rumble', text: 'a low rumble' },
        { kind: 'quiet', text: 'very quiet' },
      ]),
    ).toBe(
      'Hard to hear: the microphone cut out for 1:24 from 0:14, a low rumble and very quiet. Sounds like a headset. Melody 2: only 5 notes came through.',
    );
    expect(qualityWords([])).toBe('');
  });
});
