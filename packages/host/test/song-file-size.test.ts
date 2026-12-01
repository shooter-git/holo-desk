import { describe, expect, it } from 'vitest';
import {
  ownPacksText,
  SONG_FILE_MAX_BYTES,
  SONG_FILE_TOO_BIG,
  songFileSize,
  songFileSizeProblem,
  songFileTooBig,
} from '../src/song-file.ts';

describe('how big a song file may be', () => {
  it('is 4 GB, said the same wherever it’s checked', () => {
    expect(SONG_FILE_MAX_BYTES).toBe(4 * 1024 ** 3);
    expect(songFileSizeProblem(SONG_FILE_MAX_BYTES)).toBeNull();
    expect(songFileSizeProblem(SONG_FILE_MAX_BYTES + 1)).toBe(SONG_FILE_TOO_BIG);
    expect(SONG_FILE_TOO_BIG).toBe('This song file is bigger than HO[LO] takes (4 GB)');
  });

  it('says the packs of your own a song brought, one or more', () => {
    expect(ownPacksText(1)).toBe('1 pack of your own');
    expect(ownPacksText(3)).toBe('3 packs of your own');
  });

  it('says the limit a file is over as it is, not always 4 GB', () => {
    expect(songFileSizeProblem(11, 10)).toBe('This song file is bigger than HO[LO] takes (10 bytes)');
    expect(songFileTooBig(64 * 1024 ** 2)).toBe('This song file is bigger than HO[LO] takes (64 MB)');
    expect(songFileSize(1024)).toBe('1 KB');
    expect(songFileSize(1.25 * 1024 ** 2)).toBe('1.3 MB');
    expect(songFileSize(4 * 1024 ** 3 + 12 * 1024 ** 2)).toBe('4 GB');
    expect(songFileSize(300)).toBe('300 bytes');
  });
});
