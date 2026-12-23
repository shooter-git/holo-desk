/**
 * What Songs says of a song besides its name and dates: how long it plays, how many tracks it has (both
 * worked out from the song, kept beside it: `song_stats` in db.ts), and how big its own files are (read
 * from its folder in the data folder, as recordings come and go without the song being saved).
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Project, parseProject, performed, playedEnd, tickToSeconds } from '@holo/session';

export interface SongStats {
  /** How long it plays, its tempo changes and repeats counted; null when there's nothing in it (or it can't be read). */
  seconds: number | null;
  tracks: number | null;
}

export const NO_STATS: SongStats = { seconds: null, tracks: null };

/** A song's length and tracks. Never throws: a song is saved whatever comes of this. */
export function songStats(project: Project): SongStats {
  try {
    const tracks = project.tracks.length;
    // (a song with nothing in it has an end all the same, a bar in: not a length anyone means)
    if (!project.tracks.some((t) => t.regions.length)) return { seconds: null, tracks };
    const seconds = tickToSeconds(performed(project).tempo, playedEnd(project));
    return { seconds: Number.isFinite(seconds) ? seconds : null, tracks };
  } catch {
    return NO_STATS;
  }
}

/** The same, of a song as it's stored. */
export function storedStats(doc: string): SongStats {
  try {
    return songStats(parseProject(JSON.parse(doc)));
  } catch {
    return NO_STATS;
  }
}

/** A folder changed this lately may still have a file on its way in, or change again within its clock's tick. */
const SETTLED_MS = 10_000;
/** A file on its way in: not the song's yet. */
const ARRIVING = /\.part$|\.upload\.[a-z0-9]+$/;

/**
 * How big songs' own files are (recordings, imported audio, frozen tracks): a song's folder read once,
 * then again only when something in it was added or taken away.
 */
export class SongSizes {
  private kept = new Map<string, { changed: number; bytes: number }>();

  private folder: (id: string) => string;

  constructor(folder: (id: string) => string) {
    this.folder = folder;
  }

  /** In bytes; 0 for a song with no files of its own. */
  async of(id: string): Promise<number> {
    const dir = this.folder(id);
    try {
      const changed = (await stat(dir)).mtimeMs;
      const kept = this.kept.get(id);
      if (kept?.changed === changed) return kept.bytes;
      let bytes = 0;
      let latest = changed;
      const files = (await readdir(dir, { withFileTypes: true })).filter((f) => f.isFile() && !ARRIVING.test(f.name));
      for (const about of await Promise.all(files.map((f) => stat(join(dir, f.name)).catch(() => null)))) {
        // (one taken away meanwhile)
        if (!about) continue;
        bytes += about.size;
        latest = Math.max(latest, about.mtimeMs);
      }
      if (Date.now() - latest > SETTLED_MS) this.kept.set(id, { changed, bytes });
      else this.kept.delete(id);
      return bytes;
    } catch {
      this.kept.delete(id);
      return 0;
    }
  }
}
