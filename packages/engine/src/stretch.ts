/**
 * Time-stretching without changing pitch: WSOLA (waveform-similarity overlap-add). The audio is cut
 * into overlapping windows; each next window is taken from near where the stretch says it should come
 * from, at the offset whose shape best continues what was just written, so the waves line up and
 * nothing phases. Good for voices and instruments at ratios from about half to double.
 */
export function stretchAudio(channels: Float32Array[], ratio: number, sr: number, shared = false): Float32Array[] {
  const useShared = shared && typeof SharedArrayBuffer !== 'undefined';
  const alloc = (length: number) =>
    useShared ? new Float32Array(new SharedArrayBuffer(length * 4)) : new Float32Array(length);
  const first = channels[0];
  if (!first || Math.abs(ratio - 1) < 1e-4) {
    if (!useShared) return channels.map((c) => c.slice());
    return channels.map((c) => {
      const o = alloc(c.length);
      o.set(c);
      return o;
    });
  }
  const len = first.length;
  const N = 2 * Math.round(sr * 0.023); // ~46 ms windows
  const Hs = N / 2; // write hop
  const Ha = Hs / ratio; // read hop
  const tol = Math.round(sr * 0.01); // search ±10 ms
  const want = Math.round(len * ratio);
  const out = channels.map(() => alloc(want));
  const norm = new Float32Array(want);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

  // the shape comparison runs on a mono copy, 4 times decimated, to stay quick
  const D = 4;
  const monoLen = Math.ceil(len / D);
  const mono = new Float32Array(monoLen);
  for (let i = 0; i < monoLen; i++) {
    let s = 0;
    for (const c of channels) s += c[i * D] ?? 0;
    mono[i] = s;
  }

  let prev = 0; // where the last window was read from
  const frames = Math.floor(Math.ceil(len * ratio) / Hs);
  const span = Math.floor(N / 2 / D);
  for (let k = 0; k < frames; k++) {
    const target = Math.round(k * Ha);
    let best = target;
    if (k > 0) {
      // the natural continuation of the previous window, and the window near target that matches it best
      const cont = prev + Hs;
      const b0 = Math.floor(cont / D);
      let bestScore = Number.NEGATIVE_INFINITY;
      for (let d = -tol; d <= tol; d += D) {
        const cand = target + d;
        if (cand < 0 || cand > len) continue;
        let score = 0;
        const a0 = Math.floor(cand / D);
        const jStart = Math.max(0, -a0, -b0);
        const jEnd = Math.min(span, monoLen - a0, monoLen - b0);
        for (let j = jStart; j < jEnd; j++) score += (mono[a0 + j] as number) * (mono[b0 + j] as number);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    const w0 = k * Hs;
    const iEnd = Math.min(N, want - w0);
    if (iEnd > 0) {
      const iStart = Math.max(0, -best);
      const iLimit = Math.min(iEnd, len - best);
      for (let c = 0; c < channels.length; c++) {
        const src = channels[c] as Float32Array;
        const dst = out[c] as Float32Array;
        for (let i = iStart; i < iLimit; i++) {
          dst[w0 + i] = (dst[w0 + i] as number) + (src[best + i] as number) * (win[i] as number);
        }
      }
      for (let i = 0; i < iEnd; i++) norm[w0 + i] = (norm[w0 + i] as number) + (win[i] as number);
    }
    prev = best;
  }
  for (let c = 0; c < out.length; c++) {
    const o = out[c] as Float32Array;
    for (let i = 0; i < want; i++) {
      const n = norm[i] as number;
      if (n > 1e-3) o[i] = (o[i] as number) / n;
    }
  }
  return out;
}
