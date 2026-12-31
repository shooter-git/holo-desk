import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { antigravityReader } from '../../packages/agent/src/harness/antigravity.ts';
import { formatChecks, parseChecks } from '../../packages/agent/src/harness/checks.ts';
import { claudeReader } from '../../packages/agent/src/harness/claude.ts';
import { CODEX_DISABLED, codexExtraTools, codexReader } from '../../packages/agent/src/harness/codex.ts';
import { HARNESS_IDS } from '../../packages/agent/src/harness/types.ts';
// @ts-expect-error: a plain script, without types
import { byVersion, claudeVersions, codexVersions, cursorVersion } from '../harness-builds.mjs';
import {
  CHECKED,
  codexSeal,
  cursorOptions,
  featureNotes,
  featureStages,
  readRun,
  report,
  sealFound,
  versionOf,
  // @ts-expect-error: a plain script, without types
} from '../harness-check.mjs';
// @ts-expect-error: a plain script, without types
import { addResults } from '../harness-record.mjs';
// @ts-expect-error: a plain script, without types
import { REPLY, standIn, WAITS } from '../harness-stand-ins.mjs';

const FIXTURES = join(import.meta.dirname, '..', '..', 'packages', 'agent', 'test', 'fixtures');
const fixture = (file: string) => readFileSync(join(FIXTURES, file), 'utf8');

/** `codex features list` as Codex prints it: name, stage, whether it's on. */
const FEATURES = [
  'apps                                     stable             true',
  'browser_use                              stable             true',
  'code_mode                                under development  false',
  'plugin_discovery_prefetch                removed            false',
  'shell_tool                               stable             true',
].join('\n');

const WELL = { stopped: [], failed: null, reply: REPLY, answered: WAITS.length };
const fine = (which: string) => ({ title: '', lines: [`${which} can be sealed.`] });
const say = (o: Record<string, unknown>) =>
  report({ name: 'Claude Code', version: '2.1.358', channel: 'latest', seal: fine, run: WELL, ...o });

describe('the harness check', () => {
  it('checks every harness HO[LO] runs', () => {
    expect([...CHECKED].sort()).toEqual([...HARNESS_IDS].sort());
  });

  it('reads a version out of what each says', () => {
    for (const [text, version] of [
      ['codex-cli 0.181.0-alpha.34', '0.181.0-alpha.34'],
      ['2.1.358 (Claude Code)', '2.1.358'],
      ['2026.12.29-c9d2c23', '2026.12.29-c9d2c23'],
      ['1.6.7', '1.6.7'],
      ['command not found', null],
    ])
      expect(versionOf(text), text ?? '').toBe(version);
  });

  it('passes one that can be sealed and whose run goes through', () => {
    expect(say({})).toEqual({
      verdict: 'ok',
      title: '',
      body: "Claude Code 2.1.358 (latest) can be sealed.\n\nAn ordinary run goes through: it calls HO[LO]'s tools, waits for a slow one and replies.",
    });
  });

  it('names what the tripwire would stop a run for, with a title that leaves out the version', () => {
    const r = say({ run: { ...WELL, stopped: ['Claude Code tried Bash, which isn’t HO[LO]’s'] } });
    expect(r.verdict).toBe('fails');
    expect(r.title).toBe('HO[LO] stops an ordinary run of Claude Code: Claude Code tried Bash, which isn’t HO[LO]’s');
    expect(r.body).toContain('**HO[LO] would stop an ordinary run of Claude Code 2.1.358 (latest)**');
  });

  it('says when a run doesn’t go through: a call unanswered, no reply, an error', () => {
    for (const run of [
      { ...WELL, answered: 1 },
      { ...WELL, reply: null },
      { ...WELL, reply: 'Something else.' },
      { ...WELL, failed: 'no such model' },
    ])
      expect(say({ run }), JSON.stringify(run)).toMatchObject({
        verdict: 'fails',
        title: 'An ordinary run of Claude Code doesn’t go through',
      });
    const r = say({
      run: { ...WELL, reply: null, answered: 0, stderr: 'Warning: harmless\nError: unexpected argument\n' },
    });
    expect(r.body).toContain('0 of its 2 calls were answered,\nand it never replied');
    expect(r.body).toContain('Error: unexpected argument');
    expect(r.body).not.toContain('harmless');
  });

  it('says why the adapter refuses one, the version in the text and not in the title', () => {
    const seal = (which: string) =>
      sealFound('Claude Code', which, {
        sealed: false,
        version: '2.1.358',
        reason: 'This Claude Code (2.1.358) lacks --tools: update it to use it here',
      });
    const r = say({ seal });
    expect(r.verdict).toBe('fails');
    expect(r.title).toBe('HO[LO] refuses Claude Code: This Claude Code lacks --tools: update it to use it here');
    expect(r.body).toContain('**HO[LO] would refuse Claude Code 2.1.358 (latest)**');
    expect(sealFound('Claude Code', 'x', { sealed: true }).title).toBe('');
  });

  describe('Codex’s seal', () => {
    const seal = (name: string) => {
      const stdout = fixture(`codex-prompt-input-${name}.json`);
      return codexSeal('Codex 0.171.0', { status: 0, stdout, stderr: '' }, codexExtraTools(stdout));
    };

    it('passes one whose model gets only the tools HO[LO] allows', () => {
      expect(seal('sealed')).toEqual({
        title: '',
        lines: ['Codex 0.171.0 can be sealed: the model gets only the tools HO[LO] allows.'],
      });
    });

    it('names every tool HO[LO] doesn’t know', () => {
      const { title, lines } = seal('loose');
      expect(title).toMatch(/^Codex gives the model tools HO\[LO\] doesn't know: /);
      expect(title).not.toContain('0.171.0');
      expect(title.length).toBeLessThanOrEqual(200);
      for (const t of ['exec_command', 'write_stdin', 'view_image']) expect(lines).toContain(`- \`${t}\``);
    });

    it('refuses one that stops before listing its tools, with what it said, or lists none', () => {
      const stderr = 'WARNING: something harmless\nError: Unknown feature flag: shell_tool\n';
      const stopped = codexSeal('Codex 0.172.0', { status: 1, stdout: '', stderr }, null);
      expect(stopped.title).toBe("Codex couldn't list its tools: Error: Unknown feature flag: shell_tool");
      expect(stopped.lines.join('\n')).not.toContain('WARNING');
      expect(codexSeal('Codex 0.172.0', { status: 0, stdout: 'not json', stderr: '' }, null).title).toBe(
        "Codex didn't list its tools",
      );
    });

    it('points out switched-off features that Codex removed or doesn’t know, without failing', () => {
      const notes = featureNotes(CODEX_DISABLED, FEATURES);
      expect(notes[0]).toContain('`plugin_discovery_prefetch`');
      // not on Codex's list at all
      expect(notes[0]).toContain('`multi_agent`');
      // on it and not removed
      expect(notes[0]).not.toContain('`shell_tool`');
      expect(notes[0]).not.toContain('`browser_use`,');
      expect(say({ notes }).verdict).toBe('ok');
      expect(featureStages(FEATURES).get('code_mode')).toBe('under development');
      expect(featureStages('').size).toBe(0);
    });
  });

  it('checks that Cursor still has the options a run needs, and claims no more', () => {
    const wants = "Error: Authentication required. Please run 'agent login' first";
    const seen = (output: string, wantsSignIn: boolean) =>
      say({ name: 'Cursor', run: null, seal: (which: string) => cursorOptions(which, output, wantsSignIn) });
    expect(seen(wants, true)).toMatchObject({ verdict: 'ok', title: '' });
    expect(seen(wants, true).body).toContain('Nothing more can be tried without a Cursor account');
    expect(seen("error: unknown option '--allowed-tools=mcp_tool_call'", false)).toMatchObject({
      verdict: 'fails',
      title: 'Cursor no longer has an option HO[LO] needs: --allowed-tools',
    });
    // other words for its sign-in: worth an issue, but no reason to hold it back
    expect(seen('Sign in to go on', false).verdict).toBe('unknown');
  });

  it('reads each harness’s recorded run with the runner’s own reader', () => {
    const read = (reader: unknown, file: string, stderr: string[] = []) =>
      readRun(reader, fixture(file).split('\n'), stderr);
    expect(read(codexReader(), 'codex-code-mode.jsonl')).toEqual({ stopped: [], failed: null, reply: 'All done.' });
    expect(read(claudeReader(), 'claude-normal.jsonl')).toMatchObject({ stopped: [], failed: null });
    expect(read(antigravityReader(), 'antigravity-normal.jsonl')).toMatchObject({ stopped: [], failed: null });
    expect(read(antigravityReader(), 'antigravity-shell-denied.jsonl').stopped).not.toEqual([]);
    // what shows only on stderr counts, once
    const error = 'ERROR codex_core::tools::router: error=unsupported call: shell';
    expect(read(codexReader(), 'codex-code-mode.jsonl', [error, error]).stopped).toEqual([
      'Codex tried a tool that isn’t HO[LO]’s',
    ]);
  });
});

describe('the stand-ins', () => {
  const post = (url: string, body: unknown) =>
    fetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.text());

  it('play a model that calls, waits and replies, and count the answers that came back to it', async () => {
    const tool = { name: 'mcp_holo_slow', parameters: { required: ['ms', 'toolSummary'] } };
    for (const [name, path, body] of [
      ['openai', '/v1/responses', {}],
      ['anthropic', '/v1/messages?beta=true', { stream: true, model: 'm', tools: [{}] }],
      ['gemini', '/v1beta/models/m:streamGenerateContent?alt=sse', { tools: [{ functionDeclarations: [tool] }] }],
    ] as const) {
      const s = await standIn(name);
      try {
        const said: string[] = [];
        for (let i = 0; i < 5; i++) said.push(await post(s.url + path, body));
        expect(said[0], name).not.toContain(REPLY);
        expect(said.at(-1), name).toContain(REPLY);
        expect(s.answered(), name).toBe(0);
        await post(s.url + path, { ...body, told: `done after ${WAITS[1]} ms` });
        expect(s.answered(), name).toBe(1);
        if (name === 'gemini') expect(said[0]).toContain('toolSummary');
        expect((await fetch(`${s.url}/elsewhere`)).ok, name).toBe(false);
      } finally {
        s.close();
      }
    }
  });
});

describe('the versions it looks for', () => {
  it('takes Codex’s release, and its newest test build only when that’s ahead', () => {
    const versions = Object.fromEntries(
      [
        '0.180.0',
        '0.180.0-alpha.12',
        '0.181.0-alpha.9',
        '0.181.0-alpha.34',
        '0.181.0-alpha.4',
        '0.181.0-linux-x64',
      ].map((v) => [v, {}]),
    );
    expect(codexVersions({ 'dist-tags': { latest: '0.180.0' }, versions })).toEqual([
      { harness: 'codex', version: '0.180.0', channel: 'release' },
      { harness: 'codex', version: '0.181.0-alpha.34', channel: 'test build' },
    ]);
    expect(codexVersions({ 'dist-tags': { latest: '0.181.0' }, versions })).toHaveLength(1);
    expect(['0.9.0', '0.10.0', '0.2.10'].sort(byVersion)).toEqual(['0.2.10', '0.9.0', '0.10.0']);
  });

  it('takes both of Claude Code’s channels, and the version Cursor’s installer names', () => {
    const tags = (latest: string, stable: string) => ({ 'dist-tags': { latest, stable } });
    expect(claudeVersions(tags('2.1.358', '2.1.352')).map((b: { channel: string }) => b.channel)).toEqual([
      'latest',
      'stable',
    ]);
    expect(claudeVersions(tags('2.1.358', '2.1.358'))).toHaveLength(1);
    const url = 'https://downloads.cursor.com/lab/2026.12.29-c9d2c23/$OS/$ARCH/agent-cli-package.tar.gz';
    expect(cursorVersion(`DOWNLOAD_URL="${url}"`).version).toBe('2026.12.29-c9d2c23');
    expect(() => cursorVersion('nothing')).toThrow();
  });
});

describe('the public record', () => {
  const result = (version: string, works: boolean) => ({ harness: 'codex', version, works });

  it('keeps each version’s result by HO[LO]’s, the last one found standing', () => {
    let checks = addResults({}, '0.39.2', [result('0.180.0', false)]);
    checks = addResults(checks, '0.39.3', [
      result('0.180.0', true),
      { harness: 'claude', version: '2.1.358', works: true },
    ]);
    expect(checks).toEqual({
      codex: { '0.180.0': { '0.39.2': false, '0.39.3': true } },
      claude: { '2.1.358': { '0.39.3': true } },
    });
    expect(addResults(checks, '0.39.3', [result('0.180.0', false)]).codex['0.180.0']['0.39.3']).toBe(false);
    expect(parseChecks(formatChecks(checks, new Date(0)))).toEqual(checks);
  });

  it('keeps only the newest versions', () => {
    let checks = {};
    for (let i = 0; i < 60; i++) checks = addResults(checks, '0.40.0', [result(`0.${200 + i}.0`, true)]);
    const kept = Object.keys((checks as { codex: object }).codex);
    expect(kept).toHaveLength(40);
    expect(kept.at(-1)).toBe('0.259.0');
  });

  it('is written by the script, which never starts over one it can’t read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-record-'));
    try {
      const [record, found] = [join(dir, 'record.json'), join(dir, 'result.json')];
      const run = () =>
        spawnSync(process.execPath, [join(import.meta.dirname, '..', 'harness-record.mjs'), record, '0.40.0', found]);
      writeFileSync(found, JSON.stringify(result('0.181.0', true)));
      expect(run().status).toBe(0);
      expect(parseChecks(readFileSync(record, 'utf8'))).toEqual({ codex: { '0.181.0': { '0.40.0': true } } });
      writeFileSync(record, 'half a rec');
      expect(run().status).not.toBe(0);
      expect(readFileSync(record, 'utf8')).toBe('half a rec');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
