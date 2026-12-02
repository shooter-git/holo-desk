/**
 * The API keys added in Settings › Agent (or with `holo agent key`): one per harness that takes a model
 * provider's key (Claude Code an Anthropic key, Codex an OpenAI key, Antigravity a Google one; Cursor's own
 * key is only another sign-in to the same Cursor plan, so it takes none here).
 *
 * They're kept on the runner's computer only, in a file only its user can read (0600, written whole and
 * renamed into place), in HO[LO]'s own folder (`holoHome`: an installed copy's, else the system's place for
 * app data): never the user's cache, which cleaners empty, and never the server's data folder, its database
 * or their backups. The way Claude Code and Codex keep their own sign-ins. Nothing here prints a key; what
 * leaves this computer about one is its last four characters (`keyEnds`).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { holoHome } from '@holo/host/layout';
import type { HarnessId } from './types.ts';

/** The harnesses that take an API key, in the order they're listed. */
export const KEY_HARNESSES = ['claude', 'codex', 'antigravity'] as const satisfies readonly HarnessId[];
export type KeyHarness = (typeof KEY_HARNESSES)[number];

export const takesKey = (id: string): id is KeyHarness => (KEY_HARNESSES as readonly string[]).includes(id);

/** Whose key each takes, what one looks like, and where one is made. */
export const KEY_PROVIDERS: Readonly<Record<KeyHarness, { provider: string; shape: RegExp; page: string }>> = {
  claude: {
    provider: 'Anthropic',
    shape: /^sk-ant-[A-Za-z0-9_-]{20,300}$/,
    page: 'https://console.anthropic.com/settings/keys',
  },
  codex: {
    provider: 'OpenAI',
    // sk-proj-…, sk-svcacct-…, or an older sk-… (but not Anthropic's)
    shape: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/,
    page: 'https://platform.openai.com/api-keys',
  },
  antigravity: {
    provider: 'Google',
    shape: /^AIza[0-9A-Za-z_-]{35}$/,
    page: 'https://aistudio.google.com/app/apikey',
  },
};

/** The file, in HO[LO]'s own folder (HOLO_HOME, else the system's place for app data). */
export const KEYS_FILE = 'agent-keys.json';

export function keysPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return join(holoHome(env, platform), KEYS_FILE);
}

/**
 * Why a key can't be one of `harness`'s, in a sentence; null when it can. Only its shape is looked at:
 * HO[LO] calls no provider's service, so a key that's the right shape but refused says so on its first
 * request.
 */
export function keyShapeError(harness: KeyHarness, key: string): string | null {
  const { provider, shape } = KEY_PROVIDERS[harness];
  if (shape.test(key)) return null;
  const one = `${/^[AEIOU]/.test(provider) ? 'an' : 'a'} ${provider} API key`;
  if (/\s/.test(key)) return `That isn’t ${one}: it has spaces in it`;
  return `That doesn’t look like ${one}`;
}

/** What may be said of a key: its last four characters. */
export const keyEnds = (key: string): string => key.slice(-4);

/** The keys in the file, each checked again (one that isn't the right shape is left out); none when there's no file. */
export function readKeys(path: string): Partial<Record<KeyHarness, string>> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
  const out: Partial<Record<KeyHarness, string>> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const id of KEY_HARNESSES) {
    const key = (raw as Record<string, unknown>)[id];
    if (typeof key === 'string' && !keyShapeError(id, key)) out[id] = key;
  }
  return out;
}

/**
 * Keep `key` as `harness`'s (null: forget it), the others as they are. The file is written whole, only its
 * user able to read it, then renamed into place; with no key left, it goes. Throws when it can't be written
 * (nothing half-written is left), and for a key that isn't the right shape.
 */
export function writeKey(path: string, harness: KeyHarness, key: string | null): void {
  if (key !== null) {
    const wrong = keyShapeError(harness, key);
    if (wrong) throw new Error(wrong);
  }
  const keys = readKeys(path);
  if (key === null) delete keys[harness];
  else keys[harness] = key;
  if (!Object.keys(keys).length) {
    rmSync(path, { force: true });
    return;
  }
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // (a name the installer and the uninstaller know as a file on its way: `.<digits>.tmp`)
  const part = `${path}.${process.pid}.tmp`;
  // (one left by a write that died is removed first: the new one is made with only its user's rights)
  rmSync(part, { force: true });
  try {
    writeFileSync(part, `${JSON.stringify(keys)}\n`, { mode: 0o600, flag: 'w' });
    renameSync(part, path);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/**
 * Whether a runner that reaches HO[LO] at `base` may be handed keys: over https, on this computer, or over
 * the tailnet (WireGuard, whatever the scheme). Not over plain http across a network, where a key going
 * from the server to the runner could be read on the way.
 */
export function keysReachable(base: string): boolean {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  return host.endsWith('.ts.net');
}
