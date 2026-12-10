/**
 * A Convolution Reverb's or Shimmer's impulse responses for the agent, as the studio's "From a file…"
 * picker offers them: listed (plugins, packs), checked when given, Space put on "From a file" with
 * one; and the Envelope Reverb's own comb and allpass lengths.
 */
import { pluginDef } from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { PackSummary } from '../src/api.ts';
import { call, lastOps, refused, setup } from './helpers.ts';

const PACKS: PackSummary[] = [
  {
    id: 'halls',
    name: 'Halls',
    instruments: [],
    impulses: [
      { name: 'church', title: 'Stone Church', seconds: 4.2 },
      { name: 'plate', title: 'Plate 140', seconds: null },
    ],
  },
  { id: 'kits', name: 'Kits', instruments: [] },
];
const FILE = pluginDef('space')
  ?.params.find((p) => p.id === 'space')
  ?.options?.indexOf('From a file') as number;

describe('impulse responses', () => {
  it('are listed with the plugins that play them, and with their packs', async () => {
    const api = setup({ packs: PACKS });
    const space = (await call(api, 'plugins', { type: 'space' })).text;
    expect(space).toContain(
      'impulse responses installed (settings "ir"): halls/church "Stone Church" 4.2 s, halls/plate "Plate 140"',
    );
    expect((await call(api, 'plugins', { type: 'shimmer' })).text).toContain('halls/church');
    // (another plugin has none to list)
    expect((await call(api, 'plugins', { type: 'compressor' })).text).not.toContain('impulse responses');
    expect((await call(setup({ packs: [] }), 'plugins', { type: 'space' })).text).toContain(
      'impulse responses installed: none',
    );
    const packs = (await call(api, 'packs', {})).text;
    expect(packs).toContain('halls: Halls (0 instruments, 2 impulse responses)');
    expect(packs).toContain('  impulse response halls/church: Stone Church (4.2 s)');
  });

  it('are checked when given, and put Space on "From a file" as the picker does', async () => {
    const api = setup({ packs: PACKS });
    await call(api, 'fx', { action: 'add', target: 'Keys', plugin: 'space', settings: { ir: 'halls/church' } });
    const [add] = lastOps(api);
    expect(add?.op === 'addPlugin' && add.plugin.params.space).toBe(FILE);
    expect(add?.op === 'addPlugin' && add.plugin.settings).toEqual({ ir: 'halls/church' });
    expect(
      await refused(api, 'fx', { action: 'add', target: 'Keys', plugin: 'space', settings: { ir: 'halls/cave' } }),
    ).toContain('No impulse response "halls/cave" for "ir": halls/church, halls/plate');
    // another response on one already playing a file: Space is left where it is
    await call(api, 'fx', { action: 'set', target: 'Keys', plugin: 'space', settings: { ir: 'halls/plate' } });
    expect(lastOps(api)[0]).toMatchObject({ op: 'updatePlugin', patch: { settings: { ir: 'halls/plate' } } });
    expect((lastOps(api)[0] as { patch: { params?: unknown } }).patch.params).toBeUndefined();
    // a generated space given a response goes to "From a file"; the params' own Space wins
    await call(api, 'fx', { action: 'add', target: 'Strings', plugin: 'space' });
    await call(api, 'fx', { action: 'set', target: 'Strings', plugin: 'space', settings: { ir: 'halls/plate' } });
    expect(lastOps(api)[0]).toMatchObject({ patch: { params: { space: FILE }, settings: { ir: 'halls/plate' } } });
    await call(api, 'fx', {
      action: 'set',
      target: 'Strings',
      plugin: 'space',
      params: { space: 2 },
      settings: { ir: 'halls/church' },
    });
    expect(lastOps(api)[0]).toMatchObject({ patch: { params: { space: 2 } } });
    // a later generation of a Shimmer, checked the same way
    expect(
      await refused(api, 'fx', { action: 'add', target: 'Keys', plugin: 'shimmer', settings: { ir2: 'kits/none' } }),
    ).toContain('No impulse response "kits/none" for "ir2"');
  });
});

describe("the Envelope Reverb's own lengths", () => {
  it('takes its combs and allpasses as it reads them, and refuses what it would ignore', async () => {
    const api = setup();
    await call(api, 'fx', {
      action: 'add',
      target: 'Keys',
      plugin: 'envreverb',
      settings: { combs: '900, 1100, 1300', allpass: '1.2,6,18,9,1.3,6.2,17,9.5' },
    });
    const [add] = lastOps(api);
    expect(add?.op === 'addPlugin' && add.plugin.settings).toEqual({
      combs: '900, 1100, 1300',
      allpass: '1.2,6,18,9,1.3,6.2,17,9.5',
    });
    expect(
      await refused(api, 'fx', {
        action: 'set',
        target: 'Keys',
        plugin: 'envreverb',
        settings: { combs: '1,2,3,4,5,6,7,8' },
      }),
    ).toContain('"combs" is up to seven lengths');
    expect(
      await refused(api, 'fx', { action: 'set', target: 'Keys', plugin: 'envreverb', settings: { allpass: '1,2,3' } }),
    ).toContain('"allpass" is eight lengths');
    expect((await call(api, 'plugins', { type: 'envreverb' })).text).toContain('"combs": its own comb lengths');
  });
});
