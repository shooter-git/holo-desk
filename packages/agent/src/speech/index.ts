/**
 * Speech to text on HO[LO]'s computer (docs/agent.md, "Speech to text"): set up when the user asks,
 * run by the runner for each recording. @holo/agent/speech.
 */
export {
  CloudSpeechError,
  cloudTranscribe,
  engineName,
  SERVICE_MODELS,
  SERVICE_NAMES,
  SPEECH_SERVICES,
  type SpeechService,
  scribeHeard,
  wavSlice,
} from './cloud.ts';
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
export {
  heardPoorly,
  type QualityMelody,
  qualityWords,
  type TakeIssue,
  type TakeIssueKind,
  type TakeQuality,
  takeQuality,
  withLine,
  withMelodies,
} from './quality.ts';
export { type SpeechReport, speechRunner } from './runner.ts';
export type {
  Heard,
  PinnedFile,
  SpeechPins,
  SpeechPlatform,
  SpeechState,
  SpokenSegment,
  SpokenWord,
} from './types.ts';
export { type AskWords, type VoiceEngine, voiceWords, withBreaks } from './voice.ts';
export { engineWav } from './wav.ts';
