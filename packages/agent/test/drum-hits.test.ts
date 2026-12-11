/**
 * A Drum Replacer's Hits to MIDI: the track it makes of the hits (@holo/agent/edits, the studio's
 * button's too), and fx "hits" asking the host for them and adding that track.
 */
import { DRUM_PIECES, newAudioTrack, newPlugin, newRegion, PPQ, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { drumHitsTrack } from '../src/edits/drum-hits.ts';
import { call, lastOps, refused, setup } from './helpers.ts';

/** An audio track with a Drum Replacer on its snare, a region playing from bar 2 and a muted one. */
function drums(): Track {
  const t = { ...newAudioTrack('Drums'), id: 'trk_drums', color: '#aa3344' };
  const replacer = { ...newPlugin('replacer', { piece: DRUM_PIECES.findIndex((p) => p.key === 38) }), id: 'fx_rep' };
  replacer.settings = { kit: 'mine-kit/Studio Kit' };
  t.channel.inserts = [replacer];
  const audio = { file: 'aud_take', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
  t.regions = [
    { ...newRegion(PPQ * 4, PPQ * 8, 'Take'), audio },
    { ...newRegion(PPQ * 20, PPQ * 4, 'Muted'), audio, muted: true },
  ];
  return t;
}

describe('the track Hits to MIDI makes', () => {
  it("is the replacer's piece, a sixteenth at each hit, over the audible regions, playing its kit", () => {
    const t = drums();
    const plugin = t.channel.inserts[0];
    if (!plugin) throw new Error('no replacer');
    const made = drumHitsTrack(
      [t],
      t,
      plugin,
      [
        { tick: PPQ * 6.5, velocity: 90 },
        { tick: PPQ * 4, velocity: 120 },
      ],
      { kind: 'pack', key: 'mine-kit/Studio Kit' },
    );
    expect(made?.index).toBe(1);
    expect(made?.track).toMatchObject({
      name: 'Drums Hits',
      color: '#aa3344',
      instrument: { type: 'sampler', pack: 'mine-kit', name: 'Studio Kit' },
    });
    // one region over the audible one only (the muted one isn't heard), notes in order
    expect(made?.track.regions).toHaveLength(1);
    expect(made?.track.regions[0]).toMatchObject({ name: 'Drums hits', start: PPQ * 4, length: PPQ * 8 });
    expect(made?.track.regions[0]?.notes).toEqual([
      { t: 0, d: PPQ / 4, p: 38, v: 120 },
      { t: PPQ * 2.5, d: PPQ / 4, p: 38, v: 90 },
    ]);
    // a drum machine's kit; nothing heard, or nothing audible
    expect(
      drumHitsTrack([t], t, plugin, [{ tick: 0, velocity: 1 }], { kind: 'synth', preset: 'Analog Machine' })?.track
        .instrument,
    ).toEqual({
      type: 'synth',
      preset: 'Analog Machine',
    });
    expect(drumHitsTrack([t], t, plugin, [], { kind: 'synth', preset: 'Drum Synth' })).toBeNull();
    const silent = { ...t, regions: t.regions.map((r) => ({ ...r, muted: true })) };
    expect(
      drumHitsTrack([silent], silent, plugin, [{ tick: 0, velocity: 1 }], { kind: 'synth', preset: 'Drum Synth' }),
    ).toBeNull();
  });
});

describe('fx "hits"', () => {
  it("asks the host for the replacer's hits and adds their track under the drums, one step", async () => {
    const api = setup({
      drumHits: {
        'trk_drums/fx_rep': {
          hits: [
            [PPQ * 4, 100],
            [PPQ * 5, 64],
          ],
          kit: { kind: 'synth', preset: 'Analog Machine' },
        },
      },
    });
    api.project.tracks.push(drums());
    const said = await call(api, 'fx', { action: 'hits', target: 'Drums', plugin: 'replacer' });
    expect(said.text).toContain('2 hits on a new track, Drums Hits, under Drums');
    const [op] = lastOps(api);
    expect(op).toMatchObject({
      op: 'addTrack',
      index: api.project.tracks.findIndex((t) => t.id === 'trk_drums') + 1,
      track: { name: 'Drums Hits', instrument: { type: 'synth', preset: 'Analog Machine' } },
    });
  });

  it('says so when nothing is heard, and refuses what has no replacer or no recording playing', async () => {
    const api = setup({ drumHits: { 'trk_drums/fx_rep': { hits: [], kit: { kind: 'synth', preset: 'Drum Synth' } } } });
    api.project.tracks.push(drums());
    expect((await call(api, 'fx', { action: 'hits', target: 'Drums', plugin: 'replacer' })).text).toContain(
      'No hits heard on Drums',
    );
    expect(await refused(api, 'fx', { action: 'hits', target: 'Strings', plugin: 'replacer' })).toContain(
      "Strings isn't one",
    );
    expect(await refused(api, 'fx', { action: 'hits', target: 'Drums', plugin: 'compressor' })).toContain(
      'has no Drum Replacer "compressor"',
    );
    const t = api.project.tracks.find((x) => x.id === 'trk_drums');
    if (t) t.regions = t.regions.map((r) => ({ ...r, muted: true }));
    expect(await refused(api, 'fx', { action: 'hits', target: 'Drums', plugin: 'replacer' })).toContain(
      'has no recording playing',
    );
  });
});
