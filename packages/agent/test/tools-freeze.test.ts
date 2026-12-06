/**
 * Freezing from the agent's tools: track_set's "freeze" and the stack tool's "freeze" and "unfreeze"
 * (rendered on the host, through the job API), and the line a change ends with when it takes a frozen
 * track out of date, so the agent freezes it again once it's done.
 */
import { frozenState, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type FakeJobApi, type FakeJobApiOptions, fakeJobApi } from '../src/api.ts';
import { check } from '../src/args.ts';
import { toolNamed } from '../src/tools/index.ts';
import { memoryOf, refused, song } from './helpers.ts';

/** A tool called as the MCP server calls it, its notes said after its reply. */
async function say(api: FakeJobApi, name: string, args: unknown): Promise<string> {
  const tool = toolNamed(name);
  if (!tool) throw new Error(`no tool ${name}`);
  const checked = check(tool.args, args);
  if (!checked.ok) throw new Error(checked.errors.join('; '));
  const notes: string[] = [];
  const r = await tool.run({ api, middleC: 'C4', memory: memoryOf(api), notes }, checked.args);
  return [r.text, ...notes].join('\n');
}

const state = (api: FakeJobApi, id: string) => frozenState(api.project as Project, id);

/** The test song, Strings and Bass stacked as "Band". */
function stacked(options: FakeJobApiOptions = {}): FakeJobApi {
  const p = song();
  p.stacks = [{ id: 'stk_band', name: 'Band' }];
  for (const t of p.tracks) if (t.id === 'trk_strings' || t.id === 'trk_bass') t.stack = 'stk_band';
  return fakeJobApi(p, options);
}

describe('freezing from the agent', () => {
  it('freezes a track on the host, says it plays its render, and leaves one that is current', async () => {
    const api = fakeJobApi(song());
    const text = await say(api, 'track_set', { track: 'Strings', freeze: true });
    expect(text).toMatch(/^Strings is frozen: it plays its render, rendered on the host/);
    expect(state(api, 'trk_strings')).toBe('fresh');
    expect(api.calls.filter((c) => c.method === 'freeze').map((c) => c.args[0])).toEqual([{ tracks: ['trk_strings'] }]);
    expect(await say(api, 'track_set', { track: 'Strings', freeze: true })).toBe(
      'Strings is frozen already, its render current.',
    );
    expect(api.calls.filter((c) => c.method === 'freeze')).toHaveLength(1);
  });

  it('says why one can’t be, and that one is still rendering (asked again, the same render)', async () => {
    expect(await refused(fakeJobApi(song()), 'track_set', { track: 'Bass', freeze: true })).toMatch(
      /Bass has nothing to play/,
    );
    const api = fakeJobApi(song(), { freezing: 'rendering' });
    expect(await say(api, 'track_set', { track: 'Strings', freeze: true })).toMatch(
      /^Still being frozen on the host: Strings \(Rendering… 40%\)\. It lands on its own as one undo step/,
    );
  });

  it('changes the rest first, then freezes the track as changed; unfreezes as one step of its own', async () => {
    const api = fakeJobApi(song());
    const text = await say(api, 'track_set', { track: 'Strings', volume: -6, freeze: true });
    expect(text.split('\n')[0]).toBe('Strings: volume -6 dB.');
    expect(text).toContain('Strings is frozen');
    expect(state(api, 'trk_strings')).toBe('fresh');
    const before = api.batches.length;
    expect(await say(api, 'track_set', { track: 'Strings', freeze: false })).toBe(
      'Unfroze Strings: it plays live again.',
    );
    expect(api.batches.slice(before).map((b) => b.ops)).toEqual([
      [{ op: 'setFrozen', track: 'trk_strings', frozen: null }],
    ]);
    expect(await refused(api, 'track_set', { track: 'Strings', freeze: false })).toBe("Strings isn't frozen");
  });

  it('says, after an edit to a frozen track, that it plays live until frozen again, and how', async () => {
    const api = fakeJobApi(song());
    await say(api, 'track_set', { track: 'Strings', freeze: true });
    const text = await say(api, 'track_set', { track: 'Strings', instrument: 'synth:Soft Keys' });
    expect(text).toContain(
      'Strings was frozen and now plays live, out of date: once you\'re done editing it, freeze it again (track_set {"track": "Strings", "freeze": true}), so the song stays light to play. Not between edits',
    );
    expect(state(api, 'trk_strings')).toBe('stale');
    // a fader isn't part of what was rendered: nothing to say
    expect(await say(api, 'track_set', { track: 'Strings', volume: -3 })).toBe('Strings: volume -3 dB.');
    // frozen again: current
    expect(await say(api, 'track_set', { track: 'Strings', freeze: true })).toContain('Strings is frozen');
    expect(state(api, 'trk_strings')).toBe('fresh');
  });

  it('won’t arm a track while it plays its render', async () => {
    const api = fakeJobApi(song());
    await say(api, 'track_set', { track: 'Strings', freeze: true });
    expect(await refused(api, 'track_set', { track: 'Strings', armed: true })).toMatch(
      /Strings is frozen: it plays its render and records nothing/,
    );
  });

  it('freezes a stack’s tracks (one with nothing to play passed over, said) and unfreezes them in one step', async () => {
    const api = stacked();
    const text = await say(api, 'stack', { action: 'freeze', stack: 'Band' });
    expect(api.calls.filter((c) => c.method === 'freeze').map((c) => c.args[0])).toEqual([{ stack: 'stk_band' }]);
    expect(text).toContain('Strings is frozen');
    expect(text).toMatch(/Not frozen: Bass \(Bass has nothing to play\)/);
    const before = api.batches.length;
    expect(await say(api, 'stack', { action: 'unfreeze', stack: 'Band' })).toBe(
      'Unfroze Strings: it plays live again.',
    );
    expect(api.batches.length).toBe(before + 1);
    expect(state(api, 'trk_strings')).toBe('live');
  });
});
