/**
 * The API keys added in Settings › Agent: one per harness that takes a model provider's key (Claude Code an
 * Anthropic key, Codex an OpenAI key, Antigravity a Google one; Cursor's own key is only another sign-in to
 * the same Cursor plan, so it takes none here), and one for each speech-to-text service a voice request can
 * be written out by (OpenAI, ElevenLabs: speech/cloud.ts), kept apart from the harnesses' own.
 *
 * They're kept on the runner's computer only, in HO[LO]'s own folder (`holoHome`: an installed copy's, else
 * the system's place for app data): never the user's cache, which cleaners empty, and never the server's
 * data folder, its database or their backups. The file is written whole and renamed into place, made with
 * only its user's rights (0600 on Linux and macOS; on Windows, where that mode means nothing, it has the
 * folder's: %LOCALAPPDATA% is the user's own). The way Claude Code and Codex keep their own sign-ins.
 * Nothing here prints a key; what leaves this computer about one is its last four characters (`keyEnds`).
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { holoHome } from '@holo/host/layout';
import type { HarnessId } from './types.ts';

/** The harnesses that take an API key, in the order they're listed. */
export const KEY_HARNESSES = ['claude', 'codex', 'antigravity'] as const satisfies readonly HarnessId[];
export type KeyHarness = (typeof KEY_HARNESSES)[number];

export const takesKey = (id: string): id is KeyHarness => (KEY_HARNESSES as readonly string[]).includes(id);

/** The speech-to-text services that take a key, as the file names them. */
export const SPEECH_KEYS = ['speech-openai', 'speech-elevenlabs'] as const;
export type SpeechKeyId = (typeof SPEECH_KEYS)[number];
/** Every key the file keeps. */
export type KeyId = KeyHarness | SpeechKeyId;
const KEY_IDS: readonly KeyId[] = [...KEY_HARNESSES, ...SPEECH_KEYS];

/** An OpenAI API key: sk-proj-…, sk-svcacct-…, or an older sk-…; not Anthropic's, and not an admin key. */
const OPENAI_KEY = /^sk-(?!ant-|admin-)[A-Za-z0-9_-]{20,300}$/;
const OPENAI_NOT: readonly (readonly [RegExp, string])[] = [
  [/^sk-admin-/, 'That’s an OpenAI admin key, which can’t run requests: make an API key instead'],
];

/**
 * Whose key each takes, what one looks like (an inference key), what looks like one but can't run a
 * request (a sign-in token, an admin key: said as such), and where one is made.
 */
export const KEY_PROVIDERS: Readonly<
  Record<KeyId, { provider: string; shape: RegExp; not?: readonly (readonly [RegExp, string])[]; page: string }>
> = {
  claude: {
    provider: 'Anthropic',
    // a Console API key, of whichever kind (the word after sk-ant-): a personal key (sk-ant-usr-…), a
    // service account's, or an older workspace key (sk-ant-api03-…)
    shape: /^sk-ant-[a-z]{2,12}\d{0,3}-[A-Za-z0-9_-]{20,300}$/,
    not: [
      [/^sk-ant-admin/, 'That’s an Anthropic Admin API key, which can’t run requests: make an API key instead'],
      [/^sk-ant-o[ar]t\d/, 'That’s a Claude sign-in token, not an API key'],
    ],
    page: 'https://platform.claude.com/settings/keys',
  },
  codex: { provider: 'OpenAI', shape: OPENAI_KEY, not: OPENAI_NOT, page: 'https://platform.openai.com/api-keys' },
  antigravity: {
    provider: 'Google',
    // an AI Studio key as it makes them now (AQ.…), or an older one (AIza…)
    shape: /^(?:AQ\.[A-Za-z0-9_-]{30,200}|AIza[0-9A-Za-z_-]{35})$/,
    page: 'https://aistudio.google.com/app/apikey',
  },
  'speech-openai': {
    provider: 'OpenAI',
    shape: OPENAI_KEY,
    not: OPENAI_NOT,
    page: 'https://platform.openai.com/api-keys',
  },
  'speech-elevenlabs': {
    provider: 'ElevenLabs',
    // sk_ and its characters as ElevenLabs makes them now, or an older key of 32 hex digits
    shape: /^(?:sk_[A-Za-z0-9]{20,120}|[a-f0-9]{32})$/,
    not: [[/^sk-/, 'That looks like an OpenAI key: an ElevenLabs key starts with sk_ (an underscore)']],
    page: 'https://elevenlabs.io/app/settings/api-keys',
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
export function keyShapeError(harness: KeyId, key: string): string | null {
  const { provider, shape, not = [] } = KEY_PROVIDERS[harness];
  const other = not.find(([kind]) => kind.test(key));
  if (other) return other[1];
  if (shape.test(key)) return null;
  const one = `${/^[AEIOU]/.test(provider) ? 'an' : 'a'} ${provider} API key`;
  if (/\s/.test(key)) return `That isn’t ${one}: it has spaces in it`;
  return `That doesn’t look like ${one}`;
}

/** What may be said of a key: its last four characters. */
export const keyEnds = (key: string): string => key.slice(-4);

/** The keys in a file's text, each checked again (one that isn't the right shape is left out). */
function parseKeys(text: string): Partial<Record<KeyId, string>> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  const out: Partial<Record<KeyId, string>> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const id of KEY_IDS) {
    const key = (raw as Record<string, unknown>)[id];
    if (typeof key === 'string' && !keyShapeError(id, key)) out[id] = key;
  }
  return out;
}

/** Windows says a file another program has open (an indexer, an antivirus) is busy for a moment. */
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES']);
const code = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

/** Run `step`, again a few times while Windows says the file is busy. */
function patiently<T>(step: () => T): T {
  for (let i = 0; ; i++) {
    try {
      return step();
    } catch (err) {
      if (i >= 4 || process.platform !== 'win32' || !BUSY.has(code(err) ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (i + 1));
    }
  }
}

/** The keys kept, for a run or a report: none when there's no file, or it can't be read now. */
export function readKeys(path: string): Partial<Record<KeyId, string>> {
  try {
    return parseKeys(patiently(() => readFileSync(path, 'utf8')));
  } catch {
    return {};
  }
}

/**
 * Keep `key` as `harness`'s (null: forget it), the others as they are. The file is read first, and one
 * that's there but can't be read now stops the write (nothing is lost by writing only the new key). It's
 * written whole to a new file of its own, made only by this write and with only its user's rights, flushed
 * to disk, then renamed into place; with no key left, it goes. Anything a write that died left beside it
 * is removed. Throws when it can't be written (nothing half-written is left), and for a key that isn't the
 * right shape.
 */
export function writeKey(path: string, harness: KeyId, key: string | null): void {
  if (key !== null) {
    const wrong = keyShapeError(harness, key);
    if (wrong) throw new Error(wrong);
  }
  let keys: Partial<Record<KeyId, string>> = {};
  try {
    keys = parseKeys(patiently(() => readFileSync(path, 'utf8')));
  } catch (err) {
    if (code(err) !== 'ENOENT') throw new Error('The API keys kept on this computer couldn’t be read: try again');
  }
  if (key === null) delete keys[harness];
  else keys[harness] = key;
  const dir = dirname(path);
  // (what a write that died left: a whole key, in a file only its user can read, but not to be left)
  if (existsSync(dir))
    for (const name of readdirSync(dir))
      if (name.startsWith(`${basename(path)}.`) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true });
  if (!Object.keys(keys).length) {
    patiently(() => rmSync(path, { force: true }));
    return;
  }
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // (a name the installer and the uninstaller know as a file on its way: `.<digits>.tmp`)
  const part = `${path}.${process.pid}.tmp`;
  try {
    // made by this write only ('wx': never one that's there, nor a link put in its place)
    const fd = openSync(part, 'wx', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(keys)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    patiently(() => renameSync(part, path));
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/**
 * Whether a runner that reaches HO[LO] at `base` may be handed keys: over https, or on this computer. Not
 * over plain http across a network, where a key going from the server to the runner could be read on the
 * way (a tailnet's name over http is trusted only as far as the DNS that answers for it: HO[LO]'s own way
 * over the tailnet is https). The server judges the connection from its own side too.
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
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}
