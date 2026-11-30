/**
 * Who may use the agent: the devices allowed to. The first is allowed with a 6-digit code only this
 * computer prints (the runner, or `holo pair`, both with the runner key; so whoever types it can use
 * the computer), or with a ticket in the address of the window `holo host open` opens there (asked for
 * with the runner key too); later ones ask, and a device already allowed approves them. The code stays a way in whenever a keyed runner is connected,
 * so a device that has lost its token (its site data cleared, the only allowed one lost) pairs again
 * the same way, and the allowed devices see it in their list at once. Each holds a token (32 random
 * bytes); the server keeps only its sha256, and compares hashes in constant time. Removing a device
 * deletes its hash: its next request is refused, and its open studio loses the agent at once.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { sameKey } from './keys.ts';
import type { AgentStore, DeviceRow } from './store.ts';

/** A token as made here: 32 bytes, base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Whether two sha256 hashes (hex) are the same, in a time that says nothing about where they differ. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === 32 && y.length === 32 && timingSafeEqual(x, y);
}

/** The token in an `Authorization: Bearer …` header, if it's one of the shape HO[LO] makes. */
export function bearer(header: string | undefined): string | null {
  const m = /^Bearer (\S+)$/.exec(header ?? '');
  return m?.[1] && TOKEN.test(m[1]) ? m[1] : null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long a pairing code works, and how many tries it allows. */
const CODE_LIFE = 10 * MINUTE;
const CODE_TRIES = 5;
const DAY = 24 * HOUR;
/**
 * Wrong codes that lock pairing. While no device is allowed, 20 in an hour lock it for an hour. Once one
 * is, a code is only a way back in that stays open for good, so 10 in a day lock it for a day.
 */
const LOCK_AFTER = 20;
const LOCK_AFTER_PAIRED = 10;
/** Devices asking to join: at most this many waiting, each for this long. */
const MAX_PENDING = 5;
const REQUEST_LIFE = 10 * MINUTE;
/** How long a ticket for `holo host open`'s window works, and how many are kept at once. */
const TICKET_LIFE = 10 * MINUTE;
const MAX_TICKETS = 10;
/** The codes devices asking to join show: no 0/O or 1/I to mix up. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type PairResult =
  | { ok: true; token: string; device: { id: string; name: string } }
  | { ok: false; status: 401 | 429; error: string };

export interface AuthOptions {
  store: AgentStore;
  /** The devices or the requests changed: allowed devices hear so. */
  changed: () => void;
  /** A device was removed: its connections lose the agent, its jobs stop. */
  removed: (device: string) => void;
  now?: () => number;
}

export class Auth {
  private readonly store: AgentStore;
  private readonly changed: () => void;
  private readonly removed: (device: string) => void;
  private readonly now: () => number;
  private code: { code: string; expires: number; tries: number } | null = null;
  /** When each failed try at a code was (the last hour's). */
  private failures: number[] = [];
  private lockedUntil = 0;
  /** Tickets for `holo host open`'s windows: their hashes, until when, and the device each allowed ('' once it can't). */
  private tickets: { hash: string; expires: number; device: string | null }[] = [];

  constructor(options: AuthOptions) {
    this.store = options.store;
    this.changed = options.changed;
    this.removed = options.removed;
    this.now = options.now ?? (() => Date.now());
  }

  /** The allowed device a request's `Authorization` header names, or null. */
  device(header: string | undefined): DeviceRow | null {
    const token = bearer(header);
    return token ? this.deviceFor(token) : null;
  }

  /** The allowed device a token belongs to, or null. Each device's hash is compared, whichever matches. */
  deviceFor(token: string): DeviceRow | null {
    if (!TOKEN.test(token)) return null;
    const hash = hashToken(token);
    let found: DeviceRow | null = null;
    for (const d of this.store.devices()) if (sameHash(hash, d.token_hash)) found = d;
    if (found && (found.seen === null || this.now() - found.seen > MINUTE)) this.store.seen(found.id, this.now());
    return found;
  }

  /** Whether a device is still allowed (its connection is checked again with each agent message). */
  allowed(id: string): boolean {
    return this.store.device(id) !== null;
  }

  // ---- a code printed on this computer: how the first device gets in, and any device back in ----

  /**
   * Whether no device is allowed yet (the studio offers the code first then, and asking to join once
   * one is). Pairing with a code works either way.
   */
  unpaired(): boolean {
    return this.store.devices().length === 0;
  }

  locked(): boolean {
    return this.now() < this.lockedUntil;
  }

  /** What a locked pairing says: when to try again. */
  lockedText(): string {
    return `Too many wrong codes: try again ${this.lockedUntil - this.now() > HOUR ? 'tomorrow' : 'in an hour'}`;
  }

  /**
   * A code, for the runner or `holo pair` to print. `fresh`: a new one (the one before stops working);
   * otherwise one that still works is kept, so a studio turning the agent on doesn't undo the code
   * `holo pair` just printed (its tries carry on).
   */
  startPairing(fresh = true): { code: string; expires: number } {
    const live = this.code;
    if (!fresh && live && this.now() <= live.expires && live.tries < CODE_TRIES)
      return { code: live.code, expires: live.expires };
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expires = this.now() + CODE_LIFE;
    this.code = { code, expires, tries: 0 };
    return { code, expires };
  }

  /**
   * Pair with the code: the device's token, said once. With devices allowed already, they hear of it
   * (`changed`), so their lists show the new one at once.
   */
  pair(code: string, name: string): PairResult {
    if (this.locked()) return { ok: false, status: 429, error: this.lockedText() };
    const current = this.code;
    if (!current) return this.fail('Ask for a code first: the runner prints it');
    if (this.now() > current.expires) {
      this.code = null;
      return this.fail('That code has expired: ask for a new one');
    }
    if (!/^\d{6}$/.test(code) || !sameKey(code, current.code)) {
      current.tries++;
      if (current.tries >= CODE_TRIES) this.code = null;
      return this.fail(
        current.tries >= CODE_TRIES
          ? 'That code isn’t right, and it no longer works: ask for a new one'
          : 'That code isn’t right',
      );
    }
    // it works once
    this.code = null;
    return this.admit(name);
  }

  // ---- the window `holo host open` opens: a ticket in its address ----

  /**
   * A ticket for the window `holo host open` opens on this computer, asked for with the runner key (so by
   * whoever may read HO[LO]'s data folder): it allows the browser that window is in, once, within 10
   * minutes. The 10 newest are kept.
   */
  hereTicket(): { ticket: string; expires: number } {
    const now = this.now();
    this.tickets = this.tickets.filter((t) => now <= t.expires).slice(-(MAX_TICKETS - 1));
    const ticket = newToken();
    const expires = now + TICKET_LIFE;
    this.tickets.push({ hash: hashToken(ticket), expires, device: null });
    return { ticket, expires };
  }

  /**
   * Pair the browser a ticket was opened in: its token, said once. A ticket used a second time was read
   * by someone else on the way (another user of this computer can see a browser's command line as it
   * starts): the device it allowed is removed, and it works no more.
   */
  pairHere(ticket: string, name: string): PairResult {
    const hash = TOKEN.test(ticket) ? hashToken(ticket) : null;
    const t = hash ? this.tickets.find((x) => sameHash(hash, x.hash)) : undefined;
    if (!t || this.now() > t.expires)
      return {
        ok: false,
        status: 401,
        error: 'This window’s ticket has lapsed: open HO[LO] Desk again, or pair with a code',
      };
    if (t.device !== null) {
      if (t.device) this.remove(t.device);
      t.device = '';
      return {
        ok: false,
        status: 401,
        error: 'This window’s ticket was used twice, so it allows neither: pair with a code',
      };
    }
    const r = this.admit(name);
    t.device = r.ok ? r.device.id : '';
    return r;
  }

  /** A new allowed device: its token, said once; the devices allowed already hear of it. */
  private admit(name: string): PairResult {
    const token = newToken();
    const device: DeviceRow = {
      id: `dev_${randomBytes(6).toString('hex')}`,
      name,
      token_hash: hashToken(token),
      added: this.now(),
      seen: this.now(),
    };
    this.store.addDevice(device);
    this.changed();
    return { ok: true, token, device: { id: device.id, name: device.name } };
  }

  private fail(error: string): PairResult {
    const now = this.now();
    const paired = !this.unpaired();
    const span = paired ? DAY : HOUR;
    this.failures = [...this.failures.filter((t) => now - t < span), now];
    if (this.failures.length >= (paired ? LOCK_AFTER_PAIRED : LOCK_AFTER)) {
      this.lockedUntil = now + span;
      this.failures = [];
      this.code = null;
    }
    return { ok: false, status: 401, error };
  }

  // ---- later devices: they ask, an allowed device approves ----

  /** A device asks to join: its request's id, the secret it polls with, and the code both devices show. */
  ask(name: string): { id: string; secret: string; code: string } | { error: string; status: 429 } {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    if (this.store.requests().filter((r) => r.state === 'pending').length >= MAX_PENDING)
      return { status: 429, error: 'Too many devices are asking already: approve or deny them first' };
    const id = `dvr_${randomBytes(6).toString('hex')}`;
    const secret = newToken();
    const code = Array.from({ length: 4 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join('');
    this.store.addRequest({
      id,
      name,
      code,
      secret_hash: hashToken(secret),
      state: 'pending',
      token_hash: null,
      created: this.now(),
    });
    this.changed();
    return { id, secret, code };
  }

  /**
   * How a request stands, for the device that made it (with its secret; null otherwise). Once
   * approved, the token comes with the first answer, and never again.
   */
  poll(
    id: string,
    secret: string,
  ):
    | { state: 'pending' | 'denied' }
    | { state: 'approved'; token?: string; device?: { id: string; name: string } }
    | null {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    const r = this.store.request(id);
    if (!r || !TOKEN.test(secret) || !sameHash(hashToken(secret), r.secret_hash)) return null;
    if (r.state !== 'approved') return { state: r.state };
    if (r.token_hash) return { state: 'approved' };
    // made now, so it's never kept anywhere but on the device
    const token = newToken();
    const device: DeviceRow = {
      id: `dev_${randomBytes(6).toString('hex')}`,
      name: r.name,
      token_hash: hashToken(token),
      added: this.now(),
      seen: this.now(),
    };
    this.store.addDevice(device);
    this.store.setRequest(r.id, 'approved', device.token_hash);
    this.changed();
    return { state: 'approved', token, device: { id: device.id, name: device.name } };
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

  /** The devices and the requests waiting, as Settings › Agent shows them (`current`: the one asking). */
  list(current: string): {
    devices: { id: string; name: string; added: number; seen: number | null; current: boolean }[];
    requests: { id: string; name: string; code: string; created: number }[];
  } {
    this.store.dropRequests(this.now() - REQUEST_LIFE);
    return {
      devices: this.store
        .devices()
        .map((d) => ({ id: d.id, name: d.name, added: d.added, seen: d.seen, current: d.id === current })),
      requests: this.store
        .requests()
        .filter((r) => r.state === 'pending')
        .map((r) => ({ id: r.id, name: r.name, code: r.code, created: r.created })),
    };
  }

  /** Remove a device: at once, its token works no more, its studio loses the agent, its jobs stop. */
  remove(id: string): boolean {
    if (!this.store.removeDevice(id)) return false;
    this.removed(id);
    this.changed();
    return true;
  }
}
