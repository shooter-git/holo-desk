/**
 * WAV files, read and written the same way everywhere the engine runs, so a sample or a recording
 * becomes the same numbers in the studio's bounce and in a headless render. Reads PCM (8, 16, 24 and
 * 32-bit) and floating point (32 and 64-bit), plain or "extensible"; writes 24-bit PCM or 32-bit float.
 */

export interface DecodedAudio {
  rate: number;
  channels: Float32Array[];
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const INV_8 = 1 / 128;
const INV_16 = 1 / 32768;
const INV_24 = 1 / 8388608;
const INV_32 = 1 / 2147483648;

function writeWavHeader(
  out: Uint8Array,
  frames: number,
  channels: number,
  sampleRate: number,
  format: 'pcm16' | 'pcm24' | 'float32',
): void {
  const width = format === 'pcm16' ? 2 : format === 'pcm24' ? 3 : 4;
  const dataBytes = frames * channels * width;
  const view = new DataView(out.buffer, out.byteOffset, 44);
  // 'RIFF'
  out[0] = 0x52;
  out[1] = 0x49;
  out[2] = 0x46;
  out[3] = 0x46;
  view.setUint32(4, 36 + dataBytes, true);
  // 'WAVE'
  out[8] = 0x57;
  out[9] = 0x41;
  out[10] = 0x56;
  out[11] = 0x45;
  // 'fmt '
  out[12] = 0x66;
  out[13] = 0x6d;
  out[14] = 0x74;
  out[15] = 0x20;
  view.setUint32(16, 16, true);
  view.setUint16(20, format === 'float32' ? 3 : 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * width, true);
  view.setUint16(32, channels * width, true);
  view.setUint16(34, width * 8, true);
  // 'data'
  out[36] = 0x64;
  out[37] = 0x61;
  out[38] = 0x74;
  out[39] = 0x61;
  view.setUint32(40, dataBytes, true);
}

/** A 44-byte RIFF/WAV header for streaming or chunked Blob assembly without concatenating samples. */
export function wavHeader(
  frames: number,
  channels: number,
  sampleRate: number,
  format: 'pcm16' | 'pcm24' | 'float32' = 'float32',
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44);
  writeWavHeader(out, frames, channels, sampleRate, format);
  return out;
}

export function decodeWav(bytes: Uint8Array): DecodedAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let at = 12;
  let format = 0;
  let count = 0;
  let rate = 0;
  let bits = 0;
  let data: [number, number] | null = null;
  while (at + 8 <= bytes.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      format = view.getUint16(body, true);
      count = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format's first two bytes
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === 'data') {
      data = [body, Math.min(size, bytes.length - body)];
    }
    at = body + size + (size & 1);
  }
  if (!data || !count || !rate) throw new Error('A WAV file without its format or its data');
  const width = bits / 8;
  const frames = Math.floor(data[1] / (width * count));
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  if (frames === 0) return { rate, channels };

  const [start] = data;
  const alignedOffset = bytes.byteOffset + start;

  if (format === 3) {
    if (bits === 64) {
      let p = start;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          (channels[c] as Float32Array)[i] = view.getFloat64(p, true);
          p += 8;
        }
      }
    } else if (bits === 32 && LITTLE_ENDIAN && (alignedOffset & 3) === 0) {
      if (count === 1) {
        (channels[0] as Float32Array).set(new Float32Array(bytes.buffer, alignedOffset, frames));
      } else if (count === 2) {
        const src = new Float32Array(bytes.buffer, alignedOffset, frames * 2);
        const l = channels[0] as Float32Array;
        const r = channels[1] as Float32Array;
        for (let i = 0, p = 0; i < frames; i++) {
          l[i] = src[p++] as number;
          r[i] = src[p++] as number;
        }
      } else {
        const src = new Float32Array(bytes.buffer, alignedOffset, frames * count);
        for (let i = 0, p = 0; i < frames; i++) {
          for (let c = 0; c < count; c++) (channels[c] as Float32Array)[i] = src[p++] as number;
        }
      }
    } else {
      let p = start;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          (channels[c] as Float32Array)[i] = view.getFloat32(p, true);
          p += width;
        }
      }
    }
  } else if (bits === 16) {
    if (LITTLE_ENDIAN && (alignedOffset & 1) === 0) {
      const src = new Int16Array(bytes.buffer, alignedOffset, frames * count);
      if (count === 1) {
        const ch = channels[0] as Float32Array;
        for (let i = 0; i < frames; i++) ch[i] = (src[i] as number) * INV_16;
      } else if (count === 2) {
        const l = channels[0] as Float32Array;
        const r = channels[1] as Float32Array;
        for (let i = 0, p = 0; i < frames; i++) {
          l[i] = (src[p++] as number) * INV_16;
          r[i] = (src[p++] as number) * INV_16;
        }
      } else {
        for (let i = 0, p = 0; i < frames; i++) {
          for (let c = 0; c < count; c++) (channels[c] as Float32Array)[i] = (src[p++] as number) * INV_16;
        }
      }
    } else {
      let p = start;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          (channels[c] as Float32Array)[i] = view.getInt16(p, true) * INV_16;
          p += 2;
        }
      }
    }
  } else if (bits === 24) {
    let p = start;
    if (count === 1) {
      const ch = channels[0] as Float32Array;
      for (let i = 0; i < frames; i++) {
        const x = (bytes[p] as number) | ((bytes[p + 1] as number) << 8) | ((bytes[p + 2] as number) << 16);
        ch[i] = ((x << 8) >> 8) * INV_24;
        p += 3;
      }
    } else if (count === 2) {
      const l = channels[0] as Float32Array;
      const r = channels[1] as Float32Array;
      for (let i = 0; i < frames; i++) {
        const xl = (bytes[p] as number) | ((bytes[p + 1] as number) << 8) | ((bytes[p + 2] as number) << 16);
        const xr = (bytes[p + 3] as number) | ((bytes[p + 4] as number) << 8) | ((bytes[p + 5] as number) << 16);
        l[i] = ((xl << 8) >> 8) * INV_24;
        r[i] = ((xr << 8) >> 8) * INV_24;
        p += 6;
      }
    } else {
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          const x = (bytes[p] as number) | ((bytes[p + 1] as number) << 8) | ((bytes[p + 2] as number) << 16);
          (channels[c] as Float32Array)[i] = ((x << 8) >> 8) * INV_24;
          p += 3;
        }
      }
    }
  } else if (bits === 32) {
    if (LITTLE_ENDIAN && (alignedOffset & 3) === 0) {
      const src = new Int32Array(bytes.buffer, alignedOffset, frames * count);
      if (count === 1) {
        const ch = channels[0] as Float32Array;
        for (let i = 0; i < frames; i++) ch[i] = (src[i] as number) * INV_32;
      } else if (count === 2) {
        const l = channels[0] as Float32Array;
        const r = channels[1] as Float32Array;
        for (let i = 0, p = 0; i < frames; i++) {
          l[i] = (src[p++] as number) * INV_32;
          r[i] = (src[p++] as number) * INV_32;
        }
      } else {
        for (let i = 0, p = 0; i < frames; i++) {
          for (let c = 0; c < count; c++) (channels[c] as Float32Array)[i] = (src[p++] as number) * INV_32;
        }
      }
    } else {
      let p = start;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          (channels[c] as Float32Array)[i] = view.getInt32(p, true) * INV_32;
          p += 4;
        }
      }
    }
  } else if (bits === 8) {
    let p = start;
    if (count === 1) {
      const ch = channels[0] as Float32Array;
      for (let i = 0; i < frames; i++) ch[i] = ((bytes[p++] as number) - 128) * INV_8;
    } else if (count === 2) {
      const l = channels[0] as Float32Array;
      const r = channels[1] as Float32Array;
      for (let i = 0; i < frames; i++) {
        l[i] = ((bytes[p++] as number) - 128) * INV_8;
        r[i] = ((bytes[p++] as number) - 128) * INV_8;
      }
    } else {
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) (channels[c] as Float32Array)[i] = ((bytes[p++] as number) - 128) * INV_8;
      }
    }
  } else {
    throw new Error(`WAV files of ${bits}-bit samples aren't read`);
  }
  return { rate, channels };
}

/** A WAV file: 24-bit PCM, or 32-bit float (lossless for anything the engine makes). */
export function encodeWav(
  channels: Float32Array[],
  rate: number,
  format: 'pcm24' | 'float32' = 'float32',
): Uint8Array<ArrayBuffer> {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const width = format === 'pcm24' ? 3 : 4;
  const out = new Uint8Array(44 + frames * count * width);
  writeWavHeader(out, frames, count, rate, format);
  if (frames === 0 || count === 0) return out;

  if (format === 'float32') {
    if (LITTLE_ENDIAN) {
      if (count === 1) {
        const ch = channels[0] as Float32Array;
        const n = Math.min(frames, ch.length);
        out.set(new Uint8Array(ch.buffer, ch.byteOffset, n * 4), 44);
      } else if (count === 2) {
        const dst = new Float32Array(out.buffer, 44, frames * 2);
        const l = channels[0] as Float32Array;
        const r = channels[1] as Float32Array;
        for (let i = 0, p = 0; i < frames; i++) {
          dst[p++] = l[i] as number;
          dst[p++] = r[i] as number;
        }
      } else {
        const dst = new Float32Array(out.buffer, 44, frames * count);
        for (let i = 0, p = 0; i < frames; i++) {
          for (let c = 0; c < count; c++) dst[p++] = (channels[c] as Float32Array)[i] as number;
        }
      }
    } else {
      const view = new DataView(out.buffer);
      let p = 44;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          view.setFloat32(p, (channels[c] as Float32Array)[i] as number, true);
          p += 4;
        }
      }
    }
  } else {
    let p = 44;
    if (count === 1) {
      const ch = channels[0] as Float32Array;
      for (let i = 0; i < frames; i++) {
        const x = Math.max(-1, Math.min(1, ch[i] as number));
        const v = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff);
        out[p++] = v & 0xff;
        out[p++] = (v >> 8) & 0xff;
        out[p++] = (v >> 16) & 0xff;
      }
    } else if (count === 2) {
      const l = channels[0] as Float32Array;
      const r = channels[1] as Float32Array;
      for (let i = 0; i < frames; i++) {
        const xl = Math.max(-1, Math.min(1, l[i] as number));
        const vl = Math.round(xl < 0 ? xl * 0x800000 : xl * 0x7fffff);
        out[p++] = vl & 0xff;
        out[p++] = (vl >> 8) & 0xff;
        out[p++] = (vl >> 16) & 0xff;
        const xr = Math.max(-1, Math.min(1, r[i] as number));
        const vr = Math.round(xr < 0 ? xr * 0x800000 : xr * 0x7fffff);
        out[p++] = vr & 0xff;
        out[p++] = (vr >> 8) & 0xff;
        out[p++] = (vr >> 16) & 0xff;
      }
    } else {
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) {
          const x = Math.max(-1, Math.min(1, (channels[c] as Float32Array)[i] as number));
          const v = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff);
          out[p++] = v & 0xff;
          out[p++] = (v >> 8) & 0xff;
          out[p++] = (v >> 16) & 0xff;
        }
      }
    }
  }
  return out;
}
