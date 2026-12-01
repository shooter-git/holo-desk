/**
 * The remote says where its sound is heard: on the devices whose studios it drives (its keys and pads
 * reach every open studio), once their audio runs.
 */
import { describe, expect, it } from 'vitest';
import { type StudioEntry, type StudioState, whereSoundPlays } from '../src/app/remote.ts';

const studio = (name: string, audio: boolean, saysAudio = true): StudioEntry => ({
  name,
  at: 0,
  state: { audio, saysAudio } as StudioState,
});
const all = (...e: StudioEntry[]) => Object.fromEntries(e.map((s) => [s.name, s]));

describe('where the remote’s sound plays', () => {
  it('names the studio’s device, by its name or as its browser says it', () => {
    const edge = studio('Edge on Windows', true);
    expect(whereSoundPlays(all(edge), edge, false)).toBe('Sound plays on Edge on Windows');
    const pc = studio('Studio PC', true);
    expect(whereSoundPlays(all(pc), pc, false)).toBe('Sound plays on Studio PC');
  });

  it('names each studio whose audio runs (the keys and pads reach them all), the driven one first; past two, how many', () => {
    const edge = studio('Edge on Windows', true);
    const mac = studio('Safari on Mac', true);
    const quiet = studio('Firefox on Linux', false);
    expect(whereSoundPlays(all(mac, edge, quiet), edge, false)).toBe(
      'Sound plays on Edge on Windows and Safari on Mac',
    );
    expect(whereSoundPlays(all(edge, quiet), quiet, false)).toBe('Sound plays on Edge on Windows');
    const ipad = studio('Safari on iPad', true);
    expect(whereSoundPlays(all(edge, mac, ipad), edge, false)).toBe('Sound plays on 3 devices');
  });

  it('says nothing with no studio, none whose audio runs (the remote says so), or out of touch', () => {
    expect(whereSoundPlays({}, null, false)).toBeNull();
    const off = studio('Edge on Windows', false);
    expect(whereSoundPlays(all(off), off, false)).toBeNull();
    const on = studio('Edge on Windows', true);
    expect(whereSoundPlays(all(on), on, true)).toBeNull();
  });

  it('counts no studio that doesn’t say whether its audio runs (an older one)', () => {
    const older = studio('Edge on Windows', true, false);
    expect(whereSoundPlays(all(older), older, false)).toBeNull();
    const edge = studio('Safari on Mac', true);
    expect(whereSoundPlays(all(older, edge), older, false)).toBe('Sound plays on Safari on Mac');
  });
});
