import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain script, without types
import { codexReport, featureStages, readRun } from '../codex-check.mjs';

const FIXTURES = join(import.meta.dirname, '..', '..', 'packages', 'agent', 'test', 'fixtures');
const promptInput = (name: string) => readFileSync(join(FIXTURES, `codex-prompt-input-${name}.json`), 'utf8');

/** `codex features list` as Codex prints it: name, stage, whether it's on. */
const FEATURES = [
  'apps                                     stable             true',
  'browser_use                              stable             true',
  'code_mode                                under development  false',
  'plugin_discovery_prefetch                removed            false',
  'shell_tool                               stable             true',
].join('\n');

const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });

describe('the daily Codex check', () => {
  it('passes a Codex whose model gets only the tools HO[LO] allows', () => {
    const r = codexReport({ version: '0.170.0', channel: 'release', probe: ok(promptInput('sealed')), features: null });
    expect(r).toEqual({
      ok: true,
      title: '',
      body: 'Codex 0.170.0 (release) can be sealed: the model gets only the tools HO[LO] allows.',
    });
  });

  it('names every tool HO[LO] doesn’t know, with a title that leaves out the version', () => {
    const r = codexReport({
      version: '0.171.0-alpha.3',
      channel: 'test build',
      probe: ok(promptInput('loose')),
      features: null,
    });
    expect(r.ok).toBe(false);
    expect(r.title).toMatch(/^Codex gives the model tools HO\[LO\] doesn't know: /);
    expect(r.title).not.toContain('0.171.0');
    expect(r.title.length).toBeLessThanOrEqual(200);
    expect(r.body).toContain("**Codex 0.171.0-alpha.3 (test build) gives the model tools HO[LO] doesn't know**");
    // the loose fixture's tools, every one listed in the body
    for (const t of ['exec_command', 'write_stdin', 'view_image']) expect(r.body).toContain(`- \`${t}\``);
  });

  it('refuses a Codex that stops before listing its tools, with what it said', () => {
    const r = codexReport({
      version: '0.172.0',
      channel: 'release',
      probe: {
        status: 1,
        stdout: '',
        stderr: 'WARNING: something harmless\nError: Unknown feature flag: shell_tool\n',
      },
      features: null,
    });
    expect(r.ok).toBe(false);
    expect(r.title).toBe("Codex couldn't list its tools: Error: Unknown feature flag: shell_tool");
    expect(r.body).toContain('Error: Unknown feature flag: shell_tool');
    expect(r.body).not.toContain('WARNING');
  });

  it('refuses output that isn’t a tool list', () => {
    const r = codexReport({ version: '0.172.0', channel: 'release', probe: ok('not json'), features: null });
    expect(r).toMatchObject({ ok: false, title: "Codex didn't list its tools" });
  });

  it('points out switched-off features that Codex removed or doesn’t know, without failing', () => {
    const r = codexReport({
      version: '0.170.0',
      channel: 'release',
      probe: ok(promptInput('sealed')),
      features: FEATURES,
    });
    expect(r.ok).toBe(true);
    expect(r.body).toContain('`plugin_discovery_prefetch`');
    // not on Codex's list at all
    expect(r.body).toContain('`multi_agent`');
    // on it and not removed
    expect(r.body).not.toContain('`shell_tool`');
    expect(r.body).not.toContain('`browser_use`,');
  });

  describe('the run it tries', () => {
    const stream = readFileSync(join(FIXTURES, 'codex-code-mode.jsonl'), 'utf8').split('\n');
    const report = (run: unknown) =>
      codexReport({ version: '0.180.0', channel: 'release', probe: ok(promptInput('sealed')), features: null, run });

    it('passes one that calls HO[LO]’s tools, waits and replies', () => {
      const run = readRun(stream, ['WARNING: something harmless']);
      expect(run).toEqual({ stopped: [], called: ['echo', 'slow'], failed: null, reply: 'All done.' });
      const r = report(run);
      expect(r).toMatchObject({ ok: true, title: '' });
      expect(r.body).toContain('An ordinary run goes through');
    });

    it('names what the tripwire would stop it for, in the stream or on stderr', () => {
      const unknown = JSON.stringify({ type: 'item.started', item: { id: 'item_9', type: 'something_new' } });
      const r = report(readRun([...stream, unknown, unknown], []));
      expect(r.ok).toBe(false);
      expect(r.title).toBe(
        'HO[LO] stops an ordinary run of Codex: Codex used something other than HO[LO]’s tools (something_new)',
      );
      expect(r.title).not.toContain('0.180.0');
      expect(r.body).toContain('**HO[LO] would stop an ordinary run of Codex 0.180.0 (release)**');
      expect(readRun(stream, ['ERROR codex_core::tools::router: error=unsupported call: exec']).stopped).toEqual([
        'Codex tried a tool that isn’t HO[LO]’s',
      ]);
    });

    it('says when it doesn’t go through: no call, no reply, or an error', () => {
      const none = report({ ...readRun([], []), stderr: 'Warning: harmless\nError: unexpected argument\n' });
      expect(none).toMatchObject({ ok: false, title: 'An ordinary run of Codex doesn’t go through' });
      expect(none.body).toContain('it called nothing\nand never replied');
      expect(none.body).toContain('Error: unexpected argument');
      expect(none.body).not.toContain('harmless');
      // a call that starts and is never answered
      const unanswered = stream.filter((l) => !(l.includes('item.completed') && l.includes('"slow"')));
      expect(report(readRun(unanswered, []))).toMatchObject({ ok: false });
      const failed = JSON.stringify({ type: 'turn.failed', error: { message: 'no such model' } });
      expect(report(readRun([...stream, failed], [])).body).toContain('no such model');
    });
  });

  it('reads stages of more than one word', () => {
    expect(featureStages(FEATURES).get('code_mode')).toBe('under development');
    expect(featureStages('').size).toBe(0);
  });
});
