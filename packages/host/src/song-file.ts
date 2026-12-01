/**
 * How big a song file (`.holo`, a song and its recordings: apps/server/src/song-file.ts) may be: what
 * HO[LO]'s server takes, and what the studio and `holo import-song` check before they send one, so the
 * reason is said rather than an upload cut off part-way. Browser-safe: no Node modules here.
 */

/** A song file's size, at most (bytes). */
export const SONG_FILE_MAX_BYTES = 4 * 1024 ** 3;

/** What's said of one that's bigger. */
export const SONG_FILE_TOO_BIG = 'This song file is bigger than HO[LO] takes (4 GB)';

/** Why a song file of this size isn't sent, or null when it may be. */
export function songFileSizeProblem(bytes: number, max = SONG_FILE_MAX_BYTES): string | null {
  return bytes > max ? SONG_FILE_TOO_BIG : null;
}
