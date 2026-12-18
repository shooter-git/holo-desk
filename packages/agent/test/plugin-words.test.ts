/**
 * What the agent is told about plugins, kept true to them: every plugin that takes a side chain named
 * wherever the model reads which can, "readings" not taken for no sound, a window's own controls not
 * taken for an exact sound's, a Precision EQ's bands that are off said in a word, and every plugin in
 * the reference a terminal agent reads.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGINS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { describeTool } from '../src/tools/common.ts';
import { toolNamed } from '../src/tools/index.ts';
import { call, setup } from './helpers.ts';

const repo = join(import.meta.dirname, '../../..');

describe('what the agent is told about plugins', () => {
  it('names every plugin that takes a side chain, in the fx tool, AGENT.md and the reference', () => {
    const fx = describeTool(toolNamed('fx') as NonNullable<ReturnType<typeof toolNamed>>, 'C4');
    const agent = readFileSync(join(repo, 'packages/agent/AGENT.md'), 'utf8');
    const reference = readFileSync(join(repo, 'skills/holo/reference.md'), 'utf8');
    const sidechains = PLUGINS.filter((p) => p.sidechain);
    expect(sidechains.length).toBeGreaterThanOrEqual(12);
    for (const p of sidechains) {
      expect(fx, `fx: ${p.name}`).toContain(p.name);
      expect(reference, `reference.md: ${p.type}`).toContain(`\`${p.type}\``);
      // (AGENT.md speaks of them in words: each name's own word)
      const word = p.name.replace(/ (Compressor|EQ|Gate)$/, '');
      expect(agent, `AGENT.md: ${p.name}`).toContain(word);
    }
  });

  it('describes every plugin in the reference a terminal agent reads', () => {
    const reference = readFileSync(join(repo, 'skills/holo/reference.md'), 'utf8');
    const missing = PLUGINS.filter((p) => !reference.includes(`\`${p.type}\``)).map((p) => `${p.type} (${p.name})`);
    expect(missing, 'plugins skills/holo/reference.md leaves out').toEqual([]);
  });

  it('says plugins with readings change their sound, all but the Tuner and the Analyzer', async () => {
    const said = describeTool(toolNamed('plugins') as NonNullable<ReturnType<typeof toolNamed>>, 'C4');
    expect(said).not.toContain('change nothing you can measure');
    expect(said).toContain('only the Tuner and the Analyzer change no sound');
  });

  it("calls a Precision EQ's display and analyzer its window's, and an exact sound's values that", async () => {
    const api = setup();
    const eq = (await call(api, 'plugins', { type: 'precisioneq' })).text;
    expect(eq).toMatch(/display .*Display Range \(its window's: it changes no sound\)/);
    expect(eq).toMatch(/analyzer .*Analyzer \(its window's: it changes no sound\)/);
    expect((await call(api, 'plugins', { type: 'dualdelay' })).text).toContain('(not on its face: for an exact sound)');
  });

  it("shows a Precision EQ's bands that are on, and how many are off", async () => {
    const api = setup();
    await call(api, 'fx', {
      action: 'add',
      target: 'Keys',
      plugin: 'precisioneq',
      params: { t1: 1, f1: 120, g1: -3, t5: 4, g5: 2 },
    });
    const shown = (await call(api, 'fx', { action: 'show', target: 'Keys' })).text;
    expect(shown).toContain('f1=120');
    expect(shown).toContain('g5=');
    expect(shown).not.toMatch(/\bf2=/);
    expect(shown).not.toMatch(/\bq24=/);
    expect(shown).toContain('22 of its 24 bands off');
  });
});
