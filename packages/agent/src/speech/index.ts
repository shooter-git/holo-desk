/**
 * Speech to text on HO[LO]'s computer (docs/agent.md, "Speech to text"): set up when the user asks,
 * run by the runner for each recording. @holo/agent/speech.
 */
export { segmentsOf, speechArgs, speechThreads, speechTimeout, transcribe } from './engine.ts';
export {
  installSpeech,
  type Machine,
  removeSpeech,
  SpeechError,
  type SpeechFiles,
  speechDir,
  speechFiles,
  speechPlatform,
  speechSizes,
  speechState,
  thisMachine,
} from './install.ts';
export { PINS } from './pins.ts';
export { type SpeechReport, speechRunner } from './runner.ts';
export type { Heard, PinnedFile, SpeechPins, SpeechPlatform, SpeechState, SpokenSegment } from './types.ts';
export { engineWav } from './wav.ts';
