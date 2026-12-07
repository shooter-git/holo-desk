/**
 * `holo speech` as the terminal runs it: where speech to text stands on this computer (the engine, the keys
 * kept, what HO[LO] has chosen), a service's key kept and forgotten, the choice made, and a recording's words
 * written out by the engine or a service (both stood in for), and what it says when it can't.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { SPEECH_HELP, speechCommand } from '../src/speech-cli.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-speech-cli-'));
  made.push(d);
  return d;
};

/** A WAV of a second of 16-bit mono silence at 16 kHz. */
function wav(): Buffer {
  const b = Buffer.alloc(44 + 32000);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + 32000, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(32000, 40);
  return b;
}

/** A computer of its own: the speech folder, the keys file, and HO[LO]'s folder with its runner key. */
function computer() {
  const home = folder();
  writeFileSync(join(home, 'runner.key'), 'runner-key-for-tests\n');
  return {
    home,
    dir: join(home, 'speech'),
    keysFile: join(home, 'agent-keys.json'),
    env: { HOLO_DATA_DIR: home } as NodeJS.ProcessEnv,
    repo: home,
  };
}

/** HO[LO]'s server, standing in: what's chosen, and what it was asked. */
function server(engine = 'host') {
  const asked: { url: string; method: string; key: unknown; body: unknown }[] = [];
  let now = engine;
  const fetch = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({
      url,
      method: init.method ?? 'GET',
      key: (init.headers as Record<string, string>)['x-holo-runner-key'],
      body,
    });
    if (body?.engine) now = body.engine;
    return new Response(JSON.stringify({ engine: now }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { asked, fetch };
}

async function run(argv: string[], o: Parameters<typeof speechCommand>[1] = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const err = vi.spyOn(console, 'error').mockImplementation((s: string) => {
    errors.push(s);
  });
  try {
    const code = await speechCommand(argv, { say: (l) => lines.push(l), base: 'http://127.0.0.1:1', ...o });
    return { code, lines, errors };
  } finally {
    err.mockRestore();
  }
}

const FILES = { program: '/speech/bin/sherpa-onnx-vad-with-offline-asr', model: {} };
const piped = (text: string) => Readable.from([text]) as unknown as NodeJS.ReadStream;

describe('holo speech', () => {
  it('says the engine isn’t set up and what it downloads, the keys kept, and what HO[LO] has chosen', async () => {
    const c = computer();
    const s = server('elevenlabs');
    writeFileSync(c.keysFile, JSON.stringify({ 'speech-elevenlabs': `sk_${'ab'.repeat(24)}` }));
    const { code, lines } = await run([], { ...c, fetch: s.fetch });
    expect(code).toBe(0);
    expect(lines).toEqual([
      'HO[LO]’s own engine isn’t set up here: holo speech install downloads about 705 MB (Parakeet TDT 0.6B v3 on sherpa-onnx 2.0.3).',
      'OpenAI      no API key',
      'ElevenLabs  API key …abab',
      'Voice requests are written out by ElevenLabs (scribe_v3).',
    ]);
    expect(s.asked).toEqual([
      { url: 'http://127.0.0.1:1/api/speech', method: 'GET', key: 'runner-key-for-tests', body: undefined },
    ]);
    // HO[LO] not answering: said so, the rest as it is
    const quiet = await run([], {
      ...c,
      fetch: (async () => Promise.reject(new Error('down'))) as unknown as typeof fetch,
    });
    expect(quiet.lines.at(-1)).toBe(
      '(What writes out voice requests is HO[LO]’s to say: it isn’t answering, or this isn’t its computer.)',
    );
  });

  it('keeps a service’s key piped in, forgets it, and chooses what writes words out', async () => {
    const c = computer();
    const s = server();
    const kept = await run(['key', 'set', 'openai'], { ...c, stdin: piped(`sk-proj-${'q'.repeat(40)}\n`) });
    expect(kept.lines[0]).toBe(
      'Kept on this computer (…qqqq); a voice request’s words go to OpenAI only'.replace('’', "'"),
    );
    expect(JSON.parse(readFileSync(c.keysFile, 'utf8'))).toEqual({ 'speech-openai': `sk-proj-${'q'.repeat(40)}` });
    const wrong = await run(['key', 'set', 'elevenlabs'], { ...c, stdin: piped(`sk-proj-${'q'.repeat(40)}`) });
    expect(wrong.errors).toEqual(['That looks like an OpenAI key: an ElevenLabs key starts with sk_ (an underscore)']);
    const used = await run(['use', 'openai'], { ...c, fetch: s.fetch });
    expect(used.lines).toEqual(['Voice requests are written out by OpenAI (gpt-transcribe) from now on.']);
    expect(s.asked.at(-1)).toMatchObject({
      url: 'http://127.0.0.1:1/api/speech/engine',
      method: 'PUT',
      body: { engine: 'openai' },
    });
    expect((await run(['use', 'host'], { ...c, fetch: s.fetch })).lines[0]).toMatch(
      /^Voice requests are written out by Parakeet/,
    );
    expect((await run(['use', 'whisper'], { ...c, fetch: s.fetch })).errors).toEqual([
      'Name a service: openai or elevenlabs',
    ]);
    const forgot = await run(['key', 'remove', 'openai'], c);
    expect(forgot.lines).toEqual(['The OpenAI key for speech to text is forgotten on this computer.']);
    // (no key left: the file goes)
    expect(existsSync(c.keysFile)).toBe(false);
  });

  it('writes out a recording’s words, by the engine or a service, with where each stretch is, or as JSON', async () => {
    const c = computer();
    const file = join(c.home, 'take.wav');
    writeFileSync(file, wav());
    const seen: number[] = [];
    const words = async (_f: unknown, _w: string, seconds: number) => {
      seen.push(seconds);
      return {
        segments: [
          { start: 0.36, end: 4.108, text: 'Add a vocal track to the second verse with this melody.' },
          { start: 12.9, end: 15.94, text: 'Then two harmonies.' },
        ],
        timing: 'stretches' as const,
        ms: 2700,
      };
    };
    const plain = await run(['words', file], { ...c, files: FILES, words });
    expect(plain.lines).toEqual([
      '0.36–4.11  Add a vocal track to the second verse with this melody.',
      '12.90–15.94  Then two harmonies.',
    ]);
    expect(seen).toEqual([1]);
    const json = await run(['words', file, '--json'], { ...c, files: FILES, words });
    expect(JSON.parse(json.lines[0] ?? '')).toMatchObject({ seconds: 1, ms: 2700, timing: 'stretches' });
    const quiet = await run(['words', file], {
      ...c,
      files: FILES,
      words: async () => ({ segments: [], timing: 'stretches', ms: 1 }),
    });
    expect(quiet.lines).toEqual(['No speech was heard in it.']);
    // by ElevenLabs, on the key kept here
    const noKey = await run(['words', file, '--via', 'elevenlabs'], c);
    expect(noKey.errors).toEqual(['No ElevenLabs key is kept here: holo speech key set elevenlabs']);
    writeFileSync(c.keysFile, JSON.stringify({ 'speech-elevenlabs': `sk_${'ab'.repeat(24)}` }));
    const asked: unknown[] = [];
    const byService = await run(['words', file, '--via', 'elevenlabs'], {
      ...c,
      cloud: async (service, bytes, key) => {
        asked.push([service, bytes.length, key]);
        return { segments: [{ start: 0.2, end: 0.8, text: 'Add a harmony.' }], timing: 'words', ms: 400 };
      },
    });
    expect(asked).toEqual([['elevenlabs', 44 + 32000, `sk_${'ab'.repeat(24)}`]]);
    expect(byService.lines).toEqual(['0.20–0.80  Add a harmony.']);
  });

  it('says plainly when it can’t: not set up, not a recording, no such action', async () => {
    const c = computer();
    const file = join(c.home, 'notes.txt');
    writeFileSync(file, 'not audio');
    expect((await run(['words', file], c)).errors).toEqual([
      'Speech to text isn’t set up here: holo speech install (or --via a service with a key)',
    ]);
    const junk = await run(['words', file], { ...c, files: FILES });
    expect(junk.code).toBe(1);
    expect(junk.errors[0]).toMatch(/notes\.txt isn’t a recording HO\[LO\] reads \(WAV, FLAC or AIFF\)/);
    expect((await run(['words'], { ...c, files: FILES })).errors).toEqual([
      'holo speech words FILE.wav|.flac|.aiff [--via openai|elevenlabs]',
    ]);
    expect((await run(['fly'], c)).errors).toEqual(['holo speech has no "fly": holo speech help']);
    expect((await run(['help'], c)).lines).toEqual([SPEECH_HELP]);
  });
});
