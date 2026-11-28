import {
  evenSlices,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  type SampleInstrument,
  sampleKey,
  sampleKeyFile,
  sampleSlices,
  sampleValue,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { instrumentSpec } from '../src/compile.ts';
import { fft } from '../src/fft.ts';
import { type RenderSource, renderSession } from '../src/render.ts';
import { buildSampleSampler, sliceAtHits } from '../src/sample-instrument.ts';
import { encodeWav } from '../src/wav.ts';

// The Sampler instrument: one of the song's own audio files played from the keys, as a whole across
// the keyboard or cut into pieces with a key each.

const SR = 48000;

/** Three seconds: a 440 Hz tone for the first, then four hits (clicks that ring at 1, 2, 3 and 4 kHz), half a second apart from 1 s. */
function recording(): Float32Array {
  const x = new Float32Array(SR * 3);
  for (let i = 0; i < SR; i++) x[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / SR);
  for (let h = 0; h < 4; h++) {
    const at = SR + h * (SR / 2);
    for (let i = 0; i < SR / 4; i++)
      x[at + i] = 0.6 * Math.sin((2 * Math.PI * 1000 * (h + 1) * i) / SR) * Math.exp(-i / 2500);
  }
  return x;
}

const source = (channels: Float32Array[], rate = SR): RenderSource => ({
  instrument: () => Promise.reject(new Error('no packs here')),
  sample: () => Promise.reject(new Error('no packs here')),
  audio: async () => encodeWav(channels, rate),
  impulse: () => Promise.reject(new Error('no packs here')),
});

function song(inst: SampleInstrument, notes: { t: number; d: number; p: number; v: number }[]): Project {
  const p = newProject('Sampler');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.master.inserts = [];
  p.buses = [];
  p.files = [{ id: 'aud_rec', name: 'Rec.wav', seconds: 3, rate: SR, channels: 1 }];
  const t = newTrack('Sampler', inst);
  t.regions = [{ ...newRegion(0, PPQ * 16), notes }];
  t.channel.sends = [];
  p.tracks = [t];
  return p;
}

const render = async (p: Project, from = source([recording()])) => {
  const out = await renderSession(p, from, { sampleRate: SR, tail: 0.5, finish: false });
  expect(out.errors).toEqual([]);
  return out.channels[0] as Float32Array;
};

/** The loudest frequency in a stretch (seconds). */
function pitch(x: Float32Array, from: number, to: number): number {
  const n = 16384;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const a = Math.round(from * SR);
  const len = Math.min(n, Math.round((to - from) * SR));
  for (let i = 0; i < len; i++) re[i] = (x[a + i] as number) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len));
  fft(re, im);
  let best = 1;
  for (let i = 1; i < n / 2; i++)
    if (Math.hypot(re[i] as number, im[i] as number) > Math.hypot(re[best] as number, im[best] as number)) best = i;
  return (best * SR) / n;
}
const rms = (x: Float32Array, from: number, to: number) => {
  let s = 0;
  const a = Math.round(from * SR);
  const b = Math.round(to * SR);
  for (let i = a; i < b; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / (b - a));
};

const sample = (params: Record<string, number> = {}, slices?: number[]): SampleInstrument => ({
  type: 'sample',
  file: 'aud_rec',
  params,
  ...(slices ? { slices } : {}),
});

describe('the Sampler instrument', () => {
  it('plays its file across the keys: at its own pitch on its root key, an octave up twelve keys above', async () => {
    const tone = sample({ end: 33 });
    const out = await render(
      song(tone, [
        { t: 0, d: PPQ, p: 60, v: 100 },
        { t: PPQ * 2, d: PPQ, p: 72, v: 100 },
        { t: PPQ * 4, d: PPQ, p: 53, v: 100 },
      ]),
    );
    expect(Math.abs(pitch(out, 0.05, 0.4) - 440)).toBeLessThan(4);
    expect(Math.abs(pitch(out, 1.05, 1.4) - 880)).toBeLessThan(8);
    expect(Math.abs(pitch(out, 2.05, 2.4) - 440 * 2 ** (-7 / 12))).toBeLessThan(4);
    // let go, it fades in its release: silent well before the next note
    expect(rms(out, 0.8, 0.95)).toBeLessThan(0.001);
    // tuned, and with another root
    const tuned = await render(
      song(sample({ end: 33, tune: 7, fine: 0, root: 48 }), [{ t: 0, d: PPQ, p: 48, v: 100 }]),
    );
    expect(Math.abs(pitch(tuned, 0.05, 0.4) - 440 * 2 ** (7 / 12))).toBeLessThan(5);
  });

  it('loops while a key is held (Classic), and plays to its end whatever the key does (One-shot)', async () => {
    // a third of a second of the tone, looped: still sounding two seconds in
    const looped = await render(
      song(sample({ end: 11, loop: 1, loopStart: 2, loopEnd: 10 }), [{ t: 0, d: PPQ * 5, p: 60, v: 100 }]),
    );
    expect(rms(looped, 2.0, 2.3)).toBeGreaterThan(0.05);
    const once = await render(song(sample({ end: 11 }), [{ t: 0, d: PPQ * 5, p: 60, v: 100 }]));
    expect(rms(once, 1.0, 1.3)).toBeLessThan(1e-4);
    // one-shot: a key barely touched plays the whole stretch
    const shot = await render(song(sample({ mode: 1, end: 33 }), [{ t: 0, d: 20, p: 60, v: 100 }]));
    expect(rms(shot, 0.6, 0.9)).toBeGreaterThan(0.05);
    const gated = await render(song(sample({ mode: 0, end: 33 }), [{ t: 0, d: 20, p: 60, v: 100 }]));
    expect(rms(gated, 0.6, 0.9)).toBeLessThan(0.001);
  });

  it('puts each slice on a key of its own, from First Key up, at its own pitch', async () => {
    const cuts = [1, 1.5, 2, 2.5];
    const sliced = sample({ mode: 2 }, cuts);
    // keys 37 to 40: the four hits, in any order they're asked for
    const out = await render(
      song(sliced, [
        { t: 0, d: 100, p: 39, v: 110 },
        { t: PPQ * 2, d: 100, p: 37, v: 110 },
        { t: PPQ * 4, d: 100, p: 40, v: 110 },
        { t: PPQ * 6, d: 100, p: 36, v: 110 },
      ]),
    );
    expect(Math.abs(pitch(out, 0.0, 0.1) - 3000)).toBeLessThan(30);
    expect(Math.abs(pitch(out, 1.0, 1.1) - 1000)).toBeLessThan(30);
    expect(Math.abs(pitch(out, 2.0, 2.1) - 4000)).toBeLessThan(30);
    // the first key is the stretch before the first cut: the tone
    expect(Math.abs(pitch(out, 3.05, 3.4) - 440)).toBeLessThan(4);
    const spec = buildSampleSampler(sliced, [recording()], SR);
    expect(spec.zones.map((z) => z.lo)).toEqual([36, 37, 38, 39, 40]);
    expect(spec.pitched).toBe(false);
    expect(spec.zones.map((z) => z.left.length)).toEqual([SR, SR / 2, SR / 2, SR / 2, SR / 2]);
    // gated, a slice stops with its key
    expect(buildSampleSampler(sample({ mode: 2, slicePlay: 1 }, cuts), [recording()], SR).pads?.[0]?.play).toBe(
      'gated',
    );
  });

  it('plays backwards, filters and drives, and follows its file’s own rate', async () => {
    // backwards, the last hit comes first (after the quarter second of silence it ended with): 4 kHz
    const back = await render(song(sample({ mode: 1, reverse: 1, start: 34 }), [{ t: 0, d: PPQ, p: 60, v: 100 }]));
    expect(Math.abs(pitch(back, 0.3, 0.45) - 4000)).toBeLessThan(60);
    expect(rms(back, 0.02, 0.2)).toBeLessThan(1e-3);
    const open = await render(song(sample({ mode: 1, start: 33 }), [{ t: 0, d: PPQ, p: 60, v: 100 }]));
    const dark = await render(
      song(sample({ mode: 1, start: 33, filter: 1, cutoff: 300 }), [{ t: 0, d: PPQ, p: 60, v: 100 }]),
    );
    expect(rms(dark, 0.5, 0.6)).toBeLessThan(rms(open, 0.5, 0.6) * 0.3);
    // a file at another rate plays at the same pitch
    const half = new Float32Array(22050 * 2);
    for (let i = 0; i < half.length; i++) half[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 22050);
    const other = await render(song(sample(), [{ t: 0, d: PPQ, p: 60, v: 100 }]), source([half], 22050));
    expect(Math.abs(pitch(other, 0.05, 0.4) - 440)).toBeLessThan(4);
  });

  it('is a new sound to the engine when a setting or a slice moves, and the same one otherwise', () => {
    const a = sample({ mode: 2 }, [1, 2]);
    expect(sampleKey(a)).toBe(sampleKey(sample({ mode: 2, gain: 0 }, [2, 1])));
    expect(sampleKey(a)).not.toBe(sampleKey(sample({ mode: 2 }, [1, 2.1])));
    expect(sampleKey(a)).not.toBe(sampleKey(sample({ mode: 2, tune: 1 }, [1, 2])));
    expect(sampleKeyFile(sampleKey(a))).toBe('aud_rec');
    expect(sampleKeyFile('vsco2/Violin')).toBeNull();
    expect(instrumentSpec(a)).toEqual({ kind: 'sampler', key: sampleKey(a) });
    expect(instrumentSpec({ type: 'sample', file: '' })).toEqual({ kind: 'none' });
    // read from a song: only its own settings, within their ranges; its slices in order
    const p = song({ type: 'sample', file: 'aud_rec', params: { tune: 99, bogus: 3 }, slices: [2, -1, 1, 1.0001] }, []);
    const read = parseProject(JSON.parse(JSON.stringify(p))).tracks[0]?.instrument as SampleInstrument;
    expect(read).toEqual({ type: 'sample', file: 'aud_rec', params: { tune: 24 }, slices: [1, 2] });
    expect(sampleValue(read, 'release')).toBe(80);
    expect(sampleSlices({ slices: evenSlices(0, 2, 4) })).toEqual([0.5, 1, 1.5]);
  });

  it('finds where a recording’s hits begin', () => {
    const hits = sliceAtHits([recording()], SR, 50);
    // the four hits after the tone, each cut just ahead of its click
    expect(hits).toHaveLength(4);
    [1, 1.5, 2, 2.5].forEach((t, i) => {
      expect(hits[i] as number).toBeLessThanOrEqual(t);
      expect(t - (hits[i] as number)).toBeLessThan(0.012);
    });
    // within a stretch, and no more than asked for (the strongest)
    expect(sliceAtHits([recording()], SR, 50, 1.2, 2.2)).toHaveLength(2);
    expect(sliceAtHits([recording()], SR, 50, 0, 3, 2)).toHaveLength(2);
    expect(sliceAtHits([new Float32Array(SR)], SR, 100)).toEqual([]);
  });
});
