import { describe, expect, it } from 'vitest';
import { decodeWav, encodeWav, wavHeader } from '../src/wav.ts';

/** Reference byte-by-byte WAV encoder matching the original DataView loop. */
function refEncodeWav(channels: Float32Array[], rate: number, format: 'pcm24' | 'float32'): Uint8Array {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const width = format === 'pcm24' ? 3 : 4;
  const out = new Uint8Array(44 + frames * count * width);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * count * width, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format === 'pcm24' ? 1 : 3, true);
  view.setUint16(22, count, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * count * width, true);
  view.setUint16(32, count * width, true);
  view.setUint16(34, width * 8, true);
  text(36, 'data');
  view.setUint32(40, frames * count * width, true);
  let p = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const s = (channels[c] as Float32Array)[i] as number;
      if (format === 'float32') {
        view.setFloat32(p, s, true);
        p += 4;
      } else {
        const x = Math.max(-1, Math.min(1, s));
        const v = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff);
        out[p++] = v & 0xff;
        out[p++] = (v >> 8) & 0xff;
        out[p++] = (v >> 16) & 0xff;
      }
    }
  }
  return out;
}

/** Reference byte-by-byte WAV decoder matching the original DataView loop. */
function refDecodeWav(bytes: Uint8Array): { rate: number; channels: Float32Array[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  let at = 12;
  let format = 0;
  let count = 0;
  let rate = 0;
  let bits = 0;
  let data: [number, number] = [0, 0];
  while (at + 8 <= bytes.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      format = view.getUint16(body, true);
      count = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === 'data') {
      data = [body, Math.min(size, bytes.length - body)];
    }
    at = body + size + (size & 1);
  }
  const width = bits / 8;
  const frames = Math.floor(data[1] / (width * count));
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  const [start] = data;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const p = start + (i * count + c) * width;
      let v: number;
      if (format === 3) v = bits === 64 ? view.getFloat64(p, true) : view.getFloat32(p, true);
      else if (bits === 16) v = view.getInt16(p, true) / 32768;
      else if (bits === 24) {
        const x = (bytes[p] as number) | ((bytes[p + 1] as number) << 8) | ((bytes[p + 2] as number) << 16);
        v = ((x << 8) >> 8) / 8388608;
      } else if (bits === 32) v = view.getInt32(p, true) / 2147483648;
      else v = ((bytes[p] as number) - 128) / 128;
      (channels[c] as Float32Array)[i] = v;
    }
  }
  return { rate, channels };
}

function makeSignal(frames: number, seed: number): Float32Array {
  let s = seed;
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s / 0xffffffff) * 2.4 - 1.2; // includes out-of-range values for clamping tests
  }
  if (frames >= 6) {
    out[0] = 0;
    out[1] = -0;
    out[2] = 1;
    out[3] = -1;
    out[4] = 0.5;
    out[5] = -0.5;
  }
  return out;
}

function makeRawWav(rate: number, channels: number, bits: number, format: number, sampleBytes: Uint8Array): Uint8Array {
  const width = bits / 8;
  const out = new Uint8Array(44 + sampleBytes.length);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = 'RIFF'.charCodeAt(i);
  view.setUint32(4, 36 + sampleBytes.length, true);
  for (let i = 0; i < 4; i++) out[8 + i] = 'WAVE'.charCodeAt(i);
  for (let i = 0; i < 4; i++) out[12 + i] = 'fmt '.charCodeAt(i);
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * width, true);
  view.setUint16(32, channels * width, true);
  view.setUint16(34, bits, true);
  for (let i = 0; i < 4; i++) out[36 + i] = 'data'.charCodeAt(i);
  view.setUint32(40, sampleBytes.length, true);
  out.set(sampleBytes, 44);
  return out;
}

function expectBitEqualChannels(actual: Float32Array[], expected: Float32Array[]): void {
  expect(actual.length).toBe(expected.length);
  for (let c = 0; c < actual.length; c++) {
    const a = new Uint32Array((actual[c] as Float32Array).buffer);
    const b = new Uint32Array((expected[c] as Float32Array).buffer);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
  }
}

describe('WAV encodeWav/decodeWav byte-exactness', () => {
  for (const format of ['float32', 'pcm24'] as const) {
    for (const count of [1, 2, 3, 4]) {
      it(`encodeWav ${format} with ${count} channel(s) is byte-identical to reference`, () => {
        const channels = Array.from({ length: count }, (_, c) => makeSignal(317, 17 + c * 97));
        const actual = encodeWav(channels, 48000, format);
        const expected = refEncodeWav(channels, 48000, format);
        expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
      });
    }
  }

  it('encodeWav handles subarray views with non-zero byteOffset and 0-frame inputs', () => {
    const backing = makeSignal(100, 42);
    const subL = backing.subarray(13, 77);
    const subR = backing.subarray(20, 84);
    expect(
      Buffer.from(encodeWav([subL], 44100, 'float32')).equals(Buffer.from(refEncodeWav([subL], 44100, 'float32'))),
    ).toBe(true);
    expect(
      Buffer.from(encodeWav([subL, subR], 44100, 'float32')).equals(
        Buffer.from(refEncodeWav([subL, subR], 44100, 'float32')),
      ),
    ).toBe(true);
    expect(Buffer.from(encodeWav([new Float32Array(0)], 48000, 'float32')).length).toBe(44);
  });

  it('wavHeader matches encodeWav header bytes and supports pcm16/pcm24/float32', () => {
    const mono = makeSignal(64, 5);
    const encodedF32 = encodeWav([mono], 48000, 'float32');
    expect(Buffer.from(wavHeader(64, 1, 48000, 'float32')).equals(Buffer.from(encodedF32.subarray(0, 44)))).toBe(true);

    const encoded24 = encodeWav([mono, mono], 44100, 'pcm24');
    expect(Buffer.from(wavHeader(64, 2, 44100, 'pcm24')).equals(Buffer.from(encoded24.subarray(0, 44)))).toBe(true);

    // pcm16 header + raw 16-bit samples decodes cleanly
    const pcm16Samples = new Int16Array([0, 16384, -32768, 32767]);
    const header = wavHeader(2, 2, 48000, 'pcm16');
    const combined = new Uint8Array(44 + pcm16Samples.byteLength);
    combined.set(header, 0);
    combined.set(new Uint8Array(pcm16Samples.buffer), 44);
    const decoded = decodeWav(combined);
    expect(decoded.rate).toBe(48000);
    expect(decoded.channels[0]?.[0]).toBe(0);
    expect(decoded.channels[1]?.[0]).toBe(0.5);
    expect(decoded.channels[0]?.[1]).toBe(-1);
    expect(decoded.channels[1]?.[1]).toBe(32767 / 32768);
  });

  for (const spec of [
    { name: 'pcm8', format: 1, bits: 8 },
    { name: 'pcm16', format: 1, bits: 16 },
    { name: 'pcm24', format: 1, bits: 24 },
    { name: 'pcm32', format: 1, bits: 32 },
    { name: 'float32', format: 3, bits: 32 },
    { name: 'float64', format: 3, bits: 64 },
  ]) {
    for (const count of [1, 2, 3]) {
      it(`decodeWav ${spec.name} ${count}ch matches reference bit-for-bit (aligned and unaligned)`, () => {
        const frames = 97;
        const width = spec.bits / 8;
        const sampleBytes = new Uint8Array(frames * count * width);
        const view = new DataView(sampleBytes.buffer);
        let s = 12345 + count * 100 + spec.bits;
        for (let i = 0; i < frames * count; i++) {
          s = (s * 1664525 + 1013904223) >>> 0;
          const p = i * width;
          if (spec.format === 3 && spec.bits === 32) view.setFloat32(p, (s / 0xffffffff) * 2 - 1, true);
          else if (spec.format === 3 && spec.bits === 64) view.setFloat64(p, (s / 0xffffffff) * 2 - 1, true);
          else if (spec.bits === 8) sampleBytes[p] = s & 0xff;
          else if (spec.bits === 16) view.setInt16(p, (s >> 16) - 32768, true);
          else if (spec.bits === 24) {
            sampleBytes[p] = s & 0xff;
            sampleBytes[p + 1] = (s >> 8) & 0xff;
            sampleBytes[p + 2] = (s >> 16) & 0xff;
          } else if (spec.bits === 32) view.setInt32(p, s | 0, true);
        }
        const wav = makeRawWav(48000, count, spec.bits, spec.format, sampleBytes);

        // Aligned offset
        const expected = refDecodeWav(wav);
        const aligned = decodeWav(wav);
        expect(aligned.rate).toBe(expected.rate);
        expectBitEqualChannels(aligned.channels, expected.channels);

        // Unaligned byteOffset (shift by 1 byte inside a larger buffer)
        const padded = new Uint8Array(wav.length + 1);
        padded.set(wav, 1);
        const unaligned = decodeWav(padded.subarray(1));
        expect(unaligned.rate).toBe(expected.rate);
        expectBitEqualChannels(unaligned.channels, expected.channels);
      });
    }
  }
});
