import { describe, expect, it } from 'vitest';
import {
  applyOps,
  colorStackOps,
  FAMILY_COLORS,
  isTrackIcon,
  joinColorOps,
  newAudioTrack,
  newProject,
  newTrack,
  newTrackColor,
  type Project,
  packLookup,
  parseProject,
  shade,
  stackAutoColor,
  stackShades,
  TRACK_COLORS,
  TRACK_ICONS,
  type Track,
  trackFamily,
} from '../src/index.ts';

const packs = packLookup([
  {
    id: 'kit',
    instruments: [
      { name: 'rock', title: 'Rock Kit', category: 'Drums', kit: true },
      { name: 'glock', title: 'Glockenspiel', category: 'Percussion' },
      { name: 'shaker', title: 'Shakers', category: 'Percussion' },
    ],
  },
  {
    id: 'band',
    instruments: [
      { name: 'finger', title: 'Finger Bass', category: 'Bass' },
      { name: 'cello', title: 'Solo Cello', category: 'Strings' },
      { name: 'steinway', title: 'Steinway D Grand', category: 'Piano' },
      { name: 'odd', title: 'Ironface', category: 'Other' },
    ],
  },
]);

const synth = (preset: string, name = preset) => newTrack(name, { type: 'synth', preset });
const pack = (p: string, n: string, name = n) => newTrack(name, { type: 'sampler', pack: p, name: n });

describe('trackFamily', () => {
  it("reads a built-in synth's family and name", () => {
    expect(trackFamily(synth('Drum Synth'))).toBe('drums');
    expect(trackFamily(synth('Taiko'))).toBe('drums');
    expect(trackFamily(synth('Analog Bass'))).toBe('bass');
    expect(trackFamily(synth('Warm Pad'))).toBe('pad');
    expect(trackFamily(synth('Bright Lead'))).toBe('synth');
    expect(trackFamily(synth('Fat Poly'))).toBe('synth');
    expect(trackFamily(synth('Soft Keys'))).toBe('keys');
    expect(trackFamily(synth('Tonewheel Jazz'))).toBe('keys');
    expect(trackFamily(synth('Electric Piano'))).toBe('piano');
    expect(trackFamily(synth('Strings Ensemble'))).toBe('strings');
    expect(trackFamily(synth('FM Brass'))).toBe('brass');
    expect(trackFamily(synth('Choir Ahh'))).toBe('voice');
    expect(trackFamily(synth('Music Box'))).toBe('bells');
    expect(trackFamily(synth('Frozen Bells'))).toBe('pad');
    expect(trackFamily(synth('Shakuhachi'))).toBe('woodwinds');
    expect(trackFamily(synth('Koto'))).toBe('guitar');
  });

  it("reads a pack instrument's category, a kit, and the bells in a pack's percussion", () => {
    expect(trackFamily(pack('kit', 'rock'), packs)).toBe('drums');
    expect(trackFamily(pack('kit', 'shaker'), packs)).toBe('drums');
    expect(trackFamily(pack('kit', 'glock'), packs)).toBe('bells');
    expect(trackFamily(pack('band', 'finger'), packs)).toBe('bass');
    expect(trackFamily(pack('band', 'cello'), packs)).toBe('strings');
    expect(trackFamily(pack('band', 'steinway'), packs)).toBe('piano');
  });

  it("falls back on the words when the pack doesn't say", () => {
    // its category says nothing, nor does its title: the track's name does
    expect(trackFamily(pack('band', 'odd', 'Lead Guitar'), packs)).toBe('guitar');
    expect(trackFamily(pack('band', 'odd'), packs)).toBeNull();
    // the packs aren't known here: the instrument's name, then the track's
    expect(trackFamily(pack('x', 'upright-piano', 'Thing'))).toBe('piano');
    expect(trackFamily(pack('x', 'y', 'Kick In'))).toBe('drums');
  });

  it("reads a recording's name", () => {
    expect(trackFamily(newAudioTrack('Lead Vox'))).toBe('voice');
    expect(trackFamily(newAudioTrack('Kick In'))).toBe('drums');
    expect(trackFamily(newAudioTrack('Bass DI'))).toBe('bass');
    expect(trackFamily(newAudioTrack('Bass Drum'))).toBe('drums');
    expect(trackFamily(newAudioTrack('Bassoon'))).toBe('woodwinds');
    expect(trackFamily(newAudioTrack('Acoustic Gtr'))).toBe('guitar');
    expect(trackFamily(newAudioTrack('Audio 3'))).toBeNull();
  });
});

describe('colours', () => {
  it('shades a colour lighter and darker, kept from black and white', () => {
    expect(shade('#E5534B', 0)).toBe('#e5534b');
    const [light, dark] = [shade('#e5534b', 15), shade('#e5534b', -15)];
    expect(light).not.toBe(dark);
    expect(Number.parseInt(light.slice(1), 16)).toBeGreaterThan(Number.parseInt('#e5534b'.slice(1), 16));
    expect(shade('#ffffff', 40)).toMatch(/^#[0-9a-f]{6}$/);
    expect(shade('not a colour', 10)).toBe('not a colour');
  });

  it("gives a new track its family's colour, in a shade not taken yet", () => {
    const first = newTrackColor([], synth('Drum Synth'));
    expect(first).toBe(FAMILY_COLORS.drums);
    const second = newTrackColor([{ color: first }], synth('Punch Machine'));
    expect(second).not.toBe(first);
    expect(newTrackColor([{ color: first }, { color: second }], synth('Taiko'))).not.toBe(second);
  });

  it('gives a track with no family the next of the old colours', () => {
    expect(newTrackColor([{ color: '#000000' }], newAudioTrack('Audio 2'))).toBe(TRACK_COLORS[1]);
  });

  it('shades a stack from lighter to darker, the middle one its own colour', () => {
    expect(stackShades('#6c8cf5', 0)).toEqual([]);
    expect(stackShades('#6c8cf5', 1)).toEqual(['#6c8cf5']);
    const three = stackShades('#6c8cf5', 3);
    expect(three[1]).toBe('#6c8cf5');
    expect(new Set(three).size).toBe(3);
  });
});

function stacked(tracks: Track[]): Project {
  const p = newProject('Looks');
  p.tracks = tracks.map((t) => ({ ...t, stack: 'stk_1' }));
  p.stacks = [{ id: 'stk_1', name: 'Stack' }];
  return p;
}

describe('stacks', () => {
  it('suggest the colour most of their tracks share, piano and keys as one', () => {
    const tracks = [synth('Analog Bass'), synth('Soft Keys'), pack('band', 'steinway')];
    expect(stackAutoColor(tracks, packs)).toBe(FAMILY_COLORS.keys);
    // a tie: the first to get there
    expect(stackAutoColor([synth('Drum Synth'), synth('Analog Bass')])).toBe(FAMILY_COLORS.drums);
    // none says: the first track's own colour
    const odd = newAudioTrack('Audio 1', '#123456');
    expect(stackAutoColor([odd])).toBe('#123456');
  });

  it('colour themselves and shade their tracks, one step', () => {
    const p = stacked([synth('Drum Synth'), synth('Punch Machine'), synth('Analog Bass')]);
    const ops = colorStackOps(p, 'stk_1', null);
    const next = applyOps(p, ops);
    expect(next.stacks?.[0]?.color).toBe(FAMILY_COLORS.drums);
    expect(next.tracks.map((t) => t.color)).toEqual(stackShades(FAMILY_COLORS.drums, 3));
    // a colour of the user's own
    const mine = applyOps(next, colorStackOps(next, 'stk_1', '#4FB286'));
    expect(mine.stacks?.[0]?.color).toBe('#4fb286');
    expect(mine.tracks[1]?.color).toBe('#4fb286');
  });

  it("give a track that joins a shade its other tracks haven't", () => {
    const p = stacked([synth('Drum Synth'), synth('Punch Machine')]);
    const coloured = applyOps(p, colorStackOps(p, 'stk_1', '#e5534b'));
    const withNew: Project = { ...coloured, tracks: [...coloured.tracks, { ...synth('Taiko'), stack: 'stk_1' }] };
    const joiner = withNew.tracks[2] as Track;
    const ops = joinColorOps(withNew, 'stk_1', joiner.id);
    expect(ops).toHaveLength(1);
    const after = applyOps(withNew, ops);
    const colours = after.tracks.map((t) => t.color);
    expect(new Set(colours).size).toBe(3);
    // a stack without a colour of its own (it shows its first track's) leaves it be
    expect(joinColorOps(p, 'stk_1', p.tracks[1]?.id as string)).toEqual([]);
  });
});

describe('a track icon', () => {
  it('is kept in the song, and taken off again by an empty one', () => {
    const p = newProject('Icons');
    const t = p.tracks[0] as Track;
    const chosen = applyOps(p, [{ op: 'updateTrack', track: t.id, patch: { icon: 'strings' } }]);
    expect(chosen.tracks[0]?.icon).toBe('strings');
    expect(parseProject(JSON.parse(JSON.stringify(chosen))).tracks[0]?.icon).toBe('strings');
    const auto = applyOps(chosen, [{ op: 'updateTrack', track: t.id, patch: { icon: '' } }]);
    expect('icon' in (auto.tracks[0] as Track)).toBe(false);
  });

  it("keeps a later HO[LO]'s icon, and drops one that isn't an icon's name", () => {
    const p = newProject('Icons');
    const raw = JSON.parse(JSON.stringify(p));
    raw.tracks[0].icon = 'theremin';
    expect(parseProject(raw).tracks[0]?.icon).toBe('theremin');
    raw.tracks[0].icon = '<script>';
    expect(parseProject(raw).tracks[0]?.icon).toBeUndefined();
    expect(isTrackIcon('theremin')).toBe(false);
    expect(TRACK_ICONS.every(isTrackIcon)).toBe(true);
  });
});
