/** Duplicate: a track (with or without its parts) or a stack with its bus, as a copy that sounds the same. */
import {
  applyOps,
  freezeKey,
  frozenState,
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { copyName, copyPlugins, duplicateStack, duplicateTracks, movePluginOps, pasteOps } from '../src/edits/copy.ts';

const BAR = PPQ * 4;

function song(): Project {
  const p = newProject('Copy');
  const hall = p.buses[0]?.id as string;
  const violins = newTrack('Violins', { type: 'sampler', pack: 'strings', name: 'violins' });
  violins.id = 'trk_vln';
  violins.articulations = [
    { id: 'art_pizz', name: 'pizz', instrument: { type: 'sampler', pack: 'strings', name: 'violins_pizz' } },
  ];
  violins.regions = [
    { ...newRegion(0, BAR * 2), id: 'rgn_vln', notes: [{ t: 0, d: PPQ, p: 67, v: 90, art: 'art_pizz' }] },
  ];
  violins.midiFx = [{ ...newPlugin('arpeggiator'), id: 'fx_arp' }];
  violins.channel.inserts = [{ ...newPlugin('compressor'), id: 'fx_comp', settings: { sidechain: 'trk_kick' } }];
  violins.channel.sends = [{ bus: hall, level: -12, pre: false }];
  violins.channel.automation = [
    {
      param: 'fx:fx_comp:threshold',
      points: [
        [0, -20],
        [BAR, -10],
      ],
      mode: 'read',
    },
    { param: 'volume', points: [[0, -6]], mode: 'read' },
  ];
  violins.comment = 'Close mics';
  const kick = newTrack('Kick', { type: 'synth', preset: 'Drum Synth' });
  kick.id = 'trk_kick';
  const cello = newTrack('Cello', { type: 'synth', preset: 'Strings Ensemble' });
  cello.id = 'trk_cello';
  p.tracks = [violins, kick, cello];
  return p;
}

const after = (p: Project, ops: ReturnType<typeof duplicateTracks>['ops']) => parseProject(applyOps(p, ops));

describe('a copy’s name', () => {
  it('takes the next free number', () => {
    expect(copyName('Violins', ['Violins'])).toBe('Violins 2');
    expect(copyName('Violins', ['Violins', 'Violins 2'])).toBe('Violins 3');
    expect(copyName('Violins 2', ['Violins', 'Violins 2'])).toBe('Violins 3');
  });
});

describe('Duplicate track', () => {
  it('copies everything with new ids, right under the original, pointing at its own plugins and articulations', () => {
    const p = song();
    const { ops, made } = duplicateTracks(p, ['trk_vln']);
    const q = after(p, ops);
    expect(q.tracks.map((t) => t.name)).toEqual(['Violins', 'Violins 2', 'Kick', 'Cello']);
    const copy = q.tracks[1] as Track;
    expect(made).toEqual([{ from: 'trk_vln', id: copy.id, name: 'Violins 2' }]);
    expect(copy.id).not.toBe('trk_vln');
    expect(copy.regions[0]?.id).not.toBe('rgn_vln');
    const art = copy.articulations[0]?.id as string;
    expect(art).not.toBe('art_pizz');
    expect(copy.regions[0]?.notes[0]?.art).toBe(art);
    const comp = copy.channel.inserts[0]?.id as string;
    expect(comp).not.toBe('fx_comp');
    expect(copy.midiFx[0]?.id).not.toBe('fx_arp');
    expect(copy.channel.automation?.map((a) => a.param)).toEqual([`fx:${comp}:threshold`, 'volume']);
    // the same sound and place in the mix: sends, side chain, output, comments
    expect(copy.channel.sends).toEqual(p.tracks[0]?.channel.sends);
    expect(copy.channel.inserts[0]?.settings?.sidechain).toBe('trk_kick');
    expect(copy.channel.output).toBe('master');
    expect(copy.comment).toBe('Close mics');
    expect(copy.armed).toBe(false);
    // the original untouched
    expect(q.tracks[0]).toEqual(parseProject(p).tracks[0]);
  });

  it('without its parts, has the sound and no regions', () => {
    const p = song();
    const q = after(p, duplicateTracks(p, ['trk_vln'], { parts: false }).ops);
    expect(q.tracks[1]?.regions).toEqual([]);
    expect(q.tracks[1]?.channel.inserts[0]?.type).toBe('compressor');
  });

  it('copies several tracks each under its own, in one change', () => {
    const p = song();
    const q = after(p, duplicateTracks(p, ['trk_cello', 'trk_vln']).ops);
    expect(q.tracks.map((t) => t.name)).toEqual(['Violins', 'Violins 2', 'Kick', 'Cello', 'Cello 2']);
  });

  it('keeps a frozen track’s copy frozen, its render re-keyed for its own plugins', () => {
    const p = song();
    p.files = [{ id: 'f_render', name: 'render.wav', seconds: 8, rate: 48000, channels: 2 }];
    const vln = p.tracks[0] as Track;
    vln.frozen = { file: 'f_render', key: freezeKey(p, vln.id) as string, rate: 48000 };
    const { ops, made, notes } = duplicateTracks(p, ['trk_vln']);
    const q = after(p, ops);
    expect(frozenState(q, made[0]?.id as string)).toBe('fresh');
    expect(frozenState(q, 'trk_vln')).toBe('fresh');
    expect(notes[0]).toMatch(/Violins 2 plays frozen/);
    // without its parts, it plays live
    const empty = after(p, duplicateTracks(p, ['trk_vln'], { parts: false }).ops);
    expect(empty.tracks[1]?.frozen).toBeUndefined();
  });

  it('refuses a track the song doesn’t have', () => {
    expect(() => duplicateTracks(song(), ['trk_none'])).toThrow(/No track/);
  });
});

describe('Duplicate stack', () => {
  it('copies its tracks into a new stack under it, with its bus, the copies on the new bus', () => {
    const p = song();
    const bus = newBus('Strings Bus');
    bus.channel.inserts = [newPlugin('eq')];
    p.buses.push(bus);
    p.stacks = [{ id: 'stk_str', name: 'Strings', bus: bus.id }];
    for (const id of ['trk_vln', 'trk_cello']) {
      const t = p.tracks.find((x) => x.id === id) as Track;
      t.stack = 'stk_str';
      t.channel.output = bus.id;
    }
    p.tracks = [p.tracks[0] as Track, p.tracks[2] as Track, p.tracks[1] as Track];
    const { ops, notes } = duplicateStack(p, 'stk_str');
    const q = after(p, ops);
    expect(q.tracks.map((t) => t.name)).toEqual(['Violins', 'Cello', 'Violins 2', 'Cello 2', 'Kick']);
    const stack = q.stacks?.find((s) => s.id !== 'stk_str');
    expect(stack?.name).toBe('Strings 2');
    const newBusRow = q.buses.find((b) => b.id === stack?.bus);
    expect(newBusRow?.name).toBe('Strings Bus 2');
    expect(newBusRow?.channel.inserts[0]?.id).not.toBe(bus.channel.inserts[0]?.id);
    expect(q.tracks.slice(2, 4).every((t) => t.stack === stack?.id && t.channel.output === stack?.bus)).toBe(true);
    expect(notes).toEqual(['its bus copied as Strings Bus 2']);
  });
});

describe('Copy and paste effects and chains', () => {
  it('pastes a plugin onto another track with the same params and settings and a new id', () => {
    const p = song();
    const copied = copyPlugins(p, 'trk_vln', ['fx_comp']);
    const { ops, notes } = pasteOps(p, copied, 'trk_cello');
    const q = after(p, ops);
    const pasted = q.tracks.find((t) => t.id === 'trk_cello')?.channel.inserts.at(-1);
    expect(pasted?.type).toBe('compressor');
    expect(pasted?.id).not.toBe('fx_comp');
    expect(pasted?.params).toEqual(p.tracks[0]?.channel.inserts[0]?.params);
    expect(pasted?.settings).toEqual({ sidechain: 'trk_kick' });
    expect(notes).toEqual([]);
  });

  it('pastes over a plugin, or a whole chain in order in place of one, as one change', () => {
    const p = song();
    const cello = p.tracks.find((t) => t.id === 'trk_cello') as Track;
    cello.channel.inserts = [
      { ...newPlugin('eq'), id: 'fx_eq' },
      { ...newPlugin('reverb'), id: 'fx_rev' },
    ];
    const vln = p.tracks[0] as Track;
    vln.channel.inserts.push({ ...newPlugin('delay'), id: 'fx_delay' });
    const over = after(
      p,
      pasteOps(p, copyPlugins(p, 'trk_vln', ['fx_delay']), 'trk_cello', { mode: 'over', over: 'fx_eq' }).ops,
    );
    expect(over.tracks.find((t) => t.id === 'trk_cello')?.channel.inserts.map((x) => x.type)).toEqual([
      'delay',
      'reverb',
    ]);
    const chain = copyPlugins(p, 'trk_vln', null);
    expect(chain.chain).toBe(true);
    const replaced = after(p, pasteOps(p, chain, 'trk_cello', { mode: 'replace' }).ops);
    expect(replaced.tracks.find((t) => t.id === 'trk_cello')?.channel.inserts.map((x) => x.type)).toEqual([
      'compressor',
      'delay',
    ]);
    const added = after(p, pasteOps(p, chain, 'trk_cello').ops);
    expect(added.tracks.find((t) => t.id === 'trk_cello')?.channel.inserts.map((x) => x.type)).toEqual([
      'eq',
      'reverb',
      'compressor',
      'delay',
    ]);
    // MIDI effects go on tracks only
    const midi = copyPlugins(p, 'trk_vln', null, 'midiFx');
    expect(() => pasteOps(p, midi, p.buses[0]?.id as string)).toThrow(/MIDI effects go on a track/);
  });

  it('brings its automation on request, onto its new id, in the same song only', () => {
    const p = song();
    const copied = copyPlugins(p, 'trk_vln', ['fx_comp']);
    const { ops, plugins } = pasteOps(p, copied, 'trk_cello', { automation: true });
    const lane = after(p, ops).tracks.find((t) => t.id === 'trk_cello')?.channel.automation?.[0];
    expect(lane?.param).toBe(`fx:${plugins[0]?.id}:threshold`);
    const other = { ...song(), id: 'prj_other' };
    const there = pasteOps(other, copied, 'trk_cello', { automation: true });
    expect(there.ops.some((o) => o.op === 'setAutomation')).toBe(false);
    expect(there.notes).toContain('its automation stays in the song it was copied from');
  });

  it('clears a side chain the song doesn’t have, and names a curve’s recording to bring from the other song', () => {
    const p = song();
    const copied = copyPlugins(p, 'trk_vln', ['fx_comp']);
    copied.plugins.push({ ...newPlugin('wow'), id: 'fx_wow', settings: { curve: 'aud_curve' } });
    const other = { ...song(), id: 'prj_other', tracks: song().tracks.filter((t) => t.id !== 'trk_kick') };
    const { plugins, notes, files } = pasteOps(other, copied, 'trk_cello');
    expect(plugins[0]?.settings).toEqual({});
    expect(notes).toEqual(['its side chain was a track this song doesn’t have: it listens to its own sound now']);
    expect(files).toEqual([{ plugin: plugins[1]?.id, file: 'aud_curve' }]);
  });
});

describe('A plugin dragged to another strip', () => {
  it('moves with its id and automation, or within its own chain', () => {
    const p = song();
    const { ops } = movePluginOps(p, 'trk_vln', 'fx_comp', 'trk_cello', 0);
    const q = after(p, ops);
    const vln = q.tracks.find((t) => t.id === 'trk_vln') as Track;
    const cello = q.tracks.find((t) => t.id === 'trk_cello') as Track;
    expect(vln.channel.inserts).toEqual([]);
    expect(vln.channel.automation?.map((a) => a.param)).toEqual(['volume']);
    expect(cello.channel.inserts[0]?.id).toBe('fx_comp');
    expect(cello.channel.automation?.map((a) => a.param)).toEqual(['fx:fx_comp:threshold']);
    // onto the track it listens to: its side chain is cleared
    const kick = movePluginOps(p, 'trk_vln', 'fx_comp', 'trk_kick');
    expect(kick.plugins[0]?.settings).toEqual({});
    // within its chain
    p.tracks[0]?.channel.inserts.push({ ...newPlugin('delay'), id: 'fx_delay' });
    const order = after(p, movePluginOps(p, 'trk_vln', 'fx_delay', 'trk_vln', 0).ops);
    expect(order.tracks[0]?.channel.inserts.map((x) => x.id)).toEqual(['fx_delay', 'fx_comp']);
    // MIDI effects stay on tracks
    expect(() => movePluginOps(p, 'trk_vln', 'fx_arp', p.buses[0]?.id as string)).toThrow(/MIDI effects/);
  });
});
