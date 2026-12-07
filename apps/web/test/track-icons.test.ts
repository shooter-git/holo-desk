import { newAudioTrack, newTrack, packLookup, TRACK_ICONS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { autoIcon, ICONS, iconOf } from '../src/ui/track-icons.tsx';

const lookup = packLookup([
  {
    id: 'band',
    instruments: [
      { name: 'kit', title: 'Rock Kit', category: 'Drums', kit: true },
      { name: 'clean', title: 'Electric Guitar (Clean)', category: 'Guitar' },
      { name: 'nylon', title: 'Classical Guitar', category: 'Guitar' },
      { name: 'horns', title: 'Brass Section', category: 'Brass' },
      { name: 'odd', title: 'Blips and Glitches', category: 'Other' },
    ],
  },
]);
const pack = (name: string, track = name) => newTrack(track, { type: 'sampler', pack: 'band', name });

describe('track icons', () => {
  it('draws every icon a track can be given', () => {
    for (const id of TRACK_ICONS) expect(ICONS[id].label, id).toBeTruthy();
  });

  it("shows what a track holds: a pack's category, a synth's family, a recording's microphone", () => {
    expect(autoIcon(pack('kit'), lookup)).toBe('drums');
    expect(autoIcon(pack('clean'), lookup)).toBe('electric-guitar');
    expect(autoIcon(pack('nylon'), lookup)).toBe('guitar');
    expect(autoIcon(pack('horns'), lookup)).toBe('brass');
    expect(autoIcon(newTrack('Beat', { type: 'synth', preset: 'Drum Synth' }), lookup)).toBe('drums');
    expect(autoIcon(newTrack('Low', { type: 'synth', preset: 'Analog Bass' }), lookup)).toBe('bass');
    expect(autoIcon(newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), lookup)).toBe('keys');
    expect(autoIcon(newTrack('Glass', { type: 'synth', preset: 'Glass Bells' }), lookup)).toBe('sparkles');
    // a recording shows its microphone, whatever its name says
    expect(autoIcon(newAudioTrack('Kick In'), lookup)).toBe('mic');
  });

  it("falls back on the track's name, then on a note", () => {
    expect(autoIcon(pack('odd', 'Room drums'), lookup)).toBe('drums');
    expect(autoIcon(pack('odd'), lookup)).toBe('note');
    expect(autoIcon(newTrack('Chops', { type: 'sample', file: 'f1' }), lookup)).toBe('audio');
  });

  it("shows the icon chosen for a track, and its own for one it doesn't know", () => {
    const t = pack('kit');
    expect(iconOf({ ...t, icon: 'rocket' }, lookup)).toBe('rocket');
    expect(iconOf({ ...t, icon: 'theremin' }, lookup)).toBe('drums');
  });
});
