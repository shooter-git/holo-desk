/**
 * Recorded takes on their way to the song. A take is kept on this device the moment it's recorded,
 * before anything is sent: the server not answering, the network gone or the tab closed mid-upload
 * leaves it here, to be sent again (and placed where it was played) the next time the song is open
 * and the server answers. It's forgotten here once it's with the song.
 *
 * Each take is kept twice over: its sound on the shelf (`holo-takes-v1`, its details in a header too),
 * and its details alone, a few hundred bytes, in a list beside it (`holo-take-list-v1`). The takes kept
 * are found from the list, and only the sound of the one being sent is read: to list a cache (and to
 * answer `match`) Safari reads each body whole into its storage process, and a shelf of long takes would
 * crash it (as a cache of song downloads did, 0.21.0 to 0.21.4). Takes from before the list are found on
 * the shelf once, the old way, and written into it.
 */
import type { AudioFile } from '@holo/session';
import { keepDownload } from './files.ts';

/** Where a take goes once its file is with the song: its track, and the regions that play it. */
export interface TakePlan {
  project: string;
  track: string;
  /** The take's name ("Vocal #03"); its file is that with .wav. */
  name: string;
  rate: number;
  channels: number;
  seconds: number;
  /** In ticks of the song as written; `offset` is seconds into the file. */
  regions: { from: number; length: number; name: string; offset: number }[];
}

export interface KeptTake extends TakePlan {
  id: string;
  /** When it was recorded (ms since 1970). */
  kept: number;
  /** Its file, once the server has it (what's left is to place it in the song). */
  file?: AudioFile;
}

/** The part of the browser's Cache this needs (a test hands in its own). */
export interface Shelf {
  put(key: string, value: Response): Promise<void>;
  match(key: string): Promise<Response | undefined>;
  keys(): Promise<readonly { url: string }[]>;
  delete(key: string): Promise<boolean>;
}

const SHELF = 'holo-takes-v1';
/** Each take's details alone, small, so the takes kept are listed without a sound read. */
const LIST = 'holo-take-list-v1';
/** In the list: every take on the shelf has its entry (those from before the list are written into it). */
const LISTED = '/listed';
const HEADER = 'x-holo-take';
const keyOf = (id: string) => `/takes/${id}`;
const idOf = (url: string) => /\/takes\/([\w-]+)$/.exec(url)?.[1] ?? null;

async function cacheShelf(name: string): Promise<Shelf | null> {
  if (!('caches' in globalThis)) return null;
  try {
    return (await caches.open(name)) as unknown as Shelf;
  } catch {
    return null;
  }
}
const browserShelf = () => cacheShelf(SHELF);
const browserList = () => cacheShelf(LIST);

const about = (take: KeptTake) => ({ [HEADER]: encodeURIComponent(JSON.stringify(take)), 'content-type': 'audio/wav' });

const isTake = (take: KeptTake | null): take is KeptTake =>
  Boolean(take && typeof take.id === 'string' && typeof take.project === 'string' && Array.isArray(take.regions));

/** A take's details, from its sound's header (on the shelf). */
function read(res: Response): KeptTake | null {
  try {
    const take = JSON.parse(decodeURIComponent(res.headers.get(HEADER) ?? '')) as KeptTake;
    return isTake(take) ? take : null;
  } catch {
    return null;
  }
}

/** A take's details, from its entry in the list. */
async function readEntry(res: Response): Promise<KeptTake | null> {
  try {
    const take = JSON.parse(await res.text()) as KeptTake;
    return isTake(take) ? take : null;
  } catch {
    return null;
  }
}

const entry = (take: KeptTake) =>
  new Response(JSON.stringify(take), { headers: { 'content-type': 'application/json' } });

export class Takes {
  private readonly open: () => Promise<Shelf | null>;
  private readonly openList: () => Promise<Shelf | null>;
  /** Called when the device's storage is full, before a take is kept again (songs' audio nothing plays goes). */
  private full: (() => Promise<unknown>) | null;
  constructor(
    open: () => Promise<Shelf | null> = browserShelf,
    full?: () => Promise<unknown>,
    openList: () => Promise<Shelf | null> = browserList,
  ) {
    this.open = open;
    this.full = full ?? null;
    this.openList = openList;
  }

  /** What makes room when the device's storage is full (app/device-audio.ts). */
  whenFull(full: () => Promise<unknown>): void {
    this.full = full;
  }

  /** Something put, with room made once should the device's storage be full. */
  private async room(put: () => Promise<void>): Promise<void> {
    try {
      await put();
    } catch (err) {
      // (no room: what the device keeps of songs' audio that nothing plays now goes, and once more)
      if ((err as Error)?.name !== 'QuotaExceededError' || !this.full) throw err;
      await this.full();
      await put();
    }
  }

  /** Keep a take's sound and where it goes. Null when this device has nowhere to keep it. */
  async keep(plan: TakePlan, wav: Blob, now = Date.now()): Promise<KeptTake | null> {
    const shelf = await this.open();
    if (!shelf) return null;
    const take: KeptTake = { ...plan, id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, kept: now };
    // its entry in the list first, so no sound is ever on the shelf unlisted
    const list = await this.openList();
    let listed = false;
    if (list)
      try {
        await this.room(() => list.put(keyOf(take.id), entry(take)));
        listed = true;
      } catch {
        // (written below, sound kept or not)
      }
    try {
      await this.room(() => shelf.put(keyOf(take.id), new Response(wav, { headers: about(take) })));
    } catch {
      // (no room, or storage refused: nothing kept, nothing listed)
      if (listed) await list?.delete(keyOf(take.id)).catch(() => false);
      return null;
    }
    // (a sound kept that the list couldn't take: the shelf is looked through again the next time, the old way)
    if (list && !listed) await list.delete(LISTED).catch(() => false);
    return take;
  }

  /** The takes kept here, oldest first (a song's, when one is named). */
  async list(project?: string): Promise<KeptTake[]> {
    const list = await this.openList();
    const all = list ? await this.listed(list) : await this.onShelf();
    return all.filter((t) => !project || t.project === project).sort((a, b) => a.kept - b.kept);
  }

  /** The takes as the list has them: those from before it (or that it couldn't take) written into it first. */
  private async listed(list: Shelf): Promise<KeptTake[]> {
    if (!(await list.match(LISTED).catch(() => undefined))) {
      // once: the shelf looked through the old way, each take written into the list, then marked as done
      try {
        // (never over an entry the list has: it may say more, a take sent since)
        for (const take of await this.onShelf())
          if (!(await list.match(keyOf(take.id)))) await list.put(keyOf(take.id), entry(take));
        await list.put(LISTED, new Response('1'));
      } catch {
        // (tried again the next time; till then, the shelf the old way)
        return this.onShelf();
      }
    }
    const out: KeptTake[] = [];
    for (const key of await list.keys()) {
      const id = idOf(key.url);
      const res = id ? await list.match(keyOf(id)) : undefined;
      const take = res ? await readEntry(res) : null;
      if (take) out.push(take);
    }
    return out;
  }

  /** The takes on the shelf, each sound's header read (the old way: every sound opened). */
  private async onShelf(): Promise<KeptTake[]> {
    const shelf = await this.open();
    if (!shelf) return [];
    const out: KeptTake[] = [];
    for (const key of await shelf.keys()) {
      const id = idOf(key.url);
      const res = id ? await shelf.match(keyOf(id)) : undefined;
      const take = res ? read(res) : null;
      if (take) out.push(take);
    }
    return out;
  }

  /** A kept take's sound. */
  async wav(id: string): Promise<Blob | null> {
    const res = await (await this.open())?.match(keyOf(id));
    return res ? res.blob() : null;
  }

  /** The server has its file now: what's left is to place it. */
  async sent(take: KeptTake, file: AudioFile): Promise<KeptTake> {
    const next = { ...take, file };
    const list = await this.openList();
    if (list) {
      // (the list alone says so: the sound isn't read and written again for it)
      await list.put(keyOf(take.id), entry(next)).catch(() => undefined);
      return next;
    }
    const shelf = await this.open();
    const res = await shelf?.match(keyOf(take.id));
    if (shelf && res) await shelf.put(keyOf(take.id), new Response(await res.blob(), { headers: about(next) }));
    return next;
  }

  /** It's with the song: forgotten here (its sound first: an entry left without one is forgotten as it's sent). */
  async forget(id: string): Promise<void> {
    await (await this.open())?.delete(keyOf(id)).catch(() => false);
    await (await this.openList())?.delete(keyOf(id)).catch(() => false);
  }
}

export const takes = new Takes();

/** An upload that failed: the server's answer (`status`), or null when there was none. */
export class UploadError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
  /** Worth trying again as it is: the server away or overrun, not the server saying no. */
  get passing(): boolean {
    return this.status === null || this.status >= 500 || this.status === 408 || this.status === 429;
  }
}

/**
 * A take's WAV sent to the song's files. Its bytes go into the device's cache of the song's audio
 * too, so the engine never fetches back what was recorded here.
 */
export async function uploadTake(take: TakePlan, wav: Blob): Promise<AudioFile> {
  const name = `${take.name}.wav`;
  let res: Response;
  try {
    res = await fetch(`/api/projects/${take.project}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-holo-audio' },
      body: wav,
    });
  } catch {
    throw new UploadError('the server didn’t answer', null);
  }
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !body.id) throw new UploadError(body.error ?? 'the server refused it', res.status);
  // (with when: a take the song doesn't name yet is left a while, kept-audio.ts)
  await keepDownload(`/api/projects/${take.project}/files/${body.id}`, wav, wav.size);
  return { id: body.id, name, seconds: take.seconds, rate: take.rate, channels: take.channels };
}
