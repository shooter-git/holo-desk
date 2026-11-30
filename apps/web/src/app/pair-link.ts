/**
 * A pairing link, as `holo pair` prints it on the host: the studio's address with the code in its
 * fragment (`#agent-pair=123456`), which no server ever sees. Read when the studio starts (or the
 * fragment changes), dropped from the address at once so no history or bookmark keeps it, and taken by
 * Settings › Agent, which shows it filled in for Pair. And the window `holo host open` opens on that
 * computer: a ticket in its fragment (`#agent-here=…`), taken the same way, allows its browser with no code.
 */
let pending: string | null = null;

/** The code in a fragment, if it's a pairing link's. */
export function codeIn(hash: string): string | null {
  return /^#agent-pair=(\d{6})$/.exec(hash)?.[1] ?? null;
}

/** Take the address's pairing link, if it has one (the address loses it): whether it had one. */
export function readPairLink(
  loc: Pick<Location, 'hash' | 'pathname' | 'search'> = location,
  hist: Pick<History, 'state' | 'replaceState'> = history,
): boolean {
  const code = codeIn(loc.hash);
  if (!code) return false;
  pending = code;
  hist.replaceState(hist.state, '', `${loc.pathname}${loc.search}`);
  return true;
}

/** The code a pairing link brought, once. */
export function takePairCode(): string | null {
  const code = pending;
  pending = null;
  return code;
}

/** The ticket in a fragment, if it's the one `holo host open` gives the window it opens. */
export function ticketIn(hash: string): string | null {
  return /^#agent-here=([\w-]{43})$/.exec(hash)?.[1] ?? null;
}

/** Take the address's ticket, if it has one (the address loses it at once). */
export function readHereTicket(
  loc: Pick<Location, 'hash' | 'pathname' | 'search'> = location,
  hist: Pick<History, 'state' | 'replaceState'> = history,
): string | null {
  const ticket = ticketIn(loc.hash);
  if (ticket) hist.replaceState(hist.state, '', `${loc.pathname}${loc.search}`);
  return ticket;
}
