/** Listen's A/B and streaming level: what the engine is given to play, the song left as it is. */
import { compileGraph, compileTempo, type RenderSource, renderSession } from '@holo/engine';
import { newAudioTrack, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { listeningCopy } from '../src/audio/listening.ts';

/** A mix (Keys through a reverb, a limiter on the master) and a reference track, muted, with an EQ on it. */
function song(): { p: Project; ref: string } {
  const p = newProject('A/B');
  p.master.inserts = [newPlugin('limiter')];
  const ref = { ...newAudioTrack('Reference'), id: 'trk_ref' };
  const r = newRegion(0, 3840 * 8, 'Released song');
  r.audio = { file: 'aud_ref', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
  ref.regions = [r];
  ref.channel.mute = true;
  ref.channel.volume = -9;
  ref.channel.inserts = [newPlugin('eq')];
  p.tracks.push(ref);
  return { p, ref: ref.id };
}

const graphOf = (p: Project) => compileGraph(p, (id) => (id === 'master' ? 0 : 1), compileTempo(p, 48000));

describe('Listen’s A/B', () => {
  it('plays the reference alone, unmuted, at its level, past the master’s plugins (B)', () => {
    const { p, ref } = song();
    const before = JSON.stringify(p);
    const b = listeningCopy(p, { reference: ref, refGain: -4.5, mixGain: 0 });
    const t = b.tracks.find((x) => x.id === ref);
    expect(t?.channel).toMatchObject({ mute: false, solo: true, volume: -4.5, pan: 0, inserts: [], sends: [] });
    expect(b.master.inserts.every((x) => x.bypass)).toBe(true);
    expect(b.master.volume).toBe(0);
    const g = graphOf(b);
    expect(g.soloed?.filter((id) => !id.startsWith('bus_'))).toEqual([ref]);
    // the song itself is as it was
    expect(JSON.stringify(p)).toBe(before);
  });

  it('plays the mix with its master’s fader turned by the streaming level (A), and as it is without', () => {
    const { p } = song();
    expect(listeningCopy(p, null)).toBe(p);
    expect(listeningCopy(p, { reference: null, refGain: 0, mixGain: 0 })).toBe(p);
    const a = listeningCopy(p, { reference: null, refGain: 0, mixGain: -4.2 });
    expect(a.master.volume).toBeCloseTo(p.master.volume - 4.2, 6);
    expect(a.master.inserts).toEqual(p.master.inserts);
    expect(a.tracks).toBe(p.tracks);
  });

  it('leaves the mix as it is for a reference that isn’t in the song', () => {
    const { p } = song();
    expect(listeningCopy(p, { reference: 'trk_gone', refGain: 0, mixGain: 0 })).toBe(p);
  });

  it('sounds as the reference alone at its level, the master’s plugins out of the way', async () => {
    // a "reference" that's a synth (no files to read), muted in the mix; a hard limiter on the master
    const p = newProject('A/B render');
    p.tempo = [{ tick: 0, bpm: 120 }];
    p.master.inserts = [
      { ...newPlugin('limiter'), params: { gain: 18, ceiling: -12, release: 50, lookahead: 3, knee: 0 } },
    ];
    const mix = newTrack('Mix', { type: 'synth', preset: 'Soft Keys' });
    mix.regions = [{ ...newRegion(0, PPQ * 8), notes: [{ t: 0, d: PPQ * 8, p: 48, v: 100 }] }];
    const ref = { ...newTrack('Ref', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_ref2' };
    ref.regions = [{ ...newRegion(0, PPQ * 8), notes: [{ t: 0, d: PPQ * 8, p: 69, v: 100 }] }];
    ref.channel.mute = true;
    p.tracks = [mix, ref];
    p.buses = [];
    const source: RenderSource = {
      instrument: async () => {
        throw new Error('no packs');
      },
      sample: async () => new Uint8Array(),
      audio: async () => new Uint8Array(),
      impulse: async () => new Uint8Array(),
    };
    const opts = { sampleRate: 48000, to: PPQ * 8, tail: 0, finish: false, loop: false } as const;
    const b = await renderSession(listeningCopy(p, { reference: ref.id, refGain: -6, mixGain: 0 }), source, opts);
    // the reference alone, unmuted, at −6 dB, nothing on the master
    const alone: Project = {
      ...p,
      master: { ...p.master, inserts: [] },
      tracks: [{ ...ref, channel: { ...ref.channel, mute: false, volume: -6 } }],
    };
    const want = await renderSession(alone, source, opts);
    let worst = 0;
    let peak = 0;
    const [l, w] = [b.channels[0] as Float32Array, want.channels[0] as Float32Array];
    for (let i = 0; i < w.length; i++) {
      worst = Math.max(worst, Math.abs((l[i] as number) - (w[i] as number)));
      peak = Math.max(peak, Math.abs(w[i] as number));
    }
    expect(peak).toBeGreaterThan(0.01);
    expect(worst / peak).toBeLessThan(1e-4);
  }, 30_000);
});
