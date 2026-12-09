import { describe, expect, it } from 'vitest';
import { pitchTrack, yin } from '../src/analysis/pitch.ts';
import { stretchAudio } from '../src/stretch.ts';

/** Reference WSOLA implementation matching the original stretch.ts verbatim. */
function refStretchAudio(channels: Float32Array[], ratio: number, sr: number): Float32Array[] {
  const first = channels[0];
  if (!first || Math.abs(ratio - 1) < 1e-4) return channels.map((c) => c.slice());
  const len = first.length;
  const N = 2 * Math.round(sr * 0.023);
  const Hs = N / 2;
  const Ha = Hs / ratio;
  const tol = Math.round(sr * 0.01);
  const outLen = Math.ceil(len * ratio) + N;
  const out = channels.map(() => new Float32Array(outLen));
  const norm = new Float32Array(outLen);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const D = 4;
  const mono = new Float32Array(Math.ceil(len / D));
  for (let i = 0; i < mono.length; i++) {
    let s = 0;
    for (const c of channels) s += c[i * D] ?? 0;
    mono[i] = s;
  }
  const at = (i: number) => (i >= 0 && i < mono.length ? (mono[i] as number) : 0);
  let prev = 0;
  const frames = Math.floor((outLen - N) / Hs);
  for (let k = 0; k < frames; k++) {
    const target = Math.round(k * Ha);
    let best = target;
    if (k > 0) {
      const cont = prev + Hs;
      let bestScore = Number.NEGATIVE_INFINITY;
      const span = Math.floor(N / 2 / D);
      for (let d = -tol; d <= tol; d += D) {
        const cand = target + d;
        if (cand < 0 || cand + N > len + N) continue;
        let score = 0;
        const a0 = Math.floor(cand / D);
        const b0 = Math.floor(cont / D);
        for (let j = 0; j < span; j++) score += at(a0 + j) * at(b0 + j);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    const w0 = k * Hs;
    for (let c = 0; c < channels.length; c++) {
      const src = channels[c] as Float32Array;
      const dst = out[c] as Float32Array;
      for (let i = 0; i < N; i++) {
        const s = best + i;
        if (s >= 0 && s < len) dst[w0 + i] = (dst[w0 + i] as number) + (src[s] as number) * (win[i] as number);
      }
    }
    for (let i = 0; i < N; i++) norm[w0 + i] = (norm[w0 + i] as number) + (win[i] as number);
    prev = best;
  }
  const want = Math.round(len * ratio);
  return out.map((o) => {
    for (let i = 0; i < want; i++) {
      const n = norm[i] as number;
      if (n > 1e-3) o[i] = (o[i] as number) / n;
    }
    return o.slice(0, want);
  });
}

describe('stretchAudio bit-exactness and SharedArrayBuffer support', () => {
  const sr = 48000;
  const len = Math.round(sr * 0.45);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    left[i] = Math.sin((2 * Math.PI * 220 * i) / sr) * 0.6 + Math.sin((2 * Math.PI * 330 * i) / sr) * 0.25;
    right[i] = Math.cos((2 * Math.PI * 220 * i) / sr) * 0.4 - Math.sin((2 * Math.PI * 550 * i) / sr) * 0.2;
  }

  for (const ratio of [0.5, 0.75, 1, 1.25, 1.7]) {
    it(`matches reference bit-for-bit at ratio ${ratio} (stereo)`, () => {
      const actual = stretchAudio([left, right], ratio, sr);
      const expected = refStretchAudio([left, right], ratio, sr);
      expect(actual.length).toBe(expected.length);
      for (let c = 0; c < actual.length; c++) {
        expect(actual[c]?.length).toBe(expected[c]?.length);
        expect(
          Buffer.from(new Uint8Array((actual[c] as Float32Array).buffer)).equals(
            Buffer.from(new Uint8Array((expected[c] as Float32Array).buffer)),
          ),
        ).toBe(true);
      }
    });
  }

  it('allocates exact-length SharedArrayBuffer outputs when shared=true', () => {
    const out = stretchAudio([left, right], 1.25, sr, true);
    const want = Math.round(len * 1.25);
    expect(out).toHaveLength(2);
    for (const ch of out) {
      expect(ch.buffer).toBeInstanceOf(SharedArrayBuffer);
      expect(ch.length).toBe(want);
      expect(ch.buffer.byteLength).toBe(want * 4);
    }
    const plain = stretchAudio([left, right], 1, sr, true);
    expect(plain[0]?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(plain[0]?.length).toBe(len);
  });
});

describe('pitchTrack / yin scratch buffer reuse exactness', () => {
  it('produces identical results with reused scratch vs fresh allocations across varied frames', () => {
    const sr = 11025;
    const frames = [
      Float32Array.from({ length: 1024 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr)),
      Float32Array.from({ length: 1024 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 110 * i) / sr)),
      new Float32Array(1024),
      Float32Array.from({ length: 1024 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 880 * i) / sr)),
    ];
    const scratch = { d: new Float32Array(512), cmnd: new Float32Array(512) };
    // Pollute scratch before first call to ensure no stale values leak
    scratch.d.fill(999);
    scratch.cmnd.fill(-999);
    for (const frame of frames) {
      const fresh = yin(frame, sr);
      const reused = yin(frame, sr, undefined, scratch);
      expect(reused).toEqual(fresh);
    }
  });

  it('tracks multi-note pitchTrack accurately with reused scratch', () => {
    const sr = 44100;
    const signal = new Float32Array(sr);
    for (let i = 0; i < sr / 2; i++) signal[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    for (let i = sr / 2; i < sr; i++) signal[i] = 0.5 * Math.sin((2 * Math.PI * 659.25 * i) / sr);
    const track = pitchTrack(signal, sr);
    const voiced = track.frames.filter((f) => f.p !== null);
    expect(voiced.length).toBeGreaterThan(20);
    expect(Math.round(voiced[2]?.p ?? 0)).toBe(69);
    expect(Math.round(voiced[voiced.length - 2]?.p ?? 0)).toBe(76);
  });
});
