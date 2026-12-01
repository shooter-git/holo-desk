/**
 * What a device keeps of a pack's files, and what it plays: every pack's by their sha256, kept only once
 * checked to be those bytes, each install of a pack in a cache of its own (by sha256 alone: a file renamed
 * is still the one kept); never what the server says isn't the file now, nor bytes that aren't the sha256
 * they were asked by, whether or not they can be kept; what it kept before taken over once (only if it's
 * the file); nothing fetched again while a pack stays as it is, nothing copied for a lone caller, nothing
 * deleted because the list came without a pack, and what's kept of an install or a pack that's gone let
 * go of after a while; what a page holds let go of instrument by instrument.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askOf, blobKey, cacheOf as cacheNameOf, fileUrl, impulseUrl } from '../src/audio/pack-urls.ts';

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
  await new Promise((ok) => setTimeout(ok, 5));
  return [...(stores.get(name)?.keys() ?? [])];
};

/** The server: each file's bytes now (and the sha256 a pinned map says of it, where that's other), and what's asked of it. */
const files = new Map<string, Uint8Array>();
const claimed = new Map<string, string>();
/** Files whose sha256 the server doesn't know yet (it says none). */
const unknown = new Set<string>();
/** A file written while it's sent: these bytes go instead, said as the ones it had. */
const writtenMeanwhile = new Map<string, Uint8Array>();
const asked: string[] = [];
/** The headers each was asked with. */
const askedWith: Record<string, string>[] = [];
let hold: Promise<void> | null = null;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const tagOf = (b: Uint8Array) => `W/"${sha(b).slice(0, 12)}"`;

beforeEach(() => {
  stores.clear();
  files.clear();
  claimed.clear();
  unknown.clear();
  writtenMeanwhile.clear();
  notYet.clear();
  asked.length = 0;
  askedWith.length = 0;
  hold = null;
  keysTooLarge = false;
  vi.stubGlobal('caches', fakeCaches);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(url);
    askedWith.push({ ...((init?.headers as Record<string, string> | undefined) ?? {}) });
    const u = new URL(url, 'http://studio');
    const path = decodeURIComponent(u.pathname);
    const body = files.get(path);
    if (hold) await hold;
    if (!body) return new Response('', { status: 404 });
    // as the server: an address that isn't the file's now is refused; its bytes said as what they are
    // where it knows (its tag, and an answer without the bytes to one asking with it)
    const h = u.searchParams.get('h');
    if (h && h !== (claimed.get(path) ?? sha(body))) return new Response('{}', { status: 409 });
    const headers: Record<string, string> = { etag: tagOf(body) };
    if (!unknown.has(path)) headers['holo-pack-stamp'] = sha(body);
    if ((init?.headers as Record<string, string> | undefined)?.['if-none-match'] === tagOf(body))
      return new Response(null, { status: 304, headers });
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
const own = (gen: string, stamp = 's1') => ({ id: 'mine-x', gen, instruments: [{ name: 'keys', stamp }] });
const pinned = (gen: string, stamp = 'p1') => ({ id: 'vsco2', gen, instruments: [{ name: 'a', stamp }] });
const blob = (b: Uint8Array) => blobKey(sha(b));

describe('a pack’s files’ addresses', () => {
  it('asked for by their sha256; kept in their install’s cache by it alone; nothing kept without one', () => {
    const h = 'ab'.repeat(32);
    expect(fileUrl(askOf('vsco2', 'a b.wav', { 'a b.wav': h }, 'g1'))).toBe(`/packs/vsco2/files/a%20b.wav?h=${h}`);
    expect(impulseUrl('mine-x', 'Hall', h)).toBe(`/api/packs/mine-x/impulses/Hall?h=${h}`);
    expect(cacheNameOf(askOf('mine-x', 'Keys/k.wav', { 'Keys/k.wav': h }, 'g1'))).toBe('holo-pack:mine-x@g1');
    expect(blobKey(h)).toBe(`/holo-pack-blob/${h}`);
    expect(fileUrl(askOf('mine-x', 'Keys/k.wav', {}, 'g1'))).toBe('/packs/mine-x/files/Keys/k.wav');
    expect(cacheNameOf(askOf('mine-x', 'Keys/k.wav', {}, 'g1'))).toBeNull();
  });
});

describe('a pack’s file', () => {
  it('is kept by its sha256, and taken from there visit after visit; a lone caller’s bytes never copied', async () => {
    files.set(OWN, bytes(1));
    let f = await page();
    await f.followPacks([own('g1')]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) })))).toEqual(bytes(1));
    expect(await keptIn('holo-pack:mine-x@g1')).toEqual([blob(bytes(1))]);
    const n = asked.length;
    const slice = vi.spyOn(ArrayBuffer.prototype, 'slice');
    for (let visit = 0; visit < 3; visit++) {
      f = await page();
      expect(await f.followPacks([own('g1')])).toEqual({ changed: [], spaces: [], arrived: ['mine-x'] });
      expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) })))).toEqual(
        bytes(1),
      );
    }
    expect(asked.length).toBe(n);
    expect(slice).not.toHaveBeenCalled();
    slice.mockRestore();
  });

  it('asked for by two at once: fetched once, each with bytes of their own', async () => {
    files.set(OWN, bytes(1));
    const f = await page();
    await f.followPacks([own('g1')]);
    const map = mapOf({ 'Keys/k.wav': bytes(1) });
    const [a, b] = await Promise.all([
      f.packFileData('mine-x', 'Keys/k.wav', 1, map),
      f.packFileData('mine-x', 'Keys/k.wav', 1, map),
    ]);
    expect(a).not.toBe(b);
    expect([new Uint8Array(a), new Uint8Array(b)]).toEqual([bytes(1), bytes(1)]);
    expect(asked).toHaveLength(1);
  });

  it('put in place of one alike in its id, map, uid and sizes, but not its bytes: the new bytes, never the old', async () => {
    files.set(OWN, bytes(1));
    let f = await page();
    await f.followPacks([own('u1')]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    files.set(OWN, bytes(2));
    f = await page();
    await f.followPacks([own('u1')]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(2) })))).toEqual(bytes(2));
    expect(asked.at(-1)).toBe(`${OWN}?h=${sha(bytes(2))}`);
  });

  it('a page still on the old map: refused by the server, nothing kept, the list asked again', async () => {
    files.set(OWN, bytes(1));
    const f = await page();
    const said: string[] = [];
    f.onStalePack((p) => said.push(p));
    await f.followPacks([own('u1')]);
    files.set(OWN, bytes(2));
    const { StalePack } = await import('../src/audio/pack-fetch.ts');
    await expect(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }))).rejects.toBeInstanceOf(
      StalePack,
    );
    expect(await keptIn('holo-pack:mine-x@u1')).toEqual([]);
    expect(said).toEqual(['mine-x']);
  });

  it('the server saying a sha256 its bytes aren’t: refused, kept nowhere, with cache storage or without', async () => {
    files.set(OWN, bytes(1));
    writtenMeanwhile.set(OWN, bytes(2));
    let f = await page();
    await f.followPacks([own('u1')]);
    const { StalePack } = await import('../src/audio/pack-fetch.ts');
    const ask = () => f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    await expect(ask()).rejects.toBeInstanceOf(StalePack);
    expect(await keptIn('holo-pack:mine-x@u1')).toEqual([]);
    // (where cache storage can't be opened: checked all the same)
    vi.stubGlobal('caches', {
      ...fakeCaches,
      open: async () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    f = await page();
    await expect(ask()).rejects.toThrow(/other files/);
  });

  it('a pinned file whose bytes aren’t its pinned sha256’s (as the server says, or doesn’t know yet): played, kept nowhere', async () => {
    files.set(PINNED, bytes(7));
    claimed.set(PINNED, sha(bytes(1)));
    const f = await page();
    await f.followPacks([pinned('g1')]);
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) })))).toEqual(bytes(7));
    unknown.add(PINNED);
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) })))).toEqual(bytes(7));
    expect(await keptIn('holo-pack:vsco2@g1')).toEqual([]);
  });

  it('a pinned file the server says nothing of is kept only once checked: a page closed meanwhile leaves nothing kept', async () => {
    files.set(PINNED, bytes(7));
    claimed.set(PINNED, sha(bytes(1)));
    unknown.add(PINNED);
    let f = await page();
    await f.followPacks([pinned('g1')]);
    // the page closed while the bytes were being checked: the check never comes back
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(() => new Promise(() => undefined));
    void f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) }));
    await new Promise((ok) => setTimeout(ok, 20));
    spy.mockImplementation(digest);
    expect(await keptIn('holo-pack:vsco2@g1')).toEqual([]);
    // the next visit: asked of the server again, played (not the pinned bytes), kept nowhere
    f = await page();
    await f.followPacks([pinned('g1')]);
    const n = asked.length;
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) })))).toEqual(bytes(7));
    expect(asked.length).toBe(n + 1);
    expect(await keptIn('holo-pack:vsco2@g1')).toEqual([]);
    spy.mockRestore();
  });

  it('those bytes, though the server didn’t know it yet: kept', async () => {
    files.set(PINNED, bytes(3));
    unknown.add(PINNED);
    const f = await page();
    await f.followPacks([pinned('g1')]);
    await f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(3) }));
    expect(await keptIn('holo-pack:vsco2@g1')).toEqual([blob(bytes(3))]);
  });

  it('not known by its sha256 yet: kept nowhere, what the device had played if the server says it’s the file now', async () => {
    files.set(OWN, bytes(1));
    await cacheOf('holo-samples-v1').put(OWN, new Response(bytes(1), { headers: { etag: tagOf(bytes(1)) } }));
    const f = await page();
    await f.followPacks([own('u1')]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({})))).toEqual(bytes(1));
    expect(asked).toEqual([OWN]);
    // (asked to be checked, not sent again: `no-cache`, which a browser adds otherwise, gets the whole file)
    expect(askedWith[0]).toMatchObject({ 'cache-control': 'max-age=0', 'if-none-match': tagOf(bytes(1)) });
    files.set(OWN, bytes(2));
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({})))).toEqual(bytes(2));
    expect(await keptIn('holo-pack:mine-x@u1')).toEqual([]);
  });
});

describe('an install of a pack', () => {
  it('another (a pinned pack updated): its unchanged files moved over (renamed or not), its changed ones fetched, the old cache gone after a while', async () => {
    files.set(PINNED, bytes(1));
    files.set('/packs/vsco2/files/b.wav', bytes(3));
    let f = await page();
    await f.followPacks([pinned('g1')]);
    await f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1), 'b.wav': bytes(3) }));
    await f.packFileData('vsco2', 'b.wav', 1, mapOf({ 'a.wav': bytes(1), 'b.wav': bytes(3) }));
    // updated: a's bytes another, b renamed (its bytes the same)
    files.set(PINNED, bytes(2));
    files.set('/packs/vsco2/files/B renamed.wav', bytes(3));
    const now = Date.now();
    f = await page();
    await f.followPacks([pinned('g2', 'p2')]);
    const map = mapOf({ 'a.wav': bytes(2), 'B renamed.wav': bytes(3) });
    const n = asked.length;
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(2));
    expect(await read(f.packFileData('vsco2', 'B renamed.wav', 1, map))).toEqual(bytes(3));
    expect(asked.slice(n)).toEqual([`${PINNED}?h=${sha(bytes(2))}`]);
    expect((await keptIn('holo-pack:vsco2@g2')).sort()).toEqual([blob(bytes(2)), blob(bytes(3))].sort());
    // the old install's cache: kept two months (what's left in it moved over as it's asked for), then gone
    expect(stores.has('holo-pack:vsco2@g1')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(now + 30 * 24 * 3600 * 1000);
    await f.followPacks([pinned('g2', 'p2')]);
    expect(stores.has('holo-pack:vsco2@g1')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(now + 61 * 24 * 3600 * 1000);
    await f.followPacks([pinned('g2', 'p2')]);
    expect(stores.has('holo-pack:vsco2@g1')).toBe(false);
    expect(stores.has('holo-pack:vsco2@g2')).toBe(true);
    vi.restoreAllMocks();
  });

  it('a pack the list doesn’t name: nothing deleted at once (the list may be a moment’s); gone after two months; back meanwhile, kept', async () => {
    files.set(OWN, bytes(1));
    files.set('/packs/gone/files/g.wav', bytes(9));
    const f = await page();
    await f.followPacks([own('u1'), { id: 'gone', gen: 'g1', instruments: [] }]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    await f.packFileData('gone', 'g.wav', 1, mapOf({ 'g.wav': bytes(9) }));
    const now = Date.now();
    expect(await f.followPacks([])).toEqual({ changed: [], spaces: [], arrived: [] });
    expect(await keptIn('holo-pack:mine-x@u1')).toEqual([blob(bytes(1))]);
    // back: nothing fetched again, its clock let go of
    const n = asked.length;
    await f.followPacks([own('u1')]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    expect(asked.length).toBe(n);
    vi.spyOn(Date, 'now').mockReturnValue(now + 61 * 24 * 3600 * 1000);
    await f.followPacks([own('u1')]);
    expect(stores.has('holo-pack:gone@g1')).toBe(false);
    expect(stores.has('holo-pack:mine-x@u1')).toBe(true);
    vi.restoreAllMocks();
  });

  it('the device’s storage nearly full: other installs’ caches go sooner, the longest gone first, the ones listed never', async () => {
    const now = Date.now();
    for (const name of ['holo-pack:vsco2@g1', 'holo-pack:vsco2@g2', 'holo-pack:vsco2@g3', 'holo-pack:gone@x'])
      await cacheOf(name).put('/holo-pack-blob/x', new Response(bytes(1)));
    let f = await page();
    // (g1 gone longest, then the pack not listed, then g2)
    await f.followPacks([pinned('g2'), { id: 'gone', gen: 'x' }]);
    vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
    await f.followPacks([pinned('g3'), { id: 'gone', gen: 'x' }]);
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    await f.followPacks([pinned('g3')]);
    expect([...stores.keys()].filter((n) => n.startsWith('holo-pack:')).sort()).toEqual([
      'holo-pack:gone@x',
      'holo-pack:vsco2@g1',
      'holo-pack:vsco2@g2',
      'holo-pack:vsco2@g3',
    ]);
    // nearly full: one at a time, until it isn't
    let left = 2;
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: 100, usage: left-- > 0 ? 95 : 50 }) },
    });
    f = await page();
    await f.followPacks([pinned('g3')]);
    expect([...stores.keys()].filter((n) => n.startsWith('holo-pack:')).sort()).toEqual([
      'holo-pack:gone@x',
      'holo-pack:vsco2@g3',
    ]);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('the device’s storage nearly full: what was kept before files were kept by what they are goes first, before any install’s', async () => {
    await cacheOf('holo-samples-v1').put(PINNED, new Response(bytes(1)));
    await cacheOf('holo-pack:vsco2@g1').put(blob(bytes(1)), new Response(bytes(1)));
    let f = await page();
    // (g1 another install's now)
    await f.followPacks([pinned('g2')]);
    // nearly full until the old cache goes
    let left = 1;
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: 100, usage: left-- > 0 ? 95 : 50 }) },
    });
    f = await page();
    await f.followPacks([pinned('g2')]);
    expect(stores.has('holo-samples-v1')).toBe(false);
    expect(stores.has('holo-pack:vsco2@g1')).toBe(true);
    // (what the other install kept is still moved over as it's asked for: nothing fetched)
    files.set(PINNED, bytes(1));
    const n = asked.length;
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, mapOf({ 'a.wav': bytes(1) })))).toEqual(bytes(1));
    expect(asked.length).toBe(n);
    vi.unstubAllGlobals();
  });

  it('removed here: every install’s cache deleted, and a file still coming isn’t kept (nor its cache made again)', async () => {
    files.set(OWN, bytes(1));
    const f = await page();
    await f.followPacks([own('u1')]);
    let release!: () => void;
    hold = new Promise<void>((ok) => {
      release = ok;
    });
    const coming = f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    await new Promise((ok) => setTimeout(ok, 0));
    await f.forgetPackFiles('mine-x');
    release();
    await coming;
    expect(stores.has('holo-pack:mine-x@u1')).toBe(false);
  });

  it('a worker never makes an install’s cache again (a pack removed while a bounce ran)', async () => {
    files.set(OWN, bytes(1));
    const { fetchPackFile } = await import('../src/audio/pack-fetch.ts');
    const ask = askOf('mine-x', 'Keys/k.wav', mapOf({ 'Keys/k.wav': bytes(1) }).hashes, 'u1');
    expect(new Uint8Array(await fetchPackFile(ask, { create: false }))).toEqual(bytes(1));
    expect(stores.has('holo-pack:mine-x@u1')).toBe(false);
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
    await legacy.put(OWN, new Response(bytes(4)));
    const f = await page();
    await f.followPacks([pinned('g1'), own('u1')]);
    const map = mapOf({ 'a.wav': bytes(1), 'b.wav': bytes(3) });
    expect(await read(f.packFileData('vsco2', 'a.wav', 1, map))).toEqual(bytes(1));
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(4) })))).toEqual(bytes(4));
    expect(asked).toEqual([]);
    expect(await read(f.packFileData('vsco2', 'b.wav', 1, map))).toEqual(bytes(3));
    expect(asked).toEqual([`/packs/vsco2/files/b.wav?h=${sha(bytes(3))}`]);
    expect(await keptIn('holo-samples-v1')).toEqual([]);
    expect((await keptIn('holo-pack:vsco2@g1')).sort()).toEqual([blob(bytes(1)), blob(bytes(3))].sort());
    expect(await keptIn('holo-pack:mine-x@u1')).toEqual([blob(bytes(4))]);
  });

  it('a file another asking moved over meanwhile is found where it went (nothing fetched)', async () => {
    files.set(OWN, bytes(4));
    await cacheOf('holo-pack:mine-x@u1').put(blob(bytes(4)), new Response(bytes(4)));
    await cacheOf('holo-samples-v1').put('/packs/mine-x/files/other.wav', new Response(bytes(5)));
    notYet.add(blob(bytes(4)));
    const f = await page();
    await f.followPacks([own('u1')]);
    expect(await read(f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(4) })))).toEqual(bytes(4));
    expect(asked).toEqual([]);
  });

  it('is never looked through (Chromium can’t past some 16k entries), and goes after a month with nothing taken from it', async () => {
    keysTooLarge = true;
    await cacheOf('holo-samples-v1').put(PINNED, new Response(bytes(1)));
    files.set(OWN, bytes(1));
    const now = Date.now();
    const f = await page();
    await f.followPacks([own('u1')]);
    await f.packFileData('mine-x', 'Keys/k.wav', 1, mapOf({ 'Keys/k.wav': bytes(1) }));
    expect(stores.has('holo-samples-v1')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 24 * 3600 * 1000);
    await f.followPacks([own('u1')]);
    expect(stores.has('holo-samples-v1')).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('what a page holds of a pack', () => {
  it('is let go of instrument by instrument: one added beside it changes nothing of the others', async () => {
    const f = await page();
    const list = (more: { name: string; stamp: string }[]) => [
      { id: 'mine-x', gen: 'u1', instruments: [{ name: 'keys', stamp: 's1' }, ...more] },
    ];
    await f.followPacks(list([]));
    expect(await f.followPacks(list([{ name: 'more', stamp: 'm1' }]))).toEqual({
      changed: [],
      spaces: [],
      arrived: [],
    });
    expect(await f.followPacks(list([{ name: 'more', stamp: 'm2' }]))).toEqual({
      changed: ['mine-x/more'],
      spaces: [],
      arrived: [],
    });
    expect(
      await f.followPacks([{ id: 'mine-x', gen: 'u1', instruments: [], impulses: [{ name: 'Hall', stamp: 'h1' }] }]),
    ).toMatchObject({
      spaces: [],
    });
    expect(
      await f.followPacks([{ id: 'mine-x', gen: 'u1', instruments: [], impulses: [{ name: 'Hall', stamp: 'h2' }] }]),
    ).toMatchObject({
      spaces: ['mine-x/Hall'],
    });
  });
});

describe('the library, as packs change', () => {
  const setup = async () => {
    vi.resetModules();
    const forgotten: [string[], string[]][] = [];
    const engine = {
      ctx: { sampleRate: 48000 },
      sampleRate: 48000,
      playing: false,
      hasSampler: () => false,
      addSampler: () => true,
      onRestart: () => undefined,
      onForget: () => undefined,
      forgetInstruments: (i: string[], s: string[]) => forgotten.push([i, s]),
    };
    vi.doMock('../src/audio/engine.ts', () => ({ engine }));
    const { SampleLibrary } = await import('../src/audio/samples.ts');
    const pf = await import('../src/audio/pack-files.ts');
    const library = new SampleLibrary();
    const told: string[][] = [];
    library.onPacksChanged((packs) => told.push(packs));
    return { library, forgotten, told, pf };
  };
  const listing = (packs: object[]) => new TextEncoder().encode(JSON.stringify(packs));
  const pack = (id: string, stamp: string, more: object = {}) => ({
    id,
    name: id,
    license: '',
    credit: '',
    gen: 'g1',
    instruments: [{ name: 'keys', title: 'Keys', category: 'Keys', zones: 1, size: 0, stamp }],
    ...more,
  });

  it('lets the audio thread go of the instrument that changed only, says so, and asks again when the server says so', async () => {
    const { library, forgotten, told, pf } = await setup();
    files.set('/api/packs', listing([pack('mine-x', 'aaaa')]));
    await library.refresh();
    await library.refresh();
    expect([forgotten, told]).toEqual([[], []]);
    files.set('/api/packs', listing([pack('mine-x', 'bbbb')]));
    await library.refresh();
    expect(forgotten).toEqual([[['mine-x/keys'], []]]);
    expect(told).toEqual([['mine-x']]);
    // the server refused a file of it (a map from before): the list again, its spaces let go of too
    files.set('/api/packs', listing([pack('mine-x', 'bbbb')]));
    (library as unknown as { states: Map<string, unknown> }).states.set('mine-x/keys', { state: 'ready' });
    pf.stalePack('mine-x');
    await new Promise((ok) => setTimeout(ok, 400));
    expect(forgotten.at(-1)).toEqual([['mine-x/keys'], ['mine-x/']]);
    vi.doUnmock('../src/audio/engine.ts');
  });

  it('a pack installed from another device: what failed of it while it wasn’t here is asked for again', async () => {
    const { library, told } = await setup();
    files.set('/api/packs', listing([]));
    await library.refresh();
    (library as unknown as { states: Map<string, unknown> }).states.set('vsco2/piano', {
      state: 'error',
      message: 'No instrument vsco2/piano (404)',
    });
    files.set('/api/packs', listing([pack('vsco2', 'p1')]));
    await library.refresh();
    expect(library.state('vsco2', 'piano')).toBeUndefined();
    expect(told).toEqual([['vsco2']]);
    vi.doUnmock('../src/audio/engine.ts');
  });
});
