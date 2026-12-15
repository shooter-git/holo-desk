import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CLIENTS, FROM_ENV, printConfig } from '../src/mcp-config.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-mcp-config-'));
const folder = join(work, 'my app');
mkdirSync(folder, { recursive: true });
writeFileSync(
  join(folder, 'holo.creation.json'),
  JSON.stringify({ format: 'holo-creation', version: 1, name: 'my-app', title: 'My App', sessions: 'music/sessions' }),
);
const URL = 'https://studio.example.ts.net';
const common = { cwd: work, home: '/h/me', node: '/opt/node/bin/node', holo: '/opt/holo/bin/holo' };

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('holo mcp --print-config', () => {
  it('gives Claude Code a command in its local scope, with the folder by its path', () => {
    const text = printConfig({ ...common, client: 'claude', creation: 'my app', platform: 'linux' });
    expect(text).toContain(`  claude mcp add --scope local holo -- holo mcp --creation '${folder}'\n`);
    expect(text).toContain('HO[LO] writes none of this itself.');
    // another computer's HO[LO]: its address in your own scope (--env ahead of --scope, as Claude Code reads it)
    const there = printConfig({ ...common, client: 'claude', creation: 'my app', url: URL, platform: 'linux' });
    expect(there).toContain(`claude mcp add --env HOLO_URL=${URL} --scope local holo -- holo mcp --creation`);
  });

  it('gives Codex its own config, with time for a long call, its calls approved and what that means', () => {
    const text = printConfig({ ...common, client: 'codex', creation: 'my app', url: URL, platform: 'linux' });
    expect(text).toContain(
      [
        '[mcp_servers.holo]',
        'command = "holo"',
        `args = ["mcp", "--creation", ${JSON.stringify(folder)}]`,
        `env = { HOLO_URL = "${URL}" }`,
        'tool_timeout_sec = 240',
        "# Codex calls holo's tools without asking before each one (they reach only this project's songs, and files only in its folder).",
        "# Without this line it asks each time, and codex exec, which can't ask, refuses them.",
        'default_tools_approval_mode = "approve"',
      ].join('\n'),
    );
    expect(text).toContain('your own ~/.codex/config.toml');
    expect(text).toContain(`codex mcp add holo --env HOLO_URL=${URL} -- holo mcp --creation '${folder}'`);
    expect(text).toContain('then add tool_timeout_sec = 240 and default_tools_approval_mode = "approve"');
    // without a creation, the comment says they reach your songs
    const songs = printConfig({ ...common, client: 'codex', platform: 'linux' });
    expect(songs).toContain('(they reach your songs in HO[LO]).\n');
    expect(songs).toContain('default_tools_approval_mode = "approve"');
  });

  it('gives Cursor a file kept out of the commits, with a group of tools under its cap', () => {
    const text = printConfig({ ...common, client: 'cursor', creation: 'my app', platform: 'linux' });
    expect(text).toContain('echo .cursor/mcp.json >> .git/info/exclude');
    expect(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))).toEqual({
      mcpServers: { holo: { command: 'holo', args: ['mcp', '--creation', folder, '--tools', 'compose'] } },
    });
    expect(text).toContain('--tools compose serves fewer than 40');
    // a group asked for is the one given; without a creation it's the global file
    const mix = printConfig({ ...common, client: 'cursor', tools: 'mix', platform: 'linux' });
    expect(mix).toContain('/h/me/.cursor/mcp.json');
    expect(mix).toContain('"mix"');
  });

  it('gives Antigravity its own MCP config, with time for a long call, and the permission its calls need', () => {
    const text = printConfig({ ...common, client: 'antigravity', creation: 'my app', url: URL, platform: 'linux' });
    expect(text).toContain('your own ~/.gemini/config/mcp_config.json');
    const configs = text
      .split('\n\n')
      .filter((b) => b.startsWith('{'))
      .map((b) => JSON.parse(b));
    expect(configs[0]).toEqual({
      mcpServers: {
        holo: { command: 'holo', args: ['mcp', '--creation', folder], env: { HOLO_URL: URL }, timeoutSeconds: 240 },
      },
    });
    expect(text).toContain(`agy mcp add --env HOLO_URL=${URL} holo -- holo mcp --creation '${folder}'`);
    expect(text).toContain('then add "timeoutSeconds": 240 to its entry there');
    // its calls allowed, in its settings, and what that means
    expect(configs[1]).toEqual({ permissions: { allow: ['mcp(holo/*)'] } });
    expect(text).toContain(
      `To let it call holo's tools without asking before each one (they reach only this project's songs, and files only in its folder), add "mcp(holo/*)" to "permissions" › "allow" in your own ~/.gemini/antigravity-cli/settings.json:`,
    );
    expect(text).toContain("agy -p, which can't ask, refuses them");
  });

  it('gives Claude Desktop its config file, with holo by its full path and its Node.js', () => {
    const mac = printConfig({ ...common, client: 'desktop', url: URL, platform: 'darwin' });
    expect(mac).toContain('/h/me/Library/Application Support/Claude/claude_desktop_config.json');
    expect(JSON.parse(mac.slice(mac.indexOf('{'), mac.lastIndexOf('}') + 1))).toEqual({
      mcpServers: {
        holo: {
          command: '/opt/holo/bin/holo',
          args: ['mcp'],
          env: { HOLO_URL: URL, PATH: '/opt/node/bin:/usr/local/bin:/usr/bin:/bin' },
        },
      },
    });
    expect(printConfig({ ...common, client: 'desktop', platform: 'win32' })).toContain(
      '%APPDATA%\\Claude\\claude_desktop_config.json',
    );
    expect(printConfig({ ...common, client: 'desktop', holo: null, platform: 'linux' })).toContain(
      "holo isn't on your PATH",
    );
    expect(() => printConfig({ ...common, client: 'desktop', creation: '.' })).toThrow(/leave out --creation/);
    expect(() => printConfig({ ...common, client: 'desktop', shared: true })).toThrow(/no project file/);
  });

  it('passes on --read-only, --song, --all-songs and --tools', () => {
    const text = printConfig({
      ...common,
      client: 'claude',
      readOnly: true,
      song: 'prj_1',
      tools: 'score',
      platform: 'linux',
    });
    expect(text).toContain('holo -- holo mcp --song prj_1 --tools score --read-only');
  });

  it('names no address, folder or person in a shared project file, only HOLO_URL from the environment', () => {
    const claude = printConfig({ ...common, client: 'claude', creation: 'my app', url: URL, shared: true });
    expect(JSON.parse(claude.slice(claude.indexOf('{'), claude.lastIndexOf('}') + 1))).toEqual({
      mcpServers: { holo: { command: 'holo', args: ['mcp', '--creation', '.'], env: { HOLO_URL: FROM_ENV.claude } } },
    });
    expect(claude).toContain('.mcp.json');
    const codex = printConfig({ ...common, client: 'codex', creation: 'my app', url: URL, shared: true });
    expect(codex).toContain('args = ["mcp", "--creation", "."]\nenv_vars = ["HOLO_URL"]');
    expect(codex).toContain('default_tools_approval_mode = "approve"');
    expect(codex).toContain('.codex/config.toml');
    const cursor = printConfig({ ...common, client: 'cursor', creation: 'my app', url: URL, shared: true });
    expect(cursor).toContain(`"${FROM_ENV.cursorFolder}"`);
    expect(cursor).toContain(`"HOLO_URL": "${FROM_ENV.cursor}"`);
    // Antigravity starts holo in the project's folder, with each person's own environment
    const agy = printConfig({ ...common, client: 'antigravity', creation: 'my app', url: URL, shared: true });
    expect(agy).toContain('.agents/mcp_config.json');
    expect(JSON.parse(agy.slice(agy.indexOf('{'), agy.indexOf('\n}\n') + 2))).toEqual({
      mcpServers: { holo: { command: 'holo', args: ['mcp', '--creation', '.'], timeoutSeconds: 240 } },
    });
    for (const text of [claude, codex, cursor, agy]) {
      expect(text).not.toContain(URL);
      expect(text).not.toContain(work);
      expect(text).not.toContain('/h/me');
      expect(text).not.toContain('/opt/');
    }
  });
});

describe('holo mcp writes no app’s config', () => {
  const main = resolve(import.meta.dirname, '../src/main.ts');
  const run = (args: string[], env: Record<string, string>, cwd: string) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      execFile(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', main, ...args],
        { env: { PATH: process.env.PATH ?? '', ...env }, cwd, timeout: 30_000 },
        (e, out, err) => done({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out, err }),
      );
    });

  it('prints each config, and leaves your home and the project as they were', async () => {
    const home = join(work, 'home');
    mkdirSync(home, { recursive: true });
    const env = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'AppData'),
      XDG_CONFIG_HOME: join(home, '.config'),
    };
    const before = readdirSync(folder).sort();
    // (each app, private and shared, at once: a program each)
    const runs = CLIENTS.flatMap((client) =>
      (client === 'desktop' ? [false] : [false, true]).map(async (shared) => {
        const args = ['mcp', '--print-config', client, ...(client === 'desktop' ? [] : ['--creation', '.'])];
        const r = await run([...args, ...(shared ? ['--shared'] : [])], { ...env, HOLO_URL: URL }, folder);
        expect(r.code, `${client} ${shared}: ${r.err}`).toBe(0);
        expect(r.out, client).toContain('holo');
        expect(r.out.includes(URL), `${client} shared ${shared}`).toBe(!shared);
      }),
    );
    await Promise.all(runs);
    expect(readdirSync(home)).toEqual([]);
    expect(readdirSync(folder).sort()).toEqual(before);
    // what it refuses, it says why
    const none = await run(['mcp', '--print-config', 'emacs'], env, folder);
    expect(none.code).toBe(1);
    expect(none.err).toContain('--print-config takes claude, codex, cursor, antigravity, desktop');
    const notOne = await run(['mcp', '--print-config', 'claude', '--creation', work], env, folder);
    expect(notOne.err).toContain('has no holo.creation.json');
    expect(readdirSync(home)).toEqual([]);
  }, 60_000);
});
