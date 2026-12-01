import { describe, expect, it } from 'vitest';
import { SONG_FILE_MAX_BYTES, SONG_FILE_TOO_BIG, songFileSizeProblem } from '../src/song-file.ts';

describe('how big a song file may be', () => {
  it('is 4 GB, said the same wherever it’s checked', () => {
    expect(SONG_FILE_MAX_BYTES).toBe(4 * 1024 ** 3);
    expect(songFileSizeProblem(SONG_FILE_MAX_BYTES)).toBeNull();
    expect(songFileSizeProblem(SONG_FILE_MAX_BYTES + 1)).toBe(SONG_FILE_TOO_BIG);
    expect(SONG_FILE_TOO_BIG).toMatch(/bigger than HO\[LO\] takes \(4 GB\)/);
  });
});
