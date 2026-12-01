/**
 * What a device keeps of a pack's files, and what it plays: every pack's by their sha256, kept only once
 * checked to be those bytes, each pack's in a cache of its own; never what the server says isn't the
 * file now, whatever the pack's id, map or uid say; what it kept before taken over once (only if it's
 * the file); nothing fetched again while the pack stays as it is, and nothing deleted because the list
 * came without it.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askOf, cacheOf as cacheNameOf, fileUrl, impulseUrl } from '../src/audio/pack-urls.ts';

/** The device's cache storage: caches by name, each holding responses by address. */
const stores = new Map<string, Map<string, Response>>();
const where = (u: string) => {
  const x = new URL(u, 'http://studio');
  return x.pathname + x.search;
};
let keysTooLarge = false;
/** Addresses whose next look-up misses (what another asking puts there meanwhile isn't there yet). */
const notYet = new Set<string>();
const cacheOf = (name: string) => {
  // (opening one makes it, as the browser does)
  const store = stores.get(name) ?? new Map<string, Response>();
  stores.set(name, store);
  return {
    match: async (u: string) => (notYet.delete(where(u)) ? undefined : store.get(where(u))?.clone()),
    put: async (u: string, r: Response) => {
      store.set(where(u), new Response(await r.arrayBuffer(), { headers: r.headers }));
    },
    // (as Chromium's past some 16k entries)
    keys: async () => {
      if (keysTooLarge) throw new DOMException('Operation too large.', 'AbortError');
      return [...store.keys()].map((k) => new Request(`http://studio${k}`));
    },
    delete: async (u: string) => store.delete(where(u)),
  };
};
const fakeCaches = {
  open: async (name: string) => cacheOf(name),
  has: async (name: string) => stores.has(name),
  delete: async (name: string) => stores.delete(name),
  keys: async () => [...stores.keys()],
};
/** What a cache holds, once what's being kept in the background is (a turn later). */
const keptIn = async (name: string) => {
  await new Promise((ok) => setTimeout(ok, 0));
  return [...(stores.get(name)?.keys() ?? [])];
};

/** The server: each file's bytes now (and the sha256 a pinned map says of it, where that's other), and what's asked of it. */
const files = new Map<string, Uint8Array>();
const claimed = new Map<string, string>();
/** A file written while it's sent: these bytes go instead, said as the ones it had. */
const writtenMeanwhile = new Map<string, Uint8Array>();
const asked: string[] = [];
let hold: Promise<void> | null = null;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

beforeEach(() => {
  stores.clear();
  files.clear();
  claimed.clear();
  writtenMeanwhile.clear();
  asked.length = 0;
  hold = null;
  keysTooLarge = false;
  notYet.clear();
  vi.stubGlobal('caches', fakeCaches);
  // (there's no record kept in local storage any more: one that throws on any use proves it)
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('local storage');
    },
    setItem: () => {
      throw new Error('local storage');
    },
  });
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const u = new URL(url, 'http://studio');
    const path = decodeURIComponent(u.pathname);
    const body = files.get(path);
    if (hold) await hold;
    if (!body) return new Response('', { status: 404 });
    // as the server: an address that isn't the file's now is refused; its bytes said as what they are
    const h = u.searchParams.get('h');
    if (h && h !== (claimed.get(path) ?? sha(body))) return new Response('{}', { status: 409 });
    const headers = { 'holo-pack-stamp': sha(body) };
    return new Response((writtenMeanwhile.get(path) ?? body).slice(), { headers });
  });
});

/** The page's modules afresh (a visit: what the page held is gone; the device's storage stays). */
async function page() {
  vi.resetModules();
  return import('../src/audio/pack-files.ts');
}
const bytes = (n: number) => new Uint8Array([82, 73, 70, 70, n, n, n, n]);
const read = async (b: Promise<ArrayBuffer>) => new Uint8Array(await b);
const PINNED = '/packs/vsco2/files/a.wav';
const OWN = '/packs/mine-x/files/Keys/k.wav';
/** An instrument's map, as the server says its files' sha256. */
const mapOf = (h: Record<string, Uint8Array>) => ({
  hashes: Object.fromEntries(Object.entries(h).map(([f, b]) => [f, sha(b)])),
});
const UID1 = '1'.repeat(32);
const UID2 = '2'.repeat(32);

describe('a pack’s files’ addresses', () => {
  it('by their sha256, as the instrument’s map says them; kept in their pack’s cache; nothing kept without one', () => {
    const h = 'ab'.repeat(32);
    expect(fileUrl(askOf('vsco2', 'a b.wav', { 'a b.wav': h }))).toBe(`/packs/vsco2/files/a%20b.wav?h=${h}`);
    expect(fileUrl(askOf('mine-x', 'Keys/k.wav', { 'Keys/k.wav': h }))).toBe(`/packs/mine-x/files/Keys/k.wav?h=${h}`);
    expect(impulseUrl('mine-x', 'Hall', h)).toBe(`/api/packs/mine-x/impulses/Hall?h=${h}`);
    expect(cacheNameOf({ pack: 'mine-x', file: 'Keys/k.wav', h })).toBe('holo-pack:mine-x');
    expect(fileUrl(askOf('mine-x', 'Keys/k.wav', {}))).toBe('/packs/mine-x/files/Keys/k.wav');
    expect(cacheNameOf({ pack: 'mine-x', file: 'Keys/k.wav' })).toBeNull();
  });
});

describe('a pack of your own', () => {
  it('put in place of one alike in its id, map, uid and sizes, but not its bytes: the new bytes, never the old', async () => {
    files.set(OWN, bytes(1));
    let f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) })))).toEqual(bytes(1));
    expect(await keptIn('holo-pack:mine-x')).toEqual([`${OWN}?h=${sha(bytes(1))}`]);
    // (the same stamp, the same uid: only its file's bytes are others)
    files.set(OWN, bytes(2));
    f = await page();
    expect(await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }])).toEqual([]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(2) })))).toEqual(bytes(2));
    expect(asked.at(-1)).toBe(`${OWN}?h=${sha(bytes(2))}`);
  });

  it('a page still on the old map: refused by the server, nothing kept, the list asked again', async () => {
    files.set(OWN, bytes(1));
    const f = await page();
    const said: string[] = [];
    f.onStalePack((p) => said.push(p));
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    files.set(OWN, bytes(2));
    const { StalePack } = await import('../src/audio/pack-fetch.ts');
    await expect(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }))).rejects.toBeInstanceOf(
      StalePack,
    );
    expect(await keptIn('holo-pack:mine-x')).toEqual([]);
    expect(said).toEqual(['mine-x']);
  });

  it('a file written while it came: not kept, its map asked for again', async () => {
    files.set(OWN, bytes(1));
    writtenMeanwhile.set(OWN, bytes(2));
    const f = await page();
    const said: string[] = [];
    f.onStalePack((p) => said.push(p));
    await f.followPacks([{ id: 'mine-x', stamp: 's1' }]);
    const { StalePack } = await import('../src/audio/pack-fetch.ts');
    await expect(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }))).rejects.toBeInstanceOf(
      StalePack,
    );
    expect(await keptIn('holo-pack:mine-x')).toEqual([]);
    expect(said).toEqual(['mine-x']);
  });

  it('another pack under its id (another uid): what was kept of the last goes; a uid given to one that had none lets go of nothing', async () => {
    files.set(OWN, bytes(1));
    let f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1' }]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    // given a uid (a song file took it): nothing let go of, nothing fetched again
    f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's2', uid: UID1 }]);
    const n = asked.length;
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) })))).toEqual(bytes(1));
    expect(asked.length).toBe(n);
    // removed elsewhere, another imported under its id
    files.set(OWN, bytes(2));
    f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's3', uid: UID2 }]);
    expect(stores.has('holo-pack:mine-x')).toBe(false);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(2) })))).toEqual(bytes(2));
  });

  it('two tabs: the one noticing later doesn’t let go of what the other fetched of the new pack', async () => {
    files.set(OWN, bytes(1));
    const tabA = await page();
    await tabA.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    await tabA.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    files.set(OWN, bytes(2));
    const tabB = await page();
    await tabB.followPacks([{ id: 'mine-x', stamp: 's2', uid: UID2 }]);
    await tabB.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(2) }));
    const n = asked.length;
    expect(await tabA.followPacks([{ id: 'mine-x', stamp: 's2', uid: UID2 }])).toEqual(['mine-x']);
    expect(await keptIn('holo-pack:mine-x')).toEqual([`${OWN}?h=${sha(bytes(2))}`]);
    expect(await read(tabA.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(2) })))).toEqual(
      bytes(2),
    );
    expect(asked.length).toBe(n);
  });

  it('a file still coming when the pack is removed here isn’t kept (nor its cache made again)', async () => {
    files.set(OWN, bytes(1));
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    let release!: () => void;
    hold = new Promise<void>((ok) => {
      release = ok;
    });
    const coming = f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    await new Promise((ok) => setTimeout(ok, 0));
    await f.forgetPackFiles('mine-x');
    release();
    await coming;
    expect(await keptIn('holo-pack:mine-x')).toEqual([]);
    expect(stores.has('holo-pack:mine-x')).toBe(false);
  });

  it('mine-x another pack leaves mine-x-2’s files as they are', async () => {
    files.set(OWN, bytes(1));
    files.set('/packs/mine-x-2/files/Keys/k.wav', bytes(5));
    const f = await page();
    const list = (uid: string) => [
      { id: 'mine-x', stamp: uid, uid },
      { id: 'mine-x-2', stamp: 'k2', uid: '3'.repeat(32) },
    ];
    await f.followPacks(list(UID1));
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    await f.packFileData('mine-x-2', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(5) }));
    expect(await f.followPacks(list(UID2))).toEqual(['mine-x']);
    expect(stores.has('holo-pack:mine-x-2')).toBe(true);
    expect(stores.has('holo-pack:mine-x')).toBe(false);
  });
});

describe('a pinned pack', () => {
  it('a file another version changed is fetched; one it didn’t isn’t; one coming meanwhile is kept only as its own sha256', async () => {
    files.set(PINNED, bytes(1));
    files.set('/packs/vsco2/files/b.wav', bytes(3));
    const map1 = mapOf({ 'a.wav': bytes(1), 'b.wav': bytes(3) });
    let f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p1' }]);
    let release!: () => void;
    hold = new Promise<void>((ok) => {
      release = ok;
    });
    const coming = f.packFileData('vsco2', 'a.wav', 1, map1);
    await new Promise((ok) => setTimeout(ok, 0));
    // installed again from a newer lock: a's bytes another, b's the same
    files.set(PINNED, bytes(2));
    await f.followPacks([{ id: 'vsco2', stamp: 'p2' }]);
    hold = null;
    release();
    // (the server had read the old file: those bytes, kept at their own sha256's address, never another's)
    expect(await read(coming)).toEqual(bytes(1));
    expect(await keptIn('holo-pack:vsco2')).toEqual([`${PINNED}?h=${sha(bytes(1))}`]);
    await f.packFileData('vsco2', 'b.wav', 1, map1);
    const map2 = mapOf({ 'a.wav': bytes(2), 'b.wav': bytes(3) });
    f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p2' }]);
    const n = asked.length;
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map2))).toEqual(bytes(2));
    expect(await read(f.packFileData('vsco2', 'b.wav', 1, map2))).toEqual(bytes(3));
    expect(asked.slice(n)).toEqual([`${PINNED}?h=${sha(bytes(2))}`]);
  });

  it('a file whose bytes aren’t its pinned sha256’s (the server says so): played, not kept', async () => {
    files.set(PINNED, bytes(7));
    claimed.set(PINNED, sha(bytes(1)));
    const f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p1' }]);
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) })))).toEqual(bytes(7));
    expect(await keptIn('holo-pack:vsco2')).toEqual([]);
  });
});

describe('what a device kept before files were kept by what they are', () => {
  it('a file is taken over if its bytes are the file’s (nothing fetched), and let go of there; one that isn’t, fetched', async () => {
    files.set(PINNED, bytes(1));
    files.set('/packs/vsco2/files/b.wav', bytes(3));
    files.set(OWN, bytes(4));
    const legacy = cacheOf('holo-samples-v1');
    await legacy.put(PINNED, new Response(bytes(1)));
    await legacy.put('/packs/vsco2/files/b.wav', new Response(bytes(9)));
    // (a pack of your own's: the same, its sha256 worked out by the server)
    await legacy.put(OWN, new Response(bytes(4)));
    const f = await page();
    await f.followPacks([
      { id: 'vsco2', stamp: 'p1' },
      { id: 'mine-x', stamp: 's1' },
    ]);
    const map = mapOf({ 'a.wav': bytes(1), 'b.wav': bytes(3) });
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(1));
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(4) })))).toEqual(bytes(4));
    expect(asked).toEqual([]);
    expect(await read(f.packFileData('vsco2', 'b.wav', 1, map))).toEqual(bytes(3));
    expect(asked).toEqual([`/packs/vsco2/files/b.wav?h=${sha(bytes(3))}`]);
    expect(await keptIn('holo-samples-v1')).toEqual([]);
    expect((await keptIn('holo-pack:vsco2')).sort()).toEqual([
      `${PINNED}?h=${sha(bytes(1))}`,
      `/packs/vsco2/files/b.wav?h=${sha(bytes(3))}`,
    ]);
    expect(await keptIn('holo-pack:mine-x')).toEqual([`${OWN}?h=${sha(bytes(4))}`]);
  });

  it('a file another asking moved over meanwhile is found where it went (nothing fetched)', async () => {
    files.set(OWN, bytes(4));
    const url = `${OWN}?h=${sha(bytes(4))}`;
    // (the other asking: kept in the pack's cache, then let go of in the old one, between this one's two looks)
    await cacheOf('holo-pack:mine-x').put(url, new Response(bytes(4)));
    await cacheOf('holo-samples-v1').put('/packs/mine-x/files/other.wav', new Response(bytes(5)));
    notYet.add(url);
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1' }]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(4) })))).toEqual(bytes(4));
    expect(asked).toEqual([]);
  });

  it('is never looked through (Chromium can’t past some 16k entries), and goes after a month with nothing taken from it', async () => {
    keysTooLarge = true;
    await cacheOf('holo-samples-v1').put(PINNED, new Response(bytes(1)));
    files.set(OWN, bytes(1));
    const now = Date.now();
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    // another pack: let go of by its cache's name alone
    expect(await f.followPacks([{ id: 'mine-x', stamp: 's2', uid: UID2 }])).toEqual(['mine-x']);
    expect(stores.has('holo-pack:mine-x')).toBe(false);
    expect(stores.has('holo-samples-v1')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 24 * 3600 * 1000);
    await f.followPacks([{ id: 'mine-x', stamp: 's2', uid: UID2 }]);
    expect(stores.has('holo-samples-v1')).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('a pack that stays as it is', () => {
  it('is never fetched again, visit after visit', async () => {
    files.set(OWN, bytes(1));
    files.set(PINNED, bytes(3));
    const list = [
      { id: 'mine-x', stamp: 's1', uid: UID1 },
      { id: 'vsco2', stamp: 'p1' },
    ];
    const own = mapOf({ 'Keys/k.wav': bytes(1) });
    const map = mapOf({ 'a.wav': bytes(3) });
    let f = await page();
    await f.followPacks(list);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, own);
    await f.packFileData('vsco2', 'a.wav', 1, map);
    const n = asked.length;
    for (let visit = 0; visit < 3; visit++) {
      f = await page();
      expect(await f.followPacks(list)).toEqual([]);
      expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, own))).toEqual(bytes(1));
      expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(3));
    }
    expect(asked.length).toBe(n);
  });

  it('a list without it (the data folder not there yet) deletes nothing this device kept', async () => {
    files.set(OWN, bytes(1));
    const own = mapOf({ 'Keys/k.wav': bytes(1) });
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, own);
    expect(await f.followPacks([])).toEqual([]);
    expect(await keptIn('holo-pack:mine-x')).toEqual([`${OWN}?h=${sha(bytes(1))}`]);
    // back: nothing fetched again
    const n = asked.length;
    await f.followPacks([{ id: 'mine-x', stamp: 's1', uid: UID1 }]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, own);
    expect(asked.length).toBe(n);
  });
});

describe('the library, once a pack is another', () => {
  it('lets the audio thread go of it, and says so; and asks again when the server says so, the list unchanged', async () => {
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
    const { stalePack } = await import('../src/audio/pack-files.ts');
    const library = new SampleLibrary();
    const told: string[][] = [];
    library.onPacksChanged((packs) => told.push(packs));
    const listing = (stamp: string) =>
      new TextEncoder().encode(
        JSON.stringify([{ id: 'mine-x', name: 'X', license: '', credit: '', stamp, uid: UID1, instruments: [] }]),
      );
    files.set('/api/packs', listing('aaaa'));
    await library.refresh();
    await library.refresh();
    expect([forgotten, told]).toEqual([[], []]);
    files.set('/api/packs', listing('bbbb'));
    await library.refresh();
    expect([forgotten, told]).toEqual([[['mine-x']], [['mine-x']]]);
    // the server refused a file of it (a map from before): the list again, the pack let go of all the same
    stalePack('mine-x');
    await new Promise((ok) => setTimeout(ok, 400));
    expect(told.at(-1)).toEqual(['mine-x']);
    vi.doUnmock('../src/audio/engine.ts');
  });
});
