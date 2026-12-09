/**
 * A stack's level through the agent's tools: `stack` with "level" sets it (one undo step, refusing
 * what isn't a change), says it on the stack, and a frozen track's render leaves it out (it plays
 * live over the render, as the track's fader does).
 */
import { applyOp, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { freezeCopy } from '../src/edits/freeze.ts';
import { call, lastOps, refused, setup } from './helpers.ts';

const stacked = () => {
  const api = setup();
  api.project = applyOp(api.project, {
    op: 'addStack',
    stack: { id: 'stk_low', name: 'Low' },
    tracks: ['trk_bass', 'trk_strum'],
  });
  return api;
};

describe("the stack tool's level", () => {
  it('sets a stack’s level, says what it does, and shows it on the stack', async () => {
    const api = stacked();
    const said = await call(api, 'stack', { action: 'level', stack: 'Low', volume: -4.5 });
    expect(lastOps(api)).toEqual([{ op: 'updateStack', stack: 'stk_low', patch: { volume: -4.5 } }]);
    expect(said.text).toContain('Stack "Low" level -4.5 dB');
    expect(said.text).toContain("its tracks' faders stay where they are");
    expect(said.text).toContain("Its level: -4.5 dB on its tracks' faders.");
    expect((await call(api, 'song_show')).text).toContain("level -4.5 dB (added to its tracks' faders)");
  });

  it('refuses no level, or the one it has', async () => {
    const api = stacked();
    expect(await refused(api, 'stack', { action: 'level', stack: 'Low' })).toContain('Say the "volume"');
    expect(await refused(api, 'stack', { action: 'level', stack: 'Low', volume: 0 })).toContain('at 0 dB already');
  });
});

describe("a frozen track's render", () => {
  it('leaves its stack’s level out, as its fader', () => {
    const api = setup();
    const p: Project = applyOp(api.project, {
      op: 'addStack',
      stack: { id: 'stk_pads', name: 'Pads', volume: -9 },
      tracks: ['trk_strings'],
    });
    const alone = freezeCopy(p, 'trk_strings').song.tracks.find((t) => t.id === 'trk_strings');
    expect(alone).not.toHaveProperty('stack');
    expect(alone?.channel.volume).toBe(0);
  });
});
