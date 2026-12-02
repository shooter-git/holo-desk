/**
 * Where a pack's files are fetched from, and where a device keeps them (the page and its workers alike).
 * A pack's file is asked for by its sha256 (`?h=`, as the instrument's map says it: a pinned pack's from
 * the map it was installed from, any other's as the server has worked it out; a file whose sha256 isn't
 * known yet is asked for as it is, and kept nowhere). It's kept by its sha256 alone (`blobKey`): those
 * bytes, whatever the pack calls the file, so a file renamed is still the one kept. Each install of a
 * pack is kept in a cache of its own (`holo-pack:<id>@<gen>`): what another install still has is moved
 * over as it's asked for, and an install's cache is let go of whole, by its name, never looked through.
 */

/** What the library says of a pack, for what a device holds and keeps of it. */
export interface PackInstall {
  /** Which install of it this is: its files are kept in a cache of their own. */
  gen?: string;
  /** A pack of your own's uid: which pack it is. */
  uid?: string;
}

/** One file asked for: by its sha256 where the map says it (else as it is now, and not kept). */
export interface FileAsk {
  pack: string;
  file: string;
  h?: string;
  /** Which install of its pack it's of (where it's kept). */
  gen?: string;
}

/** How to ask for a pack's file: by its sha256, as the instrument's map says it. */
export function askOf(pack: string, file: string, hashes?: Record<string, string> | null, gen?: string): FileAsk {
  const h = hashes?.[file];
  return { pack, file, ...(h ? { h } : {}), ...(h && gen ? { gen } : {}) };
}

const path = (s: string) => s.split('/').map(encodeURIComponent).join('/');
const carrying = (url: string, h?: string) => (h ? `${url}?h=${h}` : url);

/** A sample file's address with nothing to say which it is (an older studio's, and what it kept them by). */
export const plainFileUrl = (pack: string, file: string): string =>
  `/packs/${encodeURIComponent(pack)}/files/${path(file)}`;

/** A sample file's address, as it's asked for. */
export const fileUrl = (a: FileAsk): string => carrying(plainFileUrl(a.pack, a.file), a.h);

/** A pack's impulse response (a Convolution Reverb's space), by its sha256 as the library lists it. */
export const impulseUrl = (pack: string, name: string, h?: string): string =>
  carrying(`/api/packs/${encodeURIComponent(pack)}/impulses/${encodeURIComponent(name)}`, h);

/** What a file is kept under in its pack's cache: its sha256 alone. */
export const blobKey = (h: string): string => `/holo-pack-blob/${h}`;

export const PACK_CACHE = 'holo-pack:';

/** The cache an install of a pack is kept in. */
export const packCache = (pack: string, gen: string): string => `${PACK_CACHE}${pack}@${gen}`;

/** The cache a file is kept in (null: it isn't kept, nothing saying which bytes it is or which install). */
export const cacheOf = (a: FileAsk): string | null => (a.h && a.gen ? packCache(a.pack, a.gen) : null);

/** The pack and install a cache's name is of (null: not a pack's). */
export function cacheNamed(name: string): { pack: string; gen: string } | null {
  if (!name.startsWith(PACK_CACHE)) return null;
  const rest = name.slice(PACK_CACHE.length);
  const at = rest.lastIndexOf('@');
  return at > 0 ? { pack: rest.slice(0, at), gen: rest.slice(at + 1) } : null;
}

/** What's kept of what's kept: when the old cache was last taken from, and since when an install or pack has gone. */
export const PACK_META = 'holo-pack-meta';

/** Where every pack's files were kept before (by their plain address): taken over once each, never looked through. */
export const LEGACY_CACHE = 'holo-samples-v1';
