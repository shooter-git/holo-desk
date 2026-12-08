/**
 * `holo voice FILE`: a voice request's take split into its words and its melodies, on this computer, as
 * the bar's mic has it done (docs/agent.md, "Voice requests"): the words with `[melody k]` where each was
 * sung, and each melody's stretch of the take, for `holo import FILE --as notes`.
 *
 *   holo voice take.wav [--via host|openai|elevenlabs] [--out DIR] [--json]
 *   holo voice --record [--seconds N] [--via …] [--out DIR] [--json]
 *
 * With --record, the take is recorded in the open studio first: its bar opens recording ("For the
 * terminal"), and Stop there (or N seconds) sends it here (`POST /api/live/voice`); with --out it's kept
 * as DIR/Take.wav beside the melodies.
 *
 * The melodies are found by pitch (@holo/score's `findMelodies`, on HO[LO]'s own note detection), the
 * words written out here around them (`voiceWords`: HO[LO]'s own engine where it's set up, or a service on
 * the key kept for it), and the two joined (`joinVoice`). With no way to write out words, the melodies
 * still come, and the text is their places. What was heard poorly (`takeQuality`: quiet, noisy, a rumble,
 * the microphone cutting out, a melody of few notes) is said, as the bar says it before a request is sent.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keysPath, readKeys } from '@holo/agent/keys';
import {
  cloudTranscribe,
  engineName,
  engineWav,
  type Heard,
  SERVICE_NAMES,
  type SpeechService,
  speechDir,
  speechFiles,
  takeQuality,
  transcribe,
  type VoiceEngine,
  voiceWords,
  withMelodies,
} from '@holo/agent/speech';
import { encodeWav } from '@holo/engine';
import { notesAndCurves } from '@holo/engine/notes';
import { decodeInput } from '@holo/music';
import { findMelodies, joinVoice, speechStretches } from '@holo/score';

export const VOICE_HELP = `holo voice FILE [--via host|openai|elevenlabs] [--out DIR] [--json]
                                    a voice request's take (WAV, FLAC or AIFF) split into its words and its
                                    melodies: the words with [melody 1]… where each was sung or hummed, and
                                    with --out each melody as DIR/Melody 1.wav… for holo import --as notes;
                                    and what was heard poorly (quiet, noisy, a rumble, the microphone
                                    cutting out, a melody of few notes)
holo voice --record [--seconds N] [the same]
                                    the take recorded in the open studio first: its bar records until Stop
                                    there (or N seconds, at most 120); with --out it's kept as DIR/Take.wav`;

export interface VoiceCli {
  say?: (line: string) => void;
  /** For tests: the speech folder, the keys file, and what writes out words. */
  dir?: string;
  keysFile?: string;
  words?: (engine: VoiceEngine, wav: Uint8Array, stretches?: [number, number][]) => Promise<Heard>;
  /** --record: the take recorded in the open studio (0 seconds: until Stop there), as a WAV. */
  record?: (seconds: number) => Promise<Uint8Array>;
}

const at = (s: number) => s.toFixed(2);

export async function voiceCommand(argv: string[], o: VoiceCli = {}): Promise<number> {
  const say = o.say ?? ((line: string) => console.log(line));
  const flag = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const file = argv
    .filter((a, i) => !a.startsWith('--') && !['--via', '--out', '--seconds'].includes(argv[i - 1] ?? ''))
    .join(' ');
  const recorded = argv.includes('--record');
  try {
    if (!recorded && (!file || file === 'help')) {
      say(VOICE_HELP);
      return file === 'help' ? 0 : 2;
    }
    let bytes: Uint8Array;
    let decoded: ReturnType<typeof decodeInput>;
    if (recorded) {
      if (!o.record) throw new Error('--record needs HO[LO] running, with a studio open in a browser');
      const asked = flag('seconds');
      const seconds = asked === undefined ? 0 : Number(asked);
      if (asked !== undefined && !(Number.isInteger(seconds) && seconds >= 1 && seconds <= 120))
        throw new Error('--seconds is a whole number from 1 to 120');
      // (said apart from what --json prints)
      console.error(
        `Recording in the studio${seconds ? ` for ${seconds} s` : ''}: speak, hum the melody, and press Stop there.`,
      );
      bytes = await o.record(seconds);
    }
    try {
      bytes ??= new Uint8Array(readFileSync(file));
      decoded = decodeInput(bytes);
    } catch (err) {
      throw new Error(
        `${recorded ? 'The take' : file} isn’t a recording HO[LO] reads (WAV, FLAC or AIFF): ${err instanceof Error ? err.message : err}`,
      );
    }
    const n = decoded.channels.length;
    const first = decoded.channels[0] ?? new Float32Array(0);
    const mono = n === 1 ? first : first.map((_, i) => decoded.channels.reduce((s, c) => s + (c[i] ?? 0), 0) / n);
    const { notes, curves } = notesAndCurves([mono], decoded.rate);
    const melodies = findMelodies(curves, notes.n);
    const speech = speechStretches(curves, melodies);

    // what writes out the words: as asked, else HO[LO]'s own engine where it's set up
    const dir = o.dir ?? speechDir();
    const keys = readKeys(o.keysFile ?? keysPath());
    const via = flag('via');
    if (via !== undefined && !['host', 'openai', 'elevenlabs'].includes(via))
      throw new Error('--via is host, openai or elevenlabs');
    const engine: VoiceEngine | null =
      (via as VoiceEngine | undefined) ?? (speechFiles(dir) || o.words ? 'host' : null);
    const wav = engineWav(bytes).wav;
    let heard: Heard | null = null;
    let wordsError: string | undefined;
    if (!engine)
      wordsError = 'HO[LO]’s own speech engine isn’t set up here (holo speech install), and no --via was given';
    else
      try {
        heard = await voiceWords(wav, melodies, speech, engine, async (w, stretches) => {
          if (o.words) return o.words(engine, w, stretches);
          if (engine === 'host') {
            const files = speechFiles(dir);
            if (!files) throw new Error('HO[LO]’s own speech engine isn’t set up here: holo speech install');
            const scratch = mkdtempSync(join(tmpdir(), 'holo-voice-'));
            try {
              const path = join(scratch, 'take.wav');
              writeFileSync(path, w);
              return await transcribe(files, path, { seconds: (w.length - 44) / 2 / decoded.rate + 4 });
            } finally {
              rmSync(scratch, { recursive: true, force: true });
            }
          }
          const key = keys[`speech-${engine}`];
          if (!key)
            throw new Error(
              `No ${SERVICE_NAMES[engine as SpeechService]} key is kept here: holo speech key set ${engine}`,
            );
          return cloudTranscribe(engine as SpeechService, w, key, stretches ? { stretches } : {});
        });
      } catch (err) {
        wordsError = err instanceof Error ? err.message : String(err);
      }
    const split = joinVoice(melodies, heard);
    const quality = withMelodies(takeQuality(mono, decoded.rate, curves), notes.n, split.melodies);

    // each melody's stretch of the take, as it was recorded
    const out = flag('out');
    const seconds = first.length / decoded.rate;
    const written: string[] = [];
    if (out) {
      mkdirSync(resolve(out), { recursive: true });
      // (a take recorded for it: kept beside its melodies)
      if (recorded) writeFileSync(join(resolve(out), 'Take.wav'), bytes);
      for (const m of split.melodies) {
        const a = Math.floor(Math.max(0, m.start - 0.15) * decoded.rate);
        const b = Math.ceil(Math.min(seconds, m.end + 0.25) * decoded.rate);
        const path = join(resolve(out), `Melody ${m.index}.wav`);
        writeFileSync(
          path,
          encodeWav(
            decoded.channels.map((c) => c.slice(a, b)),
            decoded.rate,
            'float32',
          ),
        );
        written.push(path);
      }
    }
    if (argv.includes('--json')) {
      say(
        JSON.stringify({
          text: split.text,
          melodies: split.melodies.map((m, i) => ({
            index: m.index,
            start: m.start,
            end: m.end,
            notes: m.notes,
            ...(m.lyrics ? { lyrics: m.lyrics } : {}),
            ...(written[i] ? { file: written[i] } : {}),
          })),
          engine: heard ? engine : null,
          ...(wordsError ? { wordsError } : {}),
          quality,
        }),
      );
      return 0;
    }
    say(split.text || '(nothing was heard)');
    for (const [i, m] of split.melodies.entries())
      say(
        `[melody ${m.index}] ${at(m.start)}–${at(m.end)} s, ${m.notes} notes${m.lyrics ? `, sung: “${m.lyrics}”` : ''}${written[i] ? `: ${written[i]}` : ''}`,
      );
    if (quality.words) say(`(${quality.words} Record it again to read it better.)`);
    if (wordsError) say(`(The words weren’t written out: ${wordsError}.)`);
    else if (engine) say(`(Words by ${engineName(engine)}.)`);
    if (split.melodies.length && !out)
      say('Add --out DIR to keep each melody as a WAV, for holo import FILE --as notes.');
    return 0;
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    console.error(err.message);
    return 1;
  }
}
