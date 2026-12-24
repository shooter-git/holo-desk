/**
 * Whether a creation's piece changed since the song in the studio last had it. That's told by the piece
 * file's sha256 as the song last had it (its `base`: sent, or opened). A song and its file can also come
 * to be the same some other way (a tool that writes both, a file copied into place): the file isn't the
 * one the song last had, and there's nothing in it the song hasn't. Such a song is found here, by what
 * sending it would write, and its base brought up to date: it isn't said to have changed there, and its
 * next Send isn't asked which copy to keep. Songs are read one at a time, the server answering whatever
 * waits between them, and each only once for a version of it and of its file.
 */
import { createHash } from 'node:crypto';
import { sessionText, withoutFrozen } from '@holo/agent/creation-files';
import { withTempoUpToDate } from '@holo/agent/edits';
import type { Project } from '@holo/session';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** What a session file says apart from when it was sent (a public creation's files carry that): its sha256. */
export function plainSha(text: string): string {
  try {
    const song = JSON.parse(text) as Project & { origin?: { sentAt?: string } };
    return song.origin?.sentAt === undefined ? sha256(text) : sha256(sessionText(song, false));
  } catch {
    return sha256(text);
  }
}

/** What sending the song would write, apart from when: its sha256, or null when it can't be sent as it is. */
export function songSha(project: Project): string | null {
  try {
    return sha256(sessionText(withoutFrozen(withTempoUpToDate(project)), false));
  } catch {
    return null;
  }
}

/** A song whose piece's file isn't the one it last had. */
export interface Unlike {
  song: string;
  /** The song's version, and its base as it is. */
  revision: number;
  base: string;
  /** The file now: its sha256, and that of what it says apart from when it was sent. */
  file: string;
  plain: string;
}

export interface CreationMatchOptions {
  song: (id: string) => Project | null;
  base: (id: string) => string | null;
  /** The song has this file now. */
  settle: (id: string, file: string) => void;
  /** Some were settled: what's listed changed. */
  settled: () => void;
}

export class CreationMatch {
  private readonly o: CreationMatchOptions;
  /** Those looked at and really unlike, as they were: not read again until the song or the file changes. */
  private readonly unlike = new Map<string, string>();
  private readonly waiting = new Map<string, Unlike>();
  private working: Promise<void> | null = null;

  constructor(o: CreationMatchOptions) {
    this.o = o;
  }

  /** Has this one looked at, unless it was, as it is. */
  look(u: Unlike): void {
    if (this.unlike.get(u.song) === this.key(u)) return;
    this.waiting.set(u.song, u);
    this.working ??= this.work().finally(() => {
      this.working = null;
    });
  }

  /** Once everything asked so far has been looked at (tests). */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  private key = (u: Unlike) => `${u.revision} ${u.file}`;

  private async work(): Promise<void> {
    let settled = false;
    for (;;) {
      await new Promise((r) => setImmediate(r));
      const next = this.waiting.values().next();
      if (next.done) break;
      const u = next.value;
      this.waiting.delete(u.song);
      const project = this.o.song(u.song);
      // (sent, opened or taken out meanwhile: its base says so already)
      if (!project || this.o.base(u.song) !== u.base) continue;
      if (songSha(project) === u.plain) {
        this.o.settle(u.song, u.file);
        settled = true;
      } else this.unlike.set(u.song, this.key({ ...u, revision: project.revision }));
    }
    if (settled) this.o.settled();
  }
}
