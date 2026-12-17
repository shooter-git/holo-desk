import { describe, expect, it } from 'vitest';
import {
  applyOps,
  bounceNeeds,
  bounceRefusal,
  bounceWith,
  describeInstrument,
  freezeKey,
  freezeRefusal,
  frozenState,
  keySources,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  performed,
  playedEnd,
  projectEnd,
  type Track,
  thawed,
} from '../src/index.ts';

// A frozen track's key names what its render plays, and nothing else: the same song read back from
// its file gives the same key; what's only seen (a name, a colour, a note's spelling) or stays live (its
// fader, pan, sends, mute, mixer automation) leaves it fresh; what sounds through its plugins, or the
// song's time, makes it stale.

const BAR = PPQ * 4;

function song(): Project {
  const p = newProject('Keys');
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
  pad.regions = [{ ...newRegion(0, BAR * 2), notes: [{ t: 0, d: BAR, p: 60, v: 90, n: { sp: [0, 0, 0] } }] }];
  pad.channel.inserts = [newPlugin('chorus')];
  const kick = newTrack('Kick', { type: 'synth', preset: 'Drum Synth' });
  kick.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 36, v: 100 }] }];
  const bass = newTrack('Bass', { type: 'synth', preset: 'Fat Mono' });
  bass.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 36, v: 100 }] }];
  bass.channel.inserts = [{ ...newPlugin('compressor'), settings: { sidechain: kick.id } }];
  p.tracks = [pad, kick, bass];
  return p;
}

const frozenAs = (p: Project, t: Track): Project =>
  applyOps(p, [
    {
      op: 'setFrozen',
      track: t.id,
      frozen: { file: 'aud_f', key: freezeKey(p, t.id) as string, rate: 48000 },
      file: { id: 'aud_f', name: 'f.wav', seconds: 10, rate: 48000, channels: 2 },
    },
  ]);

describe('a frozen track’s key', () => {
  it('is the same for the song read back from its file, whatever order its values were set in', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const key = freezeKey(p, pad.id);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(freezeKey(parseProject(JSON.parse(JSON.stringify(p))), pad.id)).toBe(key);
    // the same plugin, its values set in another order
    const chorus = pad.channel.inserts[0] as Track['channel']['inserts'][number];
    const reordered = Object.fromEntries(Object.entries(chorus.params).reverse());
    const q = applyOps(p, [{ op: 'updatePlugin', target: pad.id, plugin: chorus.id, patch: { params: reordered } }]);
    expect(freezeKey(q, pad.id)).toBe(key);
  });

  it('stays fresh for what’s only seen, or stays live after the plugins', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const f = frozenAs(p, pad);
    expect(frozenState(f, pad.id)).toBe('fresh');
    const seen = applyOps(f, [
      { op: 'updateTrack', track: pad.id, patch: { name: 'Lush', color: '#123456' } },
      {
        op: 'updateRegion',
        track: pad.id,
        region: (pad.regions[0] as Track['regions'][number]).id,
        patch: { name: 'Verse' },
      },
      { op: 'updateChannel', target: pad.id, patch: { volume: -9, pan: 0.4, mute: true } },
      { op: 'setAutomation', target: pad.id, param: 'volume', points: [[0, -3]] },
    ]);
    expect(frozenState(seen, pad.id)).toBe('fresh');
  });

  it('goes stale for what sounds: notes, the instrument, a plugin, the song’s time, a track listened to, the rate', () => {
    const p = song();
    const [pad, kick, bass] = p.tracks as [Track, Track, Track];
    const f = frozenAs(frozenAs(p, pad), bass);
    const region = (pad.regions[0] as Track['regions'][number]).id;
    const stale = (ops: Parameters<typeof applyOps>[1], who = pad.id) => frozenState(applyOps(f, ops), who);
    expect(stale([{ op: 'setNotes', track: pad.id, region, notes: [{ t: 0, d: BAR, p: 62, v: 90 }] }])).toBe('stale');
    expect(
      stale([{ op: 'updateTrack', track: pad.id, patch: { instrument: { type: 'synth', preset: 'Soft Keys' } } }]),
    ).toBe('stale');
    expect(stale([{ op: 'addPlugin', target: pad.id, slot: 'inserts', plugin: newPlugin('eq') }])).toBe('stale');
    expect(stale([{ op: 'setProject', patch: { tempo: [{ tick: 0, bpm: 90 }] } }])).toBe('stale');
    expect(stale([{ op: 'setProject', patch: { sampleRate: 44100 } }])).toBe('stale');
    // the bass listens to the kick: a change to the kick's notes is a change to the bass's render
    const kickRegion = (kick.regions[0] as Track['regions'][number]).id;
    expect(stale([{ op: 'setNotes', track: kick.id, region: kickRegion, notes: [] }], bass.id)).toBe('stale');
    expect(stale([{ op: 'setNotes', track: kick.id, region: kickRegion, notes: [] }], pad.id)).toBe('fresh');
    expect(keySources(p, bass.id)).toEqual([kick.id]);
  });

  it('is worked out again only when what sounds changes: moving a fader reads it back', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const f = frozenAs(p, pad);
    performed(f);
    const before = (f.tracks[0] as Track).regions;
    let q = f;
    for (let i = 0; i < 50; i++) q = applyOps(q, [{ op: 'updateChannel', target: pad.id, patch: { volume: -i / 5 } }]);
    // (the same regions, the same plugins: the same key, and the frozen track still plays its render)
    expect((q.tracks[0] as Track).regions).toBe(before);
    expect((performed(q).tracks[0] as Track).kind).toBe('audio');
  });
});

describe('frozen tracks in the song', () => {
  it('play their render when it’s among the song’s files and at its rate, and live otherwise', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const f = frozenAs(p, pad);
    expect((performed(f).tracks[0] as Track).regions[0]?.audio?.file).toBe('aud_f');
    const gone = { ...f, files: [] };
    expect(frozenState(gone, pad.id)).toBe('missing');
    expect((performed(gone).tracks[0] as Track).kind).toBe('instrument');
    expect(frozenState(thawed(f), pad.id)).toBe('live');
  });

  it('don’t lengthen the song: its end is the music’s', () => {
    const p = song();
    const f = frozenAs(p, p.tracks[0] as Track);
    expect(projectEnd(performed(f))).toBeGreaterThan(projectEnd(performed(p)));
    expect(playedEnd(f)).toBe(playedEnd(p));
  });

  it('are refused when there’s nothing to render, or what it hears is the mix’s', () => {
    const p = song();
    const [pad, , bass] = p.tracks as [Track, Track, Track];
    expect(freezeRefusal(p, pad.id)).toBeNull();
    expect(freezeRefusal(applyOps(p, [{ op: 'updateTrack', track: pad.id, patch: { armed: true } }]), pad.id)).toMatch(
      /armed/,
    );
    expect(
      freezeRefusal(applyOps(p, [{ op: 'updateTrack', track: pad.id, patch: { inactive: true } }]), pad.id),
    ).toMatch(/inactive/);
    const bus = p.buses[0]?.id as string;
    const onBus = applyOps(p, [
      {
        op: 'updatePlugin',
        target: bass.id,
        plugin: (bass.channel.inserts[0] as Track['channel']['inserts'][number]).id,
        patch: { settings: { sidechain: bus } },
      },
    ]);
    expect(freezeRefusal(onBus, bass.id)).toMatch(/listens to the bus/);
    const empty = newTrack('Empty', { type: 'synth', preset: 'Soft Keys' });
    expect(freezeRefusal(applyOps(p, [{ op: 'addTrack', track: empty }]), empty.id)).toMatch(/nothing to play/);
  });

  it('keep their render through a song file’s reading, and unfreeze to nothing left behind', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const f = frozenAs(p, pad);
    expect((parseProject(JSON.parse(JSON.stringify(f))).tracks[0] as Track).frozen).toEqual(
      (f.tracks[0] as Track).frozen,
    );
    const back = applyOps(f, [{ op: 'setFrozen', track: pad.id, frozen: null }]);
    expect('frozen' in (back.tracks[0] as Track)).toBe(false);
  });
});

describe('a render the song lets go of', () => {
  const freezeTo = (p: Project, t: Track, file: string): Project =>
    applyOps(p, [
      {
        op: 'setFrozen',
        track: t.id,
        frozen: { file, key: freezeKey(p, t.id) as string, rate: 48000 },
        file: { id: file, name: `${t.name} (frozen).wav`, seconds: 10, rate: 48000, channels: 2 },
      },
    ]);
  const files = (p: Project) => (p.files ?? []).map((f) => f.id);

  it('leaves the song’s files when the track is frozen again, unfrozen or deleted', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    const once = freezeTo(p, pad, 'aud_one');
    expect(files(once)).toEqual(['aud_one']);
    // edited and frozen again: the first render goes, the second is listed
    const region = pad.regions[0] as Track['regions'][number];
    const edited = applyOps(once, [
      { op: 'setNotes', track: pad.id, region: region.id, notes: [{ t: 0, d: BAR, p: 64, v: 90 }] },
    ]);
    expect(frozenState(edited, pad.id)).toBe('stale');
    const twice = freezeTo(edited, pad, 'aud_two');
    expect(files(twice)).toEqual(['aud_two']);
    expect(frozenState(twice, pad.id)).toBe('fresh');
    // unfrozen: its render goes
    expect(files(applyOps(twice, [{ op: 'setFrozen', track: pad.id, frozen: null }]))).toEqual([]);
    // its track deleted: the same
    expect(files(applyOps(twice, [{ op: 'removeTrack', track: pad.id }]))).toEqual([]);
  });

  it('stays while anything else in the song names it, and leaves a song’s other files alone', () => {
    const p = song();
    const pad = p.tracks[0] as Track;
    p.files = [{ id: 'aud_take', name: 'take.wav', seconds: 4, rate: 48000, channels: 1 }];
    const frozen = freezeTo(p, pad, 'aud_one');
    // a region plays the render too (dragged onto an audio track)
    const lane = { ...newTrack('Copy', { type: 'none' }), kind: 'audio' as const, id: 'trk_copy' };
    lane.regions = [
      {
        ...newRegion(0, BAR),
        audio: { file: 'aud_one', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
      },
    ];
    const played = applyOps(frozen, [{ op: 'addTrack', track: lane }]);
    expect(files(applyOps(played, [{ op: 'setFrozen', track: pad.id, frozen: null }]))).toEqual([
      'aud_take',
      'aud_one',
    ]);
    // nothing else names it: it goes, the recording stays
    expect(files(applyOps(frozen, [{ op: 'setFrozen', track: pad.id, frozen: null }]))).toEqual(['aud_take']);
  });
});

describe('what a bounce needs rendered first', () => {
  const id = (name: string, host: string) => ({
    plugin: { format: 'vst3', uid: `${name}0123`, name, vendor: 'Someone', version: '1', kind: 'instrument' },
    host,
    hostName: host === 'hst_a' ? 'Plugin PC' : 'Old Laptop',
  });
  function hostedSong(): Project {
    const p = newProject('Hosted');
    const mk = (tid: string, name: string, host: string): Track => {
      const t = newTrack(name, { type: 'plugin', ...id(name, host) });
      t.id = tid;
      t.armed = false;
      t.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
      return t;
    };
    const muted = mk('trk_muted', 'Muted', 'hst_a');
    muted.channel.mute = true;
    const off = mk('trk_off', 'Off', 'hst_a');
    off.inactive = true;
    const empty = mk('trk_empty', 'Empty', 'hst_a');
    empty.regions = [];
    p.tracks = [mk('trk_a', 'Keys', 'hst_a'), mk('trk_b', 'Pad', 'hst_b'), muted, off, empty];
    const bus = p.buses[0];
    if (bus)
      bus.channel.inserts.push({ id: 'fx_v', type: 'hosted', bypass: false, params: {}, hosted: id('Verb', 'hst_a') });
    return p;
  }

  it('is each heard track of installed plugins the renderer doesn’t load, and the bus plugins it leaves out', () => {
    const p = hostedSong();
    expect(bounceNeeds(p)).toEqual({ tracks: ['trk_a', 'trk_b'], left: [`Verb on ${p.buses[0]?.name}`] });
    // (this computer's Engine loads hst_a's: only the other's, and nothing left out of its own)
    expect(bounceNeeds(p, (h) => h.host === 'hst_a')).toEqual({ tracks: ['trk_b'], left: [] });
  });

  it('is played as if each were frozen to its render, the song itself left as it was', () => {
    const p = hostedSong();
    const file = { id: 'aud_r', name: 'Keys (rendered).wav', seconds: 2, rate: 48000, channels: 2 };
    const key = freezeKey(p, 'trk_a') ?? '';
    const played = bounceWith(p, [{ track: 'trk_a', key, file }]);
    expect(frozenState(played, 'trk_a')).toBe('fresh');
    expect(p.tracks[0]?.frozen).toBeUndefined();
    // (a current render: nothing more to render for it)
    expect(bounceNeeds(played).tracks).toEqual(['trk_b']);
    expect(bounceWith(p, [])).toBe(p);
  });

  it('renders an armed track (it isn’t frozen to it), but not one through plugins on two computers', () => {
    const p = hostedSong();
    (p.tracks[0] as Track).armed = true;
    expect(freezeRefusal(p, 'trk_a', () => true)).toMatch(/armed/);
    expect(bounceRefusal(p, 'trk_a', () => true)).toBeNull();
    (p.tracks[0] as Track).channel.inserts.push({
      id: 'fx_far',
      type: 'hosted',
      bypass: false,
      params: {},
      hosted: id('Far Delay', 'hst_b'),
    });
    expect(bounceRefusal(p, 'trk_a', () => true)).toBe(
      'Keys plays through plugins on Plugin PC and Old Laptop: a render is made on one computer',
    );
  });

  it('renders a plugin whose other outputs go into buses: each its own render, played into its bus', () => {
    const p = hostedSong();
    const keys = p.tracks[0] as Track;
    const bus = p.buses[0]?.id ?? '';
    if (keys.instrument.type === 'plugin') keys.instrument.outputs = [{ pair: 1, bus }];
    expect(bounceRefusal(p, 'trk_a', () => true)).toBeNull();
    const file = (id: string) => ({ id, name: `${id}.wav`, seconds: 2, rate: 48000, channels: 2 as const });
    const key = freezeKey(p, 'trk_a') ?? '';
    const frozen = bounceWith(p, [
      { track: 'trk_a', key, file: file('aud_main'), outputs: [{ pair: 1, file: file('aud_out2') }] },
    ]);
    expect(frozen.tracks[0]?.frozen).toEqual({
      file: 'aud_main',
      key,
      rate: 48000,
      outputs: [{ pair: 1, file: 'aud_out2' }],
    });
    expect(frozenState(frozen, 'trk_a')).toBe('fresh');
    // heard: the track plays its render, and an audio track plays its output's render into the bus, at unity
    const heard = performed(frozen);
    const out = heard.tracks.find((t) => t.id === 'trk_a~out1');
    expect(out?.regions[0]?.audio?.file).toBe('aud_out2');
    expect(out?.channel).toMatchObject({ output: bus, volume: 0, pan: 0, mute: false, sends: [] });
    expect(heard.tracks.findIndex((t) => t.id === 'trk_a~out1')).toBe(
      heard.tracks.findIndex((t) => t.id === 'trk_a') + 1,
    );
    // (the same song heard again: the same tracks)
    expect(performed(frozen).tracks.every((t, i) => t === heard.tracks[i])).toBe(true);
    // an output's render that isn't there: the render is missing, the track plays live
    expect(frozenState({ ...frozen, files: frozen.files?.filter((f) => f.id !== 'aud_out2') }, 'trk_a')).toBe(
      'missing',
    );
    // its outputs back in the track (a change, as the studio makes one): what it renders has changed
    if (keys.instrument.type === 'plugin') keys.instrument = { ...keys.instrument, outputs: [] };
    expect(freezeKey(p, 'trk_a')).not.toBe(key);
  });

  it('keeps and lets go of every file of a render with outputs, as one', () => {
    const p = hostedSong();
    const bus = p.buses[0]?.id ?? '';
    const keys = p.tracks[0] as Track;
    if (keys.instrument.type === 'plugin') keys.instrument.outputs = [{ pair: 1, bus }];
    const file = (id: string) => ({ id, name: `${id}.wav`, seconds: 2, rate: 48000, channels: 2 as const });
    const key = freezeKey(p, 'trk_a') ?? '';
    const frozen = applyOps(p, [
      {
        op: 'setFrozen',
        track: 'trk_a',
        frozen: { file: 'aud_main', key, rate: 48000, outputs: [{ pair: 1, file: 'aud_out2' }] },
        file: file('aud_main'),
        files: [file('aud_out2')],
      },
    ]);
    expect(frozen.files?.map((f) => f.id)).toEqual(expect.arrayContaining(['aud_main', 'aud_out2']));
    // (an output's file that isn't given: refused)
    expect(() =>
      applyOps(p, [
        {
          op: 'setFrozen',
          track: 'trk_a',
          frozen: { file: 'aud_main', key, rate: 48000, outputs: [{ pair: 1, file: 'aud_x' }] },
          file: file('aud_main'),
        },
      ]),
    ).toThrow(/No file "aud_x"/);
    const thawedSong = applyOps(frozen, [{ op: 'setFrozen', track: 'trk_a', frozen: null }]);
    expect(thawedSong.files?.some((f) => f.id === 'aud_main' || f.id === 'aud_out2')).toBe(false);
    // read back from its file: the outputs too
    expect(parseProject(JSON.parse(JSON.stringify(frozen))).tracks[0]?.frozen?.outputs).toEqual([
      { pair: 1, file: 'aud_out2' },
    ]);
  });

  it('names a plugin track’s instrument, and where it plays', () => {
    const p = hostedSong();
    expect(describeInstrument((p.tracks[0] as Track).instrument)).toBe('plugin:Keys (VST3, on Plugin PC)');
    expect(describeInstrument({ type: 'plugin-of', track: 'trk_a', channel: 2 }, p)).toBe(
      "Keys's plugin, on MIDI channel 2",
    );
  });
});
