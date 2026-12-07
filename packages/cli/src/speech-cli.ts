/**
 * `holo speech`: speech to text on this computer, from a terminal on the computer HO[LO] runs on.
 *
 *   holo speech                     where it stands
 *   holo speech install             download it and set it up here (about 700 MB)
 *   holo speech remove              remove it
 *   holo speech words FILE [--json] a recording's words, written out here, with where each stretch is
 *
 * It works on this computer's files directly (@holo/agent/speech), as the runner does when Settings ›
 * Agent › Voice asks: the same folder, so either sees what the other set up, and one install at a time.
 * HO[LO]'s server isn't needed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import {
  engineWav,
  type Heard,
  installSpeech,
  PINS,
  removeSpeech,
  type SpeechFiles,
  speechDir,
  speechFiles,
  speechSizes,
  speechState,
  transcribe,
} from '@holo/agent/speech';

export const SPEECH_HELP = `holo speech                         speech to text on this computer: where it stands
holo speech install                 download it and set it up here (about 700 MB: the engine, sherpa-onnx,
                                    and the model, Parakeet TDT 0.6B v3, which knows 25 European languages)
holo speech remove                  remove it
holo speech words FILE [--json]     a recording's words (WAV, FLAC or AIFF), written out here, with where
                                    each stretch of speech is (singing and humming are left out)`;

export interface SpeechCli {
  say?: (line: string) => void;
  /** Progress, overwritten in place on a terminal. */
  progress?: (line: string) => void;
  dir?: string;
  install?: typeof installSpeech;
  words?: (files: SpeechFiles, wav: string, seconds: number) => Promise<Heard>;
  /** For tests: an install that's ready, in place of looking for one. */
  files?: SpeechFiles;
  /** Stopped (Ctrl C) while it installs. */
  signal?: AbortSignal;
}

/** Sizes as download pages give them: a megabyte a million bytes. */
const MB = 1_000_000;
const mb = (n: number) => `${Math.round(n / MB)} MB`;
const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
const at = (s: number) => s.toFixed(2);

export async function speechCommand(argv: string[], o: SpeechCli = {}): Promise<number> {
  const say = o.say ?? ((line: string) => console.log(line));
  const dir = o.dir ?? speechDir();
  const [action = 'status', ...rest] = argv.filter((a) => !a.startsWith('--'));
  const what = `${PINS.model.name} on ${PINS.engine.name} ${PINS.engine.version}`;
  try {
    switch (action) {
      case 'status': {
        const s = speechState(dir);
        const sizes = speechSizes();
        if (s.state === 'unsupported') say(`Speech to text can’t run here: ${s.why}.`);
        else if (s.state === 'ready') say(`Speech to text is ready (${what}): ${mb(s.bytes)} in ${dir}.`);
        else
          say(
            `Speech to text isn’t set up here${s.state === 'absent' && s.bytes ? ` (${mb(s.bytes)} of a stopped install is kept)` : ''}: holo speech install downloads about ${mb(sizes.download)} (${what}).`,
          );
        if (s.state !== 'unsupported' && totalmem() < 3 * 1024 ** 3)
          say(`This computer has ${gb(totalmem())} of memory: the engine holds about 1 GB while it writes out words.`);
        return 0;
      }
      case 'install': {
        const progress = o.progress ?? ((line: string) => say(line));
        let shown = '';
        await (o.install ?? installSpeech)(dir, {
          ...(o.signal ? { signal: o.signal } : {}),
          onProgress: (done, total, line) => {
            const pct = total ? Math.floor((done / total) * 100) : 0;
            const text = `${line}: ${pct}%`;
            // (each new step, and every 5%)
            if (text !== shown && (line !== shown.split(':')[0] || pct % 5 === 0)) {
              shown = text;
              progress(text);
            }
          },
        });
        say(`Speech to text is ready (${what}).`);
        return 0;
      }
      case 'remove':
        removeSpeech(dir);
        say('Speech to text was removed from this computer.');
        return 0;
      case 'words':
      case 'transcribe': {
        const file = rest.join(' ').trim();
        if (!file) throw new Error('holo speech words FILE.wav|.flac|.aiff');
        const files = o.files ?? speechFiles(dir);
        if (!files) {
          const s = speechState(dir);
          throw new Error(
            s.state === 'unsupported'
              ? `Speech to text can’t run here: ${s.why}`
              : 'Speech to text isn’t set up here: holo speech install',
          );
        }
        let made: { wav: Uint8Array; seconds: number };
        try {
          made = engineWav(new Uint8Array(readFileSync(file)));
        } catch (err) {
          throw new Error(
            `${file} isn’t a recording HO[LO] reads (WAV, FLAC or AIFF): ${err instanceof Error ? err.message : err}`,
          );
        }
        const scratch = mkdtempSync(join(tmpdir(), 'holo-speech-'));
        try {
          const wav = join(scratch, 'take.wav');
          writeFileSync(wav, made.wav);
          const heard = await (o.words ?? ((f, w, s) => transcribe(f, w, { seconds: s })))(files, wav, made.seconds);
          if (argv.includes('--json')) say(JSON.stringify({ seconds: made.seconds, ...heard }));
          else if (!heard.segments.length) say('No speech was heard in it.');
          else for (const s of heard.segments) say(`${at(s.start)}–${at(s.end)}  ${s.text}`);
        } finally {
          rmSync(scratch, { recursive: true, force: true });
        }
        return 0;
      }
      case 'help':
        say(SPEECH_HELP);
        return 0;
      default:
        throw new Error(`holo speech has no "${action}": ${SPEECH_HELP.split('\n')[0]}…; holo speech help`);
    }
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    console.error(err.message);
    return 1;
  }
}
