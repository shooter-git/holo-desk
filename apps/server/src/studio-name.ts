/**
 * The studio's name as an experience's music history says it: "HO[LO]: send theme, from <name>", in the
 * commit a runner or a link makes in the experience's .holo/ for a Send from this studio.
 *
 * It's this computer's name. In a container, that's the container's id (a73c09e41b2f), which says nothing
 * to whoever reads the history, so it's the name the studio was reached by for that Send instead: the
 * first part of a tailnet's or the local network's name (studio-pc, from studio-pc.example.ts.net).
 * Reached by an address alone (127.0.0.1, 192.168.1.20, [::1]), or by localhost, it's "HO[LO]".
 */

/** A container's id, as its host name is when none was given: 12 or 64 hex digits. */
const CONTAINER_ID = /^(?:[0-9a-f]{12}|[0-9a-f]{64})$/;
/** One part of a host name. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** The name a request reached the studio by (its Host: "name:port", "[v6]:port"), when it's a name. */
function nameReachedBy(host: string | null | undefined): string | null {
  const given = (host ?? '').trim().toLowerCase();
  // an IPv6 address, in brackets: no name
  if (!given || given.startsWith('[')) return null;
  const name = given.replace(/:\d+$/, '').replace(/\.$/, '');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(name)) return null;
  // (this computer's own names: localhost, and those under it)
  if (name === 'localhost' || name.endsWith('.localhost')) return null;
  const first = name.split('.')[0] ?? '';
  if (!LABEL.test(first) || /^\d+$/.test(first)) return null;
  return first;
}

/**
 * The studio's name for an experience's history: `computer` (this computer's name) unless it's a container's
 * id; then the name `host` (the request's Host) reached it by, or "HO[LO]".
 */
export function studioName(computer: string, host?: string | null): string {
  if (!CONTAINER_ID.test(computer.trim().toLowerCase())) return computer;
  return nameReachedBy(host) ?? 'HO[LO]';
}
