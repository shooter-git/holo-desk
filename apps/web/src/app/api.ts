/** The server's API, as the studio uses it. */

import { songFileSizeProblem } from '@holo/host/song-file';
import type { HostDevices } from '@holo/host/tailnet-state';
import type { Op, Project } from '@holo/session';
import type { ShareState } from './shares.ts';

export interface ProjectRow {
  id: string;
  title: string;
  revision: number;
  created: string;
  modified: string;
  creation: string | null;
  piece: string | null;
  /** Who the song is by and the album it's on; null when not said. */
  artist: string | null;
  album: string | null;
  /** The id of the creation it belongs to, when it knows it (two creations of one name never mix). */
  creationId?: string | null;
  /** How long it plays (seconds) and its tracks: null while the host hasn't worked them out, or for an empty song's length. */
  seconds?: number | null;
  tracks?: number | null;
  /** Its own files on the host (recordings, imported audio, frozen tracks), in bytes. */
  bytes?: number;
  /** Its Send waits: for this linked computer, or '' for the runner on HO[LO]'s own. */
  waitingFor?: string;
}

export interface CreationPiece {
  piece: string;
  title: string;
  modified: string;
  tracks: number;
  edited: number;
  project: string | null;
  /** Its file in the creation changed since the song it's open as last had it (Get its copy brings it in). */
  changed?: boolean;
}

/**
 * An experience's pinned engine (what its own build makes its songs with), and how it stands to the
 * studio's: the same, older (`holo update-engine` there), newer (the studio is behind) or different.
 */
export interface CreationEngine {
  label: string;
  commit: string | null;
  date: string | null;
  node: string;
  relation: 'same' | 'older' | 'newer' | 'different';
  studio: string;
  studioDate: string | null;
}

export interface Creation {
  /** Its manifest's id, when it has one: what tells it from another of the same name. */
  id?: string;
  /** "private": its music's sources are in its .holo/, written only on its own computer. */
  layout?: 'public' | 'private';
  name: string;
  title: string;
  /** On another computer, linked here (`holo link`): that computer's name, and whether it's connected now. */
  on?: string;
  connected?: boolean;
  /** How it stands there, its link's id, and when that computer was last here (ms). */
  state?: ShareState;
  link?: string;
  seen?: number | null;
  exportHelp: string | null;
  renderHelp: string | null;
  /** It says how to render a piece itself (and so can be heard as it plays it). */
  canRender: boolean;
  /** An experience (a project set up with `holo init`) builds its songs with a pinned engine. */
  engine: CreationEngine | null;
  pieces: CreationPiece[];
}

/**
 * A creation's piece taken out of it, as the host says: done (`removed`: whether there was one to take,
 * `commit` in its private history, `on` the linked computer), or waiting for the runner or the link that
 * takes it out (`waiting`, with why in `note`; the studio is told when it's done).
 */
export interface PieceRemoved {
  ok: boolean;
  path?: string;
  removed?: boolean;
  commit?: string;
  on?: string;
  waiting?: boolean;
  note?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/**
 * How long a save may take before it's given up and made again: a while for the host to answer, and
 * as long again as sending the song takes at a slow phone network's pace (a big song takes longer).
 */
export const SAVE_MS = 30_000;
const SAVE_BYTES_PER_S = 20_000;
export const saveWithin = (bytes: number) => SAVE_MS + (bytes / SAVE_BYTES_PER_S) * 1000;

/**
 * For each song, how many of its saves in a row ran out of time: each one after is given twice as
 * long as the last (a network slower than that pace still gets there in the end, while a page frozen
 * with a save on its way still lets it go the first time). An answer from the host starts it again.
 */
const saveTimeouts = new Map<string, number>();
/** (the longest a timer can wait) */
const LONGEST_MS = 2 ** 31 - 1;

/** How long a request that's given up only when nothing comes waits for the next of what it's sent. */
export const IDLE_MS = 15_000;

/**
 * A request's answer as text, given up (`AbortError`) once nothing of it has come for `idleMs`: the
 * answer, then each piece of it as it arrives, starts the wait again. A big song on a slow network takes
 * as long as it takes, while a page frozen mid-way, or a network gone, is given up.
 */
export async function patiently(
  path: string,
  init: RequestInit,
  idleMs: number,
): Promise<{ res: Response; text: string }> {
  const stop = new AbortController();
  // (whatever the browser does with the request once it's given up, waiting on it ends then)
  const given = new Promise<never>((_ok, fail) =>
    stop.signal.addEventListener('abort', () => fail(new DOMException('Nothing came', 'AbortError'))),
  );
  given.catch(() => undefined);
  let timer = setTimeout(() => stop.abort(), idleMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), idleMs);
  };
  init.signal?.addEventListener('abort', () => stop.abort());
  try {
    const res = await Promise.race([fetch(path, { ...init, signal: stop.signal }), given]);
    alive();
    const reader = res.body?.getReader();
    if (!reader) return { res, text: await Promise.race([res.text(), given]) };
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), given]);
      if (done) break;
      text += decoder.decode(value, { stream: true });
      alive();
    }
    return { res, text: text + decoder.decode() };
  } finally {
    clearTimeout(timer);
  }
}

async function call<T>(path: string, init?: RequestInit, idleMs?: number): Promise<T> {
  const asked: RequestInit = {
    ...init,
    headers:
      init?.body && typeof init.body === 'string'
        ? { 'content-type': 'application/json', ...init.headers }
        : init?.headers,
  };
  const { res, text } = idleMs
    ? await patiently(path, asked, idleMs)
    : await fetch(path, asked).then(async (r) => ({ res: r, text: await r.text() }));
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const message = (body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`;
    throw new ApiError(message, res.status, body);
  }
  return body as T;
}

/** A MIDI or MusicXML file brought in: the song, and the instrument each part was given. */
export interface Imported {
  project: Project;
  instruments: string[];
  fuller: string | null;
}

/** One reading of a song's level: integrated loudness and its loudest 3 s (LUFS), range (LU), true peak (dBTP). */
export interface Level {
  lufs: number | null;
  loudest: number | null;
  range: number | null;
  peak: number | null;
}

/** A song's levels, as the host last measured them (Songs › Levels). */
export interface LevelRow {
  id: string;
  title: string;
  /** Its finish now: what its bounces aim for. */
  finish: { lufs: number; ceiling: number } | null;
  /** As it plays in the studio, and as its bounces are (null: no finish, so as it plays). */
  levels: { measured: string; seconds: number; played: Level; bounced: Level | null; silent: string[] } | null;
  /** Changed since it was measured. */
  stale: boolean;
  state: 'waiting' | 'measuring' | null;
  progress?: number;
  eta?: number | null;
  error?: string;
}

export const api = {
  /** Songs' levels, as last measured. */
  levels: (songs: readonly string[]) => call<{ rows: LevelRow[] }>(`/api/levels?songs=${songs.join(',')}`),
  /** Measure those never measured or changed since (`again`: all of them), in the background on the host. */
  measureLevels: (songs: readonly string[], again = false) =>
    call<{ rows: LevelRow[] }>('/api/levels', { method: 'POST', body: JSON.stringify({ songs, again }) }),
  stopLevels: () => call<{ ok: boolean }>('/api/levels', { method: 'DELETE' }),
  /** Settings › Other devices: HO[LO] on the tailnet, as the runner on the host last said (host-devices.ts). */
  hostDevices: () => call<HostDevices>('/api/host/devices', undefined, IDLE_MS),
  /** Turn HO[LO] on or off on the tailnet, or stop waiting on Tailscale's link (from this computer only). */
  hostTailnet: (change: { on: boolean } | { login: true } | { cancel: true }) =>
    call<HostDevices>('/api/host/tailnet', { method: 'POST', body: JSON.stringify(change) }),
  projects: () => call<ProjectRow[]>('/api/projects'),
  project: (id: string) => call<Project>(`/api/projects/${id}`),
  /**
   * A song as one of its kept revisions had it (a version a reply plays or keeps). Given up only when
   * nothing of it comes for a while (`patiently`).
   */
  revision: (id: string, revision: number) =>
    call<Project>(`/api/projects/${id}/history/${revision}`, undefined, IDLE_MS),
  create: (title: string) => call<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ title }) }),
  createFrom: (doc: Project) => call<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ doc }) }),
  /**
   * Save a song on the revision it was made on. Given up after `saveWithin` its size (a page frozen
   * with it on its way, as a phone's is in the background), so it can be made again: one that got
   * there anyway is then found to be the song as it is (actions.ts). Each try after one that ran out
   * of time is given twice as long (`saveTimeouts`).
   */
  save: (doc: Project, baseRevision: number) => {
    const body = JSON.stringify({ doc, baseRevision });
    const stop = new AbortController();
    const late = saveTimeouts.get(doc.id) ?? 0;
    let ranOut = false;
    const timer = setTimeout(
      () => {
        ranOut = true;
        stop.abort();
      },
      Math.min(LONGEST_MS, saveWithin(body.length) * 2 ** Math.min(late, 30)),
    );
    return call<{ revision: number; modified: string }>(`/api/projects/${doc.id}`, {
      method: 'PUT',
      body,
      signal: stop.signal,
    })
      .then(
        (r) => {
          saveTimeouts.delete(doc.id);
          return r;
        },
        (err: unknown) => {
          // (an answer, a refusal too, means the song got there: the next is given the usual time)
          if (ranOut) saveTimeouts.set(doc.id, late + 1);
          else if (err instanceof ApiError) saveTimeouts.delete(doc.id);
          throw err;
        },
      )
      .finally(() => clearTimeout(timer));
  },
  /**
   * A song to the bin; `withPiece`: a creation's song takes its piece out of the creation too (refused,
   * with why, when that can't be done: the song stays). `removed`: how that went.
   */
  remove: (id: string, withPiece = false) =>
    call<{ ok: boolean; removed?: PieceRemoved }>(`/api/projects/${id}${withPiece ? '?piece=remove' : ''}`, {
      method: 'DELETE',
    }),
  /** A creation's song's piece taken out of the creation (the song stays as it is). */
  removePiece: (id: string) => call<PieceRemoved>(`/api/projects/${id}/creation/remove`, { method: 'POST' }),
  /**
   * Changes to a song this studio doesn't have open (its comments, from Songs): a studio that has it
   * open makes them, as a step it can undo, and saves; otherwise the host does.
   */
  songOps: (id: string, ops: Op[], label: string) =>
    call<{ via: string; revision?: number }>(`/api/projects/${id}/ops`, {
      method: 'POST',
      body: JSON.stringify({ ops, label, author: 'studio' }),
    }),
  /** Set a song's artist or album (null clears one; one left out stays). */
  setDetails: (id: string, details: { artist?: string | null; album?: string | null }) =>
    call<{ ok: boolean; artist: string | null; album: string | null }>(`/api/projects/${id}/details`, {
      method: 'PUT',
      body: JSON.stringify(details),
    }),
  importMidi: (file: File) =>
    call<Imported>(`/api/import/midi?said=1&title=${encodeURIComponent(file.name.replace(/\.midi?$/i, ''))}`, {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'audio/midi' },
    }),
  /** A MIDI or MusicXML file read (its parts given instruments) to be merged into the open song, not kept as a song. */
  readNotesFile: (file: File, score: boolean) =>
    call<Imported>(`/api/import/${score ? 'score' : 'midi'}?said=1&keep=0&title=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      body: file,
      headers: { 'content-type': score ? 'application/vnd.recordare.musicxml+xml' : 'audio/midi' },
    }),
  importScore: (file: File) =>
    call<Imported>(
      `/api/import/score?said=1&title=${encodeURIComponent(file.name.replace(/\.(musicxml|xml|mxl)$/i, ''))}`,
      {
        method: 'POST',
        body: file,
        headers: { 'content-type': 'application/vnd.recordare.musicxml+xml' },
      },
    ),
  /**
   * A song file (.holo, from Songs › Export › Song file on another computer): a new song here, with its recordings. One
   * too big is refused here, with the host's words, rather than cut off part-way through sending.
   */
  importSong: async (file: File): Promise<{ project: Project; ownPacks: number }> => {
    const tooBig = songFileSizeProblem(file.size);
    if (tooBig) throw new Error(tooBig);
    const res = await fetch('/api/import/song', {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/zip' },
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as unknown) : null;
    if (!res.ok)
      throw new ApiError(
        (body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`,
        res.status,
        body,
      );
    // (the packs of your own it brought, installed here or found here already)
    return { project: body as Project, ownPacks: Number(res.headers.get('holo-own-packs')) || 0 };
  },
  /** Whether a song can be written as a song file (its size, the audio it lacks and the packs of your own it carries; else why not, as an error). */
  songFileCheck: (id: string) =>
    call<{ bytes: number; missing: number; packs: number }>(`/api/projects/${id}/song/check`),
  creations: () => call<Creation[]>('/api/creations'),
  /** A piece brought in from its creation (`id`: the creation's, when it has one). */
  openPiece: (creation: string, piece: string, mode: 'new' | 'replace' = 'replace', id?: string | null) =>
    call<Project>(`/api/creations/${creation}/pieces/${piece}/open`, {
      method: 'POST',
      body: JSON.stringify({ mode, ...(id ? { id } : {}) }),
    }),
  /**
   * The creation's copy of a song's piece, in place of the song (a new revision, its recordings brought
   * in): a studio with the song open takes it as one undo step.
   */
  creationCopy: (id: string) => call<Project>(`/api/projects/${id}/creation/copy`, { method: 'POST' }),
  newSongFor: (creation: string, title: string, id?: string | null) =>
    call<{ project: Project; path: string; waiting?: boolean; note?: string }>(`/api/creations/${creation}/songs`, {
      method: 'POST',
      body: JSON.stringify({ title, ...(id ? { id } : {}) }),
    }),
  send: (id: string, force = false) =>
    call<{
      ok: boolean;
      path: string;
      edited: string[];
      /** The packs the experience pins now (added, let go, and those it can't), in a line. */
      note?: string;
      packs?: { added: string[]; dropped: string[]; missing: { id: string; why: string }[] };
      /** A private creation's runner hasn't written it yet (none connected, or it's still at it). */
      waiting?: boolean;
    }>(
      `/api/projects/${id}/send`,
      force ? { method: 'POST', body: JSON.stringify({ force: true }) } : { method: 'POST' },
    ),
  settings: () => call<{ middleC: 'C3' | 'C4' }>('/api/settings'),
  saveSettings: (s: { middleC: 'C3' | 'C4' }) =>
    call<{ middleC: 'C3' | 'C4' }>('/api/settings', { method: 'PUT', body: JSON.stringify(s) }),
};
