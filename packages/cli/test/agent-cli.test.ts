/**
 * `holo agent`: an API key kept straight in the runner's keys file on this computer (never through the
 * server, never shown), and what each harness's requests are billed to, asked of the server with the
 * runner key.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { agentCommand } from '../src/agent-cli.ts';

// made up, built from parts
const KEY = ['sk-ant-api03', 'k'.repeat(24), 'Qx4F'].join('-');

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function setup() {
  dir = mkdtempSync(join(tmpdir(), 'holo-agent-cli-'));
  writeFileSync(join(dir, 'runner.key'), 'the-runner-key\n');
  const lines: string[] = [];
  const asked: { method: string; body: unknown; key: string | null }[] = [];
  let auths: Record<string, string> = { claude: 'plan' };
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({ method: init.method ?? 'GET', body, key: headers.get('x-holo-runner-key') });
    if (init.method === 'PUT') auths = { ...auths, [body.harness]: body.auth };
    return new Response(JSON.stringify({ auths }), { status: 200 });
  }) as unknown as typeof fetch;
  const env = { HOLO_HOME: join(dir, 'home'), HOLO_DATA_DIR: dir };
  const run = (argv: string[], stdin?: string) =>
    agentCommand(argv, {
      base: 'http://127.0.0.1:47800',
      repo: dir,
      env,
      say: (l) => lines.push(l),
      fetch: fakeFetch,
      ...(stdin !== undefined ? { stdin: Readable.from([stdin]) as unknown as NodeJS.ReadStream } : {}),
    });
  return { run, lines, asked, file: join(dir, 'home', 'agent-keys.json') };
}

describe('holo agent', () => {
  it('keeps a key piped in, in the runner’s keys file only its user can read, and says only its end', async () => {
    const { run, lines, file } = setup();
    expect(await run(['key', 'set', 'claude'], `${KEY}\n`)).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ claude: KEY });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).toContain('Kept for Claude Code on this computer (…Qx4F)');
    expect(lines.join('\n')).not.toContain(KEY.slice(8, 30));
    // listed by its end, with what each uses as HO[LO] says
    lines.length = 0;
    expect(await run([])).toBe(0);
    expect(lines[0]).toBe('Claude Code  API key …Qx4F, uses its plan');
    expect(lines.at(-1)).toBe('Grok Build (Cursor) runs on its own Cursor plan only');
    // forgotten
    expect(await run(['key', 'remove', 'claude'])).toBe(0);
    expect(() => statSync(file)).toThrow();
  });

  it('refuses what isn’t a key, Cursor, and nothing given', async () => {
    const { run, lines } = setup();
    expect(await run(['key', 'set', 'codex'], `${KEY}\n`)).toBe(1);
    expect(lines.at(-1)).toBe('That doesn’t look like an OpenAI API key');
    expect(await run(['key', 'set', 'cursor'], `${KEY}\n`)).toBe(1);
    expect(lines.at(-1)).toBe('Grok Build (Cursor) takes no API key: it runs on its own Cursor plan');
    expect(await run(['key', 'set', 'claude'], '\n')).toBe(1);
    expect(lines.at(-1)).toBe('Nothing kept: no key was given');
  });

  it('sets what a harness’s requests are billed to, asking HO[LO] with the runner key', async () => {
    const { run, lines, asked } = setup();
    expect(await run(['uses', 'claude', 'key'])).toBe(0);
    expect(asked.at(-1)).toEqual({ method: 'PUT', body: { harness: 'claude', auth: 'key' }, key: 'the-runner-key' });
    expect(lines.at(-1)).toBe('Claude Code’s requests are billed to its API key from now on.');
    expect(await run(['uses', 'claude', 'card'])).toBe(1);
    expect(await run(['nonsense'])).toBe(2);
  });
});
