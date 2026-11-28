/**
 * What was typed to the agent, kept on this device until the host has it.
 *
 * A browser may reload a page by itself (a phone's, when the page takes more memory than it allows),
 * and what was being typed in the bar went with it; so did a request already sent, if the page went
 * before the request reached the host (its files are sent first, which takes a while). So:
 *
 * - what's typed is kept as it's typed, by song, and is back in the field when the bar next opens on
 *   that song (it stays through the bar closing: sending it, running a command or emptying the field
 *   is what lets it go);
 * - a request sent is kept until the host answers. One still here when the bar opens was never
 *   answered: if the song's conversation doesn't have it either, its words go back in the field to be
 *   sent again.
 *
 * Only the words: the files that went with a request are chosen again.
 */

const KEY = 'holo:agent-words';
/** How many songs' typed words are kept (the oldest is forgotten). */
const SONGS = 20;
/** How many requests on their way are kept. */
const SENDING = 10;
/** Words longer than this aren't kept (a browser's storage is small). */
const LONGEST = 200_000;
/** Kept this long at most. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * A turn the host started this long before a request was stamped still counts as that request: the
 * two are on the host's clock as this device reckons it, which can be a little out.
 */
const CLOCK_SLACK_MS = 60_000;

type Shelf = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const shelfNow = (): Shelf | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

/** What's typed on a song, and when it last changed (this device's clock). */
interface Typed {
  project: string;
  text: string;
  at: number;
}

/**
 * A request on its way: `at` on the host's clock (as its turn will be), `kept` on this device's;
 * `files`, how many went with it (they aren't kept).
 */
export interface Sending {
  id: string;
  project: string;
  text: string;
  at: number;
  kept: number;
  files: number;
}

interface Words {
  typed: Typed[];
  sending: Sending[];
}

const isTyped = (v: unknown): v is Typed => {
  const t = v as Typed | null;
  return !!t && typeof t.project === 'string' && typeof t.text === 'string' && typeof t.at === 'number';
};
const isSending = (v: unknown): v is Sending => {
  const s = v as Sending | null;
  return isTyped(s) && typeof s.id === 'string' && typeof s.kept === 'number' && typeof s.files === 'number';
};

function read(shelf: Shelf | null, now: number): Words {
  try {
    const raw = JSON.parse(shelf?.getItem(KEY) ?? '{}') as { typed?: unknown; sending?: unknown } | null;
    const fresh = (at: number) => now - at < KEEP_MS;
    return {
      typed: (Array.isArray(raw?.typed) ? raw.typed : []).filter(isTyped).filter((t) => fresh(t.at)),
      sending: (Array.isArray(raw?.sending) ? raw.sending : []).filter(isSending).filter((s) => fresh(s.kept)),
    };
  } catch {
    return { typed: [], sending: [] };
  }
}

function write(shelf: Shelf | null, words: Words): void {
  try {
    if (!words.typed.length && !words.sending.length) shelf?.removeItem(KEY);
    else shelf?.setItem(KEY, JSON.stringify(words));
  } catch {
    // (storage refused or full: the words are there until the page goes, as before)
  }
}

/** Keep what's typed on a song (nothing typed: it's let go). */
export function keepTyped(project: string, text: string, shelf: Shelf | null = shelfNow(), now = Date.now()): void {
  const words = read(shelf, now);
  const had = words.typed.find((t) => t.project === project);
  const keep = text.trim() !== '' && text.length <= LONGEST;
  if (!keep && !had) return;
  if (keep && had?.text === text) return;
  const others = words.typed.filter((t) => t.project !== project);
  write(shelf, {
    ...words,
    typed: (keep ? [{ project, text, at: now }, ...others] : others).slice(0, SONGS),
  });
}

/** What was typed on a song and never sent ('' if nothing). */
export function typedOn(project: string, shelf: Shelf | null = shelfNow(), now = Date.now()): string {
  return read(shelf, now).typed.find((t) => t.project === project)?.text ?? '';
}

let made = 0;

/**
 * A request is on its way to the host: kept until `heard`. `at` is the time it's stamped with, on the
 * host's clock; `files`, how many go with it. Answers the id to call `heard` with (null where nothing
 * could be kept).
 */
export function keepSending(
  request: { project: string; text: string; at: number; files?: number },
  shelf: Shelf | null = shelfNow(),
  now = Date.now(),
): string | null {
  const { project, text, at, files = 0 } = request;
  if (!shelf || text.length > LONGEST) return null;
  const words = read(shelf, now);
  const id = `${now.toString(36)}-${(++made).toString(36)}`;
  write(shelf, {
    ...words,
    sending: [{ id, project, text, at, kept: now, files }, ...words.sending].slice(0, SENDING),
  });
  return id;
}

/** The host answered a request (it has it, or refused it and the page said so): no longer kept. */
export function heard(id: string | null, shelf: Shelf | null = shelfNow(), now = Date.now()): void {
  if (!id) return;
  const words = read(shelf, now);
  if (words.sending.some((s) => s.id === id))
    write(shelf, { ...words, sending: words.sending.filter((s) => s.id !== id) });
}

/** The requests on a song that were never answered, oldest first. */
export function unanswered(project: string, shelf: Shelf | null = shelfNow(), now = Date.now()): Sending[] {
  return read(shelf, now)
    .sending.filter((s) => s.project === project)
    .reverse();
}

/** A song's conversation is started over, or this device has left the agent: nothing of it is kept. */
export function forgetWords(project: string | null, shelf: Shelf | null = shelfNow(), now = Date.now()): void {
  const words = read(shelf, now);
  write(shelf, {
    typed: project === null ? [] : words.typed.filter((t) => t.project !== project),
    sending: project === null ? [] : words.sending.filter((s) => s.project !== project),
  });
}

/** A request as a song's conversation holds one: its words, and when it started or joined the queue. */
export interface Held {
  text: string;
  at: number;
}

/**
 * Of the requests never answered, those the song's conversation doesn't have either (`held`: its
 * turns, the requests waiting on it, the one at work): they never reached the host. Each of the
 * conversation's stands for one request at most, so the same words sent twice and lost once are found.
 */
export function neverArrived(lost: readonly Sending[], held: readonly Held[]): Sending[] {
  const left = [...held];
  return lost.filter((s) => {
    const i = left.findIndex((h) => h.text === s.text && h.at >= s.at - CLOCK_SLACK_MS);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}

/**
 * The field as the bar opens: the requests that never arrived, then what was being typed. `line`: the
 * bar's field is one line, so they're joined on it; the page's field keeps them apart.
 */
export function wordsBack(lost: readonly Sending[], typed: string, line: boolean): string {
  return [...lost.map((s) => s.text), typed].filter((t) => t.trim() !== '').join(line ? ' ' : '\n\n');
}

/** What the field says under itself of the requests it was given back. */
export function lostNote(lost: readonly Sending[]): string {
  if (!lost.length) return '';
  const what =
    lost.length === 1
      ? 'This request wasn’t sent before the page reloaded'
      : 'These requests weren’t sent before the page reloaded';
  return lost.some((s) => s.files > 0) ? `${what}. The files that went with it need adding again.` : `${what}.`;
}
