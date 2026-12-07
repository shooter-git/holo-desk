/**
 * Settings › Agent › Voice, plainly: what writes out a voice request's words (docs/agent.md, "Speech to
 * text"), a line each, as the harnesses are (harness-row.ts). HO[LO]'s own engine on its computer first, then
 * the services on the user's own key. Each line: what picks it, its name, and at its end the one thing that
 * matters (where the engine stands, how far it's downloaded, the key kept) or what can be done (Set up,
 * Add a key). Opened: what it is, what leaves HO[LO]'s computer, and its key.
 */
import type { SpeechEngine, SpeechService, SpeechView } from '../app/speech.ts';

/** Sizes as download pages give them: a megabyte a million bytes. */
const mb = (n: number) => `${Math.round(n / 1_000_000)} MB`;

/** Each service: where its keys are made, its prices, what it does with a take. */
export const SERVICES: Record<
  SpeechService,
  { name: string; model: string; keys: string; prices: string; does: string; sent: string }
> = {
  openai: {
    name: 'OpenAI',
    model: 'gpt-transcribe',
    keys: 'https://platform.openai.com/api-keys',
    prices: 'https://developers.openai.com/api/docs/pricing',
    does: 'Writes out the words without their times, so each stretch of a take is sent on its own: the words keep their place among the melodies.',
    sent: 'The spoken parts of a voice request, and each melody, a stretch at a time.',
  },
  elevenlabs: {
    name: 'ElevenLabs',
    model: 'Scribe v3',
    keys: 'https://elevenlabs.io/app/settings/api-keys',
    prices: 'https://elevenlabs.io/pricing/api',
    does: 'Writes out each word with its time, and marks humming as such.',
    sent: 'The whole of a voice request’s take.',
  },
};

export type VoiceEnd =
  | { kind: 'text'; text: string }
  | { kind: 'progress'; fraction: number; text: string }
  | { kind: 'action'; action: 'install' | 'add-key'; label: string };

export interface VoiceRow {
  id: SpeechEngine;
  name: string;
  chosen: boolean;
  /** Whether it can be picked; why not, when it can't. */
  pickable: boolean;
  why?: string;
  /** What its line ends with while it's folded (null: nothing). */
  end: VoiceEnd | null;
  /** What opening it shows: a line each. */
  about: string[];
  /** Said under its line, opened or not: what's under way, or why it can't be used. */
  note?: { text: string; error?: boolean };
  /** Its key, by its last four characters (a service). */
  key?: string;
}

/** What's wrong with the runner, for a line over the list (null: nothing). */
export function voiceProblem(v: SpeechView): string | null {
  if (v.runner === 'none') return 'The runner on HO[LO]’s computer isn’t connected: start it (holo runner).';
  if (v.runner === 'old') return 'The runner on HO[LO]’s computer is older than voice requests: restart it.';
  return null;
}

/** HO[LO]'s own engine's line. */
function hostRow(v: SpeechView): VoiceRow {
  const s = v.state;
  const what = v.model && v.engineInfo ? `${v.model.name} on ${v.engineInfo.name} ${v.engineInfo.version}` : null;
  const about = [
    `${what ? `${what}: ` : ''}25 European languages. What’s said is written out on HO[LO]’s computer, and goes nowhere else.`,
  ];
  const row: VoiceRow = {
    id: 'host',
    name: 'On this computer',
    chosen: v.engine === 'host',
    pickable: v.runner === 'here' && s?.state !== 'unsupported',
    end: null,
    about,
  };
  if (v.runner !== 'here') {
    row.why = 'The runner isn’t connected';
    return row;
  }
  if (!s) {
    row.end = { kind: 'text', text: 'Looking…' };
    return row;
  }
  switch (s.state) {
    case 'unsupported':
      row.why = 'It can’t run on HO[LO]’s computer';
      row.end = { kind: 'text', text: 'Can’t run here' };
      row.note = { text: `${s.why}.` };
      break;
    case 'installing': {
      const fraction = s.total ? Math.min(1, s.done / s.total) : 0;
      row.end = { kind: 'progress', fraction, text: `${Math.floor(fraction * 100)}%` };
      row.note = { text: s.line };
      break;
    }
    case 'ready':
      row.end = { kind: 'text', text: 'Ready' };
      about.push(`${mb(s.bytes)} on HO[LO]’s computer.`);
      break;
    case 'absent': {
      const size = v.sizes ? mb(v.sizes.download) : 'about 700 MB';
      row.end = { kind: 'action', action: 'install', label: s.bytes ? 'Carry on' : 'Set up' };
      about.push(
        s.bytes
          ? `${mb(s.bytes)} of ${size} downloaded so far: Carry on fetches the rest.`
          : `Set up downloads ${v.sizes ? `about ${size}` : size} to HO[LO]’s computer, once.`,
      );
      if (v.error) row.note = { text: v.error, error: true };
      break;
    }
  }
  if (v.memory && v.memory < 3 * 1024 ** 3 && s.state !== 'unsupported')
    about.push(
      `HO[LO]’s computer has ${(v.memory / 1024 ** 3).toFixed(1)} GB of memory: the engine holds about 1 GB while it writes out words.`,
    );
  return row;
}

/** A service's line. */
function serviceRow(v: SpeechView, id: SpeechService): VoiceRow {
  const s = SERVICES[id];
  const key = v.keys[id]?.ends;
  return {
    id,
    name: s.name,
    chosen: v.engine === id,
    pickable: v.runner === 'here' && !!key,
    ...(key ? {} : { why: 'Add a key first' }),
    end: key ? { kind: 'text', text: `API key …${key}` } : { kind: 'action', action: 'add-key', label: 'Add a key' },
    about: [`${s.model}. ${s.does}`, `Sent to ${s.name}: ${s.sent.charAt(0).toLowerCase()}${s.sent.slice(1)}`],
    ...(key ? { key } : {}),
  };
}

/** The three lines, in order: HO[LO]'s own engine, OpenAI, ElevenLabs. */
export function voiceRows(v: SpeechView): VoiceRow[] {
  return [hostRow(v), serviceRow(v, 'openai'), serviceRow(v, 'elevenlabs')];
}
