/**
 * Linked music: an experience's music folder on another computer, offered to this HO[LO] by `holo link`
 * there (packages/cli/src/link.ts). The link connects out to the live channel, so nothing has to reach
 * into the creation's computer; the studio opens its songs through it, and Send, New song and *Hear it
 * as* go back through it, to be written and committed on the creation's computer.
 *
 * The first time, the link asks to be linked, as a device asks to join, and an allowed device approves
 * it (Settings › Other devices › Linked music). Approval gives the link a token of its own: 32 random
 * bytes, kept on the creation's computer in its HO[LO] data folder; the server keeps only its sha256 and
 * compares hashes in constant time. The token is narrow: with it, a link can offer its creations and
 * answer the jobs handed to it for them (a song to write, a piece to bring in, a render), nothing else.
 * It is not the runner key, it is never a device's token, and it never needs the runner key. Unlinking
 * deletes its hash: the link's connection is closed at once and its next hello is refused.
 */
import { randomBytes, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { engineLabel, engineRelation, NAME, type PinnedEngine, type StudioEngine } from '@holo/music';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bearer, hashToken, newToken, sameHash } from './agent/auth.ts';
import type { MusicJob } from './live.ts';

/** A creation id as `holo init` makes them (exp_…), or any short id of letters, digits, - and _. */
export const CREATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PIECE = NAME;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A piece a linked creation has: as the Songs dialog lists it, and its file's sha256. */
export interface OfferedPiece {
  piece: string;
  title: string;
  modified: string;
  tracks: number;
  edited: number;
  sha: string | null;
  /** The sha256 of what the file says apart from when it was sent, when that's another (a public one's). */
  plain?: string;
}

/**
 * A creation a link offers: what the studio lists of it, and its pinned engine (to say how it stands to
 * the studio's, and to refuse a Send from a studio older than it).
 */
export interface OfferedCreation {
  id: string;
  name: string;
  title: string;
  layout: 'public' | 'private';
  exportHelp: string | null;
  renderHelp: string | null;
  canRender: boolean;
  engine: PinnedEngine | null;
  pieces: OfferedPiece[];
}

/**
 * How a creation of a linked computer stands: shared and its computer connected; its computer away; or not
 * shared though its computer is linked, because sharing was stopped in the studio (`stopped`), its folder
 * isn't where it was there (`missing`), or its computer's link runs without it (`left`).
 */
export type ShareState = 'connected' | 'offline' | Away;
export type Away = 'stopped' | 'missing' | 'left';
const AWAY: readonly Away[] = ['stopped', 'missing', 'left'];

/**
 * A creation a link has shared here. It stays known, with its songs' names, when it stops being shared: a
 * link that comes back offering one folder never makes the studio forget the others.
 */
export interface KnownCreation extends OfferedCreation {
  away?: Away;
}

const MAX_CREATIONS = 20;
/** The creations of one link remembered, those it shares now among them. */
const MAX_KNOWN = 60;
const MAX_PIECES = 500;

/** A text with its control characters (line breaks, tabs…) made spaces. */
const oneLine = (v: string) => Array.from(v, (ch) => (ch < ' ' || ch === '\u007f' ? ' ' : ch)).join('');

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? oneLine(v) : null);

/** What a link said of an engine, kept to what the studio reads of one (and nothing it could be made to run). */
function offeredEngine(v: unknown): OfferedCreation['engine'] {
  if (typeof v !== 'object' || v === null) return null;
  const e = v as Record<string, unknown>;
  const source = text(e.source, 128);
  const version = text(e.version, 40);
  const node = text(e.node, 40);
  if (!source || !version || !node) return null;
  const hashes = (x: unknown): Record<string, string> | undefined => {
    if (typeof x !== 'object' || x === null) return undefined;
    const entries = Object.entries(x as Record<string, unknown>).slice(0, 500);
    if (!entries.every(([k, h]) => k.length <= 80 && typeof h === 'string' && h.length <= 128)) return undefined;
    return Object.fromEntries(entries) as Record<string, string>;
  };
  const catalog = hashes(e.catalog);
  const pinned =
    Array.isArray(e.pinned) && e.pinned.length <= 500 && e.pinned.every((p) => typeof p === 'string' && p.length <= 80)
      ? (e.pinned as string[])
      : undefined;
  const code = text(e.code, 128);
  return {
    version,
    source,
    commit: typeof e.commit === 'string' && /^[0-9a-f]{7,64}$/.test(e.commit) ? e.commit : null,
    date: text(e.date, 40),
    node,
    file: text(e.file, 200) ?? '',
    sha256: text(e.sha256, 128) ?? '',
    packs: text(e.packs, 200) ?? '',
    packsSha256: text(e.packsSha256, 128) ?? '',
    ...(e.changed === true ? { changed: true } : {}),
    ...(code ? { code } : {}),
    ...(catalog ? { catalog } : {}),
    ...(pinned ? { pinned } : {}),
  };
}

/** A link's offer, checked: what isn't a creation as `holo link` describes one is left out. */
export function parseOffer(v: unknown): OfferedCreation[] {
  if (!Array.isArray(v)) return [];
  const out: OfferedCreation[] = [];
  for (const raw of v.slice(0, MAX_CREATIONS)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== 'string' || !CREATION_ID.test(c.id)) continue;
    if (typeof c.name !== 'string' || !NAME.test(c.name)) continue;
    if (out.some((o) => o.id === c.id)) continue;
    const pieces: OfferedPiece[] = [];
    for (const p of Array.isArray(c.pieces) ? c.pieces.slice(0, MAX_PIECES) : []) {
      if (typeof p !== 'object' || p === null) continue;
      const q = p as Record<string, unknown>;
      if (typeof q.piece !== 'string' || !PIECE.test(q.piece)) continue;
      pieces.push({
        piece: q.piece,
        title: text(q.title, 200) ?? q.piece,
        modified: text(q.modified, 40) ?? '',
        tracks: typeof q.tracks === 'number' && Number.isFinite(q.tracks) ? Math.max(0, Math.round(q.tracks)) : 0,
        edited: typeof q.edited === 'number' && Number.isFinite(q.edited) ? Math.max(0, Math.round(q.edited)) : 0,
        sha: typeof q.sha === 'string' && /^[0-9a-f]{64}$/.test(q.sha) ? q.sha : null,
        ...(typeof q.plain === 'string' && /^[0-9a-f]{64}$/.test(q.plain) ? { plain: q.plain } : {}),
      });
    }
    out.push({
      id: c.id,
      name: c.name,
      title: text(c.title, 120) || c.name,
      layout: c.layout === 'private' ? 'private' : 'public',
      exportHelp: text(c.exportHelp, 500),
      renderHelp: text(c.renderHelp, 500),
      canRender: c.canRender === true,
      engine: offeredEngine(c.engine),
      pieces: pieces.sort((a, b) => a.piece.localeCompare(b.piece)),
    });
  }
  return out;
}

/** A creation whose pinned engine is newer than this studio's: its Sends from here would be refused. */
export interface EngineWarning {
  creation: string;
  title: string;
  /** The creation's engine and the studio's, as labels. */
  engine: string;
  studio: string;
  /** The studio's version, and the commit its engine is at (what to pin the creation to), when known. */
  version: string;
  commit: string | null;
}

/** The creations of an offer pinned to an engine newer than the studio's. */
export function engineWarnings(offer: readonly OfferedCreation[], studio: StudioEngine): EngineWarning[] {
  const out: EngineWarning[] = [];
  for (const c of offer) {
    if (!c.engine || engineRelation(c.engine, studio) !== 'newer') continue;
    out.push({
      creation: c.name,
      title: c.title,
      engine: engineLabel(c.engine),
      studio: engineLabel(studio),
      version: studio.version,
      commit: studio.commit,
    });
  }
  return out;
}

// ---- what's kept ----

export interface LinkRow {
  id: string;
  name: string;
  token_hash: string;
  added: number;
  seen: number | null;
  /** The creations it offered when it was last connected (JSON). */
  offer: string;
  /** Its last Send (JSON), or null. */
  last_send: string | null;
}

interface LinkRequestRow {
  id: string;
  name: string;
  code: string;
  secret_hash: string;
  state: 'pending' | 'approved' | 'denied';
  /** The link made when its token was handed over (once). */
  link: string | null;
  created: number;
  offer: string;
}

export interface LastSend {
  piece: string;
  creation: string;
  at: number;
  commit: string | null;
}

class LinkStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS music_links (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        added INTEGER NOT NULL,
        seen INTEGER,
        offer TEXT NOT NULL DEFAULT '[]',
        last_send TEXT
      );
      CREATE TABLE IF NOT EXISTS music_past (
        creation TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        computer TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS music_sends (
        project TEXT NOT NULL,
        piece TEXT NOT NULL,
        id TEXT NOT NULL,
        job TEXT NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY (project, piece)
      );
      CREATE TABLE IF NOT EXISTS music_link_requests (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        code TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        state TEXT NOT NULL,
        link TEXT,
        created INTEGER NOT NULL,
        offer TEXT NOT NULL DEFAULT '[]'
      );
    `);
  }

  links(): LinkRow[] {
    return this.db.prepare('SELECT * FROM music_links ORDER BY added').all() as unknown as LinkRow[];
  }

  link(id: string): LinkRow | null {
    return (
      (this.db.prepare('SELECT * FROM music_links WHERE id = ?').get(id) as unknown as LinkRow | undefined) ?? null
    );
  }

  addLink(r: LinkRow): void {
    this.db
      .prepare(
        'INSERT INTO music_links (id, name, token_hash, added, seen, offer, last_send) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(r.id, r.name, r.token_hash, r.added, r.seen, r.offer, r.last_send);
  }

  removeLink(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM music_links WHERE id = ?').run(id).changes) > 0;
  }

  setOffer(id: string, offer: string, seen: number | null): void {
    this.db.prepare('UPDATE music_links SET offer = ?, seen = ? WHERE id = ?').run(offer, seen, id);
  }

  setSeen(id: string, seen: number): void {
    this.db.prepare('UPDATE music_links SET seen = ? WHERE id = ?').run(seen, id);
  }

  setLastSend(id: string, last: string): void {
    this.db.prepare('UPDATE music_links SET last_send = ? WHERE id = ?').run(last, id);
  }

  /** Where creations were, whose computer was unlinked: said of their songs, which stay. */
  past(): PastCreation[] {
    return this.db.prepare('SELECT creation AS id, title, computer FROM music_past').all() as unknown as PastCreation[];
  }

  addPast(c: PastCreation): void {
    this.db
      .prepare('INSERT OR REPLACE INTO music_past (creation, title, computer) VALUES (?, ?, ?)')
      .run(c.id, c.title, c.computer);
  }

  dropPast(id: string): void {
    this.db.prepare('DELETE FROM music_past WHERE creation = ?').run(id);
  }

  requests(): LinkRequestRow[] {
    return this.db.prepare('SELECT * FROM music_link_requests ORDER BY created').all() as unknown as LinkRequestRow[];
  }

  request(id: string): LinkRequestRow | null {
    return (
      (this.db.prepare('SELECT * FROM music_link_requests WHERE id = ?').get(id) as unknown as
        | LinkRequestRow
        | undefined) ?? null
    );
  }

  addRequest(r: LinkRequestRow): void {
    this.db
      .prepare(
        'INSERT INTO music_link_requests (id, name, code, secret_hash, state, link, created, offer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(r.id, r.name, r.code, r.secret_hash, r.state, r.link, r.created, r.offer);
  }

  setRequest(id: string, state: LinkRequestRow['state'], link: string | null = null): void {
    this.db.prepare('UPDATE music_link_requests SET state = ?, link = ? WHERE id = ?').run(state, link, id);
  }

  dropRequests(before: number): void {
    this.db.prepare('DELETE FROM music_link_requests WHERE created < ?').run(before);
  }
}

/** A creation whose computer was unlinked: its title, and the computer it was on. */
export interface PastCreation {
  id: string;
  title: string;
  computer: string;
}

/**
 * The sends (and pieces to take out) not yet done, kept in the database: one that waits for a computer
 * that's away still goes in when HO[LO] was updated or started again meanwhile. One for each song's piece:
 * a newer takes its place, as it does while it waits.
 */
export class PendingSends {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Every one kept, oldest first: its job, and its creation's title. */
  all(): { job: MusicJob; title: string }[] {
    const rows = this.db.prepare('SELECT job, title FROM music_sends ORDER BY rowid').all() as unknown as {
      job: string;
      title: string;
    }[];
    return rows.map((r) => ({ job: JSON.parse(r.job) as MusicJob, title: r.title }));
  }

  keep(job: MusicJob, title: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO music_sends (project, piece, id, job, title) VALUES (?, ?, ?, ?, ?)')
      .run(job.project, job.piece, job.id, JSON.stringify(job), title);
  }

  /** One done (or given up): unless a newer has its place. */
  done(job: MusicJob): void {
    this.db.prepare('DELETE FROM music_sends WHERE id = ?').run(job.id);
  }
}

const MINUTE = 60_000;
/** Links asking: at most this many waiting, each for this long. */
const MAX_PENDING = 5;
const REQUEST_LIFE = 10 * MINUTE;
/** The codes a link asking shows on both sides: no 0/O or 1/I to mix up. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function readOffer(json: string): KnownCreation[] {
  try {
    const all = JSON.parse(json) as unknown;
    if (!Array.isArray(all)) return [];
    // (each on its own: more may be known than one offer holds)
    return all.flatMap((raw) =>
      parseOffer([raw]).map((c) => {
        const away = (raw as { away?: unknown }).away as Away;
        return AWAY.includes(away) ? { ...c, away } : c;
      }),
    );
  } catch {
    return [];
  }
}

function readLast(json: string | null): LastSend | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as LastSend;
  } catch {
    return null;
  }
}

/**
 * A link as Settings lists it (and the agent, and `holo links`): its computer, whether it's connected, the
 * creations it offers (as it last offered them: the pieces each has), and its last Send.
 */
export interface LinkView {
  id: string;
  name: string;
  added: number;
  seen: number | null;
  connected: boolean;
  /** Connected in a way that comes back by itself when its computer starts again (`holo link` in the background). */
  stays: boolean;
  creations: {
    id: string;
    name: string;
    title: string;
    layout: 'public' | 'private';
    pieces: string[];
    /** Whether it's shared now, and why when it isn't. */
    state: ShareState;
    /** Sends waiting to go into it. */
    waiting: number;
  }[];
  lastSend: LastSend | null;
  /** A plugin host (HO[LO] Engine --serve), connected: how many installed plugins it offers. */
  plugins?: number;
}

export interface LinksOptions {
  db: DatabaseSync;
  /** The links or their requests changed: the studios on allowed devices hear so. */
  changed: () => void;
  /** A link was removed: its connection is closed, what waited for it fails. */
  removed: (id: string) => void;
  /** Whether a link is connected now. */
  connected: (id: string) => boolean;
  /** Whether a link comes back by itself. */
  stays?: (id: string) => boolean;
  /** How many sends wait to go into a creation of a link's. */
  waiting?: (id: string, creation: string) => number;
  /** A connected plugin host's installed plugins, how many (null: it isn't one, or isn't connected). */
  plugins?: (id: string) => number | null;
  now?: () => number;
}

export class Links {
  private readonly store: LinkStore;
  private readonly changed: () => void;
  private readonly removed: (id: string) => void;
  private readonly connected: (id: string) => boolean;
  private readonly waiting: (id: string, creation: string) => number;
  private readonly stays: (id: string) => boolean;
  private readonly plugins: (id: string) => number | null;
  private readonly now: () => number;

  constructor(o: LinksOptions) {
    this.plugins = o.plugins ?? (() => null);
    this.store = new LinkStore(o.db);
    this.changed = o.changed;
    this.removed = o.removed;
    this.connected = o.connected;
    this.waiting = o.waiting ?? (() => 0);
    this.stays = o.stays ?? (() => false);
    this.now = o.now ?? (() => Date.now());
  }

  /** A link asks to be linked: its request's id, the secret it polls with, and the code both sides show. */
  ask(
    name: string,
    offer: OfferedCreation[],
  ): { id: string; secret: string; code: string } | { error: string; status: 429 } {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    if (this.store.requests().filter((r) => r.state === 'pending').length >= MAX_PENDING)
      return { status: 429, error: 'Too many links are asking already: approve or deny them first' };
    const id = `lkr_${randomBytes(6).toString('hex')}`;
    const secret = newToken();
    const code = Array.from({ length: 4 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join('');
    this.store.addRequest({
      id,
      name,
      code,
      secret_hash: hashToken(secret),
      state: 'pending',
      link: null,
      created: this.now(),
      offer: JSON.stringify(offer),
    });
    this.changed();
    return { id, secret, code };
  }

  /**
   * How a request stands, for the link that made it (with its secret; null otherwise). Once approved,
   * the link's token comes with the first answer, and never again.
   */
  poll(
    id: string,
    secret: string,
  ):
    | { state: 'pending' | 'denied' }
    | { state: 'approved'; token?: string; link?: { id: string; name: string } }
    | null {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    const r = this.store.request(id);
    if (!r || !TOKEN.test(secret) || !sameHash(hashToken(secret), r.secret_hash)) return null;
    if (r.state !== 'approved') return { state: r.state };
    if (r.link) return { state: 'approved' };
    // made now, so it's never kept anywhere but on the creation's computer
    const token = newToken();
    const link: LinkRow = {
      id: `lnk_${randomBytes(6).toString('hex')}`,
      name: r.name,
      token_hash: hashToken(token),
      added: this.now(),
      seen: null,
      offer: r.offer,
      last_send: null,
    };
    this.store.addLink(link);
    this.store.setRequest(r.id, 'approved', link.id);
    this.changed();
    return { state: 'approved', token, link: { id: link.id, name: link.name } };
  }

  /** Approve or deny a pending request. False when there's none of that id waiting. */
  answer(id: string, approve: boolean): boolean {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    const r = this.store.request(id);
    if (r?.state !== 'pending') return false;
    this.store.setRequest(id, approve ? 'approved' : 'denied');
    this.changed();
    return true;
  }

  /** The link a token belongs to, or null. Each link's hash is compared, whichever matches. */
  linkFor(token: unknown): LinkRow | null {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const hash = hashToken(token);
    let found: LinkRow | null = null;
    for (const l of this.store.links()) if (sameHash(hash, l.token_hash)) found = l;
    return found;
  }

  /**
   * What a link offers now, kept (so its creations are listed while it's away), and when it was seen.
   * Those it shared before and doesn't now stay known, with why (`missing`: it says their folder isn't
   * there); one whose sharing was stopped here stays stopped, whatever its link offers. Answers with
   * those shared.
   */
  offered(id: string, offer: OfferedCreation[], missing: readonly string[] = []): OfferedCreation[] {
    const before = readOffer(this.store.link(id)?.offer ?? '[]');
    const stopped = new Set(before.filter((c) => c.away === 'stopped').map((c) => c.id));
    const now: KnownCreation[] = offer.map((c) => (stopped.has(c.id) ? { ...c, away: 'stopped' } : c));
    const rest: KnownCreation[] = before
      .filter((c) => !offer.some((o) => o.id === c.id))
      .map((c) =>
        c.away === 'stopped' ? c : { ...c, away: missing.includes(c.id) ? ('missing' as const) : ('left' as const) },
      );
    this.store.setOffer(id, JSON.stringify([...now, ...rest].slice(0, MAX_KNOWN)), this.now());
    for (const c of offer) this.store.dropPast(c.id);
    return offer.filter((c) => !stopped.has(c.id));
  }

  /** The creations of a link whose sharing was stopped here: its link is told, and leaves them alone. */
  stopped(id: string): string[] {
    return readOffer(this.store.link(id)?.offer ?? '[]')
      .filter((c) => c.away === 'stopped')
      .map((c) => c.id);
  }

  /** What a link shares (connected or not). */
  shared(id: string): OfferedCreation[] {
    return readOffer(this.store.link(id)?.offer ?? '[]').filter((c) => !c.away);
  }

  /** Whether a link shares a creation (connected or not). */
  shares(id: string, creation: string): boolean {
    return readOffer(this.store.link(id)?.offer ?? '[]').some((c) => c.id === creation && !c.away);
  }

  /**
   * A creation's sharing stopped in the studio, or shared again: only one its computer shared here
   * before. False when the link has no such creation (or it isn't one that was stopped).
   */
  setSharing(id: string, creation: string, on: boolean): boolean {
    const all = readOffer(this.store.link(id)?.offer ?? '[]');
    const c = all.find((x) => x.id === creation);
    if (!c || (on && c.away !== 'stopped')) return false;
    if (on) delete c.away;
    else c.away = 'stopped';
    this.store.setOffer(id, JSON.stringify(all), this.store.link(id)?.seen ?? null);
    this.changed();
    return true;
  }

  /** A creation its own computer shares no more (`holo unlink --creation`): it stays known, not shared. */
  leave(id: string, creation: string): boolean {
    const all = readOffer(this.store.link(id)?.offer ?? '[]');
    const c = all.find((x) => x.id === creation);
    if (!c) return false;
    c.away = 'left';
    this.store.setOffer(id, JSON.stringify(all), this.store.link(id)?.seen ?? null);
    this.changed();
    return true;
  }

  seen(id: string): void {
    this.store.setSeen(id, this.now());
  }

  /** A Send it wrote. */
  sent(id: string, last: Omit<LastSend, 'at'>): void {
    this.store.setLastSend(id, JSON.stringify({ ...last, at: this.now() }));
    this.changed();
  }

  /** Unlink: at once, its token works no more and its connection is closed. */
  remove(id: string): boolean {
    const link = this.store.link(id);
    if (!link || !this.store.removeLink(id)) return false;
    // (their songs stay in the studio, and still say which computer they were on)
    for (const c of readOffer(link.offer)) this.store.addPast({ id: c.id, title: c.title, computer: link.name });
    this.removed(id);
    this.changed();
    return true;
  }

  /**
   * Every link's creations, shared now or not, each once: one two computers have shared (moved to a new
   * one, say) is where it's best reached.
   */
  known(): { link: LinkRow; c: KnownCreation; state: ShareState }[] {
    const best = new Map<string, { link: LinkRow; c: KnownCreation; state: ShareState }>();
    const rank: Record<ShareState, number> = { connected: 0, offline: 1, missing: 2, left: 3, stopped: 4 };
    for (const link of this.store.links()) {
      const up = this.connected(link.id);
      for (const c of readOffer(link.offer)) {
        const state = c.away ?? (up ? 'connected' : 'offline');
        const has = best.get(c.id);
        if (!has || rank[state] < rank[has.state]) best.set(c.id, { link, c, state });
      }
    }
    return [...best.values()];
  }

  /** The title of a creation whose computer was unlinked, by its id. */
  pastTitle(id: string): string | null {
    return this.store.past().find((c) => c.id === id)?.title ?? null;
  }

  /** The links, and (for an allowed device) the requests waiting, as Settings shows them. */
  list(withRequests: boolean): {
    links: LinkView[];
    /** Creations whose computer was unlinked, and which it was. */
    past: PastCreation[];
    requests?: { id: string; name: string; code: string; created: number; creations: string[] }[];
  } {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    const links = this.store.links().map((l) => ({
      id: l.id,
      name: l.name,
      added: l.added,
      seen: l.seen,
      connected: this.connected(l.id),
      stays: this.stays(l.id),
      creations: readOffer(l.offer).map((c) => ({
        id: c.id,
        name: c.name,
        title: c.title,
        layout: c.layout,
        pieces: c.pieces.map((p) => p.piece),
        state: c.away ?? (this.connected(l.id) ? ('connected' as const) : ('offline' as const)),
        waiting: this.waiting(l.id, c.id),
      })),
      lastSend: readLast(l.last_send),
      ...(this.plugins(l.id) !== null ? { plugins: this.plugins(l.id) as number } : {}),
    }));
    const past = this.store.past();
    if (!withRequests) return { links, past };
    return {
      links,
      past,
      requests: this.store
        .requests()
        .filter((r) => r.state === 'pending')
        .map((r) => ({
          id: r.id,
          name: r.name,
          code: r.code,
          created: r.created,
          creations: readOffer(r.offer).map((c) => c.title),
        })),
    };
  }

  /** One link as Settings lists it. */
  view(id: string): LinkView | null {
    return this.list(false).links.find((l) => l.id === id) ?? null;
  }
}

// ---- the routes ----

export interface LinkRoutesOptions {
  links: Links;
  /** The allowed device a request's `Authorization` names (null: none). */
  device: (header: string | undefined) => string | null;
  /** A creation's sharing stopped or started again: its link is told, and what waited goes to it. */
  sharing?: (link: string) => void;
  /** A link asked: the studios on allowed devices hear who, and which creations (a notice). */
  asked?: (name: string, titles: string[]) => void;
}

const NOT_ALLOWED = 'Only a device allowed in Settings › Agent can approve, change or remove a link';

/** Ids a link says (its creations whose folder isn't there), kept to those that are. */
export const idList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && CREATION_ID.test(x)).slice(0, 60) : [];

/** A computer's name as a link gives it: one line, at most 60 characters. */
function computerName(v: unknown): string {
  const name = typeof v === 'string' ? oneLine(v).trim() : '';
  if (!name || name.length > 60) throw Object.assign(new Error('name is the computer’s name'), { statusCode: 400 });
  return name;
}

export function linkRoutes(app: FastifyInstance, o: LinkRoutesOptions): void {
  const { links } = o;
  const body = (req: FastifyRequest) =>
    (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
  const params = (req: FastifyRequest) => req.params as { id?: string };
  /** A route for allowed devices only (401 otherwise). */
  const forDevice =
    (handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!o.device(req.headers.authorization)) return reply.code(401).send({ error: NOT_ALLOWED });
      return handler(req, reply);
    };

  // the links (anyone may see them, as anyone may see the songs); the requests and their codes, only an allowed device
  app.get('/api/links', async (req) => {
    const allowed = o.device(req.headers.authorization) !== null;
    return { ...links.list(allowed), canApprove: allowed };
  });

  // `holo link` on the creation's computer, the first time: it asks
  app.post('/api/links/requests', async (req, reply) => {
    const b = body(req);
    const name = computerName(b.name);
    const offer = parseOffer(b.creations);
    // (a plugin host, HO[LO] Engine --serve, offers its computer's installed plugins in place of creations)
    if (!offer.length && b.plugins !== true)
      return reply.code(400).send({ error: 'A link offers at least one creation, each with its id and name' });
    const r = links.ask(name, offer);
    if ('error' in r) return reply.code(r.status).send({ error: r.error });
    o.asked?.(
      name,
      offer.map((c) => c.title),
    );
    return r;
  });

  app.get('/api/links/requests/:id', async (req, reply) => {
    const secret = (req.query as Record<string, unknown>).secret;
    const r = links.poll(params(req).id ?? '', typeof secret === 'string' ? secret : '');
    return r ?? reply.code(404).send({ error: 'No such request' });
  });

  for (const answer of ['approve', 'deny'] as const) {
    app.post(
      `/api/links/requests/:id/${answer}`,
      forDevice(async (req, reply) =>
        links.answer(params(req).id ?? '', answer === 'approve')
          ? { ok: true }
          : reply.code(404).send({ error: 'No such request waiting' }),
      ),
    );
  }

  // the link itself, with its token: how it stands, or unlinked from its own computer (`holo unlink`)
  app.get('/api/links/self', async (req, reply) => {
    const link = links.linkFor(bearer(req.headers.authorization));
    if (!link)
      return reply.code(401).send({ error: 'This link isn’t known here (it was unlinked, or never approved)' });
    return links.view(link.id);
  });
  app.delete('/api/links/self', async (req, reply) => {
    const link = links.linkFor(bearer(req.headers.authorization));
    if (!link)
      return reply.code(401).send({ error: 'This link isn’t known here (it was unlinked, or never approved)' });
    links.remove(link.id);
    return { ok: true };
  });

  // one of its creations, shared no more from its own computer (`holo unlink --creation`)
  app.delete('/api/links/self/creations/:creation', async (req, reply) => {
    const link = links.linkFor(bearer(req.headers.authorization));
    if (!link)
      return reply.code(401).send({ error: 'This link isn’t known here (it was unlinked, or never approved)' });
    const { creation } = req.params as { creation?: string };
    if (!links.leave(link.id, creation ?? '')) return reply.code(404).send({ error: 'It wasn’t shared here' });
    o.sharing?.(link.id);
    return { ok: true };
  });

  // one creation's sharing stopped, or shared again, from the studio: never one its computer hasn't shared
  for (const [verb, on] of [
    ['stop', false],
    ['share', true],
  ] as const) {
    app.post(
      `/api/links/:id/creations/:creation/${verb}`,
      forDevice(async (req, reply) => {
        const { id, creation } = req.params as { id?: string; creation?: string };
        if (!links.setSharing(id ?? '', creation ?? '', on))
          return reply.code(404).send({ error: 'No such experience to change there' });
        o.sharing?.(id ?? '');
        return { ok: true };
      }),
    );
  }

  app.delete(
    '/api/links/:id',
    forDevice(async (req, reply) =>
      links.remove(params(req).id ?? '') ? { ok: true } : reply.code(404).send({ error: 'No such link' }),
    ),
  );
}
