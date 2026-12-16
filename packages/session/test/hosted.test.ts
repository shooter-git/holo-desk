import { describe, expect, it } from 'vitest';
import {
  applyOps,
  automationTargets,
  decodeState,
  encodeState,
  freezeHosted,
  freezeKey,
  freezeRefusal,
  type HostedPlugin,
  hostedPlugins,
  instrumentKey,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  performed,
  playedEnd,
  stateFiles,
  type Track,
  withRenders,
} from '../src/index.ts';

// Installed plugins in a song: who each is, its state (a file of the song's), where it plays; what a
// song plays where one can't (its track's render, else nothing; an insert left out).

const BAR = PPQ * 4;
const SHA = 'a'.repeat(64);

const synth: HostedPlugin = {
  plugin: {
    format: 'vst3',
    uid: 'ABCDEF0123456789ABCDEF0123456789',
    name: 'A Synth',
    vendor: 'Someone',
    version: '1.2',
    kind: 'instrument',
  },
  state: { file: 'pst_one', sha256: SHA, bytes: 1234 },
  host: 'hst_0123456789abcdef',
  hostName: 'The studio computer',
  params: { '3': 'Cutoff' },
};

function song(): Project {
  const p = newProject('Plugins');
  const lead = newTrack('Lead', { type: 'plugin', ...synth });
  lead.id = 'trk_lead';
  lead.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  lead.channel.inserts = [
    {
      ...newPlugin('eq'),
    },
    {
      id: 'fx_verb',
      type: 'hosted',
      bypass: false,
      params: {},
      hosted: {
        ...synth,
        plugin: { ...synth.plugin, uid: 'clap.reverb', format: 'clap', name: 'A Reverb', kind: 'effect' },
        state: undefined,
      },
    },
  ];
  const keys = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
  keys.id = 'trk_keys';
  keys.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 64, v: 90 }] }];
  p.tracks = [lead, keys];
  p.master.inserts = [
    { id: 'fx_lim', type: 'hosted', bypass: false, params: {}, hosted: { ...synth, state: undefined } },
  ];
  return p;
}

describe('an installed plugin in a song', () => {
  it('is read back as it was written, and junk in its place isn’t taken', () => {
    const p = song();
    const back = parseProject(JSON.parse(JSON.stringify(p)));
    expect(back.tracks[0]?.instrument).toEqual(p.tracks[0]?.instrument);
    expect(back.tracks[0]?.channel.inserts[1]).toEqual(p.tracks[0]?.channel.inserts[1]);
    const bad = JSON.parse(JSON.stringify(p));
    bad.tracks[0].instrument = { type: 'plugin', plugin: { format: 'NOT A FORMAT', uid: 'x' } };
    expect(parseProject(bad).tracks[0]?.instrument).toEqual({ type: 'none' });
    bad.tracks[0].channel.inserts[1].hosted = { plugin: {} };
    expect(() => parseProject(bad)).toThrow(/which plugin/);
  });

  it('is listed with the key HO[LO] Engine knows it by, and its state file goes with the song', () => {
    const p = song();
    const all = hostedPlugins(p);
    expect(all.map((h) => [h.key, h.slot])).toEqual([
      [instrumentKey('trk_lead'), 'instrument'],
      ['fx_verb', 'insert'],
      ['fx_lim', 'insert'],
    ]);
    expect(stateFiles(p)).toEqual(['pst_one']);
  });

  it('gives its named parameters lanes', () => {
    const p = song();
    const t = p.tracks[0] as Track;
    const params = automationTargets(p, t.channel).map((x) => x.param);
    expect(params).toContain('inst:3');
  });

  it('is in its track’s freeze key by what makes its sound: its state, not where it plays', () => {
    const p = song();
    const key = freezeKey(p, 'trk_lead');
    const moved = applyOps(p, [
      {
        op: 'updateTrack',
        track: 'trk_lead',
        patch: {
          instrument: {
            ...(p.tracks[0] as Track).instrument,
            host: 'hst_ffffffffffffffff',
            hostName: 'Elsewhere',
          } as Track['instrument'],
        },
      },
    ]);
    expect(freezeKey(moved, 'trk_lead')).toBe(key);
    const changed = applyOps(p, [
      {
        op: 'updateTrack',
        track: 'trk_lead',
        patch: {
          instrument: {
            ...(p.tracks[0] as Track).instrument,
            state: { file: 'pst_two', sha256: 'b'.repeat(64), bytes: 9 },
          } as Track['instrument'],
        },
      },
    ]);
    expect(freezeKey(changed, 'trk_lead')).not.toBe(key);
  });
});

describe('a song where its plugins can’t play', () => {
  it('plays a plugin track’s render (even one out of date), and leaves out what has none', () => {
    const p = song();
    // nothing plays here: the lead has no render, so it isn't heard; its plugins are left out everywhere
    const none = performed(p);
    expect(none.tracks.map((t) => t.id)).toEqual(['trk_keys']);
    expect(none.master.inserts).toEqual([]);
    // a render, then the lead edited since: still its render, out of date
    const frozen = applyOps(p, [
      {
        op: 'setFrozen',
        track: 'trk_lead',
        frozen: { file: 'aud_r', key: freezeKey(p, 'trk_lead') as string, rate: 48000 },
        file: { id: 'aud_r', name: 'r.wav', seconds: 4, rate: 48000, channels: 2 },
      },
    ]);
    const edited = applyOps(frozen, [{ op: 'updateTrack', track: 'trk_lead', patch: { name: 'Lead 2' } }]);
    const heard = performed(edited).tracks.find((t) => t.id === 'trk_lead') as Track;
    expect(heard.kind).toBe('audio');
    expect(heard.regions[0]?.audio?.file).toBe('aud_r');
  });

  it('is as long there as anywhere: its plugin tracks count, wherever they play', () => {
    // (the lead's notes run four bars, the keys' one: measured where nothing plays the lead, as the
    // server measures a freeze it hands to the lead's plugin host)
    const p = song();
    const lead = p.tracks[0] as Track;
    lead.regions = [{ ...newRegion(0, BAR * 4), notes: [{ t: BAR * 3, d: PPQ, p: 60, v: 90 }] }];
    expect(playedEnd(p)).toBe(BAR * 4);
  });

  it('plays it live where this computer plays it, its other plugins left out where they can’t', () => {
    const p = song();
    const here = (h: HostedPlugin) => h.plugin.format === 'vst3';
    const out = performed(p, here);
    const lead = out.tracks.find((t) => t.id === 'trk_lead') as Track;
    expect(lead.instrument.type).toBe('plugin');
    expect(lead.channel.inserts.map((i) => i.id)).not.toContain('fx_verb');
    expect(out.master.inserts.map((i) => i.id)).toEqual(['fx_lim']);
    // the same answer for the same question: nothing is made again
    expect(performed(p, here)).toBe(out);
  });
});

describe('a state file', () => {
  it('carries the plugin’s own bytes whole, and what to set again after them', () => {
    const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 255);
    const file = encodeState(
      { format: 'clap', uid: 'x', name: 'X', saved: '2026-12-16T00:00:00Z', params: [3, 0.25] },
      bytes,
    );
    const back = decodeState(file);
    expect(back?.header.params).toEqual([3, 0.25]);
    expect([...(back?.state ?? [])]).toEqual([...bytes]);
    expect(decodeState(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('freezing a track that plays through installed plugins', () => {
  const here = (h: HostedPlugin) => h.host === synth.host;

  it('is only for a renderer that loads them (HO[LO] Engine on their computer), and says where they are', () => {
    const p = song();
    expect(freezeHosted(p, 'trk_lead').map((h) => h.plugin.name)).toEqual(['A Synth', 'A Reverb']);
    expect(freezeHosted(p, 'trk_keys')).toEqual([]);
    // (the host's own renders load none: it says which computer can)
    expect(freezeRefusal(p, 'trk_lead')).toMatch(/A Synth plays on The studio computer/);
    expect(freezeRefusal(p, 'trk_lead', here)).toBeNull();
    expect(freezeRefusal(p, 'trk_keys')).toBeNull();
  });

  it('isn’t for tracks sharing one plugin (a render of one would leave the others out)', () => {
    const p = song();
    const part = newTrack('Part 2', { type: 'plugin-of', track: 'trk_lead', channel: 2 });
    part.id = 'trk_part';
    part.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 67, v: 90 }] }];
    p.tracks.push(part);
    expect(freezeRefusal(p, 'trk_part', here)).toMatch(/plays Lead's plugin/);
    expect(freezeRefusal(p, 'trk_lead', here)).toMatch(/Part 2 plays Lead's plugin too/);
  });
});

describe('a song for a renderer that loads no plugins (a creation’s)', () => {
  it('plays a plugin track’s render, leaves bus plugins out, and names the tracks to freeze first', () => {
    const p = song();
    // not frozen yet: named
    expect(withRenders(p).stale).toEqual(['Lead']);
    // frozen, current: an audio track of its render, its plugins gone, its fader kept
    p.files = [{ id: 'aud_render', name: 'Lead (frozen).wav', seconds: 2.5, rate: 48000, channels: 2 }];
    const lead = p.tracks[0] as Track;
    lead.channel.volume = -6;
    lead.frozen = { file: 'aud_render', key: freezeKey(p, 'trk_lead') ?? '', rate: 48000 };
    const r = withRenders(p);
    expect(r.stale).toEqual([]);
    expect(r.form).toBe(false);
    const out = r.project.tracks[0] as Track;
    expect(out.kind).toBe('audio');
    expect(out.instrument).toEqual({ type: 'none' });
    expect(out.channel.inserts).toEqual([]);
    expect(out.channel.volume).toBe(-6);
    expect(out.regions[0]?.audio?.file).toBe('aud_render');
    expect(r.project.master.inserts.some((x) => x.type === 'hosted')).toBe(false);
    expect(r.left).toEqual(['A Synth on the master']);
    // other tracks as they are
    expect(r.project.tracks[1]).toBe(p.tracks[1]);
  });
});
