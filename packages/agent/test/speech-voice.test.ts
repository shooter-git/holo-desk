/**
 * A voice request's words written out around its melodies (speech/voice.ts): the silences put in at each
 * melody's edge for HO[LO]'s own engine, and its stretches put back on the take's timeline; OpenAI sent
 * the speech and each melody a stretch at a time; ElevenLabs the take as it is.
 */
import { describe, expect, it } from 'vitest';
import { type Heard, voiceWords, withBreaks } from '../src/speech/index.ts';

/** A mono 16-bit WAV at 1 kHz whose sample n is n + 1 (0 is the silence put in). */
function ramp(seconds: number): Uint8Array {
  const frames = seconds * 1000;
  const b = Buffer.alloc(44 + frames * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + frames * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(1000, 24);
  b.writeUInt32LE(2000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) b.writeInt16LE(i + 1, 44 + i * 2);
  return new Uint8Array(b);
}
const sample = (wav: Uint8Array, s: number) => Buffer.from(wav).readInt16LE(44 + Math.round(s * 1000) * 2);

describe('the silences at each melody’s edge', () => {
  it('puts a second of silence at each cut, the take whole around them', () => {
    const { wav } = withBreaks(ramp(10), [3, 6]);
    expect((wav.length - 44) / 2).toBe(12_000);
    expect(sample(wav, 2.999)).toBe(2999 + 1);
    expect(sample(wav, 3)).toBe(0);
    expect(sample(wav, 3.999)).toBe(0);
    expect(sample(wav, 4)).toBe(3000 + 1);
    expect(sample(wav, 6.999)).toBe(5999 + 1);
    expect(sample(wav, 7)).toBe(0);
    expect(sample(wav, 8)).toBe(6000 + 1);
    expect(sample(wav, 11.999)).toBe(9999 + 1);
  });

  it('puts a time back on the take’s timeline, one in a silence at its cut', () => {
    const { back } = withBreaks(ramp(10), [6, 3, 3]);
    expect(back(1.5)).toBe(1.5);
    expect(back(3.5)).toBe(3);
    expect(back(4)).toBe(3);
    expect(back(5.25)).toBe(4.25);
    expect(back(7.5)).toBe(6);
    expect(back(8.5)).toBe(6.5);
    expect(back(12)).toBe(10);
  });
});

describe('the words around the melodies', () => {
  const MELODIES = [{ start: 3, end: 6 }];
  const SPEECH: [number, number][] = [
    [0.2, 2.9],
    [6.2, 9.5],
  ];

  it('gives HO[LO]’s own engine the take with its silences, and its stretches back where they were said', async () => {
    const asked: number[] = [];
    const heard = await voiceWords(ramp(10), MELODIES, SPEECH, 'host', async (w) => {
      asked.push((w.length - 44) / 2 / 1000);
      // what the engine heard on the broken take: speech, the humming's "mm", speech
      return {
        timing: 'stretches',
        ms: 5,
        segments: [
          { start: 0.3, end: 2.95, text: 'Add a vocal track' },
          { start: 4.2, end: 6.8, text: 'Mm.' },
          { start: 8.3, end: 11.4, text: 'then two harmonies' },
        ],
      } satisfies Heard;
    });
    expect(asked).toEqual([12]);
    expect(heard.segments).toEqual([
      { start: 0.3, end: 2.95, text: 'Add a vocal track' },
      { start: 3.2, end: 5.8, text: 'Mm.' },
      { start: 6.3, end: 9.4, text: 'then two harmonies' },
    ]);
  });

  it('sends OpenAI the speech and each melody a stretch at a time, in order; ElevenLabs the take as it is', async () => {
    const seen: unknown[] = [];
    const ask = async (w: Uint8Array, stretches?: [number, number][]) => {
      seen.push([(w.length - 44) / 2 / 1000, stretches]);
      return { timing: 'none', ms: 1, segments: [] } satisfies Heard;
    };
    await voiceWords(ramp(10), MELODIES, SPEECH, 'openai', ask);
    await voiceWords(ramp(10), MELODIES, SPEECH, 'elevenlabs', ask);
    await voiceWords(ramp(10), [], [], 'host', ask);
    expect(seen).toEqual([
      [
        10,
        [
          [0.2, 2.9],
          [3, 6],
          [6.2, 9.5],
        ],
      ],
      [10, undefined],
      [10, undefined],
    ]);
  });
});
