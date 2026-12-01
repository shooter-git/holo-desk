/**
 * How big a song file (`.holo`, a song and its recordings: apps/server/src/song-file.ts) may be: what
 * HO[LO]'s server takes, and what the studio and `holo import-song` check before they send one, so the
 * reason is said rather than an upload cut off part-way. Browser-safe: no Node modules here.
 */

/** A song file's size, at most (bytes). */
export const SONG_FILE_MAX_BYTES = 4 * 1024 ** 3;

/** A size as people read one ("4 GB", "12.5 MB", "300 bytes"): a gigabyte here is 1024³ bytes, as the limit is. */
export function songFileSize(bytes: number): string {
  const one = (n: number) => String(Number(n.toFixed(1)));
  if (bytes >= 1024 ** 3) return `${one(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${one(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${one(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

/** What's said of a song file bigger than `max`: the limit it's over, as it is. */
export function songFileTooBig(max = SONG_FILE_MAX_BYTES): string {
  return `This song file is bigger than HO[LO] takes (${songFileSize(max)})`;
}

/** What's said of one bigger than HO[LO] takes. */
export const SONG_FILE_TOO_BIG = songFileTooBig();

/** The packs of your own a song file brought, as the studio and the command line say it ("1 pack of your own"). */
export function ownPacksText(count: number): string {
  return `${count} ${count === 1 ? 'pack' : 'packs'} of your own`;
}

/** Why a song file of this size isn't sent, or null when it may be. */
export function songFileSizeProblem(bytes: number, max = SONG_FILE_MAX_BYTES): string | null {
  return bytes > max ? songFileTooBig(max) : null;
}
