/**
 * The Sampler instrument's sound, made from one audio file: the zones the sample player plays for
 * it (the whole stretch across the keys, or a piece on each key), with its envelope, its filter and
 * its drive. Whoever loads a song's instruments (the studio's page, a render) decodes the file at
 * the engine's rate and hands the channels here; the engine then plays it as it plays any sampled
 * instrument.
 */
import {
  type KitPadSettings,
  SAMPLE_SLICES_MAX,
  type SampleInstrument,
  sampleKey,
  sampleSlices,
  sampleValue,
} from '@holo/session';
import type { SamplerSpec, SampleZone } from './protocol.ts';

/** Frames a piece fades out over at its end, so a cut in the middle of a wave doesn't click. */
const TAIL_SECONDS = 0.003;

/** A stretch of the file as a zone's own samples: copied, turned round if it plays backwards, its end faded. */
function piece(
  channels: readonly Float32Array[],
  from: number,
  to: number,
  reverse: boolean,
  fade: number,
): Float32Array[] {
  return channels.slice(0, 2).map((c) => {
    const out = c.slice(from, to);
    if (reverse) out.reverse();
    const n = Math.min(fade, out.length);
    for (let i = 0; i < n; i++) out[out.length - 1 - i] = (out[out.length - 1 - i] as number) * (i / n);
    return out;
  });
}

/**
 * The sampler a Sampler instrument plays: `channels` are its file's (one or two), at the engine's
 * rate `sr`.
 */
export function buildSampleSampler(inst: SampleInstrument, channels: readonly Float32Array[], sr: number): SamplerSpec {
  const v = (id: string) => sampleValue(inst, id);
  const frames = channels[0]?.length ?? 0;
  const mode = Math.round(v('mode'));
  const reverse = v('reverse') >= 0.5;
  // the stretch it plays: at least a few frames, whatever the two ends say
  let a = Math.round((Math.min(v('start'), v('end')) / 100) * frames);
  let b = Math.round((Math.max(v('start'), v('end')) / 100) * frames);
  a = Math.max(0, Math.min(Math.max(0, frames - 16), a));
  b = Math.max(Math.min(frames, a + 16), Math.min(frames, b));
  const fade = Math.round(TAIL_SECONDS * sr);
  const gain = 10 ** (v('gain') / 20);
  const tune = v('tune') + v('fine') / 100;
  const filter = Math.round(v('filter'));
  const shaped = filter !== 0 || v('drive') > 0;
  const pad = (key: number): KitPadSettings => ({
    key,
    ...(filter !== 0
      ? { filter: filter === 1 ? 'lowpass' : 'highpass', cutoff: v('cutoff'), resonance: v('resonance') }
      : {}),
    ...(v('drive') > 0 ? { drive: v('drive') } : {}),
  });
  const zones: SampleZone[] = [];
  const pads: KitPadSettings[] = [];
  if (mode === 2) {
    // a piece for each slice, on a key of its own from First Key up
    const cuts = sampleSlices(inst)
      .map((s) => Math.round(s * sr))
      .filter((x) => x > a + 32 && x < b - 32);
    const bounds = [a, ...cuts, b].slice(0, SAMPLE_SLICES_MAX + 1);
    if (bounds[bounds.length - 1] !== b) bounds[bounds.length - 1] = b;
    const first = Math.round(v('firstKey'));
    const order = reverse ? bounds.length - 2 : 0;
    for (let i = 0; i + 1 < bounds.length; i++) {
      const key = first + i;
      if (key > 127) break;
      // (backwards: the last piece on the first key, each piece itself turned round)
      const at = reverse ? order - i : i;
      const [left, right] = piece(channels, bounds[at] as number, bounds[at + 1] as number, reverse, fade);
      zones.push({
        left: left as Float32Array,
        right: right ?? null,
        root: key,
        lo: key,
        hi: key,
        lovel: 1,
        hivel: 127,
        gain,
        loopStart: 0,
        loopEnd: 0,
        rr: 0,
      });
      pads.push({ ...pad(key), ...(tune !== 0 ? { tune } : {}), play: v('slicePlay') >= 0.5 ? 'gated' : 'oneShot' });
    }
  } else {
    const loop = mode === 0 && v('loop') >= 0.5;
    const [left, right] = piece(channels, a, b, reverse, loop ? 0 : fade);
    const length = b - a;
    let loopStart = 0;
    let loopEnd = 0;
    if (loop) {
      // the loop's two ends within the stretch (turned round with it when it plays backwards)
      let ls = Math.round((Math.min(v('loopStart'), v('loopEnd')) / 100) * frames) - a;
      let le = Math.round((Math.max(v('loopStart'), v('loopEnd')) / 100) * frames) - a;
      if (reverse) [ls, le] = [length - le, length - ls];
      loopStart = Math.max(0, Math.min(length - 32, ls));
      loopEnd = Math.max(loopStart + 32, Math.min(length, le));
    }
    zones.push({
      left: left as Float32Array,
      right: right ?? null,
      // (tuned up, it plays as if its own pitch were lower)
      root: v('root') - tune,
      lo: 0,
      hi: 127,
      lovel: 1,
      hivel: 127,
      gain,
      loopStart,
      loopEnd,
      rr: 0,
    });
    if (shaped) for (let key = 0; key < 128; key++) pads.push(pad(key));
  }
  return {
    key: sampleKey(inst),
    zones,
    release: v('release') / 1000,
    oneShot: mode === 1 || mode === 2,
    pitched: mode !== 2,
    velocityRange: v('velocity') * 0.48,
    attack: Math.max(0.0005, v('attack') / 1000),
    polyphony: Math.round(v('voices')),
    ...(pads.length ? { pads } : {}),
  };
}

/**
 * Where a recording's hits begin, in seconds: for cutting a loop into its hits. The level is read
 * every few milliseconds, and a hit is where it jumps up over what came just before by enough
 * (`sensitivity` 0–100: more finds softer hits). Each cut is put just ahead of the jump, hits
 * closer than 50 ms count as one, and none is placed in the first few milliseconds of the stretch
 * (`from`–`to`, seconds; the whole of it when left out). At most `most` cuts.
 */
export function sliceAtHits(
  channels: readonly ArrayLike<number>[],
  sr: number,
  sensitivity = 50,
  from = 0,
  to = Number.POSITIVE_INFINITY,
  most = SAMPLE_SLICES_MAX - 1,
): number[] {
  const frames = channels[0]?.length ?? 0;
  const a = Math.max(0, Math.round(from * sr));
  const b = Math.min(frames, Number.isFinite(to) ? Math.round(to * sr) : frames);
  const hop = Math.max(16, Math.round(0.004 * sr));
  const count = Math.floor((b - a) / hop);
  if (count < 8) return [];
  // each step's level, in dB over a floor: of the sound, and of its top (the difference from one
  // frame to the next), where a hat or a snare shows over a bass note still ringing
  const level = new Float64Array(count);
  const bright = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    let sum = 0;
    let top = 0;
    for (const c of channels.slice(0, 2)) {
      for (let i = a + k * hop; i < a + (k + 1) * hop; i++) {
        const x = c[i] as number;
        sum += x * x;
        const d = x - (i > 0 ? (c[i - 1] as number) : 0);
        top += d * d;
      }
    }
    level[k] = 10 * Math.log10(sum / hop + 1e-7);
    bright[k] = 10 * Math.log10(top / hop + 1e-8);
  }
  // a jump of this many dB over the loudest of the last 20 ms is a hit: 18 dB at 0, 3 dB at 100
  const need = 18 - (Math.min(100, Math.max(0, sensitivity)) / 100) * 15;
  const found: { at: number; rise: number }[] = [];
  const gap = Math.round(0.05 / (hop / sr));
  for (let k = 3; k < count; k++) {
    let before = -200;
    let beforeTop = -200;
    for (let j = Math.max(0, k - 5); j < k; j++) {
      before = Math.max(before, level[j] as number);
      beforeTop = Math.max(beforeTop, bright[j] as number);
    }
    const rise = Math.max((level[k] as number) - before, (bright[k] as number) - beforeTop);
    if (rise < need || (level[k] as number) < -50) continue;
    const last = found[found.length - 1];
    if (last && k - last.at < gap) {
      if (rise > last.rise) last.rise = rise;
      continue;
    }
    found.push({ at: k, rise });
  }
  // the strongest, where there are more than asked for; then in time
  const kept = found
    .sort((x, y) => y.rise - x.rise)
    .slice(0, Math.max(0, most))
    .sort((x, y) => x.at - y.at);
  return kept.map((h) => (a + h.at * hop - Math.round(0.002 * sr)) / sr).filter((t) => t > a / sr + 0.01);
}
