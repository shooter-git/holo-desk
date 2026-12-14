import { tempoOps, withTempoAt, withTempoUpToDate } from '@holo/agent/edits';
import { compileTempo, frameToTick, type RenderSource, renderSession } from '@holo/engine';
import { applyOps, newProject, newRegion, newTrack, PPQ, type Project, tickToSeconds } from '@holo/session';
import { describe, expect, it } from 'vitest';

// A gradual change of tempo plays as its steps say, wherever the song is played: in a bounce (the
// engine's render), on the live clock (the studio's playhead) and in the song's own arithmetic of
// seconds. A song with no ramps plays exactly as before.

const SR = 48000;
const BAR = PPQ * 4;

/** A note at the start of bar 6, after a 4-bar rit. from 120 to 60 (bars 1 to 5) when asked. */
function song(ramp: boolean): Project {
  const p = newProject('Rit.');
  const keys = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
  keys.regions = [{ ...newRegion(0, BAR * 6), notes: [{ t: BAR * 5, d: PPQ, p: 72, v: 110 }] }];
  p.tracks = [keys];
  if (!ramp) return p;
  const written = [
    ...withTempoAt(p, BAR, { ramp: { end: BAR * 5, to: 60 }, text: 'rit.' }),
    { tick: BAR * 5, bpm: 60 },
  ];
  return applyOps(p, tempoOps(p, written));
}

const none = () => Promise.reject(new Error('no packs here'));
const source: RenderSource = { instrument: none, sample: none, impulse: none, audio: none };

async function render(p: Project): Promise<Float32Array[]> {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 1, finish: false });
  if (out.errors.length) throw new Error(out.errors.join('; '));
  return out.channels;
}

/** Where the render first makes a sound, in seconds. */
function onset(channels: Float32Array[]): number {
  const left = channels[0] as Float32Array;
  const at = left.findIndex((v) => Math.abs(v) > 1e-4);
  return at / SR;
}

describe('a rit.', () => {
  it('arrives where its steps say: in a bounce, on the live clock and in seconds', async () => {
    const p = song(true);
    const when = tickToSeconds(p.tempo, BAR * 5);
    // slower than at 120 throughout (2 s a bar), faster than at 60 (4 s a bar)
    expect(when).toBeGreaterThan(2 + 4 * 2);
    expect(when).toBeLessThan(2 + 4 * 4);
    expect(onset(await render(p))).toBeCloseTo(when, 2);
    expect(frameToTick(compileTempo(p, SR), Math.round(when * SR))).toBeCloseTo(BAR * 5, 0);
  }, 60_000);

  it('a song without one renders to the byte as before', async () => {
    const p = song(false);
    expect(withTempoUpToDate(p)).toBe(p);
    const stepped = applyOps(p, tempoOps(p, withTempoAt(p, BAR, { bpm: 100 })));
    expect(stepped.tempo).toEqual([
      { tick: 0, bpm: 120 },
      { tick: BAR, bpm: 100 },
    ]);
    const plain = {
      ...p,
      tempo: [
        { tick: 0, bpm: 120 },
        { tick: BAR, bpm: 100 },
      ],
    };
    const [a, b] = await Promise.all([render(stepped), render(plain)]);
    expect(a.length).toBe(b.length);
    for (const [i, ch] of a.entries())
      expect(Buffer.from(ch.buffer).equals(Buffer.from((b[i] as Float32Array).buffer))).toBe(true);
  }, 60_000);
});
