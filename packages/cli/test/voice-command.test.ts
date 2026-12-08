/**
 * `holo voice FILE` as the terminal runs it: a take split into its words and its melodies on this computer
 * (the real note detection; the words from a stand-in engine), each melody kept as a WAV with --out, as
 * JSON with --json, and the melodies alone when no engine can write out words. Synthetic audio only.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeWav, encodeWav } from '@holo/engine';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { voiceCommand } from '../src/voice-cli.ts';

const SR = 16000;
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A take: a second of noise (sound with no held pitch), a tune hummed (three partials, 25 cents flat), a second of noise. */
function take(): string {
  const tune = [60, 62, 64, 65, 67, 65, 64, 62];
  // (xorshift: a plain linear generator's low bits repeat, and the detection hears that as a pitch)
  const noise = (n: number, seed: number) => {
    const x = new Float32Array(n);
    let s = seed >>> 0 || 1;
    for (let i = 0; i < n; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      x[i] = ((s / 0xffffffff) * 2 - 1) * 0.05;
    }
    return x;
  };
  const note = 0.5;
  // (a pause of 0.7 s after the tune, as before the words that follow)
  const out = new Float32Array(Math.round((2 + tune.length * note + 0.8) * SR));
  out.set(noise(SR, 3), 0);
  tune.forEach((p, k) => {
    const hz = 440 * 2 ** ((p - 0.25 - 69) / 12);
    const start = Math.round((1.15 + k * note) * SR);
    const n = Math.round(note * 0.85 * SR);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / 240, (n - i) / 240);
      const x = (2 * Math.PI * hz * i) / SR;
      out[start + i] = 0.25 * env * (Math.sin(x) + 0.4 * Math.sin(2 * x) + 0.2 * Math.sin(3 * x));
    }
  });
  out.set(noise(SR, 9), out.length - SR);
  const dir = mkdtempSync(join(tmpdir(), 'holo-voice-cli-'));
  made.push(dir);
  const path = join(dir, 'take.wav');
  writeFileSync(path, encodeWav([out], SR, 'pcm24'));
  return path;
}

async function run(argv: string[], o: Parameters<typeof voiceCommand>[1] = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const err = vi.spyOn(console, 'error').mockImplementation((s: string) => {
    errors.push(s);
  });
  try {
    const code = await voiceCommand(argv, {
      say: (l) => lines.push(l),
      dir: '/nowhere',
      keysFile: '/nowhere/keys.json',
      ...o,
    });
    return { code, lines, errors };
  } finally {
    err.mockRestore();
  }
}

describe('holo voice', () => {
  it('splits a take into its words and its melody, and keeps the melody as a WAV', async () => {
    const file = take();
    const out = join(file, '..', 'melodies');
    const asked: unknown[] = [];
    const r = await run([file, '--out', out], {
      words: async (engine, wav) => {
        asked.push([engine, (wav.length - 44) / 2 / SR]);
        // HO[LO]'s engine on the take with a second's silence at each of the melody's edges
        return {
          timing: 'stretches',
          ms: 1,
          segments: [
            { start: 0.1, end: 0.95, text: 'Add a harmony to this:' },
            { start: 7.0, end: 7.7, text: 'thanks.' },
          ],
        };
      },
    });
    expect(r.errors).toEqual([]);
    expect(asked).toEqual([['host', expect.closeTo(8.8, 1)]]);
    expect(r.lines[0]).toBe('Add a harmony to this: [melody 1] thanks.');
    expect(r.lines[1]).toMatch(/^\[melody 1\] 1\.1\d–5\.0\d s, 8 notes: .*Melody 1\.wav$/);
    const kept = join(out, 'Melody 1.wav');
    expect(existsSync(kept)).toBe(true);
    const audio = decodeWav(new Uint8Array(readFileSync(kept)));
    expect(audio.rate).toBe(SR);
    expect(audio.channels[0]?.length).toBeGreaterThan(3.5 * SR);
  });

  it('says it as JSON, and gives the melody alone when no engine can write out the words', async () => {
    const file = take();
    const r = await run([file, '--json']);
    const said = JSON.parse(r.lines[0] ?? '');
    expect(said).toMatchObject({
      text: '[melody 1]',
      engine: null,
      wordsError: 'HO[LO]’s own speech engine isn’t set up here (holo speech install), and no --via was given',
    });
    expect(said.melodies).toHaveLength(1);
    expect(said.melodies[0].notes).toBe(8);
    const service = await run([file, '--via', 'elevenlabs']);
    expect(service.lines.at(-2)).toBe(
      '(The words weren’t written out: No ElevenLabs key is kept here: holo speech key set elevenlabs.)',
    );
  });

  it('records the take in the studio with --record, and keeps it beside the melody with --out', async () => {
    const take_ = readFileSync(take());
    const out = mkdtempSync(join(tmpdir(), 'holo-voice-cli-'));
    made.push(out);
    const asked: number[] = [];
    const r = await run(['--record', '--seconds', '9', '--out', out, '--json'], {
      record: async (seconds) => {
        asked.push(seconds);
        return new Uint8Array(take_);
      },
    });
    expect(asked).toEqual([9]);
    // (what's said of the recording goes apart from what --json prints)
    expect(r.errors).toEqual(['Recording in the studio for 9 s: speak, hum the melody, and press Stop there.']);
    const said = JSON.parse(r.lines[0] ?? '');
    expect(said.melodies).toHaveLength(1);
    expect(said.melodies[0].file).toBe(join(out, 'Melody 1.wav'));
    expect(readFileSync(join(out, 'Take.wav'))).toEqual(take_);
    // until Stop: no seconds asked
    await run(['--record'], {
      record: async (seconds) => {
        asked.push(seconds);
        return new Uint8Array(take_);
      },
    });
    expect(asked).toEqual([9, 0]);
    expect((await run(['--record', '--seconds', '0'], { record: async () => new Uint8Array(take_) })).errors).toEqual([
      '--seconds is a whole number from 1 to 120',
    ]);
    // the studio couldn't: its words
    const refused = await run(['--record'], {
      record: async () => {
        throw new Error('The take was thrown away in the studio');
      },
    });
    expect(refused.errors.at(-1)).toBe('The take was thrown away in the studio');
  });

  it('says what was heard poorly: a take recorded faintly, over a rumble', async () => {
    const file = take();
    const bytes = readFileSync(file);
    const audio = decodeWav(new Uint8Array(bytes));
    const x = audio.channels[0] as Float32Array;
    // the same take 40 dB down, over a room's hiss and a rumble at 35 Hz
    let s = 5;
    for (let i = 0; i < x.length; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      x[i] =
        (x[i] as number) * 0.01 +
        (((s >>> 0) / 0xffffffff) * 2 - 1) * 0.0003 +
        Math.sin((2 * Math.PI * 35 * i) / SR) * 0.003;
    }
    const faint = join(file, '..', 'faint.wav');
    writeFileSync(faint, encodeWav([x], SR, 'float32'));
    const r = await run([faint]);
    expect(r.lines.find((l) => l.startsWith('(Hard to hear'))).toMatch(
      /^\(Hard to hear: very quiet, .*a low rumble\..* Record it again to read it better\.\)$/,
    );
    const said = JSON.parse((await run([faint, '--json'])).lines[0] ?? '');
    expect(said.quality.issues.map((i: { kind: string }) => i.kind)).toEqual(
      expect.arrayContaining(['quiet', 'rumble']),
    );
    // heard clearly, nothing's said
    expect((await run([file])).lines.some((l) => l.includes('Hard to hear'))).toBe(false);
    expect(JSON.parse((await run([file, '--json'])).lines[0] ?? '').quality.issues).toEqual([]);
  });

  it('refuses what isn’t a recording, and an engine that isn’t one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'holo-voice-cli-'));
    made.push(dir);
    writeFileSync(join(dir, 'notes.txt'), 'not audio');
    expect((await run([join(dir, 'notes.txt')])).errors[0]).toMatch(/notes\.txt isn’t a recording HO\[LO\] reads/);
    expect((await run([take(), '--via', 'whisper'])).errors).toEqual(['--via is host, openai or elevenlabs']);
    expect((await run([])).code).toBe(2);
  });
});
