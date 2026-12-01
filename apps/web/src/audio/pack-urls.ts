/**
 * Where a pack's files are fetched from, as the page and its workers ask for them (and keep them, by
 * that address, in the browser's cache storage). A pack of your own's addresses carry which install of
 * it they're of (`?v=`, the server's stamp): another pack installed under the same id later is never
 * read from what a device kept of the first. A pinned pack's addresses stay as they are; what a device
 * kept of it is let go when its stamp changes (pack-files.ts).
 */

/** Which install of a pack this is, as the server says (`stamp`), and what its files' addresses carry (`v`: none for a pinned pack). */
export interface PackStamp {
  stamp?: string;
  v?: string;
}

const path = (s: string) => s.split('/').map(encodeURIComponent).join('/');
const carrying = (url: string, s?: PackStamp | null) => (s?.v ? `${url}?v=${encodeURIComponent(s.v)}` : url);

/** A sample file of a pack. */
export const packFileUrl = (pack: string, file: string, s?: PackStamp | null): string =>
  carrying(`/packs/${encodeURIComponent(pack)}/files/${path(file)}`, s);

/** A pack's impulse response (a Space Designer's space). */
export const packImpulseUrl = (pack: string, name: string, s?: PackStamp | null): string =>
  carrying(`/api/packs/${encodeURIComponent(pack)}/impulses/${encodeURIComponent(name)}`, s);

/** The pack a kept file's address is of, and the install it says (null: it isn't a pack's file). */
export function packOfUrl(url: string): { pack: string; v: string | null } | null {
  const u = new URL(url, 'http://here');
  const m = /^\/(?:packs\/([^/]+)\/files\/|api\/packs\/([^/]+)\/impulses\/)/.exec(u.pathname);
  const id = m?.[1] ?? m?.[2];
  return id ? { pack: decodeURIComponent(id), v: u.searchParams.get('v') } : null;
}

/**
 * How to ask for an address that may already be in the browser's own cache: one carrying its install
 * as it is (it never changes); one that doesn't, checked with the server first (a pinned pack's file
 * may be another since it was kept).
 */
export const askFor = (url: string): RequestInit => (url.includes('?v=') ? {} : { cache: 'no-cache' });
