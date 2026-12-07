/**
 * A voice request's words, written out around the melodies its pitch showed (@holo/score's
 * `findMelodies`), so that no stretch of words straddles a melody's edge: what's said either side of a
 * melody stays speech, and what's sung in it is its own (its lyrics, its "mm"s, or nothing).
 *
 * - **HO[LO]'s own engine** (`host`) reads stretches of speech as its voice detector finds them, and a
 *   stretch said right up to the humming can run on into it (the singing then reads as more words). So the
 *   take it's given has a second of silence put in at each melody's start and end (`withBreaks`), where its
 *   detector always ends a stretch; its stretches' times are then put back on the take's own timeline.
 * - **OpenAI** gives no times, so it's sent each stretch on its own: the speech between the melodies, and
 *   each melody, in order.
 * - **ElevenLabs** gives each word's time: the take as it is.
 */
import type { SpeechService } from './cloud.ts';
import type { Heard } from './types.ts';

/** How long the silence put in at each melody's edge is (s). */
const BREAK = 1;

/** A mono 16-bit WAV's rate and samples (`engineWav`'s plain 44-byte header). */
function samples(wav: Uint8Array): { rate: number; pcm: Int16Array } {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const rate = v.getUint32(24, true);
  const bytes = Math.min(v.getUint32(40, true), wav.byteLength - 44);
  return { rate, pcm: new Int16Array(wav.slice(44, 44 + bytes - (bytes % 2)).buffer) };
}

/** Samples as a mono 16-bit WAV. */
function wavOf(rate: number, pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 36 + pcm.length * 2, true);
  out.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  v.setUint32(40, pcm.length * 2, true);
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return out;
}

/**
 * A mono 16-bit WAV with `gap` s of silence put in at each of `cuts` (seconds into it), and how to put a
 * time in it back on the take's own timeline (a time in the silence goes to its cut).
 */
export function withBreaks(
  wav: Uint8Array,
  cuts: readonly number[],
  gap = BREAK,
): { wav: Uint8Array; back: (t: number) => number } {
  const { rate, pcm } = samples(wav);
  const at = [...new Set(cuts.map((c) => Math.max(0, Math.min(pcm.length, Math.round(c * rate)))))].sort(
    (a, b) => a - b,
  );
  const pad = Math.round(gap * rate);
  const out = new Int16Array(pcm.length + at.length * pad);
  let from = 0;
  let to = 0;
  for (const c of at) {
    out.set(pcm.subarray(from, c), to);
    to += c - from + pad;
    from = c;
  }
  out.set(pcm.subarray(from), to);
  // the take's samples at [0, c₀) stay; a silence fills [c₀, c₀ + pad); the take carries on after it, each
  // later cut a silence further on
  const back = (t: number) => {
    const b = Math.round(t * rate);
    for (let i = 0; i < at.length; i++) {
      const silence = (at[i] as number) + i * pad;
      if (b < silence) return (b - i * pad) / rate;
      if (b < silence + pad) return (at[i] as number) / rate;
    }
    return (b - at.length * pad) / rate;
  };
  return { wav: wavOf(rate, out), back };
}

/** What writes out the words: HO[LO]'s own engine, or a service on its key. */
export type VoiceEngine = 'host' | SpeechService;

/** How words are asked for: a WAV, and (for a service without times) the stretches to write out each on its own. */
export type AskWords = (wav: Uint8Array, stretches?: [number, number][]) => Promise<Heard>;

/**
 * A take's words, written out by `engine` around its melodies (`melodies`: [start, end] s) so that none
 * straddles one's edge; `speech` is the stretches with sound between them (@holo/score's `speechStretches`).
 */
export async function voiceWords(
  wav: Uint8Array,
  melodies: readonly { start: number; end: number }[],
  speech: readonly [number, number][],
  engine: VoiceEngine,
  ask: AskWords,
): Promise<Heard> {
  if (engine === 'elevenlabs') return ask(wav);
  if (engine === 'openai') {
    const stretches = [...speech, ...melodies.map((m) => [m.start, m.end] as [number, number])].sort(
      (a, b) => a[0] - b[0],
    );
    return ask(wav, stretches.length ? stretches : undefined);
  }
  if (!melodies.length) return ask(wav);
  // HO[LO]'s own engine: a silence at each melody's edge, its stretches put back where they were said
  const broken = withBreaks(
    wav,
    melodies.flatMap((m) => [m.start, m.end]),
  );
  const heard = await ask(broken.wav);
  return {
    ...heard,
    segments: heard.segments.map((s) => ({ ...s, start: broken.back(s.start), end: broken.back(s.end) })),
  };
}
