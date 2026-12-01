/**
 * Where a pack's files are fetched from, and where a device keeps them (the page and its workers alike).
 * Every pack's file is asked for by its sha256 (`?h=`, as the instrument's map says it: a pinned pack's
 * from the map it was installed from, any other's worked out by the server): those bytes at that address,
 * ever, whatever the pack is called or says it is, so an update fetches only the files it changed. A
 * pack's are kept together in a cache of their own, so letting go of a pack is deleting its cache (by its
 * name, never looking through what's in it).
 */

/** What the library says of a pack, for what a device holds and keeps of it. */
export interface PackInstall {
  /** What a page holds of it: another once its map, or its pinned files, are. */
  stamp?: string;
  /** A pack of your own's uid: another one under its id is another pack (what's kept of the last goes). */
  uid?: string;
}

/** One file asked for: by its sha256 where the map says it (else as it is now, and not kept). */
export interface FileAsk {
  pack: string;
  file: string;
  h?: string;
}

/** How to ask for a pack's file: by its sha256, as the instrument's map says it. */
export function askOf(pack: string, file: string, hashes?: Record<string, string> | null): FileAsk {
  const h = hashes?.[file];
  return h ? { pack, file, h } : { pack, file };
}

const path = (s: string) => s.split('/').map(encodeURIComponent).join('/');
const carrying = (url: string, h?: string) => (h ? `${url}?h=${h}` : url);

/** A sample file's address with nothing to say which it is (an older studio's, and what it kept them by). */
export const plainFileUrl = (pack: string, file: string): string =>
  `/packs/${encodeURIComponent(pack)}/files/${path(file)}`;

/** A sample file's address, as it's asked for. */
export const fileUrl = (a: FileAsk): string => carrying(plainFileUrl(a.pack, a.file), a.h);

/** A pack's impulse response (a Space Designer's space), by its sha256 as the library lists it. */
export const impulseUrl = (pack: string, name: string, h?: string): string =>
  carrying(`/api/packs/${encodeURIComponent(pack)}/impulses/${encodeURIComponent(name)}`, h);

export const PACK_CACHE = 'holo-pack:';

/** The cache storage a pack's files are kept in. */
export const packCache = (pack: string): string => `${PACK_CACHE}${pack}`;

/** The cache storage a file is kept in (null: it isn't kept, nothing saying which bytes it is). */
export const cacheOf = (a: FileAsk): string | null => (a.h ? packCache(a.pack) : null);

/** The pack a cache's name is of (null: not a pack's). */
export const cacheNamed = (name: string): string | null =>
  name.startsWith(PACK_CACHE) ? name.slice(PACK_CACHE.length) : null;

/** What's kept of what's kept: when the old cache was last taken from, and which pack of your own each id was. */
export const PACK_META = 'holo-pack-meta';

/** Where every pack's files were kept before (by their plain address): taken over once each, never looked through. */
export const LEGACY_CACHE = 'holo-samples-v1';
