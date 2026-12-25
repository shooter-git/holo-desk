/**
 * The environment a harness runs with: an allowlist, never the runner's whole environment. Only what
 * a program needs to start and reach the network (home, path, language, terminal, temporary folder,
 * the XDG folders, proxies and certificate authorities), plus that harness's own sign-in variables,
 * plus the switches each adapter sets (docs/agent-harnesses.md). Nothing else the user has set,
 * other tools' keys included, reaches it; never the ssh agent (`SSH_*`). Git, whoever runs it, never
 * uses ssh or the user's own git config (GIT_ENV), and PATH loses the package managers' script folders.
 */
import { posix, win32 } from 'node:path';
import type { HarnessId } from './types.ts';

/** Every harness gets these, when they're set. */
const COMMON: readonly RegExp[] = [
  /^(HOME|PATH|LANG|LANGUAGE|TERM|TMPDIR|TZ|USER|LOGNAME)$/,
  /^LC_[A-Z]+$/,
  /^XDG_[A-Z_]+$/,
  /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|all_proxy|no_proxy)$/,
  /^(NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/,
];

/** On Windows, what programs can't start without (names there are case-insensitive). */
const WINDOWS: readonly RegExp[] = [
  /^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|HOMEDRIVE|HOMEPATH|TEMP|TMP|USERNAME)$/i,
  // what the vendors' installers read to pick a download (x64, ARM64) and where Windows' own folders are
  /^(PROCESSOR_ARCHITECTURE|PROCESSOR_ARCHITEW6432|NUMBER_OF_PROCESSORS|OS|SYSTEMDRIVE|PROGRAMW6432|ALLUSERSPROFILE|PUBLIC|COMMONPROGRAMFILES|COMMONPROGRAMFILES\(X86\)|COMMONPROGRAMW6432)$/i,
];

/**
 * Each harness's own sign-in (and where it keeps it). Never a model provider's API key from the
 * runner's own environment (PROVIDER_KEYS): set there (a `.env` the runner loads, a shell's profile),
 * it would quietly bill the key instead of the plan the harness is signed in to (Claude Code's print
 * mode takes ANTHROPIC_API_KEY over its sign-in whenever it's set). Nor another address for the
 * provider's service (PROVIDER_URLS): a plan's sign-in would be sent there, to a host that isn't the
 * provider's. Nothing here hands a harness a key.
 */
export const AUTH_ENV: Record<HarnessId, RegExp> = {
  claude: /^(CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR)$/,
  codex: /^(CODEX_HOME)$/,
  cursor: /^(CURSOR_API_KEY|CURSOR_AUTH_TOKEN)$/,
  // the subscription sign-in only (no GEMINI_API_KEY, no AGY_ADC_AUTH): its token is in the desktop's
  // keyring, reached over the session bus, or in a file (antigravity.ts)
  antigravity: /^(DBUS_SESSION_BUS_ADDRESS|AGY_CA_CERT|AGY_PROXY_STRICT_SSL)$/,
};

/**
 * The variables that carry a model provider's API key (or a token billed like one, as
 * ANTHROPIC_AUTH_TOKEN is to a gateway), as the harnesses read them. None reaches a harness from the
 * runner's environment, and HO[LO]'s MCP server drops any it's handed.
 */
export const PROVIDER_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
] as const;

/**
 * Another address for a provider's service (a gateway, a proxy): none reaches a harness from the runner's
 * environment, since a plan's sign-in would go there with each request.
 */
export const PROVIDER_URLS = ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'GOOGLE_GEMINI_BASE_URL'] as const;

/**
 * The provider keys and addresses set in an environment (their names only), for the runner to say it
 * doesn't pass them on.
 */
export function providerKeysSet(from: NodeJS.ProcessEnv = process.env): string[] {
  return [...PROVIDER_KEYS, ...PROVIDER_URLS].filter((k) => typeof from[k] === 'string' && from[k] !== '');
}

/** Take every provider key out of an environment (HO[LO]'s MCP server does, as it starts). */
export function dropProviderKeys(env: NodeJS.ProcessEnv): void {
  for (const k of Object.keys(env)) if ((PROVIDER_KEYS as readonly string[]).includes(k.toUpperCase())) delete env[k];
}

/**
 * Set for every Claude Code run: no self-update, none of claude.ai's connectors, no CLAUDE.md, and room for
 * a tool's whole description (it cuts one at 4,096 characters otherwise, at 2,048 before 2.1.296).
 */
export const CLAUDE_ENV: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: '1',
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: '16384',
};

/**
 * Git as a harness may run it (Cursor fetches its plugins with `git fetch`). ssh reads the real
 * `~/.ssh` and talks to the user's agent whatever HOME says, so git never runs it: `false` stands in
 * for ssh and fails at once. GitHub's ssh addresses are rewritten to anonymous https, so public
 * repositories still come. No system or global git config (the user's credential helpers and URL
 * rewrites), and no asking for a name or password at a terminal.
 */
export const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_SSH_COMMAND: 'false',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'url.https://github.com/.insteadOf',
  GIT_CONFIG_VALUE_0: 'git@github.com:',
  GIT_CONFIG_KEY_1: 'url.https://github.com/.insteadOf',
  GIT_CONFIG_VALUE_1: 'ssh://git@github.com/',
};

/** Never passed on, whatever sets them: the ssh agent's socket and the rest of ssh's variables. */
const NEVER = /^SSH_/i;

/** A package's scripts folder (node_modules/.bin), or the one pnpm and npm put node-gyp in. */
const SCRIPTS = /(^|[\\/])node_modules[\\/]\.bin[\\/]?$|[\\/]node-gyp-bin[\\/]?$/i;

/**
 * The folders of PATH a harness keeps: absolute ones, but not a package's scripts (`pnpm runner` puts
 * the repository's `node_modules/.bin` first, and pnpm its `node-gyp-bin`). An empty or relative entry
 * would be looked up in the harness's workspace.
 */
export function harnessPath(path: string, platform: NodeJS.Platform = process.platform): string {
  const win = platform === 'win32';
  const sep = win ? ';' : ':';
  return path
    .split(sep)
    .filter((dir) => dir && (win ? win32 : posix).isAbsolute(dir) && !SCRIPTS.test(dir))
    .join(sep);
}

/**
 * Whether a variable may reach a harness. On Windows a name is the same whatever its capitals (Windows'
 * own is `Path`, not `PATH`): matched so there.
 */
export function allowed(harness: HarnessId, name: string, platform: NodeJS.Platform = process.platform): boolean {
  const key = platform === 'win32' ? name.toUpperCase() : name;
  if (COMMON.some((re) => re.test(key)) || AUTH_ENV[harness].test(key)) return true;
  return platform === 'win32' && WINDOWS.some((re) => re.test(name));
}

/** The allowlisted part of an environment. */
export function baseEnv(
  harness: HarnessId,
  from: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && allowed(harness, k, platform)) out[k] = v;
  return out;
}

/**
 * The variables that make `home` a program's home folder. On Windows that's USERPROFILE (where Node,
 * Go and Rust's own library look; a program that asks Windows for the profile folder isn't moved, so
 * each adapter's private home was checked there), with HOMEDRIVE and HOMEPATH (where older ones look)
 * and HOME (Git's) matching; APPDATA and LOCALAPPDATA aren't moved. Elsewhere HOME.
 */
export function homeEnv(home: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return { HOME: home };
  // C:\ or \\server\share\: the drive without its last separator, and the rest from that separator on
  const drive = win32.parse(home).root.replace(/[\\/]$/, '');
  return { USERPROFILE: home, HOME: home, HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length) || '\\' };
}

/**
 * The environment for a harness: the allowlist, then its own switches (which win), then git's (which
 * nothing undoes). PATH is cleaned, and no `SSH_*` variable is passed, whatever sets it. On Windows a
 * switch replaces the variable whatever its capitals there.
 */
export function harnessEnv(
  harness: HarnessId,
  extra: Readonly<Record<string, string>>,
  from: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  drop: readonly string[] = [],
): Record<string, string> {
  const base = baseEnv(harness, from, platform);
  // (what a run goes without, whatever its capitals on Windows: another sign-in that would win over a key)
  const gone = new Set(drop.map((k) => (platform === 'win32' ? k.toUpperCase() : k)));
  for (const k of Object.keys(base)) if (gone.has(platform === 'win32' ? k.toUpperCase() : k)) delete base[k];
  if (platform === 'win32') {
    const set = new Set([...Object.keys(extra), ...Object.keys(GIT_ENV)].map((k) => k.toUpperCase()));
    for (const k of Object.keys(base)) if (set.has(k.toUpperCase())) delete base[k];
  }
  const out: Record<string, string> = { ...base, ...extra, ...GIT_ENV };
  for (const k of Object.keys(out)) {
    if (NEVER.test(k)) delete out[k];
    else if (k.toUpperCase() === 'PATH') out[k] = harnessPath(out[k] ?? '', platform);
  }
  return out;
}
