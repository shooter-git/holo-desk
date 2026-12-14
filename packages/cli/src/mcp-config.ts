/**
 * `holo mcp --print-config claude|codex|cursor|desktop`: what to add to an app for it to start
 * `holo mcp`. HO[LO] prints it and never writes it: no file of Claude Code's, Codex's, Cursor's or
 * Claude Desktop's is touched (the rule the in-app agent's harnesses follow too).
 *
 * By default it's for the app's own scope, private to you: Claude Code's local scope, your own Codex
 * config, a Cursor file kept out of the project's commits, Claude Desktop's config. A project's
 * repository can be public: it never gets HO[LO]'s address that way, or a sign that HO[LO] is used.
 * `--shared` prints a project file instead, for a team that wants one: it reads the address from each
 * person's own HOLO_URL rather than naming one.
 */
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { GROUP_MOST, type ToolChoice } from './mcp-tools.ts';

export const CLIENTS = ['claude', 'codex', 'cursor', 'desktop'] as const;
export type Client = (typeof CLIENTS)[number];

export interface ConfigOptions {
  client: Client;
  /** `--creation`: the experience's folder, as given (made absolute for a private config). */
  creation?: string;
  /** A project file to commit, rather than the app's private scope. */
  shared?: boolean;
  /** `--tools`, when given. */
  tools?: ToolChoice;
  readOnly?: boolean;
  allSongs?: boolean;
  song?: string;
  /** HOLO_URL where this runs: put in a private config only. */
  url?: string;
  /** Where the folder is from when relative (the current folder). */
  cwd?: string;
  platform?: NodeJS.Platform;
  /** Where the `holo` command is, for an app that doesn't read your shell's PATH (Claude Desktop). */
  holo?: string | null;
  /** The Node.js this runs on, which `holo` needs on that app's PATH. */
  node?: string;
  home?: string;
}

/** What the apps read from each person's environment, in their own words (not JavaScript's ${…}). */
export const FROM_ENV = {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code's ${…} (empty when unset: HO[LO] here)
  claude: '${HOLO_URL:-}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor's ${env:…}
  cursor: '${env:HOLO_URL}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor's ${workspaceFolder}, the project's folder
  cursorFolder: '${workspaceFolder}',
} as const;

/** How long Codex waits for a tool, in seconds: a long call waits up to 3 minutes for its job (mcp.ts). */
const CODEX_TOOL_TIMEOUT = 240;

/** The `holo` command on this PATH, or null. */
export function holoOnPath(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | null {
  const names = platform === 'win32' ? ['holo.cmd', 'holo.exe', 'holo'] : ['holo'];
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** A word for a POSIX shell, quoted when it needs to be. */
function shellWord(word: string, platform: NodeJS.Platform): string {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  if (platform === 'win32') return `"${word.replace(/"/g, '\\"')}"`;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

const tomlString = (s: string) => JSON.stringify(s);
const tomlArray = (a: readonly string[]) => `[${a.map(tomlString).join(', ')}]`;
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** What a client is told about its tool cap, when it has one. */
const CAPPED: Partial<Record<Client, { most: number; group: ToolChoice }>> = { cursor: { most: 40, group: 'compose' } };

export function printConfig(o: ConfigOptions): string {
  const platform = o.platform ?? process.platform;
  const home = o.home ?? homedir();
  const shared = !!o.shared;
  if (o.client === 'desktop' && o.creation)
    throw new Error(
      "Claude Desktop works in no project's folder: its holo mcp is for your songs (leave out --creation)",
    );
  if (o.client === 'desktop' && shared) throw new Error('Claude Desktop has no project file to share');
  const cap = CAPPED[o.client];
  const tools = o.tools ?? cap?.group;
  /** The folder as the config names it: "." (or the app's own word for it) in a shared file, its path otherwise. */
  const folder = (sharedWord: string) =>
    o.creation === undefined ? undefined : shared ? sharedWord : resolve(o.cwd ?? process.cwd(), o.creation);
  const args = (sharedWord = '.') => {
    const where = folder(sharedWord);
    return [
      'mcp',
      ...(where !== undefined ? ['--creation', where] : []),
      ...(o.allSongs ? ['--all-songs'] : []),
      ...(o.song ? ['--song', o.song] : []),
      ...(tools && tools !== 'all' ? ['--tools', tools] : []),
      ...(o.readOnly ? ['--read-only'] : []),
    ];
  };
  // a private config names the address you use now; a shared one names none
  const url = !shared && o.url ? o.url : undefined;
  const lines: string[] = [];
  const capLine = () => {
    if (!cap) return;
    lines.push(
      '',
      `${o.client === 'cursor' ? 'Cursor' : o.client} takes about ${cap.most} tools from all its servers together: --tools ${tools} serves fewer than ${GROUP_MOST + 1}. The groups are compose, mix, score and creation; --tools all serves every tool.`,
    );
  };

  switch (o.client) {
    case 'claude': {
      if (shared) {
        lines.push(
          "Claude Code, shared with the project: add this to .mcp.json at the project's root, committed with it. It names no address: each person's HOLO_URL comes from their own environment (HO[LO] on their own computer when it isn't set).",
          '',
          json({
            mcpServers: { holo: { command: 'holo', args: args(), env: { HOLO_URL: FROM_ENV.claude } } },
          }),
        );
        break;
      }
      const command = [
        'claude',
        'mcp',
        'add',
        ...(url ? ['--env', `HOLO_URL=${url}`] : []),
        '--scope',
        'local',
        'holo',
        '--',
        'holo',
        ...args(),
      ];
      lines.push(
        `Claude Code, ${o.creation !== undefined ? "in the project's folder" : 'in any folder'} (local scope: that folder, for you only; nothing is written into the project):`,
        '',
        `  ${command.map((w) => shellWord(w, platform)).join(' ')}`,
        '',
        '(--scope user instead: every folder you open, for you only.)',
      );
      break;
    }

    case 'codex': {
      const server = [
        '[mcp_servers.holo]',
        'command = "holo"',
        `args = ${tomlArray(args())}`,
        ...(shared ? ['env_vars = ["HOLO_URL"]'] : url ? [`env = { HOLO_URL = ${tomlString(url)} }`] : []),
        `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT}`,
      ].join('\n');
      if (shared) {
        lines.push(
          "Codex, shared with the project: add this to .codex/config.toml in the project, committed with it (Codex reads it in projects you trust). It names no address: each person's HOLO_URL is passed on from their own environment.",
          '',
          server,
        );
        break;
      }
      const command = [
        'codex',
        'mcp',
        'add',
        'holo',
        ...(url ? ['--env', `HOLO_URL=${url}`] : []),
        '--',
        'holo',
        ...args(),
      ];
      lines.push(
        'Codex, in your own ~/.codex/config.toml (for you only; nothing is written into the project):',
        '',
        server,
        '',
        `Or run \`${command.map((w) => shellWord(w, platform)).join(' ')}\`, then add tool_timeout_sec = ${CODEX_TOOL_TIMEOUT} under [mcp_servers.holo]: a long call (stems, a freeze, measuring) waits for its result.`,
      );
      if (o.creation !== undefined)
        lines.push('', 'Codex starts it in every folder you work in: name it holo-<project> for a second project.');
      break;
    }

    case 'cursor': {
      if (shared) {
        lines.push(
          "Cursor, shared with the project: .cursor/mcp.json, committed with it. It names no address: each person's HOLO_URL comes from their own environment.",
          '',
          json({
            mcpServers: {
              holo: { command: 'holo', args: args(FROM_ENV.cursorFolder), env: { HOLO_URL: FROM_ENV.cursor } },
            },
          }),
        );
        capLine();
        break;
      }
      const server = json({
        mcpServers: { holo: { command: 'holo', args: args(), ...(url ? { env: { HOLO_URL: url } } : {}) } },
      });
      if (o.creation !== undefined) {
        lines.push(
          "Cursor, in the project's folder: .cursor/mcp.json, kept out of the project's commits by a line in .git/info/exclude (your own, never committed):",
          '',
          '  mkdir -p .cursor && echo .cursor/mcp.json >> .git/info/exclude',
          '',
          server,
        );
      } else
        lines.push(
          `Cursor, for every project you open: ${join(home, '.cursor', 'mcp.json')} (for you only):`,
          '',
          server,
        );
      capLine();
      break;
    }

    case 'desktop': {
      // (an app started from the desktop doesn't read your shell's PATH: the command by its full path,
      // with the Node.js it runs on beside the system's own)
      const holo = o.holo ?? null;
      const node = o.node ?? process.execPath;
      const path =
        platform === 'win32'
          ? undefined
          : [dirname(node), '/usr/local/bin', '/usr/bin', '/bin'].filter((d, i, a) => a.indexOf(d) === i).join(':');
      const file =
        platform === 'darwin'
          ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
          : platform === 'win32'
            ? '%APPDATA%\\Claude\\claude_desktop_config.json'
            : join(home, '.config', 'Claude', 'claude_desktop_config.json');
      const env = { ...(url ? { HOLO_URL: url } : {}), ...(path ? { PATH: path } : {}) };
      lines.push(
        `Claude Desktop: add this to ${file} (for you only), then restart it. Its tools are for your songs.`,
        '',
        json({
          mcpServers: {
            holo: { command: holo ?? 'holo', args: args(), ...(Object.keys(env).length ? { env } : {}) },
          },
        }),
      );
      if (!holo) lines.push('', "holo isn't on your PATH: pnpm skill:install puts it there; then print this again.");
      break;
    }
  }
  if (!shared)
    lines.push(
      '',
      `HO[LO] writes none of this itself.${o.url ? '' : ' For HO[LO] on another computer, set HOLO_URL before printing this: it goes in this private config only.'}`,
    );
  return `${lines.join('\n').trimEnd()}\n`;
}
