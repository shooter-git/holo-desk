/**
 * Where a pack's files are fetched from, and where a device keeps them (the page and its workers alike).
 * A pinned pack's file is asked for by its sha256 (`?h=`): those bytes at that address, ever, so an
 * update fetches only the files it changed. Any other pack's by which install of it it's of (`?v=`, its
 * install record), kept with the rest of that install's in a cache of their own: another install under
 * the same id is kept apart, and letting go of an install is deleting its cache (by its name, never
 * looking through what's in it).
 */

/** How a pack's files are asked for, as the library lists it (and an instrument's map says it). */
export interface PackInstall {
  /** What a page holds of it: another once its map, its install or its pinned files are. */
  stamp?: string;
  /** Which install of it this is (a pack whose files aren't known by their sha256): its uid, or its map's hash. */
  v?: string;
  /** Its files are known by their sha256 (the instruments' maps say them). */
  hashed?: boolean;
}

/** One file asked for: by its sha256 (a pinned pack's), or by which install of its pack it's of. */
export interface FileAsk {
  pack: string;
  file: string;
  h?: string;
  v?: string;
}

/** How to ask for a pack's file: its sha256 where the map says it, else its pack's install. */
export function askOf(
  pack: string,
  file: string,
  install?: PackInstall | null,
  hashes?: Record<string, string> | null,
): FileAsk {
  const h = hashes?.[file];
  if (h) return { pack, file, h };
  if (install?.v) return { pack, file, v: install.v };
  return { pack, file };
}

const path = (s: string) => s.split('/').map(encodeURIComponent).join('/');
const carrying = (url: string, a: { h?: string; v?: string }) =>
  a.h ? `${url}?h=${a.h}` : a.v ? `${url}?v=${encodeURIComponent(a.v)}` : url;

/** A sample file's address with nothing to say which it is (an older studio's, and what it kept them by). */
export const plainFileUrl = (pack: string, file: string): string =>
  `/packs/${encodeURIComponent(pack)}/files/${path(file)}`;

/** A sample file's address, as it's asked for. */
export const fileUrl = (a: FileAsk): string => carrying(plainFileUrl(a.pack, a.file), a);

/** A pack's impulse response (a Space Designer's space): by its sha256, else its pack's install. */
export const impulseUrl = (pack: string, name: string, a: { h?: string; v?: string } = {}): string =>
  carrying(`/api/packs/${encodeURIComponent(pack)}/impulses/${encodeURIComponent(name)}`, a);

export const PACK_CACHE = 'holo-pack:';

/** The cache storage a file is kept in (null: it isn't kept, nothing saying which it is). */
export function cacheOf(a: FileAsk): string | null {
  if (a.h) return `${PACK_CACHE}${a.pack}`;
  if (a.v) return `${PACK_CACHE}${a.pack}@${a.v}`;
  return null;
}

/** The pack a cache's name is of, and the install (null: a pinned pack's, its files by their sha256). */
export function cacheNamed(name: string): { pack: string; v: string | null } | null {
  if (!name.startsWith(PACK_CACHE)) return null;
  const rest = name.slice(PACK_CACHE.length);
  const at = rest.lastIndexOf('@');
  return at < 0 ? { pack: rest, v: null } : { pack: rest.slice(0, at), v: rest.slice(at + 1) };
}

/** Where every pack's files were kept before (by their plain address): taken over once each, never looked through. */
export const LEGACY_CACHE = 'holo-samples-v1';
