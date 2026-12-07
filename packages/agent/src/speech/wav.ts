/**
 * A recording made into what the speech engine reads (engine.ts): one channel, 16-bit, at its own rate
 * (the engine brings it to 16 kHz itself). WAV, FLAC and AIFF, decoded as HO[LO] decodes every recording
 * (@holo/music's `decodeInput`); its channels averaged. Speech to text needs nothing finer than 16 bits.
 */
import { decodeInput } from '@holo/music';

/** A WAV, FLAC or AIFF as a mono 16-bit WAV, and how long it is (s). Throws for anything else. */
export function engineWav(bytes: Uint8Array): { wav: Uint8Array; seconds: number } {
  const d = decodeInput(bytes);
  const frames = d.channels[0]?.length ?? 0;
  if (!frames || !d.rate) throw new Error('It holds no audio');
  const rate = Math.round(d.rate);
  const out = new Uint8Array(44 + frames * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + frames * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, frames * 2, true);
  const n = d.channels.length;
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (const c of d.channels) s += c[i] ?? 0;
    const x = Math.max(-1, Math.min(1, s / n));
    v.setInt16(44 + i * 2, Math.round(x * 32767), true);
  }
  return { wav: out, seconds: frames / rate };
}
