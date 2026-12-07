/**
 * `holo speech` as the terminal runs it: where speech to text stands on this computer, a recording's words
 * written out (with a stand-in engine), and what it says when it can't.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

async function run(argv: string[], o: Parameters<typeof speechCommand>[1] = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const err = vi.spyOn(console, 'error').mockImplementation((s: string) => {
    errors.push(s);
  });
  try {
    const code = await speechCommand(argv, { say: (l) => lines.push(l), ...o });
    return { code, lines, errors };
  } finally {
    err.mockRestore();
  }
}

const FILES = {
  program: '/speech/bin/sherpa-onnx-vad-with-offline-asr',
  model: {},
};

describe('holo speech', () => {
  it('says it isn’t set up, and what installing it downloads', async () => {
    const { code, lines } = await run([], { dir: join(folder(), 'speech') });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(
      /^Speech to text isn’t set up here: holo speech install downloads about 705 MB \(Parakeet TDT 0\.6B v3 on sherpa-onnx 2\.0\.3\)\.$/,
    );
  });

  it('writes out a recording’s words, with where each stretch of speech is, or as JSON', async () => {
    const dir = folder();
    const file = join(dir, 'take.wav');
    writeFileSync(file, wav());
    const seen: number[] = [];
    const words = async (_f: unknown, _w: string, seconds: number) => {
      seen.push(seconds);
      return {
        segments: [
          { start: 0.36, end: 4.108, text: 'Add a vocal track to the second verse with this melody.' },
          { start: 12.9, end: 15.94, text: 'Then two harmonies.' },
        ],
        ms: 2700,
      };
    };
    const plain = await run(['words', file], { files: FILES, words });
    expect(plain.lines).toEqual([
      '0.36–4.11  Add a vocal track to the second verse with this melody.',
      '12.90–15.94  Then two harmonies.',
    ]);
    expect(seen).toEqual([1]);
    const json = await run(['words', file, '--json'], { files: FILES, words });
    expect(JSON.parse(json.lines[0] ?? '')).toMatchObject({ seconds: 1, ms: 2700 });
    const quiet = await run(['words', file], { files: FILES, words: async () => ({ segments: [], ms: 1 }) });
    expect(quiet.lines).toEqual(['No speech was heard in it.']);
  });

  it('says plainly when it can’t: not set up, not a recording, no such action', async () => {
    const dir = folder();
    const file = join(dir, 'notes.txt');
    writeFileSync(file, 'not audio');
    expect((await run(['words', file], { dir: join(dir, 'speech') })).errors).toEqual([
      'Speech to text isn’t set up here: holo speech install',
    ]);
    const junk = await run(['words', file], { files: FILES });
    expect(junk.code).toBe(1);
    expect(junk.errors[0]).toMatch(/notes\.txt isn’t a recording HO\[LO\] reads \(WAV, FLAC or AIFF\)/);
    expect((await run(['words'], { files: FILES })).errors).toEqual(['holo speech words FILE.wav|.flac|.aiff']);
    expect((await run(['fly'])).errors[0]).toMatch(/^holo speech has no "fly"/);
    expect((await run(['help'])).lines).toEqual([SPEECH_HELP]);
  });
});
