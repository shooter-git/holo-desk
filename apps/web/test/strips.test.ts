import { PLUGINS } from '@holo/session';
import { describe, expect, it, vi } from 'vitest';
import { pluginPlace, rowProps, slotName, stripRows } from '../src/ui/strips.ts';

describe('a plugin’s name on a strip’s slot', () => {
  it('goes by a mixer’s word where the whole name wouldn’t fit', () => {
    expect(slotName('eq', 'Channel EQ')).toBe('EQ');
    expect(slotName('compressor', 'Compressor')).toBe('Comp');
    expect(slotName('drummer', 'Session Drummer')).toBe('Drummer');
  });

  it('is the name itself where that fits, and for a plugin it doesn’t know', () => {
    expect(slotName('chorus', 'Chorus')).toBe('Chorus');
    expect(slotName('something-new', 'Something New')).toBe('Something New');
  });

  it('fits the slot for every plugin there is: nine letters at most', () => {
    for (const p of PLUGINS) expect(slotName(p.type, p.name).length, p.name).toBeLessThanOrEqual(9);
  });
});

describe('where a plugin stands on its channel', () => {
  const fx = (id: string) => ({ id, type: 'eq', bypass: false, params: {} });
  const channel = (...ids: string[]) => ({ inserts: ids.map(fx) });
  const song = {
    tracks: [{ id: 'trk', midiFx: [fx('arp'), fx('harmony')], channel: channel('eq', 'comp', 'delay') }],
    buses: [{ id: 'bus', channel: channel('hall') }],
    master: channel('glue', 'limiter'),
  } as unknown as Parameters<typeof pluginPlace>[0];

  it('counts a track’s MIDI effects from their own top, whatever audio effects it has', () => {
    expect(pluginPlace(song, 'trk', 'arp')).toEqual({ index: 0, count: 2 });
    expect(pluginPlace(song, 'trk', 'harmony')).toEqual({ index: 1, count: 2 });
  });

  it('and its audio effects from theirs', () => {
    expect(pluginPlace(song, 'trk', 'eq')).toEqual({ index: 0, count: 3 });
    expect(pluginPlace(song, 'trk', 'delay')).toEqual({ index: 2, count: 3 });
  });

  it('finds a bus’s and Stereo Out’s', () => {
    expect(pluginPlace(song, 'bus', 'hall')).toEqual({ index: 0, count: 1 });
    expect(pluginPlace(song, 'master', 'limiter')).toEqual({ index: 1, count: 2 });
  });

  it('is nothing for a plugin the channel hasn’t got', () => {
    expect(pluginPlace(song, 'trk', 'hall')).toBeNull();
    expect(pluginPlace(song, 'nowhere', 'eq')).toBeNull();
  });
});

describe('a row of strips opened again', () => {
  it('opens with the height it last measured, and whether that was short, and sets the height only when it changes', () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(call: () => void) {
          resized = call;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '360px' }));
    const style = new Map<string, string>();
    let sets = 0;
    const row = {
      className: 'mixer',
      clientHeight: 300,
      scrollHeight: 900,
      scrollTop: 0,
      style: {
        getPropertyValue: (k: string) => style.get(k) ?? '',
        setProperty: (k: string, v: string) => {
          sets++;
          style.set(k, v);
        },
      },
      toggleAttribute: () => true,
    };
    // never measured: it opens as it always did
    expect(rowProps('mixer')).toEqual({});
    const stop = stripRows(row as unknown as HTMLElement);
    expect(style.get('--strips-h')).toBe('300px');
    expect(rowProps('mixer')).toEqual({ style: { '--strips-h': '300px' }, 'data-short': true });
    // measured again at the same height: not set again (a new height has the whole row styled again)
    resized();
    expect(sets).toBe(1);
    row.clientHeight = 500;
    resized();
    expect(style.get('--strips-h')).toBe('500px');
    expect(rowProps('mixer')).toEqual({ style: { '--strips-h': '500px' } });
    // another kind of row keeps its own
    expect(rowProps('inspector-strips')).toEqual({});
    stop?.();
    vi.unstubAllGlobals();
  });
});
