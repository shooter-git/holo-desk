/**
 * `holo speech`: speech to text, from a terminal on the computer HO[LO] runs on.
 *
 *   holo speech                          where it stands: the engine, the keys kept, what's chosen
 *   holo speech install                  download HO[LO]'s own engine and set it up here (about 700 MB)
 *   holo speech remove                   remove it
 *   holo speech key set|remove SERVICE   a key for OpenAI or ElevenLabs, kept on this computer
 *   holo speech use host|openai|elevenlabs   what writes out a voice request's words (HO[LO]'s setting)
 *   holo speech words FILE [--via SERVICE] [--json]   a recording's words, written out here
 *
 * The engine and the keys are this computer's own (@holo/agent/speech, @holo/agent/keys), worked on
 * directly as the runner does: the same folder and the same keys file, so either sees what the other set
 * up, and a key goes nowhere but its service. What's chosen is HO[LO]'s, asked of the server with the
 * runner key, as `holo agent uses` is.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { KEY_PROVIDERS, keyEnds, keysPath, readKeys, writeKey } from '@holo/agent/keys';
import {
  cloudTranscribe,
  engineName,
  engineWav,
  type Heard,
  installSpeech,
  PINS,
  removeSpeech,
  SERVICE_NAMES,
  SPEECH_SERVICES,
  type SpeechFiles,
  type SpeechService,
  speechDir,
  speechFiles,
  speechSizes,
  speechState,
  transcribe,
} from '@holo/agent/speech';
import { readSecret } from './agent-cli.ts';
import { readRunnerKey, runnerKeyFile } from './runner-key.ts';

export const SPEECH_HELP = `holo speech                         speech to text for the agent's voice requests: where it stands here
holo speech install                 download HO[LO]'s own engine and set it up here (about 700 MB: sherpa-onnx
                                    and Parakeet TDT 0.6B v3, which knows 25 European languages)
holo speech remove                  remove it
holo speech key set SERVICE         keep an API key for openai or elevenlabs on this computer (asked for and
                                    never shown; or piped in): a voice request's words are then sent to it
holo speech key remove SERVICE      forget it
holo speech use host|openai|elevenlabs
                                    what writes out a voice request's words (HO[LO]'s own engine, or a service
                                    on its key), as Settings › Agent › Voice chooses it
holo speech words FILE [--via openai|elevenlabs] [--json]
                                    a recording's words (WAV, FLAC or AIFF), written out here, with where each
                                    stretch of speech is (HO[LO]'s engine leaves singing and humming out)`;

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
  /** HO[LO]'s server and folder (the runner key is read from it), for what's chosen. */
  base?: string;
  repo?: string;
  env?: NodeJS.ProcessEnv;
  /** Where a key is read from (the terminal, or what's piped in). */
  stdin?: NodeJS.ReadStream;
  /** For tests: the keys file, HO[LO]'s server, and a service. */
  keysFile?: string;
  fetch?: typeof fetch;
  cloud?: typeof cloudTranscribe;
}

/** Sizes as download pages give them: a megabyte a million bytes. */
const MB = 1_000_000;
const mb = (n: number) => `${Math.round(n / MB)} MB`;
const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
const at = (s: number) => s.toFixed(2);

const serviceOf = (v: string | undefined): SpeechService => {
  if (v && (SPEECH_SERVICES as readonly string[]).includes(v)) return v as SpeechService;
  throw new Error(`Name a service: ${SPEECH_SERVICES.join(' or ')}`);
};

/** What's chosen to write out words, asked of (or, PUT, set on) HO[LO]'s server with the runner key. */
async function askEngine(o: SpeechCli, engine?: 'host' | SpeechService): Promise<string> {
  const env = o.env ?? process.env;
  const repo = o.repo ?? '.';
  const base = o.base ?? 'http://127.0.0.1:47800';
  const key = readRunnerKey(repo, env);
  if (!key)
    throw new Error(
      `The runner key couldn't be read (${runnerKeyFile(repo, env)}, or HOLO_RUNNER_KEY): run this on HO[LO]'s computer, once it has started`,
    );
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${base}/api/speech${engine ? '/engine' : ''}`, {
      method: engine ? 'PUT' : 'GET',
      headers: { 'x-holo-runner-key': key, ...(engine ? { 'content-type': 'application/json' } : {}) },
      ...(engine ? { body: JSON.stringify({ engine }) } : {}),
    });
  } catch {
    throw new Error(`HO[LO] isn't answering at ${base}`);
  }
  const data = (await res.json().catch(() => ({}))) as { engine?: unknown; error?: unknown };
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HO[LO] answered ${res.status}`);
  return typeof data.engine === 'string' ? data.engine : 'host';
}

export async function speechCommand(argv: string[], o: SpeechCli = {}): Promise<number> {
  const say = o.say ?? ((line: string) => console.log(line));
  const dir = o.dir ?? speechDir();
  const keysFile = o.keysFile ?? keysPath(o.env ?? process.env);
  const flag = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const words = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--via');
  const [action = 'status', ...rest] = words;
  const what = `${PINS.model.name} on ${PINS.engine.name} ${PINS.engine.version}`;
  try {
    switch (action) {
      case 'status': {
        const s = speechState(dir);
        const sizes = speechSizes();
        if (s.state === 'unsupported') say(`HO[LO]’s own engine can’t run here: ${s.why}.`);
        else if (s.state === 'ready') say(`HO[LO]’s own engine is ready (${what}): ${mb(s.bytes)} in ${dir}.`);
        else
          say(
            `HO[LO]’s own engine isn’t set up here${s.state === 'absent' && s.bytes ? ` (${mb(s.bytes)} of a stopped install is kept)` : ''}: holo speech install downloads about ${mb(sizes.download)} (${what}).`,
          );
        if (s.state !== 'unsupported' && totalmem() < 3 * 1024 ** 3)
          say(`This computer has ${gb(totalmem())} of memory: the engine holds about 1 GB while it writes out words.`);
        const kept = readKeys(keysFile);
        for (const service of SPEECH_SERVICES) {
          const key = kept[`speech-${service}`];
          say(`${SERVICE_NAMES[service].padEnd(11)} ${key ? `API key …${keyEnds(key)}` : 'no API key'}`);
        }
        const chosen = await askEngine(o).catch(() => null);
        say(
          chosen
            ? `Voice requests are written out by ${engineName(chosen as 'host' | SpeechService)}.`
            : '(What writes out voice requests is HO[LO]’s to say: it isn’t answering, or this isn’t its computer.)',
        );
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
        say('HO[LO]’s own speech engine was removed from this computer.');
        return 0;
      case 'key': {
        const [sub, name] = rest;
        const service = serviceOf(name);
        const id = `speech-${service}` as const;
        if (sub === 'set') {
          const { page } = KEY_PROVIDERS[id];
          const key = await readSecret(
            `Your ${SERVICE_NAMES[service]} API key for speech to text (it isn't shown; make one at ${page}): `,
            o.stdin ?? process.stdin,
            say,
          );
          if (!key) throw new Error('Nothing kept: no key was given');
          writeKey(keysFile, id, key);
          say(`Kept on this computer (…${keyEnds(key)}); a voice request's words go to ${SERVICE_NAMES[service]} only`);
          say(`once it's chosen: holo speech use ${service}, or Settings › Agent › Voice.`);
          return 0;
        }
        if (sub === 'remove') {
          writeKey(keysFile, id, null);
          say(`The ${SERVICE_NAMES[service]} key for speech to text is forgotten on this computer.`);
          return 0;
        }
        throw new Error('holo speech key set|remove openai|elevenlabs');
      }
      case 'use': {
        const engine = rest[0] === 'host' ? 'host' : serviceOf(rest[0]);
        const now = await askEngine(o, engine);
        say(`Voice requests are written out by ${engineName(now as 'host' | SpeechService)} from now on.`);
        return 0;
      }
      case 'words':
      case 'transcribe': {
        const file = rest.join(' ').trim();
        if (!file) throw new Error('holo speech words FILE.wav|.flac|.aiff [--via openai|elevenlabs]');
        const via = flag('via');
        const service = via === undefined ? null : serviceOf(via);
        const key = service ? readKeys(keysFile)[`speech-${service}`] : undefined;
        if (service && !key)
          throw new Error(`No ${SERVICE_NAMES[service]} key is kept here: holo speech key set ${service}`);
        const files = service ? null : (o.files ?? speechFiles(dir));
        if (!service && !files) {
          const s = speechState(dir);
          throw new Error(
            s.state === 'unsupported'
              ? `Speech to text can’t run here: ${s.why}`
              : 'Speech to text isn’t set up here: holo speech install (or --via a service with a key)',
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
        let heard: Heard;
        if (service && key)
          heard = await (o.cloud ?? cloudTranscribe)(service, made.wav, key, o.fetch ? { fetch: o.fetch } : {});
        else {
          const scratch = mkdtempSync(join(tmpdir(), 'holo-speech-'));
          try {
            const wav = join(scratch, 'take.wav');
            writeFileSync(wav, made.wav);
            heard = await (o.words ?? ((f, w, s) => transcribe(f, w, { seconds: s })))(
              files as SpeechFiles,
              wav,
              made.seconds,
            );
          } finally {
            rmSync(scratch, { recursive: true, force: true });
          }
        }
        if (argv.includes('--json')) say(JSON.stringify({ seconds: made.seconds, ...heard }));
        else if (!heard.segments.length) say('No speech was heard in it.');
        else for (const s of heard.segments) say(`${at(s.start)}–${at(s.end)}  ${s.text}`);
        return 0;
      }
      case 'help':
        say(SPEECH_HELP);
        return 0;
      default:
        throw new Error(`holo speech has no "${action}": holo speech help`);
    }
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    console.error(err.message);
    return 1;
  }
}
