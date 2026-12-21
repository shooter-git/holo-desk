/** `holo transpose` as the terminal runs it: its words and flags as song_set's transpose, then the agent's own tool. */
import { fakeJobApi, newMemory } from '@holo/agent';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { TerminalApi } from '../src/terminal-api.ts';
import { runTool, transposeArgs } from '../src/tool-commands.ts';

const flags = (...pairs: [string, string | true][]) => new Map(pairs);

function song(): Project {
  const p = newProject('Song');
  p.key = 'A minor';
  p.chords = [{ tick: 0, symbol: 'Am' }];
  const keys = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_keys' };
  keys.regions = [{ ...newRegion(0, PPQ * 4), id: 'rgn_keys', notes: [{ t: 0, d: PPQ, p: 57, v: 90 }] }];
  const drums = { ...newTrack('Drums', { type: 'synth', preset: 'Drum Synth' }), id: 'trk_drums' };
  drums.regions = [{ ...newRegion(0, PPQ * 4), id: 'rgn_drums', notes: [{ t: 0, d: PPQ, p: 36, v: 90 }] }];
  p.tracks.push(keys, drums);
  return p;
}

describe('holo transpose', () => {
  it('reads semitones, a key, a way and what to leave', () => {
    expect(transposeArgs(['+2'], flags())).toEqual({ transpose: '+2' });
    expect(transposeArgs(['-10'], flags(['no-chords', true], ['lines', true]))).toEqual({
      transpose: '-10',
      transpose_leave: ['chords'],
      transpose_lines: true,
    });
    expect(transposeArgs([], flags(['to', 'D minor'], ['down', true], ['flat', true]))).toEqual({
      transpose: 'D minor',
      transpose_way: 'down',
      transpose_spell: 'flat',
    });
  });

  it('says how it is used when the words or flags don’t fit', () => {
    expect(() => transposeArgs([], flags())).toThrow(/holo transpose \+2/);
    expect(() => transposeArgs(['+2'], flags(['to', 'D minor']))).toThrow(/holo transpose \+2/);
    expect(() => transposeArgs(['+2'], flags(['up', true]))).toThrow(/for --to a key/);
    expect(() => transposeArgs(['+2'], flags(['sideways', true]))).toThrow(/--sideways\?/);
  });

  it('runs the agent’s own song_set, and says what it says', async () => {
    const api = fakeJobApi(song()) as unknown as TerminalApi & { project: Project };
    const r = await runTool(
      { api, middleC: 'C4', memory: newMemory() },
      'song_set',
      transposeArgs([], flags(['to', 'D minor'])),
      { command: 'holo transpose' },
    );
    expect(r.text).toMatch(
      /^Transpose song \+5 \(to D minor\): 1 note on Keys, the key A minor → D minor and 1 chord symbol/,
    );
    expect(r.text).toMatch(/Left alone \(drums: their keys are pads\): Drums/);
    expect(api.project.chords[0]?.symbol).toBe('Dm');
  });
});
