import { describe, expect, it } from 'vitest';
import {
  applyOp,
  describeChanges,
  describeProject,
  newProject,
  newTrack,
  type Op,
  OpError,
  type Project,
  parseProject,
  stackLevel,
} from '../src/index.ts';

/** Keys and Pad in a folder "Keys", and a Bass on its own. */
function song(): Project {
  const p = newProject('Levels');
  p.tracks = ['Keys', 'Pad', 'Bass'].map((name) => ({
    ...newTrack(name, { type: 'synth', preset: 'Soft Keys' }),
    id: `trk_${name.toLowerCase()}`,
  }));
  return applyOp(p, { op: 'addStack', stack: { id: 'stk_keys', name: 'Keys' }, tracks: ['trk_keys', 'trk_pad'] });
}

const level = (p: Project, volume: unknown): Project =>
  applyOp(p, { op: 'updateStack', stack: 'stk_keys', patch: { volume } } as Op);

describe("a stack's level", () => {
  it('is added to its tracks’ faders, and to no other track’s', () => {
    const p = level(song(), -6);
    expect(p.stacks?.[0]?.volume).toBe(-6);
    expect(p.tracks.map((t) => stackLevel(p, t))).toEqual([-6, -6, 0]);
    // the faders themselves don't move
    expect(p.tracks.map((t) => t.channel.volume)).toEqual([0, 0, 0]);
  });

  it('kept to a fader’s range, gone at 0, and refused when it isn’t a number', () => {
    expect(level(song(), -500).stacks?.[0]?.volume).toBe(-144);
    expect(level(song(), 40).stacks?.[0]?.volume).toBe(12);
    expect(level(level(song(), -3), 0).stacks?.[0]).not.toHaveProperty('volume');
    expect(() => level(song(), 'loud')).toThrow(OpError);
    expect(() => level(song(), Number.NaN)).toThrow(OpError);
  });

  it('is given to a new stack, and read back from a song file (0 left out, kept to its range)', () => {
    const p = applyOp(song(), {
      op: 'addStack',
      stack: { id: 'stk_low', name: 'Low', volume: -2 },
      tracks: ['trk_bass'],
    });
    expect(p.stacks?.find((s) => s.id === 'stk_low')?.volume).toBe(-2);
    const written = JSON.parse(JSON.stringify(level(p, -4.5)));
    written.stacks[1].volume = 99;
    const read = parseProject(written);
    expect(read.stacks?.map((s) => s.volume)).toEqual([-4.5, 12]);
    written.stacks[0].volume = 0;
    expect(parseProject(written).stacks?.[0]).not.toHaveProperty('volume');
  });

  it('is said in the song’s summary and in what changed', () => {
    const before = song();
    const after = level(before, -3);
    expect(describeProject(after)).toContain("a folder (no bus); level -3.0 dB (added to its tracks' faders)");
    expect(describeProject(before)).not.toContain('level');
    expect(describeChanges(before, after)).toContain('Stack "Keys": level 0.0 → −3.0 dB');
  });
});
