import { newProject, newRegion, newTrack, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { canFreezeAll } from '../src/app/heavy-songs.ts';

// A song too big for a phone: Freeze is offered for the tracks to leave out only when the host can
// freeze every one of them (a track with every region muted has nothing to play, and can't be).

function song(): { p: Project; playing: Track; muted: Track; armed: Track } {
  const p = newProject('Heavy');
  const kit = { type: 'sampler', pack: 'a-kit', name: 'kit' } as Track['instrument'];
  const make = (name: string, muted: boolean) => {
    const t = newTrack(name, kit);
    const r = newRegion(0, 960, name);
    r.notes = [{ t: 0, d: 240, p: 49, v: 100 }];
    r.muted = muted;
    t.regions.push(r);
    p.tracks.push(t);
    return t;
  };
  const playing = make('Toms', false);
  const muted = make('crash', true);
  const armed = make('Live kit', false);
  armed.armed = true;
  return { p, playing, muted, armed };
}

describe('Freeze offered for a song too big for a phone', () => {
  it('only when every track to leave out can be frozen', () => {
    const { p, playing, muted, armed } = song();
    expect(canFreezeAll(p, [playing.id])).toBe(true);
    // every region muted: nothing to play, so the host would refuse it
    expect(canFreezeAll(p, [muted.id])).toBe(false);
    expect(canFreezeAll(p, [playing.id, muted.id])).toBe(false);
    expect(canFreezeAll(p, [armed.id])).toBe(false);
    expect(canFreezeAll(p, [])).toBe(false);
  });
});
