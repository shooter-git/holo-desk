/**
 * What a device keeps of a pack's files, and what it plays: a pinned pack's by their sha256, any other's
 * by which install it's of, each pack's install in a cache of its own; never what the server says isn't
 * the pack's now; what it kept before taken over once (a pinned file only if it's the file); nothing
 * fetched again while the pack stays as it is, and nothing deleted because the list came without it.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askOf, cacheNamed, fileUrl, impulseUrl } from '../src/audio/pack-urls.ts';

/** The device's cache storage: caches by name, each holding responses by address. */
const stores = new Map<string, Map<string, Response>>();
const where = (u: string) => {
  const x = new URL(u, 'http://studio');
  return x.pathname + x.search;
};
let keysTooLarge = false;
const cacheOf = (name: string) => {
  // (opening one makes it, as the browser does)
  const store = stores.get(name) ?? new Map<string, Response>();
  stores.set(name, store);
  return {
    match: async (u: string) => store.get(where(u))?.clone(),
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

/** The server: each file's bytes now, each pack's install now, and what's asked of it. */
const files = new Map<string, Uint8Array>();
const installOf = new Map<string, string>();
const asked: string[] = [];
let hold: Promise<void> | null = null;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const tagOf = (b: Uint8Array) => `W/"${sha(b).slice(0, 12)}"`;

beforeEach(() => {
  stores.clear();
  files.clear();
  installOf.clear();
  asked.length = 0;
  hold = null;
  keysTooLarge = false;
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
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(url);
    const u = new URL(url, 'http://studio');
    const pack = decodeURIComponent(u.pathname.split('/')[2] ?? '');
    const body = files.get(decodeURIComponent(u.pathname));
    if (hold) await hold;
    if (!body) return new Response('', { status: 404 });
    // as the server: an address of another file, or another install, is refused
    const h = u.searchParams.get('h');
    const v = u.searchParams.get('v');
    if (h && h !== sha(body)) return new Response('{}', { status: 409 });
    if (v && v !== installOf.get(pack)) return new Response('{}', { status: 409 });
    // (its tag, as the server's: the same file, the same tag; asked with it, an answer without the bytes)
    const etag = tagOf(body);
    const headers = { 'holo-pack-stamp': h ?? v ?? '', etag };
    if ((init?.headers as Record<string, string> | undefined)?.['if-none-match'] === etag)
      return new Response(null, { status: 304, headers });
    return new Response(body.slice(), { headers });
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

describe('a pack’s files’ addresses', () => {
  it('a pinned pack’s by their sha256, any other’s by its install; the cache each is kept in', () => {
    const h = 'ab'.repeat(32);
    expect(fileUrl(askOf('vsco2', 'a b.wav', { hashed: true }, { 'a b.wav': h }))).toBe(
      `/packs/vsco2/files/a%20b.wav?h=${h}`,
    );
    expect(fileUrl(askOf('mine-x', 'Keys/k.wav', { v: '12ab' }))).toBe('/packs/mine-x/files/Keys/k.wav?v=12ab');
    expect(impulseUrl('mine-x', 'Hall', { v: '12ab' })).toBe('/api/packs/mine-x/impulses/Hall?v=12ab');
    expect(cacheNamed('holo-pack:mine-x@12ab')).toEqual({ pack: 'mine-x', v: '12ab' });
    expect(cacheNamed('holo-pack:vsco2')).toEqual({ pack: 'vsco2', v: null });
    expect(cacheNamed('holo-samples-v1')).toBeNull();
  });
});

describe('a pack of your own installed again under its id', () => {
  it('another device: the next visit fetches the new install’s file, and lets go of the first’s cache', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    let f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(1));
    expect(await keptIn('holo-pack:mine-x@aaaa')).toEqual([`${OWN}?v=aaaa`]);
    files.set(OWN, bytes(2));
    installOf.set('mine-x', 'bbbb');
    f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }]);
    expect(stores.has('holo-pack:mine-x@aaaa')).toBe(false);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(2));
  });

  it('a page still on the old map: refused by the server, nothing kept under the old install, the list asked again', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    const f = await page();
    const said: string[] = [];
    f.onStalePack((p) => said.push(p));
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    files.set(OWN, bytes(2));
    installOf.set('mine-x', 'bbbb');
    const { StalePack } = await import('../src/audio/pack-fetch.ts');
    await expect(f.packFileData('mine-x', 'Keys/k.wav', 1, { v: 'aaaa' })).rejects.toBeInstanceOf(StalePack);
    expect(await keptIn('holo-pack:mine-x@aaaa')).toEqual([]);
    expect(said).toEqual(['mine-x']);
  });

  it('a file still coming when the page lets go of its install isn’t kept (nor its cache made again)', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    let release!: () => void;
    hold = new Promise<void>((ok) => {
      release = ok;
    });
    const coming = f.packFileData('mine-x', 'Keys/k.wav');
    await new Promise((ok) => setTimeout(ok, 0));
    await f.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }]);
    release();
    await coming;
    expect(stores.has('holo-pack:mine-x@aaaa')).toBe(false);
  });

  it('two tabs: the one noticing later doesn’t let go of what the other fetched of the new install', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    const tabA = await page();
    await tabA.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    await tabA.packFileData('mine-x', 'Keys/k.wav');
    files.set(OWN, bytes(2));
    installOf.set('mine-x', 'bbbb');
    const tabB = await page();
    await tabB.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }]);
    await tabB.packFileData('mine-x', 'Keys/k.wav');
    const n = asked.length;
    expect(await tabA.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }])).toEqual(['mine-x']);
    expect(await keptIn('holo-pack:mine-x@bbbb')).toEqual([`${OWN}?v=bbbb`]);
    expect(await read(tabA.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(2));
    expect(asked.length).toBe(n);
  });

  it('mine-x installed again leaves mine-x-2’s files as they are', async () => {
    files.set(OWN, bytes(1));
    files.set('/packs/mine-x-2/files/Keys/k.wav', bytes(5));
    installOf.set('mine-x', 'aaaa');
    installOf.set('mine-x-2', 'cccc');
    const f = await page();
    const list = (v: string) => [
      { id: 'mine-x', stamp: v, v },
      { id: 'mine-x-2', stamp: 'k2', v: 'cccc' },
    ];
    await f.followPacks(list('aaaa'));
    await f.packFileData('mine-x', 'Keys/k.wav');
    await f.packFileData('mine-x-2', 'Keys/k.wav');
    installOf.set('mine-x', 'bbbb');
    expect(await f.followPacks(list('bbbb'))).toEqual(['mine-x']);
    expect(stores.has('holo-pack:mine-x-2@cccc')).toBe(true);
    expect(stores.has('holo-pack:mine-x@aaaa')).toBe(false);
  });
});

describe('a pinned pack', () => {
  it('a file another version changed is fetched; one it didn’t isn’t; one coming meanwhile is kept only as its own sha256', async () => {
    files.set(PINNED, bytes(1));
    files.set('/packs/vsco2/files/b.wav', bytes(3));
    const map1 = { hashed: true, hashes: { 'a.wav': sha(bytes(1)), 'b.wav': sha(bytes(3)) } };
    let f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p1', hashed: true }]);
    let release!: () => void;
    hold = new Promise<void>((ok) => {
      release = ok;
    });
    const coming = f.packFileData('vsco2', 'a.wav', 1, map1);
    await new Promise((ok) => setTimeout(ok, 0));
    // installed again from a newer lock: a's bytes another, b's the same
    files.set(PINNED, bytes(2));
    await f.followPacks([{ id: 'vsco2', stamp: 'p2', hashed: true }]);
    hold = null;
    release();
    // (the server had read the old file: those bytes, kept at their own sha256's address, never another's)
    expect(await read(coming)).toEqual(bytes(1));
    expect(await keptIn('holo-pack:vsco2')).toEqual([`${PINNED}?h=${sha(bytes(1))}`]);
    await f.packFileData('vsco2', 'b.wav', 1, map1);
    const map2 = { hashed: true, hashes: { 'a.wav': sha(bytes(2)), 'b.wav': sha(bytes(3)) } };
    f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p2', hashed: true }]);
    const n = asked.length;
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map2))).toEqual(bytes(2));
    expect(await read(f.packFileData('vsco2', 'b.wav', 1, map2))).toEqual(bytes(3));
    expect(asked.slice(n)).toEqual([`${PINNED}?h=${sha(bytes(2))}`]);
  });
});

describe('what a device kept before files were kept by what they are', () => {
  it('a pinned file is taken over if its bytes are the file’s (nothing fetched), and let go of there; one that isn’t, fetched', async () => {
    files.set(PINNED, bytes(1));
    files.set('/packs/vsco2/files/b.wav', bytes(3));
    const legacy = cacheOf('holo-samples-v1');
    await legacy.put(PINNED, new Response(bytes(1)));
    await legacy.put('/packs/vsco2/files/b.wav', new Response(bytes(9)));
    const f = await page();
    await f.followPacks([{ id: 'vsco2', stamp: 'p1', hashed: true }]);
    const map = { hashed: true, hashes: { 'a.wav': sha(bytes(1)), 'b.wav': sha(bytes(3)) } };
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(1));
    expect(asked).toEqual([]);
    expect(await read(f.packFileData('vsco2', 'b.wav', 1, map))).toEqual(bytes(3));
    expect(asked).toEqual([`/packs/vsco2/files/b.wav?h=${sha(bytes(3))}`]);
    expect(await keptIn('holo-samples-v1')).toEqual([]);
    expect((await keptIn('holo-pack:vsco2')).sort()).toEqual([
      `${PINNED}?h=${sha(bytes(1))}`,
      `/packs/vsco2/files/b.wav?h=${sha(bytes(3))}`,
    ]);
  });

  it('a pack of your own’s is taken over if the server says it’s the file there now (no bytes sent); else the new one', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    await cacheOf('holo-samples-v1').put(OWN, new Response(bytes(1), { headers: { etag: tagOf(bytes(1)) } }));
    let f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(1));
    // asked once, answered without its bytes
    expect(asked).toEqual([`${OWN}?v=aaaa`]);
    expect(await keptIn('holo-samples-v1')).toEqual([]);
    // what was kept before is of another pack installed under the id since: the new file comes instead
    await cacheOf('holo-samples-v1').put(OWN, new Response(bytes(1), { headers: { etag: tagOf(bytes(1)) } }));
    files.set(OWN, bytes(2));
    installOf.set('mine-x', 'bbbb');
    f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(2));
    expect(await keptIn('holo-pack:mine-x@bbbb')).toEqual([`${OWN}?v=bbbb`]);
  });

  it('is never looked through (Chromium can’t past some 16k entries), and goes after a month with nothing taken from it', async () => {
    keysTooLarge = true;
    await cacheOf('holo-samples-v1').put(PINNED, new Response(bytes(1)));
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    const now = Date.now();
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    await f.packFileData('mine-x', 'Keys/k.wav');
    // swapped: let go of by its cache's name alone
    installOf.set('mine-x', 'bbbb');
    expect(await f.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }])).toEqual(['mine-x']);
    expect(stores.has('holo-pack:mine-x@aaaa')).toBe(false);
    expect(stores.has('holo-samples-v1')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 24 * 3600 * 1000);
    await f.followPacks([{ id: 'mine-x', stamp: 's2', v: 'bbbb' }]);
    expect(stores.has('holo-samples-v1')).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('a pack that stays as it is', () => {
  it('is never fetched again, visit after visit', async () => {
    files.set(OWN, bytes(1));
    files.set(PINNED, bytes(3));
    installOf.set('mine-x', 'aaaa');
    const list = [
      { id: 'mine-x', stamp: 's1', v: 'aaaa' },
      { id: 'vsco2', stamp: 'p1', hashed: true },
    ];
    const map = { hashed: true, hashes: { 'a.wav': sha(bytes(3)) } };
    let f = await page();
    await f.followPacks(list);
    await f.packFileData('mine-x', 'Keys/k.wav');
    await f.packFileData('vsco2', 'a.wav', 1, map);
    const n = asked.length;
    for (let visit = 0; visit < 3; visit++) {
      f = await page();
      expect(await f.followPacks(list)).toEqual([]);
      expect(await read(f.packFileData('mine-x', 'Keys/k.wav'))).toEqual(bytes(1));
      expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(3));
    }
    expect(asked.length).toBe(n);
  });

  it('a list without it (the data folder not there yet) deletes nothing this device kept', async () => {
    files.set(OWN, bytes(1));
    installOf.set('mine-x', 'aaaa');
    const f = await page();
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    await f.packFileData('mine-x', 'Keys/k.wav');
    expect(await f.followPacks([])).toEqual([]);
    expect(await keptIn('holo-pack:mine-x@aaaa')).toEqual([`${OWN}?v=aaaa`]);
    // back: nothing fetched again
    const n = asked.length;
    await f.followPacks([{ id: 'mine-x', stamp: 's1', v: 'aaaa' }]);
    await f.packFileData('mine-x', 'Keys/k.wav');
    expect(asked.length).toBe(n);
  });
});

describe('the library, once a pack is another install', () => {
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
        JSON.stringify([{ id: 'mine-x', name: 'X', license: '', credit: '', stamp, v: stamp, instruments: [] }]),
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
