/**
 * Speech to text on HO[LO]'s computer (docs/agent.md, "Speech to text"): what's pinned, where it stands
 * on this computer, and what a recording's words come back as.
 */

/** A file to download: its exact address, size (bytes) and SHA-256. */
export interface PinnedFile {
  url: string;
  size: number;
  sha256: string;
}

/** A wheel of the engine's, and the files taken out of it: its path inside, and where it goes. */
export interface EngineWheel extends PinnedFile {
  take: { from: string; to: string }[];
}

/** A model's file, and its name in the model's folder. */
export interface ModelFile extends PinnedFile {
  to: string;
}

/** The platforms the engine has a build for: Node's platform and architecture. */
export type SpeechPlatform = 'linux-x64' | 'linux-arm64' | 'darwin-x64' | 'darwin-arm64' | 'win32-x64' | 'win32-arm64';

export interface SpeechPins {
  engine: {
    name: string;
    version: string;
    /** The program run, its name without `.exe`. */
    command: string;
    platforms: Record<SpeechPlatform, EngineWheel[]>;
  };
  model: { id: string; name: string; files: ModelFile[] };
}

/** Where speech to text stands on this computer. */
export type SpeechState =
  /** Nothing downloaded (or a download that stopped part way: `bytes` says how much is kept). */
  | { state: 'absent'; bytes: number }
  | { state: 'installing'; done: number; total: number; line: string }
  | { state: 'ready'; bytes: number }
  /** This computer can't run it: why, in a sentence. */
  | { state: 'unsupported'; why: string };

/** A stretch of speech in a recording and its words (seconds from the recording's start). */
export interface SpokenSegment {
  start: number;
  end: number;
  text: string;
}

/** A recording's words, as the engine heard them. */
export interface Heard {
  segments: SpokenSegment[];
  /** How long it took to write them out (ms), loading the model included. */
  ms: number;
}
