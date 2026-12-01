/**
 * What a device keeps of a pack's files, and which install of the pack it's of: once another pack is
 * installed under the id, the device fetches its files and keeps none of the first's (in its cache
 * storage and in the page); while the pack stays as it is, nothing is fetched again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { packFileUrl, packImpulseUrl, packOfUrl } from '../src/audio/pack-urls.ts';

/** The device's cache storage, by address (what the studio keeps of each file). */
const kept = new Map<string, Uint8Array>();
const where = (u: string) => {
  const x = new URL(u, 'http://studio');
  return x.pathname + x.search;
};
const cache = {
  match: async (u: string) => {
    const b = kept.get(where(u));
    return b ? new Response(b.slice()) : undefined;
  },
  put: async (u: string, r: Response) => {
    kept.set(where(u), new Uint8Array(await r.arrayBuffer()));
  },
  keys: async () => [...kept.keys()].map((k) => new Request(`http://studio${k}`)),
  delete: async (r: Request | string) => kept.delete(where(typeof r === 'string' ? r : r.url)),
};
/** What the server has now, by address (an install's stamp aside); and what's asked of it. */
const served = new Map<string, Uint8Array | string>();
const asked: { url: string; init?: RequestInit }[] = [];
const storage = new Map<string, string>();

beforeEach(() => {
  kept.clear();
  served.clear();
  asked.length = 0;
  storage.clear();
  vi.stubGlobal('caches', { open: async () => cache });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push({ url, ...(init ? { init } : {}) });
    const body = served.get(new URL(url, 'http://studio').pathname);
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
});

/** The page's modules afresh (a reload: what the page held is gone; the device's storage stays). */
async function page() {
  vi.resetModules();
  return import('../src/audio/pack-files.ts');
}
const bytes = (n: number) => new Uint8Array([82, 73, 70, 70, n, n, n, n]);
const read = async (b: Promise<ArrayBuffer>) => new Uint8Array(await b);
/** A context whose decoding gives the file's bytes as its samples. */
const ctx = {
  sampleRate: 48000,
  decodeAudioData: async (b: ArrayBuffer) => {
    const data = Float32Array.from(new Uint8Array(b));
    return { length: data.length, numberOfChannels: 1, sampleRate: 48000, getChannelData: () => data };
  },
} as unknown as BaseAudioContext;
const FILE = '/packs/mine-x/files/Keys/k.wav';

describe('a pack’s files’ addresses', () => {
  it('carry which install they’re of for a pack of your own, and stay as they are for one HO[LO] pins', () => {
    expect(packFileUrl('mine-x', 'Keys/k one.wav', { stamp: 'ab12', v: 'ab12' })).toBe(
      '/packs/mine-x/files/Keys/k%20one.wav?v=ab12',
    );
    expect(packFileUrl('vsco2', 'a.wav', { stamp: 'cd34' })).toBe('/packs/vsco2/files/a.wav');
    expect(packImpulseUrl('mine-x', 'Hall', { stamp: 'ab12', v: 'ab12' })).toBe(
      '/api/packs/mine-x/impulses/Hall?v=ab12',
    );
    expect(packOfUrl('http://studio/packs/mine-x/files/Keys/k.wav?v=ab12')).toEqual({ pack: 'mine-x', v: 'ab12' });
    expect(packOfUrl('http://studio/api/packs/vsco2/impulses/Hall')).toEqual({ pack: 'vsco2', v: null });
    expect(packOfUrl('http://studio/api/projects/p/files/aud_x')).toBeNull();
  });
});

describe('a device that kept a pack’s files, once another pack is installed under its id', () => {
  it('a pack of your own: the next visit fetches the new install’s, and keeps none of the first’s', async () => {
    served.set(FILE, bytes(1));
    let f = await page();
    expect(await f.setPackStamps([{ id: 'mine-x', stamp: 'aaaa', v: 'aaaa' }])).toEqual([]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(1));
    expect([...kept.keys()]).toEqual([`${FILE}?v=aaaa`]);
    // removed, and another installed under its id (from another device); this one opens the studio again
    served.set(FILE, bytes(2));
    f = await page();
    expect(await f.setPackStamps([{ id: 'mine-x', stamp: 'bbbb', v: 'bbbb' }])).toEqual(['mine-x']);
    expect([...kept.keys()]).toEqual([]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(2));
    expect([...kept.keys()]).toEqual([`${FILE}?v=bbbb`]);
  });

  it('within one visit too: the decoded file and the instrument’s map the page holds go with it', async () => {
    served.set(FILE, bytes(1));
    served.set(
      '/api/packs/mine-x/instruments/keys',
      JSON.stringify({ pack: 'mine-x', name: 'keys', stamp: 'aaaa', v: 'aaaa', zones: [] }),
    );
    const f = await page();
    await f.setPackStamps([{ id: 'mine-x', stamp: 'aaaa', v: 'aaaa' }]);
    expect((await f.instrumentManifest('mine-x', 'keys')).stamp).toBe('aaaa');
    expect([...(await f.sampleFile('mine-x', 'Keys/k.wav', ctx))[0]]).toEqual([...bytes(1)]);
    served.set(FILE, bytes(2));
    served.set(
      '/api/packs/mine-x/instruments/keys',
      JSON.stringify({ pack: 'mine-x', name: 'keys', stamp: 'bbbb', v: 'bbbb', zones: [] }),
    );
    expect(await f.setPackStamps([{ id: 'mine-x', stamp: 'bbbb', v: 'bbbb' }])).toEqual(['mine-x']);
    expect((await f.instrumentManifest('mine-x', 'keys')).stamp).toBe('bbbb');
    expect([...(await f.sampleFile('mine-x', 'Keys/k.wav', ctx))[0]]).toEqual([...bytes(2)]);
    expect([...kept.keys()]).toEqual([`${FILE}?v=bbbb`]);
  });

  it('a pack HO[LO] pins: its addresses as they were, what was kept let go, the next file checked with the server', async () => {
    const pinned = '/packs/vsco2/files/a.wav';
    served.set(pinned, bytes(1));
    let f = await page();
    await f.setPackStamps([{ id: 'vsco2', stamp: 'p1' }]);
    expect(await read(f.packFileData('vsco2', 'a.wav'))).toEqual(bytes(1));
    expect([...kept.keys()]).toEqual([pinned]);
    // (asked for past what the browser keeps of its own: a pinned pack's file may be another since)
    expect(asked.at(-1)).toEqual({ url: pinned, init: { cache: 'no-cache' } });
    served.set(pinned, bytes(2));
    f = await page();
    expect(await f.setPackStamps([{ id: 'vsco2', stamp: 'p2' }])).toEqual(['vsco2']);
    expect([...kept.keys()]).toEqual([]);
    expect(await read(f.packFileData('vsco2', 'a.wav'))).toEqual(bytes(2));
  });

  it('a pack that’s gone: what was kept of it let go', async () => {
    served.set(FILE, bytes(1));
    let f = await page();
    await f.setPackStamps([{ id: 'mine-x', stamp: 'aaaa', v: 'aaaa' }]);
    await f.packFileData('mine-x', 'Keys/k.wav');
    f = await page();
    expect(await f.setPackStamps([])).toEqual(['mine-x']);
    expect([...kept.keys()]).toEqual([]);
  });
});

describe('a pack that stays as it is', () => {
  it('is never fetched again: not on the next visit, not on the next play', async () => {
    served.set(FILE, bytes(1));
    served.set('/packs/vsco2/files/a.wav', bytes(3));
    const list = [
      { id: 'mine-x', stamp: 'aaaa', v: 'aaaa' },
      { id: 'vsco2', stamp: 'p1' },
    ];
    let f = await page();
    await f.setPackStamps(list);
    await f.packFileData('mine-x', 'Keys/k.wav');
    await f.packFileData('vsco2', 'a.wav');
    const before = asked.length;
    const was = [...kept.keys()];
    for (let visit = 0; visit < 3; visit++) {
      f = await page();
      expect(await f.setPackStamps(list)).toEqual([]);
      expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(1));
      expect(await read(f.packFileData('vsco2', 'a.wav'))).toEqual(bytes(3));
    }
    expect(asked.length).toBe(before);
    expect([...kept.keys()]).toEqual(was);
  });

  it('seen for the first time, a pack of your own’s files kept at another address are let go; a pinned pack’s stay', async () => {
    for (const k of [
      FILE,
      `${FILE}?v=old0`,
      `${FILE}?v=aaaa`,
      '/packs/vsco2/files/a.wav',
      '/api/packs/mine-x/impulses/Hall',
    ])
      kept.set(k, bytes(9));
    const f = await page();
    expect(
      await f.setPackStamps([
        { id: 'mine-x', stamp: 'aaaa', v: 'aaaa' },
        { id: 'vsco2', stamp: 'p1' },
      ]),
    ).toEqual([]);
    expect([...kept.keys()].sort()).toEqual([`${FILE}?v=aaaa`, '/packs/vsco2/files/a.wav']);
  });
});

describe('the library, once a pack is another install', () => {
  it('lets the audio thread go of it, and says so for the song’s instruments to be loaded again', async () => {
    vi.resetModules();
    const forgotten: string[][] = [];
    vi.doMock('../src/audio/engine.ts', () => ({
      engine: {
        onRestart: () => undefined,
        onForget: () => undefined,
        forgetPacks: (packs: string[]) => forgotten.push(packs),
      },
    }));
    const { SampleLibrary } = await import('../src/audio/samples.ts');
    const library = new SampleLibrary();
    const told: string[][] = [];
    library.onPacksChanged((packs) => told.push(packs));
    const listing = (stamp: string) =>
      JSON.stringify([{ id: 'mine-x', name: 'X', license: '', credit: '', stamp, v: stamp, instruments: [] }]);
    served.set('/api/packs', listing('aaaa'));
    await library.refresh();
    served.set('/api/packs', listing('aaaa'));
    await library.refresh();
    expect([forgotten, told]).toEqual([[], []]);
    served.set('/api/packs', listing('bbbb'));
    await library.refresh();
    expect([forgotten, told]).toEqual([[['mine-x']], [['mine-x']]]);
    vi.doUnmock('../src/audio/engine.ts');
  });
});
