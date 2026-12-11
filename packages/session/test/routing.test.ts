import { describe, expect, it } from 'vitest';
import {
  applyOp,
  automationTargets,
  busLoop,
  busPath,
  describeProject,
  feedsBack,
  newBus,
  newProject,
  newTrack,
  type Op,
  OpError,
  type Project,
} from '../src/index.ts';

/** A track "Vox" through a group bus "Vocals", and two reverbs, "Hall" and "Plate". */
function song(): Project {
  const p = newProject('Routed');
  const vox = { ...newTrack('Vox', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_vox' };
  vox.channel.output = 'bus_vocals';
  vox.channel.sends = [{ bus: 'bus_hall', level: -12, pre: false }];
  p.tracks = [vox];
  p.buses = [
    { ...newBus('Vocals'), id: 'bus_vocals' },
    { ...newBus('Hall'), id: 'bus_hall' },
    { ...newBus('Plate'), id: 'bus_plate' },
  ];
  return p;
}

const refused = (p: Project, op: Op): string => {
  try {
    applyOp(p, op);
  } catch (err) {
    expect(err).toBeInstanceOf(OpError);
    return (err as Error).message;
  }
  throw new Error(`${op.op} was applied`);
};

describe('a bus’s sends', () => {
  it('are its channel’s: a group bus sends to a reverb as a track does, and its send can move', () => {
    const p = applyOp(song(), {
      op: 'updateChannel',
      target: 'bus_vocals',
      patch: { sends: [{ bus: 'bus_plate', level: -9, pre: false }] },
    });
    const vocals = p.buses.find((b) => b.id === 'bus_vocals');
    expect(vocals?.channel.sends).toEqual([{ bus: 'bus_plate', level: -9, pre: false }]);
    expect(automationTargets(p, vocals?.channel as never).map((t) => t.name)).toContain('Send to Plate');
  });

  it('given to updateBus are refused, saying where they go, and the song is as it was', () => {
    const p = song();
    const op = { op: 'updateBus', bus: 'bus_vocals', patch: { sends: [{ bus: 'bus_hall', level: -144 }] } };
    const why = refused(p, op as unknown as Op);
    expect(why).toContain('updateBus changes name, color; not "sends"');
    expect(why).toContain('updateChannel, "target": "bus_vocals"');
    expect(p.buses.find((b) => b.id === 'bus_vocals')).not.toHaveProperty('sends');
  });
});

describe('a patch', () => {
  it('names only fields its operation takes', () => {
    const p = song();
    expect(refused(p, { op: 'updateTrack', track: 'trk_vox', patch: { volume: -6 } } as never)).toContain(
      '"target": "trk_vox"',
    );
    // (what would otherwise replace the song's own: its tracks, a track's regions or id)
    expect(refused(p, { op: 'setProject', patch: { tracks: [] } } as never)).toContain('not "tracks"');
    expect(refused(p, { op: 'updateTrack', track: 'trk_vox', patch: { regions: [], id: 'x' } } as never)).toContain(
      'not "regions", "id"',
    );
    expect(refused(p, { op: 'updateChannel', target: 'trk_vox', patch: { inserts: [] } } as never)).toContain(
      'not "inserts"',
    );
    expect(
      refused(p, { op: 'updatePlugin', target: 'bus_hall', plugin: 'x', patch: { type: 'eq' } } as never),
    ).toContain('not "type"');
    expect(refused(p, { op: 'updateBus', bus: 'bus_hall', patch: null } as never)).toContain('needs a "patch"');
  });

  it('with the fields it takes is applied as before, and a bus that isn’t there is said', () => {
    const p = applyOp(song(), { op: 'updateBus', bus: 'bus_hall', patch: { name: 'Big Hall', color: '#336699' } });
    expect(p.buses.find((b) => b.id === 'bus_hall')).toMatchObject({ name: 'Big Hall', color: '#336699' });
    expect(refused(p, { op: 'updateBus', bus: 'bus_gone', patch: { name: 'X' } })).toBe('No bus "bus_gone"');
  });
});

describe('a loop of buses', () => {
  it('is refused, named, wherever it would close: a send, an output, a stage’s seat, a new bus', () => {
    const p = applyOp(song(), { op: 'updateChannel', target: 'bus_vocals', patch: { output: 'bus_hall' } });
    expect(refused(p, { op: 'updateChannel', target: 'bus_hall', patch: { output: 'bus_vocals' } })).toBe(
      "That would make a loop (Hall → Vocals → Hall): a bus can't play into one that plays back into it",
    );
    expect(
      refused(p, {
        op: 'updateChannel',
        target: 'bus_hall',
        patch: { sends: [{ bus: 'bus_vocals', level: -20, pre: true }] },
      }),
    ).toContain('(Hall → Vocals → Hall)');
    expect(
      refused(p, {
        op: 'updateChannel',
        target: 'bus_plate',
        patch: { sends: [{ bus: 'bus_plate', level: 0, pre: false }] },
      }),
    ).toContain('(Plate → Plate)');
    const seat = { depth: 0.5, sends: [{ bus: 'bus_vocals', level: -6 }] };
    expect(
      refused(p, {
        op: 'updateChannel',
        target: 'bus_hall',
        patch: { stage: { distance: 0, near: seat, far: { depth: 1, sends: [] } } },
      }),
    ).toContain('(Hall → Vocals → Hall)');
    const self = { ...newBus('Echo'), id: 'bus_echo' };
    self.channel.output = 'bus_echo';
    expect(refused(p, { op: 'addBus', bus: self })).toContain('(Echo → Echo)');
  });

  it('is never made by a track (nothing plays into a track), nor by a bus into one it doesn’t reach', () => {
    const p = song();
    expect(feedsBack(p.buses, 'trk_vox', 'bus_vocals')).toBe(false);
    const q = applyOp(p, { op: 'updateChannel', target: 'bus_vocals', patch: { output: 'bus_hall' } });
    expect(feedsBack(q.buses, 'bus_vocals', 'bus_plate')).toBe(false);
    expect(feedsBack(q.buses, 'bus_hall', 'bus_vocals')).toBe(true);
    expect(feedsBack(q.buses, 'bus_hall', 'bus_hall')).toBe(true);
    expect(busPath(q.buses, 'bus_vocals', 'bus_hall')).toEqual(['bus_vocals', 'bus_hall']);
    expect(busLoop(q.buses, 'bus_vocals')).toBeNull();
  });

  it('a song has already (read from a file) still takes its other changes', () => {
    const p = song();
    const vocals = p.buses[0] as Project['buses'][number];
    const hall = p.buses[1] as Project['buses'][number];
    vocals.channel.output = 'bus_hall';
    hall.channel.sends = [{ bus: 'bus_vocals', level: -30, pre: false }];
    expect(busLoop(p.buses, 'bus_hall')).toEqual(['bus_hall', 'bus_vocals', 'bus_hall']);
    const q = applyOp(p, {
      op: 'updateChannel',
      target: 'bus_hall',
      patch: { volume: -3, sends: [{ bus: 'bus_vocals', level: -40, pre: false }] },
    });
    expect(q.buses[1]?.channel.sends[0]?.level).toBe(-40);
  });
});

describe('the song as the agent reads it', () => {
  it('says what each track and bus sends, and where each plays other than Stereo Out', () => {
    let p = applyOp(song(), { op: 'updateChannel', target: 'bus_vocals', patch: { pan: 0.25, mute: true } });
    p = applyOp(p, {
      op: 'updateChannel',
      target: 'bus_vocals',
      patch: { sends: [{ bus: 'bus_plate', level: -9, pre: true }] },
    });
    const text = describeProject(p);
    expect(text).toContain('     sends Hall -12.0 dB; into Vocals\n');
    expect(text).toContain('  Vocals [bus_vocals] group: 0.0 dB, pan 16, muted; sends Plate -9.0 dB pre-fader\n');
    expect(text).toMatch(/ {2}Hall \[bus_hall\] return: 0\.0 dB\n/);
  });
});
