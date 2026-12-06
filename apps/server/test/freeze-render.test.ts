import { FREEZE_TAIL, freezeCopy, trimSilence } from '@holo/agent/edits';
import { decodeWav, encodeWav, type RenderSource, renderSession } from '@holo/engine';
import {
  applyOps,
  freezeKey,
  frozenState,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  performed,
  playedEnd,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';

// A frozen track (its instrument, MIDI effects and plugins rendered once, the way the host freezes it)
// plays back through its mixer exactly as it played live: the whole mix is the same to the number,
// whatever stays live after the plugins (fader, pan and their automation, sends, a mute) and however the
// song is played out (repeats). One edited since plays live; a loop plays its frozen tracks live.

const SR = 48000;
const BAR = PPQ * 4;

/** A song of synths (no packs): a pad through two plugins with one automated, a bass ducked by a kick, sends to a reverb bus, a limiter on the master. */
function song(): Project {
  const p = newProject('Freeze');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.master.inserts = [newPlugin('limiter')];
  const reverb = p.buses[0];
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
  pad.regions = [
    {
      ...newRegion(0, BAR * 4),
      notes: [0, 1, 2, 3].flatMap((b) => [60, 64, 67].map((k) => ({ t: b * BAR, d: BAR, p: k + b, v: 80 + b * 5 }))),
    },
  ];
  const chorus = newPlugin('chorus');
  const eq = newPlugin('eq', { b2Gain: 2 });
  pad.channel.inserts = [chorus, eq];
  pad.channel.volume = -6;
  pad.channel.pan = -0.3;
  pad.channel.sends = reverb ? [{ bus: reverb.id, level: -10, pre: false }] : [];
  pad.channel.automation = [
    // the plugin's automation: in the render
    {
      param: `fx:${eq.id}:b2Gain`,
      points: [
        [0, -6],
        [BAR * 4, 6],
      ],
      mode: 'read',
    },
    // the fader's and the balance's: live
    {
      param: 'volume',
      points: [
        [0, -12],
        [BAR * 4, -3],
      ],
      mode: 'read',
      curve: 'smooth',
    },
    {
      param: 'pan',
      points: [
        [0, -0.5],
        [BAR * 4, 0.5],
      ],
      mode: 'read',
    },
  ];
  const kick = newTrack('Kick', { type: 'synth', preset: 'Drum Synth' });
  kick.regions = [
    {
      ...newRegion(0, BAR * 4),
      notes: Array.from({ length: 16 }, (_, i) => ({ t: i * PPQ, d: PPQ / 2, p: 36, v: 110 })),
    },
  ];
  const bass = newTrack('Bass', { type: 'synth', preset: 'Fat Mono' });
  bass.regions = [
    {
      ...newRegion(0, BAR * 4),
      notes: Array.from({ length: 8 }, (_, i) => ({ t: i * PPQ * 2, d: PPQ * 2, p: 36 + (i % 4) * 2, v: 100 })),
    },
  ];
  // the bass's compressor listens to the kick (a side chain)
  bass.channel.inserts = [
    { ...newPlugin('compressor', { threshold: -30, ratio: 8 }), settings: { sidechain: kick.id } },
  ];
  bass.channel.sends = reverb ? [{ bus: reverb.id, level: -18, pre: true }] : [];
  p.tracks = [pad, kick, bass];
  return p;
}

/** The song's files, as a source of renders (no packs: synths only). */
function source(files: Map<string, Uint8Array>): RenderSource {
  const none = () => Promise.reject(new Error('no packs here'));
  return {
    instrument: none,
    sample: none,
    impulse: none,
    audio: async (id) => {
      const bytes = files.get(id);
      if (!bytes) throw new Error(`Missing audio file ${id}`);
      return bytes;
    },
  };
}

async function render(p: Project, files: Map<string, Uint8Array>): Promise<Float32Array[]> {
  const out = await renderSession(p, source(files), { sampleRate: SR, tail: 3 });
  if (out.errors.length) throw new Error(out.errors.join('; '));
  return out.channels;
}

/** Frozen as the host freezes it: the track's render (freezeCopy), kept as a float WAV, and the op that freezes it. */
async function freeze(p: Project, name: string, files: Map<string, Uint8Array>): Promise<Project> {
  const t = p.tracks.find((x) => x.name === name) as Track;
  const job = freezeCopy(p, t.id);
  const out = await renderSession(job.song, source(files), {
    sampleRate: SR,
    from: 0,
    to: job.to,
    tail: job.tail,
    finish: false,
    loop: false,
  });
  if (out.errors.length) throw new Error(out.errors.join('; '));
  const channels = trimSilence(out.channels);
  const id = `aud_fz${files.size}`;
  files.set(id, encodeWav(channels, SR, 'float32'));
  const key = freezeKey(p, t.id) as string;
  const seconds = (channels[0] as Float32Array).length / SR;
  return applyOps(p, [
    {
      op: 'setFrozen',
      track: t.id,
      frozen: { file: id, key, rate: SR },
      file: { id, name: `${name} (frozen).wav`, seconds, rate: SR, channels: channels.length },
    },
  ]);
}

const same = (a: Float32Array[], b: Float32Array[]) =>
  a.length === b.length &&
  a.every((c, i) => {
    const d = b[i] as Float32Array;
    return (
      c.length === d.length &&
      Buffer.from(c.buffer, c.byteOffset, c.byteLength).equals(Buffer.from(d.buffer, d.byteOffset, d.byteLength))
    );
  });
const peak = (c: Float32Array) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('a frozen track', () => {
  it('plays back exactly as it played live: its plugins and their automation in the render, its fader, balance and sends live', async () => {
    const p = song();
    const files = new Map<string, Uint8Array>();
    const live = await render(p, files);
    const frozen = await freeze(p, 'Pad', files);
    const pad = frozen.tracks[0] as Track;
    expect(frozenState(frozen, pad.id)).toBe('fresh');
    // it plays its render: an audio track with no instrument or plugins, its mixer as it was
    const heard = performed(frozen).tracks[0] as Track;
    expect(heard.kind).toBe('audio');
    expect(heard.channel.inserts).toEqual([]);
    expect(heard.channel.automation?.map((l) => l.param)).toEqual(['volume', 'pan']);
    expect(heard.channel.sends).toEqual(pad.channel.sends);
    // and the mix is the same, to the number, the whole way (its tail past the music doesn't lengthen it)
    expect(playedEnd(frozen)).toBe(playedEnd(p));
    expect(same(await render(frozen, files), live)).toBe(true);
    expect(peak(live[0] as Float32Array)).toBeGreaterThan(0.05);
  }, 60_000);

  it('is the same with a side chain, either way: the track that listens frozen, or the one it listens to', async () => {
    const p = song();
    const files = new Map<string, Uint8Array>();
    const live = await render(p, files);
    // the bass, which listens to the kick: its render has the kick playing, unheard
    const bassFrozen = await freeze(p, 'Bass', files);
    expect(same(await render(bassFrozen, files), live)).toBe(true);
    // the kick, which the bass listens to: still heard by it (the same id), and the kick has no delay of its own
    const kickFrozen = await freeze(p, 'Kick', files);
    expect(same(await render(kickFrozen, files), live)).toBe(true);
    // both
    const both = await freeze(kickFrozen, 'Bass', files);
    expect(same(await render(both, files), live)).toBe(true);
  }, 120_000);

  it('is the same muted (its sends before the fader still sound), and with another track soloed', async () => {
    const files = new Map<string, Uint8Array>();
    const p = song();
    const bass = p.tracks[2] as Track;
    const muted = applyOps(p, [{ op: 'updateChannel', target: bass.id, patch: { mute: true } }]);
    expect(same(await render(await freeze(muted, 'Bass', files), files), await render(muted, files))).toBe(true);
    const soloed = applyOps(p, [{ op: 'updateChannel', target: (p.tracks[0] as Track).id, patch: { solo: true } }]);
    expect(same(await render(await freeze(soloed, 'Bass', files), files), await render(soloed, files))).toBe(true);
  }, 120_000);

  it('is the same in a song with repeats: it plays the song as it is heard', async () => {
    const files = new Map<string, Uint8Array>();
    const p: Project = {
      ...song(),
      form: [
        { tick: BAR * 1, k: 'start' },
        { tick: BAR * 3, k: 'end' },
      ],
    };
    const live = await render(p, files);
    // (bars 2 and 3 play twice: longer than as written)
    expect((live[0] as Float32Array).length).toBeGreaterThan(Math.round(SR * (8 + 3)));
    const frozen = await freeze(p, 'Pad', files);
    expect(same(await render(frozen, files), live)).toBe(true);
  }, 60_000);

  it('plays live once it has been edited, and plays its render again once that edit is undone', async () => {
    const files = new Map<string, Uint8Array>();
    const p = song();
    const frozen = await freeze(p, 'Pad', files);
    const pad = frozen.tracks[0] as Track;
    const region = pad.regions[0] as Track['regions'][number];
    const edited = applyOps(frozen, [
      { op: 'setNotes', track: pad.id, region: region.id, notes: region.notes.map((n) => ({ ...n, v: 60 })) },
    ]);
    expect(frozenState(edited, pad.id)).toBe('stale');
    expect((performed(edited).tracks[0] as Track).kind).toBe('instrument');
    // the edited song as it plays live
    const thawedEdit = applyOps(edited, [{ op: 'setFrozen', track: pad.id, frozen: null }]);
    expect(same(await render(edited, files), await render(thawedEdit, files))).toBe(true);
    // a rename, a colour: still its render
    const renamed = applyOps(frozen, [
      { op: 'updateTrack', track: pad.id, patch: { name: 'Pad 2', color: '#ff0000' } },
    ]);
    expect(frozenState(renamed, pad.id)).toBe('fresh');
  }, 60_000);

  it('plays live in a loop (a loop’s tails ring around into its start)', async () => {
    const files = new Map<string, Uint8Array>();
    const p: Project = { ...song(), loop: { start: 0, end: BAR * 4, tail: 2 } };
    const live = await renderSession(p, source(files), { sampleRate: SR });
    const frozen = await freeze(p, 'Pad', files);
    const looped = await renderSession(frozen, source(files), { sampleRate: SR });
    expect(same(looped.channels, live.channels)).toBe(true);
  }, 60_000);

  it('is heard: one changed number in its render changes the mix (the test of the test)', async () => {
    const files = new Map<string, Uint8Array>();
    const p = song();
    const live = await render(p, files);
    const frozen = await freeze(p, 'Pad', files);
    const wav = decodeWav(files.get('aud_fz0') as Uint8Array);
    const left = wav.channels[0] as Float32Array;
    left[SR] = (left[SR] as number) + 0.01;
    files.set('aud_fz0', encodeWav(wav.channels, SR, 'float32'));
    expect(same(await render(frozen, files), live)).toBe(false);
  }, 60_000);

  it('can’t be forged: the op refuses a key that isn’t the track’s, and a patch can’t freeze it', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const file = { id: 'aud_x', name: 'x.wav', seconds: 1, rate: SR, channels: 2 };
    expect(() =>
      applyOps(p, [{ op: 'setFrozen', track: pad.id, frozen: { file: 'aud_x', key: 'nope', rate: SR }, file }]),
    ).toThrow(/changed since/);
    const patched = applyOps(p, [
      {
        op: 'updateTrack',
        track: pad.id,
        patch: { frozen: { file: 'aud_x', key: 'k', rate: SR } } as unknown as { name: string },
      },
    ]);
    expect((patched.tracks[0] as Track).frozen).toBeUndefined();
  });

  it('renders as long as its tail lasts, at most the tail after the music', async () => {
    const files = new Map<string, Uint8Array>();
    const frozen = await freeze(song(), 'Pad', files);
    const wav = decodeWav(files.get('aud_fz0') as Uint8Array);
    const music = (playedEnd(frozen) / PPQ) * 0.5;
    expect(wav.channels[0]?.length ?? 0).toBeGreaterThan(Math.round(SR * music));
    expect(wav.channels[0]?.length ?? 0).toBeLessThanOrEqual(Math.round(SR * (music + FREEZE_TAIL)) + 4096);
  }, 60_000);
});
