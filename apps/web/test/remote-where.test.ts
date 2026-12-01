/** The remote says where its sound is heard: on the device whose studio it drives, once that studio's audio runs. */
import { describe, expect, it } from 'vitest';
import { type StudioEntry, type StudioState, whereSoundPlays } from '../src/app/remote.ts';

const studio = (name: string, audio: boolean): StudioEntry => ({
  name,
  at: 0,
  state: { audio } as StudioState,
});

describe('where the remote’s sound plays', () => {
  it('names the studio’s device, by its name or as its browser says it', () => {
    expect(whereSoundPlays(studio('Edge on Windows', true), false)).toBe('Sound plays on Edge on Windows');
    expect(whereSoundPlays(studio('Studio PC', true), false)).toBe('Sound plays on Studio PC');
  });

  it('says nothing with no studio, its audio not started (the remote says so), or out of touch', () => {
    expect(whereSoundPlays(null, false)).toBeNull();
    expect(whereSoundPlays(studio('Edge on Windows', false), false)).toBeNull();
    expect(whereSoundPlays(studio('Edge on Windows', true), true)).toBeNull();
  });
});
