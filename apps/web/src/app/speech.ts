/**
 * Speech to text for voice requests, as Settings › Agent › Voice sees it (docs/agent.md, "Speech to text"):
 * where it stands on HO[LO]'s computer, what's chosen to write words out, and the asks: set HO[LO]'s own
 * engine up, stop that, remove it, choose, add or forget a service's key. Each through the agent's routes
 * with this device's token (`call`); the host relays to the runner on its computer.
 */
import { call } from './agent.ts';

export type SpeechService = 'openai' | 'elevenlabs';
export type SpeechEngine = 'host' | SpeechService;

/** Where HO[LO]'s own engine stands on its computer. */
export type SpeechState =
  | { state: 'absent'; bytes: number }
  | { state: 'installing'; done: number; total: number; line: string }
  | { state: 'ready'; bytes: number }
  | { state: 'unsupported'; why: string };

/** `GET /api/speech`. */
export interface SpeechView {
  engine: SpeechEngine;
  /** No runner with the key; one older than speech to text; or one that has it. */
  runner: 'none' | 'old' | 'here';
  /** null: the runner didn't say (it's away for a moment). */
  state: SpeechState | null;
  /** The last install's failure. */
  error?: string;
  engineInfo?: { name: string; version: string };
  model?: { id: string; name: string };
  sizes?: { download: number; disk: number };
  /** The host's memory (bytes). */
  memory?: number;
  platform?: string;
  /** The services a key is kept for, by its last four characters. */
  keys: Partial<Record<SpeechService, { ends: string }>>;
  keyError?: string;
  /** Whether a key may be handed to the runner from here. */
  keysWelcome: boolean;
}

export const loadSpeech = (): Promise<SpeechView> => call<SpeechView>('GET', '/api/speech');
export const chooseSpeech = (engine: SpeechEngine): Promise<SpeechView> =>
  call<SpeechView>('PUT', '/api/speech/engine', { engine });
export const installSpeech = (): Promise<SpeechView> => call<SpeechView>('POST', '/api/speech/install');
export const cancelSpeech = (): Promise<SpeechView> => call<SpeechView>('POST', '/api/speech/cancel');
export const removeSpeech = (): Promise<SpeechView> => call<SpeechView>('POST', '/api/speech/remove');
/** A service's key, handed to the host, which hands it to the runner: only its last four characters come back. */
export const addSpeechKey = async (service: SpeechService, key: string): Promise<undefined> => {
  await call('PUT', `/api/speech/keys/${service}`, { key });
};
export const removeSpeechKey = async (service: SpeechService): Promise<undefined> => {
  await call('DELETE', `/api/speech/keys/${service}`);
};
