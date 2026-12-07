import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KEY_HARNESSES,
  keyEnds,
  keyShapeError,
  keysPath,
  keysReachable,
  readKeys,
  takesKey,
  writeKey,
} from '../src/harness/keys.ts';

// shaped as the providers make them, made up here (shorter than tools/scan-secrets.mjs looks for, or
// built from parts, so no file of the repository holds one whole)
const ANTHROPIC = ['sk-ant-api03', 'x'.repeat(24), 'Qx4F'].join('-');
const OPENAI = ['sk-proj', 'y'.repeat(24), 'b9Zk'].join('-');
const GOOGLE = `AIza${'z'.repeat(31)}Ab-9`;

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});
const file = () => {
  dir = mkdtempSync(join(tmpdir(), 'holo-keys-test-'));
  return join(dir, 'home', 'agent-keys.json');
};

describe('API keys kept for the harnesses', () => {
  it('takes a key for Claude Code, Codex and Antigravity only: Cursor’s own is another sign-in to its plan', () => {
    expect(KEY_HARNESSES).toEqual(['claude', 'codex', 'antigravity']);
    expect(takesKey('claude')).toBe(true);
    expect(takesKey('cursor')).toBe(false);
  });

  it('knows each provider’s key by its shape, and says why one isn’t', () => {
    expect(keyShapeError('claude', ANTHROPIC)).toBeNull();
    expect(keyShapeError('codex', OPENAI)).toBeNull();
    expect(keyShapeError('codex', `sk-${'k'.repeat(40)}`)).toBeNull();
    expect(keyShapeError('antigravity', GOOGLE)).toBeNull();
    // another provider's, a part of one, one pasted with a space
    expect(keyShapeError('claude', OPENAI)).toBe('That doesn’t look like an Anthropic API key');
    expect(keyShapeError('codex', ANTHROPIC)).toBe('That doesn’t look like an OpenAI API key');
    expect(keyShapeError('antigravity', GOOGLE.slice(0, 20))).toBe('That doesn’t look like a Google API key');
    expect(keyShapeError('claude', `${ANTHROPIC} x`)).toBe('That isn’t an Anthropic API key: it has spaces in it');
    // every kind of Anthropic Console API key: a personal key (as the Console makes them now), a service
    // account's, an older workspace key
    expect(keyShapeError('claude', ['sk-ant-usr', 'u'.repeat(66), 'v'.repeat(24), 'Qx4F'].join('-'))).toBeNull();
    expect(keyShapeError('claude', ['sk-ant-svc01', 's'.repeat(80), 'Qx4F'].join('-'))).toBeNull();
    // what can't run a request, said as what it is: an Anthropic sign-in token or admin key, an OpenAI admin key
    expect(keyShapeError('claude', ['sk-ant-oat01', 'x'.repeat(24), 'Qx4F'].join('-'))).toBe(
      'That’s a Claude sign-in token, not an API key',
    );
    expect(keyShapeError('claude', ['sk-ant-ort01', 'x'.repeat(24), 'Qx4F'].join('-'))).toBe(
      'That’s a Claude sign-in token, not an API key',
    );
    expect(keyShapeError('claude', ['sk-ant-admin01', 'x'.repeat(24), 'Qx4F'].join('-'))).toBe(
      'That’s an Anthropic Admin API key, which can’t run requests: make an API key instead',
    );
    expect(keyShapeError('codex', ['sk-admin', 'y'.repeat(24)].join('-'))).toBe(
      'That’s an OpenAI admin key, which can’t run requests: make an API key instead',
    );
    // a Gemini key as AI Studio makes them now, beside an older one
    expect(keyShapeError('antigravity', `AQ.${'g'.repeat(46)}Qx4F`)).toBeNull();
    expect(keyShapeError('antigravity', `AQ.${'g'.repeat(10)}`)).toBe('That doesn’t look like a Google API key');
    // not a kind of key at all
    expect(keyShapeError('claude', `sk-ant-${'x'.repeat(40)}`)).toBe('That doesn’t look like an Anthropic API key');
    expect(keyEnds(ANTHROPIC)).toBe('Qx4F');
  });

  it('keeps them in a file only its user can read, in HO[LO]’s own folder, written whole', () => {
    const path = file();
    expect(readKeys(path)).toEqual({});
    writeKey(path, 'claude', ANTHROPIC);
    writeKey(path, 'codex', OPENAI);
    expect(readKeys(path)).toEqual({ claude: ANTHROPIC, codex: OPENAI });
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    // nothing on its way left beside it
    expect(readdirSync(join(dir, 'home'))).toEqual(['agent-keys.json']);
    // one forgotten, the other kept; the last forgotten, no file
    writeKey(path, 'claude', null);
    expect(readKeys(path)).toEqual({ codex: OPENAI });
    writeKey(path, 'codex', null);
    expect(() => statSync(path)).toThrow();
    // a key that isn't one is refused, and nothing is written
    expect(() => writeKey(path, 'claude', 'hello')).toThrow('That doesn’t look like an Anthropic API key');
    expect(() => statSync(path)).toThrow();
  });

  it('never writes over the others when the file can’t be read now, and leaves nothing on its way', () => {
    const path = file();
    writeKey(path, 'claude', ANTHROPIC);
    // what a write that died left beside it goes with the next write
    writeFileSync(`${path}.4242.tmp`, '{"claude":"left"}');
    writeKey(path, 'codex', OPENAI);
    expect(readdirSync(join(dir, 'home'))).toEqual(['agent-keys.json']);
    expect(readKeys(path)).toEqual({ claude: ANTHROPIC, codex: OPENAI });
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(path, 0o000);
      expect(() => writeKey(path, 'antigravity', GOOGLE)).toThrow(
        'The API keys kept on this computer couldn’t be read: try again',
      );
      chmodSync(path, 0o600);
      expect(readKeys(path)).toEqual({ claude: ANTHROPIC, codex: OPENAI });
    }
  });

  it('keeps speech-to-text services’ keys beside the harnesses’, each written without touching the others', () => {
    const path = file();
    const ELEVEN = `sk_${'e'.repeat(44)}Ab9`;
    writeKey(path, 'codex', OPENAI);
    writeKey(path, 'speech-elevenlabs', ELEVEN);
    writeKey(path, 'speech-openai', OPENAI);
    expect(readKeys(path)).toEqual({ codex: OPENAI, 'speech-elevenlabs': ELEVEN, 'speech-openai': OPENAI });
    // a harness's key forgotten: the services' stay, and the other way round
    writeKey(path, 'codex', null);
    expect(readKeys(path)).toEqual({ 'speech-elevenlabs': ELEVEN, 'speech-openai': OPENAI });
    writeKey(path, 'speech-openai', null);
    writeKey(path, 'claude', ANTHROPIC);
    expect(readKeys(path)).toEqual({ claude: ANTHROPIC, 'speech-elevenlabs': ELEVEN });
    // each by its own shape
    expect(keyShapeError('speech-elevenlabs', OPENAI)).toBe(
      'That looks like an OpenAI key: an ElevenLabs key starts with sk_ (an underscore)',
    );
    expect(keyShapeError('speech-elevenlabs', 'f'.repeat(32))).toBeNull();
    expect(keyShapeError('speech-openai', ELEVEN)).toMatch(/^That doesn’t look like an OpenAI API key/);
    // a key for no harness is never a harness's own
    expect(takesKey('speech-openai')).toBe(false);
  });

  it('reads a file someone wrote by hand only for the keys that are keys', () => {
    const path = file();
    writeKey(path, 'antigravity', GOOGLE);
    writeFileSync(path, JSON.stringify({ claude: 'not a key', cursor: 'key_x', antigravity: GOOGLE }));
    expect(readKeys(path)).toEqual({ antigravity: GOOGLE });
    writeFileSync(path, '{broken');
    expect(readKeys(path)).toEqual({});
  });

  it('puts the file in HO[LO]’s own folder: HOLO_HOME, else the system’s place for app data', () => {
    expect(keysPath({ HOLO_HOME: '/opt/holo' }, 'linux')).toBe('/opt/holo/agent-keys.json');
    expect(keysPath({ XDG_DATA_HOME: '/d' }, 'linux')).toBe('/d/holo/agent-keys.json');
  });

  it('hands keys only to a runner whose way to the server can’t be read on the way', () => {
    for (const base of [
      'http://127.0.0.1:47800',
      'http://localhost:47800',
      'http://[::1]:47800',
      'HTTP://LOCALHOST:47800',
      'https://holo.example.com',
      'https://studio.tail1234.ts.net', // scan-secrets: allow (a made-up tailnet name)
    ])
      expect(keysReachable(base), base).toBe(true);
    for (const base of [
      'http://192.168.1.20:47800',
      'http://holo.example.com',
      // a tailnet's name over http is only as sure as the DNS that answers for it
      'http://studio.tail1234.ts.net:47800', // scan-secrets: allow (a made-up tailnet name)
      // a user part, a fragment, a dot at the end: the host is the one after them
      'http://127.0.0.1@evil.example.com', // scan-secrets: allow (a user part, not an address)
      'http://evil.example.com#127.0.0.1',
      'http://localhost.:47800',
      'ftp://127.0.0.1',
      'not a url',
    ])
      expect(keysReachable(base), base).toBe(false);
  });
});
