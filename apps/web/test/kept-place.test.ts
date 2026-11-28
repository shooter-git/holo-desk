/** Where the studio was in the open song, kept on the device for a page that opens again. */
import { newProject, newRegion, newTrack, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { keepPlace, keptPlace, type Place, placeIn, samePlace } from '../src/app/kept-place.ts';

function shelf() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
}

/** Two tracks, the second with two regions. */
function song(): Project {
  const p = newProject('Place');
  p.id = 'prj_place';
  p.tracks = ['A', 'B'].map((name) => ({
    ...newTrack(name, { type: 'synth', preset: 'Soft Keys' }),
    id: `trk_${name.toLowerCase()}`,
  }));
  const b = p.tracks[1];
  if (b) b.regions = [0, 1].map((i) => ({ ...newRegion(i * 3840, 3840), id: `rgn_${i}` }));
  return p;
}

const place = (over: Partial<Place> = {}): Place => ({
  song: 'prj_place',
  tick: 15360,
  track: 'trk_b',
  regions: ['rgn_1'],
  sight: { x: 7680, y: 120 },
  ...over,
});

describe('the place kept', () => {
  it('is read back as it was kept', () => {
    const s = shelf();
    expect(keptPlace(s)).toBeNull();
    keepPlace(place(), s);
    expect(keptPlace(s)).toEqual(place());
    // (the tracks area never shown: no scroll is kept, and none comes back)
    const unseen = place();
    delete unseen.sight;
    keepPlace(unseen, s);
    expect(keptPlace(s)).toEqual(unseen);
  });

  it('is one song’s: the open one’s takes the last one’s', () => {
    const s = shelf();
    keepPlace(place(), s);
    keepPlace(place({ song: 'prj_other', tick: 0 }), s);
    expect(keptPlace(s)?.song).toBe('prj_other');
  });

  it('reads nothing from what isn’t its own, and nothing where there’s no storage', () => {
    const s = shelf();
    for (const bad of ['not json', '[]', '{"song":7,"tick":1}', '{"song":"prj_place","tick":-4}', 'null']) {
      s.setItem('holo:place', bad);
      expect(keptPlace(s)).toBeNull();
    }
    // what's well formed of it is kept, the rest left out
    s.setItem('holo:place', '{"song":"prj_place","tick":960.4,"track":5,"regions":["rgn_0",3],"sight":{"x":"far"}}');
    expect(keptPlace(s)).toEqual({ song: 'prj_place', tick: 960, track: null, regions: ['rgn_0'] });
    expect(keptPlace(null)).toBeNull();
    expect(() => keepPlace(place(), null)).not.toThrow();
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(() => keepPlace(place(), full)).not.toThrow();
  });

  it('is compared whole', () => {
    expect(samePlace(place(), place())).toBe(true);
    expect(samePlace(null, null)).toBe(true);
    expect(samePlace(place(), null)).toBe(false);
    for (const other of [
      { song: 'prj_other' },
      { tick: 0 },
      { track: 'trk_a' },
      { regions: [] },
      { regions: ['rgn_0'] },
      { sight: { x: 7680, y: 0 } },
      { sight: undefined },
    ])
      expect(samePlace(place(), place(other))).toBe(false);
  });
});

describe('coming back to a song', () => {
  it('goes where the device was in it', () => {
    expect(placeIn(song(), place())).toEqual({
      tick: 15360,
      track: 'trk_b',
      regions: ['rgn_1'],
      sight: { x: 7680, y: 120 },
    });
  });

  it('goes nowhere for another song’s place, or none', () => {
    expect(placeIn(song(), place({ song: 'prj_other' }))).toBeNull();
    expect(placeIn(song(), null)).toBeNull();
  });

  it('selects the song’s first track for one that’s gone, and leaves out regions that are gone', () => {
    const back = placeIn(song(), place({ track: 'trk_gone', regions: ['rgn_gone', 'rgn_0'] }));
    expect([back?.track, back?.regions]).toEqual(['trk_a', ['rgn_0']]);
    const none = placeIn(song(), place({ track: null }));
    expect(none?.track).toBe('trk_a');
    const empty = song();
    empty.tracks = [];
    expect(placeIn(empty, place())).toEqual({ tick: 15360, track: null, regions: [], sight: { x: 7680, y: 120 } });
  });
});
