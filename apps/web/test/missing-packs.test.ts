import { newProject, newTrack } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { andList, missingPacks, packsOf } from '../src/app/missing-packs.ts';
import type { AvailablePack } from '../src/audio/installs.ts';

const pack = (id: string, bytes: number, o: Partial<AvailablePack> = {}): AvailablePack => ({
  id,
  name: id.toUpperCase(),
  license: 'CC0-1.0',
  credit: '',
  bytes,
  instruments: [],
  installed: false,
  current: false,
  ...o,
});

function song() {
  const p = newProject('A song');
  p.tracks = [
    newTrack('Piano', { type: 'sampler', pack: 'grand', name: 'piano' }, '#fff'),
    newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff'),
    newTrack('Bass', { type: 'sampler', pack: 'basses', name: 'upright' }, '#fff'),
  ];
  return p;
}

describe('the packs a song plays', () => {
  it('are its sampled tracks’ packs, not its synths', () => {
    expect(packsOf(song())).toEqual(['basses', 'grand']);
  });

  it('leave out an inactive track’s: it isn’t heard', () => {
    const p = song();
    const bass = p.tracks[2];
    if (bass) bass.inactive = true;
    expect(packsOf(p)).toEqual(['grand']);
  });
});

describe('the packs a song plays that aren’t installed', () => {
  it('says nothing until the pinned packs are known, or when all are in', () => {
    expect(missingPacks(['grand'], [], null)).toBeNull();
    expect(missingPacks(['grand'], [], [pack('grand', 1e9, { installed: true })])).toBeNull();
    // the library knows of an install before the list is asked for again
    expect(missingPacks(['grand'], [{ id: 'grand' }], [pack('grand', 1e9)])).toBeNull();
  });

  it('names those missing, with what installing them takes, those they require first', () => {
    const offered = [
      pack('grand', 1.5e9, { name: 'Grand' }),
      pack('basses', 1.2e8, { name: 'Basses', requires: ['shared'] }),
      pack('shared', 3e7, { name: 'Shared' }),
      pack('other', 9e9),
    ];
    expect(missingPacks(['basses', 'grand'], [], offered)).toEqual({
      ids: ['shared', 'basses', 'grand'],
      names: ['Basses', 'Grand'],
      bytes: 1.65e9,
    });
    // one HO[LO] doesn't offer (a pack of your own) isn't one to install
    expect(missingPacks(['mine'], [], offered)).toBeNull();
    // a required pack that's in is left out
    expect(missingPacks(['basses'], [{ id: 'shared' }], offered)?.ids).toEqual(['basses']);
  });
});

describe('names in a sentence', () => {
  it('reads as a sentence says them', () => {
    expect(andList(['A'])).toBe('A');
    expect(andList(['A', 'B'])).toBe('A and B');
    expect(andList(['A', 'B', 'C'])).toBe('A, B and C');
  });
});
