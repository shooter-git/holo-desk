/**
 * The pickers' installed plugins: this computer's (its HO[LO] Engine's catalog) and each plugin host's
 * linked here (what the server says it has installed), by computer. One picked from a plugin host plays
 * there: the song names that computer.
 */
import { describe, expect, it } from 'vitest';
import { hosted } from '../src/audio/hosted.ts';
import { installedMenu } from '../src/ui/HostedPlugin.tsx';

const entry = (uid: string, name: string, kind: string, format = 'vst3', vendor = 'Example') => ({
  format,
  uid,
  name,
  vendor,
  version: '1.0',
  kind,
});

describe('the installed plugins the pickers offer', () => {
  it('lists this computer’s, then each plugin host’s, by computer, and makes one played where it is', () => {
    hosted.heard({
      type: 'catalog',
      host: { id: 'hst_here', name: 'Laptop', platform: 'win32' },
      plugins: [entry('A', 'Local Synth', 'instrument'), entry('E', 'Local Verb', 'effect')] as never,
      blocked: [],
      scanning: false,
      formats: ['vst3'],
      windows: true,
      folders: {},
    });
    hosted.setRemote([
      {
        id: 'hst_vm',
        name: 'Studio VM',
        windows: true,
        net: true,
        // (what isn't a plugin is left out)
        plugins: [entry('B', 'Big Synth', 'instrument', 'vst2', 'Maker'), entry('C', 'Room', 'effect'), { name: 'x' }],
      },
      // this computer serving too: not offered twice
      { id: 'hst_here', name: 'Laptop', windows: true, plugins: [entry('A', 'Local Synth', 'instrument')] },
      { id: 'hst_aaa', name: 'Another PC', windows: false, plugins: [entry('D', 'Drum Kit', 'instrument')] },
    ]);

    const instruments = hosted.offered('instrument');
    expect(instruments.map((o) => [o.computer.name, o.computer.here, o.plugins.map((p) => p.name)])).toEqual([
      ['Laptop', true, ['Local Synth']],
      ['Another PC', false, ['Drum Kit']],
      ['Studio VM', false, ['Big Synth']],
    ]);
    expect(hosted.offered('effect').map((o) => [o.computer.name, o.plugins.map((p) => p.name)])).toEqual([
      ['Laptop', ['Local Verb']],
      ['Studio VM', ['Room']],
    ]);

    // the menu: a section for each computer, and a pick says which
    let picked: { name: string; on: string } | null = null;
    const menu = installedMenu('instrument', (e, on) => {
      picked = { name: e.name, on: on.id };
    });
    const headings = menu.filter((m) => 'heading' in m).map((m) => (m as { heading: string }).heading);
    expect(headings).toEqual([
      'Installed plugins on Laptop',
      'Installed plugins on Another PC',
      'Installed plugins on Studio VM',
    ]);
    const big = menu.find((m) => 'label' in m && m.label === 'Big Synth') as { hint: string; onSelect: () => void };
    expect(big.hint).toBe('Maker · VST2');
    big.onSelect();
    expect(picked).toEqual({ name: 'Big Synth', on: 'hst_vm' });

    // made for the computer it's on: the song says where it plays
    const vm = instruments[2]?.computer;
    const bigEntry = instruments[2]?.plugins[0];
    expect(vm && bigEntry && hosted.instrument(bigEntry, vm)).toEqual({
      type: 'plugin',
      plugin: { format: 'vst2', uid: 'B', name: 'Big Synth', vendor: 'Maker', version: '1.0', kind: 'instrument' },
      host: 'hst_vm',
      hostName: 'Studio VM',
    });
    // (and this computer's, unless said)
    expect(hosted.insert(entry('E', 'Local Verb', 'effect') as never).hosted).toMatchObject({
      host: 'hst_here',
      hostName: 'Laptop',
    });
  });

  it('offers a plugin host’s plugins with no HO[LO] Engine here (a phone)', () => {
    hosted.heard({
      type: 'catalog',
      host: null as never,
      plugins: [],
      blocked: [],
      scanning: false,
      formats: [],
      windows: false,
      folders: {},
    });
    hosted.setRemote([
      { id: 'hst_vm', name: 'Studio VM', windows: true, plugins: [entry('B', 'Big Synth', 'instrument', 'vst2')] },
    ]);
    const menu = installedMenu('instrument', () => {});
    expect(menu.map((m) => ('heading' in m ? m.heading : (m as { label: string }).label))).toEqual([
      'Installed plugins on Studio VM',
      'Big Synth',
    ]);
  });
});
