/**
 * Installed plugins from the agent's tools: listed (instruments, plugins), added as a track's
 * instrument (track_add "plugin:NAME") or an insert (fx add), their parameters by name, one set, and
 * their own window looked at and clicked in, each asked of HO[LO] Engine where it plays (the job API).
 */
import { PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  type FakeJobApi,
  type FakeJobApiOptions,
  fakeJobApi,
  type InstalledPlugins,
  type PluginCommand,
} from '../src/api.ts';
import { check } from '../src/args.ts';
import { freezeCopy, PLUGIN_SILENCE, trimSilence } from '../src/edits/freeze.ts';
import { toolNamed } from '../src/tools/index.ts';
import { memoryOf, refused, song } from './helpers.ts';

async function say(api: FakeJobApi, name: string, args: unknown) {
  const tool = toolNamed(name);
  if (!tool) throw new Error(`no tool ${name}`);
  const checked = check(tool.args, args);
  if (!checked.ok) throw new Error(checked.errors.join('; '));
  return tool.run({ api, middleC: 'C4', memory: memoryOf(api), notes: [] }, checked.args);
}

const INSTALLED: InstalledPlugins = {
  hosts: [
    {
      host: { id: 'hst_0123456789abcdef', name: 'Studio PC', platform: 'win32' },
      windows: true,
      studio: 'Studio PC',
      plugins: [
        {
          format: 'clap',
          uid: 'com.example.synth',
          name: 'Example Synth',
          vendor: 'Example',
          version: '1.0',
          kind: 'instrument',
        },
        {
          format: 'vst3',
          uid: 'ABCDEF0123456789ABCDEF0123456789',
          name: 'Example Synth',
          vendor: 'Example',
          version: '1.0',
          kind: 'instrument',
        },
        {
          format: 'vst3',
          uid: '0123456789ABCDEF0123456789ABCDEF',
          name: 'Example Verb',
          vendor: 'Example',
          version: '2.1',
          kind: 'effect',
        },
      ],
    },
  ],
};

const PARAMS = {
  params: [
    { index: 0, id: '0', name: 'Cutoff', value: 0.5, text: '1.2 kHz' },
    { index: 1, id: '1', name: 'Preset', value: 0, text: 'Init' },
  ],
};

function api(options: FakeJobApiOptions = {}): FakeJobApi {
  return fakeJobApi(song(), {
    installed: INSTALLED,
    pluginAnswers: {
      params: PARAMS,
      set: { value: 0.75 },
      text: { text: '4.8 kHz' },
      look: { width: 320, height: 200, jpeg: 'AAAA' },
      input: {},
    },
    ...options,
  });
}

const commands = (a: FakeJobApi) =>
  a.calls.filter((c) => c.method === 'pluginCommand').map((c) => c.args[0] as PluginCommand);

describe('installed plugins from the agent', () => {
  it('lists them by computer, a plugin in two formats once', async () => {
    const text = (await say(api(), 'instruments', {})).text;
    expect(text).toMatch(/Installed instruments on Studio PC/);
    expect(text).toMatch(/plugin:Example Synth {2}by Example \(VST3, CLAP\)/);
    expect((await say(api(), 'plugins', {})).text).toMatch(/plugin:Example Verb/);
  });

  it('adds a track playing one, on its computer (VST3 before CLAP), its own default sound', async () => {
    const a = api();
    const r = await say(a, 'track_add', { name: 'Lead', instrument: 'plugin:Example Synth' });
    expect(r.text).toMatch(/Lead/);
    const t = (a.project as Project).tracks.find((x) => x.name === 'Lead') as Track;
    expect(t.instrument).toMatchObject({
      type: 'plugin',
      plugin: { format: 'vst3', uid: 'ABCDEF0123456789ABCDEF0123456789', name: 'Example Synth' },
      host: 'hst_0123456789abcdef',
      hostName: 'Studio PC',
    });
  });

  it('says what there is when one isn’t installed, and when no computer is in reach', async () => {
    expect(await refused(api(), 'track_add', { name: 'X', instrument: 'plugin:Example' })).toMatch(
      /No installed instrument "Example"\. Close: plugin:Example Synth/,
    );
    expect(
      await refused(api({ installed: { hosts: [] } }), 'track_add', { name: 'X', instrument: 'plugin:Example Synth' }),
    ).toMatch(/through a studio open with HO\[LO\] Engine running/);
  });

  it('puts one on a track, lists its parameters, sets one by name, and works its window', async () => {
    const a = api();
    await say(a, 'fx', { action: 'add', target: 'Strings', plugin: 'plugin:Example Verb' });
    const strings = (a.project as Project).tracks.find((t) => t.id === 'trk_strings') as Track;
    const fx = strings.channel.inserts.at(-1);
    expect(fx?.type).toBe('hosted');
    expect((await say(a, 'fx', { action: 'show', target: 'Strings' })).text).toMatch(
      /Example Verb \[installed VST3 plugin by Example, on Studio PC/,
    );
    expect((await say(a, 'fx', { action: 'params', target: 'Strings', plugin: 'Example Verb' })).text).toMatch(
      /Cutoff = 0\.500 \(1\.2 kHz\)/,
    );
    const set = await say(a, 'fx', {
      action: 'set',
      target: 'Strings',
      plugin: 'Example Verb',
      params: { cutoff: 0.75 },
    });
    expect(set.text).toMatch(/Cutoff = 0\.75 \(4\.8 kHz\)/);
    expect(commands(a)).toContainEqual({ key: fx?.id, op: 'set', args: { index: 0, value: 0.75 } });
    const look = await say(a, 'fx', {
      action: 'window',
      target: 'Strings',
      plugin: fx?.id,
      window: 'click',
      x: 40,
      y: 30,
    });
    expect(look.images?.[0]?.mime).toBe('image/jpeg');
    expect(look.text).toMatch(/320×200/);
    expect(look.text).not.toMatch(/front/);
    // a click asked whole (a double click quick enough to be one)
    expect(commands(a).filter((c) => c.op === 'input')).toEqual([
      { key: fx?.id, op: 'input', args: { kind: 'click', x: 40, y: 30, button: 0, clicks: 1 } },
    ]);
  });

  it("double-clicks in a plugin's window, and says when its window can't come to the front", async () => {
    const a = api({
      pluginAnswers: { look: { width: 320, height: 200, jpeg: 'AAAA' }, input: { front: false } },
    });
    await say(a, 'fx', { action: 'add', target: 'Strings', plugin: 'plugin:Example Verb' });
    const twice = await say(a, 'fx', {
      action: 'window',
      target: 'Strings',
      plugin: 'Example Verb',
      window: 'click',
      x: 10,
      y: 20,
      clicks: 2,
    });
    expect(commands(a).find((c) => c.op === 'input')?.args).toEqual({
      kind: 'click',
      x: 10,
      y: 20,
      button: 0,
      clicks: 2,
    });
    expect(twice.text).toMatch(/couldn’t come to the front/);
  });

  it('says when a dialog of the plugin’s own is open over its window: that is what’s seen and clicked', async () => {
    const a = api({
      pluginAnswers: {
        look: { width: 420, height: 300, jpeg: 'AAAA', dialog: 'Instrument Options' },
        input: { dialog: 'Instrument Options' },
      },
    });
    await say(a, 'fx', { action: 'add', target: 'Strings', plugin: 'plugin:Example Verb' });
    const r = await say(a, 'fx', {
      action: 'window',
      target: 'Strings',
      plugin: 'Example Verb',
      window: 'click',
      x: 5,
      y: 6,
    });
    expect(r.text).toMatch(
      /^Example Verb has a window of its own, "Instrument Options", open over its window: this is it \(420×300/,
    );
    expect(r.text).toMatch(/close it/);
  });

  it('clicks press by press for a format module from before whole clicks', async () => {
    const a = api({
      pluginAnswers: { look: { width: 320, height: 200, jpeg: 'AAAA' }, input: new Error('the window didn’t take it') },
    });
    await say(a, 'fx', { action: 'add', target: 'Strings', plugin: 'plugin:Example Verb' });
    await say(a, 'fx', {
      action: 'window',
      target: 'Strings',
      plugin: 'Example Verb',
      window: 'click',
      x: 1,
      y: 2,
    }).catch(() => {});
    expect(
      commands(a)
        .filter((c) => c.op === 'input')
        .map((c) => c.args?.kind),
    ).toEqual(['click', 'move']);
  });

  it('reaches a track’s plugin instrument as "instrument", and says when it has none', async () => {
    const a = api();
    await say(a, 'track_add', { name: 'Lead', instrument: 'plugin:Example Synth' });
    const r = await say(a, 'fx', { action: 'params', target: 'Lead', plugin: 'instrument', search: 'cut' });
    expect(r.text).toMatch(/2 parameters, 1 matching/);
    const lead = (a.project as Project).tracks.find((x) => x.name === 'Lead') as Track;
    expect(commands(a).at(-1)).toEqual({ key: `t:${lead.id}`, op: 'params' });
    expect(await refused(a, 'fx', { action: 'params', target: 'Strings', plugin: 'instrument' })).toMatch(
      /doesn't play an installed plugin/,
    );
  });

  it('automates an installed plugin’s parameter by its own name', async () => {
    const a = api();
    await say(a, 'track_add', { name: 'Lead', instrument: 'plugin:Example Synth' });
    const r = await say(a, 'automate', { target: 'Lead', param: 'instrument.Cutoff', points: '1=0.2 3=0.8' });
    expect(r.text).toMatch(/Lead/);
    const lead = (a.project as Project).tracks.find((x) => x.name === 'Lead') as Track;
    const lane = lead.channel.automation?.find((l) => l.param === 'inst:0');
    expect(lane?.points.map((p) => p[1])).toEqual([0.2, 0.8]);
    // (named in the song, so the studio lists its lane by name)
    expect(lead.instrument.type === 'plugin' && lead.instrument.params?.['0']).toBe('Cutoff');
    expect(await refused(a, 'automate', { target: 'Lead', param: 'instrument.Resonance', points: '1=0.2' })).toMatch(
      /has no parameter "Resonance"/,
    );
  });

  it('keeps a plugin’s sound under a name, lists them, and uses one in the song', async () => {
    const synth = { format: 'vst3', uid: 'ABCDEF0123456789ABCDEF0123456789' };
    const a = api({
      soundOf: synth,
      sounds: [
        {
          id: 'snd_7',
          name: 'Glass Pad',
          ...synth,
          plugin: 'Example Synth',
          saved: '2026-12-16T00:00:00.000Z',
          bytes: 9,
        },
      ],
    });
    await say(a, 'track_add', { name: 'Lead', instrument: 'plugin:Example Synth' });
    expect((await say(a, 'fx', { action: 'sound', target: 'Lead', plugin: 'instrument', sound: 'list' })).text).toMatch(
      /"Glass Pad"/,
    );
    const used = await say(a, 'fx', {
      action: 'sound',
      target: 'Lead',
      plugin: 'instrument',
      sound: 'use',
      name: 'glass pad',
    });
    expect(used.text).toMatch(/the sound "Glass Pad"/);
    const lead = (a.project as Project).tracks.find((x) => x.name === 'Lead') as Track;
    expect(lead.instrument.type === 'plugin' && lead.instrument.state?.file).toBe('pst_7');
    // (now the song keeps a state: it's kept as a sound of its own, under a new name)
    const kept = await say(a, 'fx', {
      action: 'sound',
      target: 'Lead',
      plugin: 'instrument',
      sound: 'save',
      name: 'Mine',
    });
    expect(kept.text).toMatch(/kept as "Mine"/);
    expect(a.calls.find((c) => c.method === 'keepSound')?.args[0]).toEqual({ file: 'pst_7', name: 'Mine' });
    expect(
      await refused(a, 'fx', { action: 'sound', target: 'Lead', plugin: 'instrument', sound: 'use', name: 'Nope' }),
    ).toMatch(/has no sound "Nope"/);
  });

  it('writes a plugin’s profile and shows its macros by name', async () => {
    const a = api();
    const wrote = await say(a, 'plugins', {
      installed: 'Example Synth',
      profile: { macros: { '0': 'Brightness' }, notes: 'Bright pads' },
    });
    expect(wrote.text).toMatch(/Its profile is written/);
    expect(wrote.text).toMatch(/macros: Brightness \(parameter 0\)/);
    await say(a, 'track_add', { name: 'Lead', instrument: 'plugin:Example Synth' });
    expect((await say(a, 'fx', { action: 'params', target: 'Lead', plugin: 'instrument' })).text).toMatch(
      /Cutoff \[macro: Brightness\] = 0\.500/,
    );
  });
});

describe('a render of installed plugins', () => {
  it('runs to the end of their music, wherever it is measured, and is trimmed of what no format can hold', () => {
    // a song only an installed plugin plays, its last note in bar 4: the freeze runs that far, measured
    // where no plugin plays (the server, handing it to the plugin's computer)
    const p = song();
    const t = p.tracks[0] as Track;
    t.instrument = {
      type: 'plugin',
      plugin: {
        format: 'vst3',
        uid: 'ABCDEF0123456789ABCDEF0123456789',
        name: 'Example Synth',
        vendor: 'Example',
        version: '1',
        kind: 'instrument',
      },
      host: 'hst_0123456789abcdef',
      hostName: 'Studio PC',
    };
    p.tracks = [t];
    t.armed = false;
    t.audioInput = undefined;
    t.regions = [
      {
        ...(t.regions[0] as Track['regions'][number]),
        start: 0,
        length: PPQ * 16,
        notes: [{ t: PPQ * 12, d: PPQ, p: 60, v: 90 }],
      },
    ];
    expect(freezeCopy(p, t.id, () => true).to).toBe(PPQ * 16);
    // a plugin's residue after its notes, under a 24-bit step (a noise floor at -160 dB, 1e-8), is
    // silence; HO[LO]'s own renders are trimmed of exact zeros only (they play back to the number)
    const c = new Float32Array([0.5, 0.25, 1e-8, 1e-12, 3e-36, 0, 0]);
    expect(trimSilence([c], PLUGIN_SILENCE)[0]?.length).toBe(2);
    expect(trimSilence([c])[0]?.length).toBe(5);
    // (and what a 24-bit file keeps stays: -140 dB)
    expect(trimSilence([new Float32Array([0.5, 1e-7, 0])], PLUGIN_SILENCE)[0]?.length).toBe(2);
    // its other outputs into buses of their own: each into a muted bus of its own in the copy (its sound
    // taken before the fader), the mix the track's own output alone
    const bus = p.buses[0]?.id ?? '';
    if (t.instrument.type === 'plugin') t.instrument = { ...t.instrument, outputs: [{ pair: 2, bus }] };
    const copy = freezeCopy(p, t.id, () => true);
    expect(copy.outputs).toEqual([{ pair: 2, bus }]);
    expect(copy.song.buses).toHaveLength(1);
    expect(copy.song.buses[0]).toMatchObject({ id: bus, channel: { mute: true, inserts: [], sends: [] } });
  });
});
