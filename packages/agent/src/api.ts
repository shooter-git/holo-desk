/**
 * What the agent's tools can reach: the job-scoped endpoints `/api/agent/jobs/:job/*` (docs/agent.md),
 * and nothing else. The server checks the job token on each call, that the job is running, and that
 * its song is the one the requester has open.
 */
import { readFileSync } from 'node:fs';
import type { Scan, ScanSystem, SystemState } from '@holo/score';
import {
  type AudioFile,
  type AudioNotes,
  type AudioNotesMode,
  applyOps,
  freezeKey,
  freezeRefusal,
  type Op,
  type PartHint,
  type Project,
  type SampleMic,
} from '@holo/session';
import type { DrumKit } from './edits/drum-hits.ts';
import type { TempoReading } from './edits/match-recording.ts';
import type { Preset } from './edits/presets.ts';
import { describeSong } from './edits/tempo.ts';
import type { Block, Go } from './view.ts';

/** Where Play starts while the cycle is on: from the playhead (inside it), or always the cycle's start (its top). */
export type CycleFrom = 'playhead' | 'top';

/** What the requester's studio shows: the playhead, the selection, the cycle and the view. */
export interface StudioState {
  /** The playhead, in ticks. */
  playhead?: number;
  playing?: boolean;
  recording?: boolean;
  bpm?: number;
  /** The editor in front ("arrange", "piano roll", "score", "mixer"…). */
  view?: string;
  selection?: {
    track?: string | null;
    regions?: string[];
    notes?: number;
    from?: number;
    to?: number;
    /** The notes selected in the Audio Editor's Notes: the region, and each note's place in its notes (from 0). */
    audioNotes?: { region: string; notes: number[] };
    /** The notes selected in the Piano Roll (or the score): each region, and its notes' places in its notes (from 0). */
    noteRefs?: { region: string; notes: number[] }[];
  };
  /** `from`: where Play starts while it's on, in that studio ("top": the cycle's start every time; a device's setting). */
  cycle?: { on: boolean; start: number; end: number; from?: CycleFrom };
  /** The scan open in the Scan window, if one is. */
  scan?: string | null;
  /** Who the song is by, its album and its creation, in words (the library keeps them beside the song). */
  about?: string[];
  /** The studio is in the background or closed: the rest is what it showed as it went. */
  away?: boolean;
  [key: string]: unknown;
}

/** One of the studio's commands, as its bar lists it: "metronome", "Metronome". */
export interface StudioCommand {
  id: string;
  title: string;
}

/** What Capture would keep: the operations, how many notes play, the tracks and regions by name; or why there's nothing. */
export type Captured = { ops: Op[]; notes: number; tracks: string[]; regions: string[] } | { nothing: string };

/** A note the user played on a MIDI device (or sang, through pitch tracking). */
export interface PlayedNote {
  /** Song tick when played (null when the song wasn't playing). */
  tick: number | null;
  /** ms from the start of what's returned: a listen's start (its first part), or the stretch asked for. */
  time: number;
  pitch: number;
  velocity: number;
  /** Length in ms (null if still held). */
  length: number | null;
  port: string;
}

export interface PackInstrument {
  name: string;
  title: string;
  category: string;
  zones?: number;
  size?: number;
  kit?: boolean;
  mics?: SampleMic[];
  /** It plays a Performance part too, and how ("sus" a sustain): a Performance track is offered it as an articulation. */
  performance?: string;
}

/** A palette's ready-made sound, as a pack lists it (PackSound in @holo/session). */
export interface PackSoundInfo {
  name: string;
  family: string;
  note?: string;
  coming?: boolean;
  [key: string]: unknown;
}

/** An installed pack, as `GET /api/packs` lists it. */
export interface PackSummary {
  id: string;
  name: string;
  license?: string;
  credit?: string;
  bytes?: number;
  instruments: PackInstrument[];
  description?: string;
  requires?: string[];
  sounds?: PackSoundInfo[];
  /** Its impulse responses (a Convolution Reverb's or Shimmer's "ir": "pack/name"). */
  impulses?: { name: string; title?: string; seconds?: number | null }[];
}

/** A pack HO[LO] can install, as `GET /api/packs/available` lists it. */
export interface AvailablePack {
  id: string;
  name: string;
  license?: string;
  credit?: string;
  bytes?: number | null;
  files?: number;
  instruments: { name: string; title: string; category: string }[];
  description?: string;
  requires?: string[];
  sounds?: PackSoundInfo[];
  installed: boolean;
  current?: boolean;
}

export interface PacksAvailable {
  packs: AvailablePack[];
  offline?: boolean;
  error?: string;
}

/** An instrument's knobs and microphones (the parts of its map the tools need). */
export interface InstrumentInfo {
  pads?: unknown[];
  pitched?: boolean;
  mics?: SampleMic[];
  /** It plays through a built-in synth (Prism): that synth's patch, not a sampler's knobs. */
  synth?: string;
  [key: string]: unknown;
}

/** An attachment, as `GET …/attachments/:id` gives it. */
export interface Attachment {
  name: string;
  /** One of the types HO[LO] takes (apps/server/src/agent/attachments.ts). */
  type: string;
  /** Its size in bytes. */
  size?: number;
  /**
   * What the studio measured of it: a picture's {width, height}; a recording's {seconds, peak, bpm,
   * monophonic, notes?: [start s, length s, MIDI pitch, velocity][]}; a MIDI file's {ppq, bpm, meter,
   * tracks, notes: [tick, length, pitch, velocity, track][]} (null: nothing).
   */
  meta: unknown;
  /** base64: the file itself, for pictures (as the studio drew them: at most 2048 px), text, and MusicXML up to 1 MB. */
  data?: string;
}

export type PermissionKind =
  | 'install-pack'
  | 'send-creation'
  | 'remove-piece'
  | 'bounce'
  | 'stems'
  | 'stems-stacks'
  | 'render'
  | 'screen'
  | 'photo'
  | 'microphone';

/** One part of a listen (docs/agent.md: POST …/listen). */
export interface ListenPart {
  /** The notes this part hands out, their times in ms from the start of the whole listen: parts concatenate. */
  notes: PlayedNote[];
  /** The listen is over (quiet, Done, the last part, the job ending); not: ask for the next part soon. */
  done: boolean;
  /** Which part of its listen this was: 1 began a listen (the last one ended, or waited too long for this). */
  part: number;
  /** Notes heard but held over to a later part (a key was down as this one ended). */
  pending: number;
}

export interface Image {
  mime: string;
  /** base64 */
  data: string;
}

// Each area's types, and its parts of JobApi, httpJobApi, FakeJobApiOptions and fakeJobApi, go in its own
// labelled block, so the areas added side by side keep their lines apart.

// ---- measure ----

/**
 * What `measure` measures (docs/agent.md, "Measuring"); `notes` is a recording's notes found to edit
 * (`audio_notes`), `melody` a sung or played line's notes, to read as a melody (`import` as notes).
 */
export type MeasureWhat =
  | 'take'
  | 'mix'
  | 'tracks'
  | 'plugin'
  | 'meters'
  | 'file'
  | 'notes'
  | 'melody'
  | 'tempo'
  | 'depth'
  | 'check';

/** POST …/measure: ids and ticks (the tool turns names and positions into these). */
export interface MeasureBody {
  what: MeasureWhat;
  /** A track's id (take, tracks, notes); a track's, a bus's or "master" (plugin). */
  track?: string;
  region?: string;
  plugin?: string;
  from?: number;
  to?: number;
  /** take: "key", "none" or a reference track's id; tracks: a second track's id. */
  against?: string;
  /** take: the grid, in ticks. */
  grid?: number;
  /** take: "effects" renders it through its track's plugins and measures that; "recording" (the default) reads the files. */
  through?: 'recording' | 'effects';
  source?: 'render' | 'bounce' | 'finished';
  attachment?: string;
  /** melody: one of the song's audio files (aud_…), where it isn't an attachment (one the studio converted). */
  audio?: string;
  /** meters: how many seconds of play they cover (8 by default, up to 30); the studio waits until it has watched that much. */
  seconds?: number;
}

/** A measured note of a take (docs/agent.md): ticks (null off the timeline), seconds, MIDI pitches, cents, ms, dB. */
export interface TakeNoteMeasure {
  tick: number | null;
  end: number | null;
  at: number;
  length: number;
  pitch: number;
  target: number;
  cents: number;
  inKey?: boolean;
  ref?: number | null;
  drift: number;
  vibrato: [number, number] | null;
  grid: number | null;
  attack: boolean;
  db: number;
  peak: number;
  region: string | null;
}

/** One kind of section against the reference's own like section (the host's mixcheck.ts, CheckLike). */
export interface CheckLikeMeasure {
  name: string | null;
  from: number;
  to: number;
  lufs: number;
  at: number;
  ref: number;
  bands: number[];
  sides: number[];
  holds: number[];
  blanket: number;
}

/** The mix check (the host's mixcheck.ts). */
export interface CheckMeasure {
  kind: 'check';
  whole: boolean;
  from: number;
  to: number;
  loud: { name: string | null; from: number; to: number; lufs: number; shortTerm: number; psr: number };
  integrated: number;
  truePeak: number;
  finish: { lufs: number } | null;
  sections: { name: string | null; from: number; to: number; lufs: number }[];
  bands: number[];
  swing: number[];
  side: number | null;
  lowSide: number | null;
  monoLoss: number | null;
  phoneLost: number;
  distortion: { average: number; worst: { tick: number; db: number; phone: number; playing: string[] }[] };
  lead: { name: string; level: number; low: { tick: number; level: number } | null; tone: number[] } | null;
  reverb: number | null;
  shares: {
    id: string;
    name: string;
    bus: boolean;
    into: string | null;
    lufs: number | null;
    bands: number[];
    lowSwing: number;
  }[];
  reference: {
    name: string;
    integrated: number;
    loud: number;
    shortTerm: number;
    at: number;
    bands: number[];
    swing: number[];
    side: number | null;
    phoneLost: number;
    phoneBands: number[];
  } | null;
  like: {
    loud: CheckLikeMeasure;
    quiet: CheckLikeMeasure | null;
    every: (CheckLikeMeasure & { full: boolean })[];
  } | null;
  ducks: { name: string; most: number; tick: number; plugins: string[] }[];
  phase: { name: string; ripple: number; plugins: string[] }[];
  moves: {
    id: string;
    name: string;
    gain: number;
    eq: { type: 'low shelf' | 'bell' | 'high shelf'; freq: number; q: number; gain: number }[];
  }[];
  after: number | null;
  sum: number;
  errors: string[];
}

export interface TakeMeasure {
  kind: 'take';
  track: string | null;
  name: string;
  /** Measured as it comes out of its track's plugins (rendered): which they were, and what the render reported. */
  through?: { plugins: { id: string; name: string; bypass: boolean }[]; errors: string[] };
  unplayable?: UnplayableMeasure;
  /**
   * Where its regions' notes are edited: the clicks the edits make (a burst of high frequencies, `size`
   * dB over the recording's there, or the level jumping by `size` of itself), at `tick` (`at` seconds).
   */
  clicks?: { region: string; tick: number; at: number; kind: 'burst' | 'jump'; size: number; level: number }[];
  regions: string[];
  seconds: number;
  against: { kind: 'key'; keys: string[] } | { kind: 'track'; track: string } | { kind: 'none' };
  grid: number;
  notes: TakeNoteMeasure[];
  phrases: {
    tick: number | null;
    end: number | null;
    at: number;
    length: number;
    notes: number;
    db: number;
    peak: number;
  }[];
  summary: {
    notes: number;
    meanAbs: number;
    bias: number;
    within10: number;
    within25: number;
    sharp: number;
    flat: number;
    timing: { mean: number; spread: number; late: number; early: number } | null;
    vibrato: { notes: number; rate: number; depth: number } | null;
    drifting: number;
  };
}

/** What of the song plays a HO[LO] Pack that isn't installed here: silent in a render, as in the studio. */
export interface UnplayableMeasure {
  tracks: { id: string; name: string; pack: string }[];
  /** Plugins whose kit or response is in such a pack: left out. */
  plugins: { id: string; name: string; channel: string; pack: string }[];
}

/** Loudness (LUFS, LU), peaks (dBTP, dBFS) and samples at full scale; null where silent. */
export interface LoudnessMeasure {
  seconds: number;
  integrated: number | null;
  momentaryMax: number | null;
  shortTermMax: number | null;
  range: number | null;
  truePeak: number | null;
  samplePeak: number | null;
  over: number;
  overRuns: number;
}

/** A burst in a recording: where (s in, and on the timeline), how long, its band's level (dBFS) and how far over the body (dB). */
export interface BurstMeasure {
  at: number;
  length: number;
  level: number;
  over: number;
  tick: number;
}

/** One octave band's stereo picture: correlation (−1…1), the side against the middle (dB) and what mono does to it (dB). */
export interface StereoBandMeasure {
  correlation: number | null;
  side: number | null;
  mono: number | null;
}

/** A stereo picture: correlation (−1…1), the side against the middle (dB), right against left (dB) and mono's loss (LU). */
export interface StereoMeasure {
  correlation: number | null;
  side: number | null;
  balance: number | null;
  monoLoss: number | null;
  octaves: StereoBandMeasure[];
  /** Below 250 Hz, the 3 s whose sides are least alike: seconds in, and where on the timeline. */
  lowWorst: { at: number; length: number; correlation: number; tick?: number | null; end?: number | null } | null;
}

export interface MixMeasure {
  kind: 'mix';
  source: 'render' | 'bounce' | 'file';
  name?: string;
  /** A bounce: when it was made, and whether the song changed after. */
  made?: string;
  stale?: boolean;
  tick: number | null;
  end: number | null;
  loudness: LoudnessMeasure;
  sections: {
    name: string | null;
    tick: number | null;
    end: number | null;
    at: number;
    length: number;
    lufs: number | null;
    shortTermMax: number | null;
  }[];
  /** Octave bands 31.5 Hz to 16 kHz (dB). */
  octaves: (number | null)[];
  tilt: number | null;
  /** Its stereo picture; null for one channel (missing from an older HO[LO]'s answer). */
  stereo?: StereoMeasure | null;
  /** Finished as its bounces are: the finish's loudness and ceiling. */
  finished?: { lufs: number; ceiling: number };
  /** What's left of it through the studio's Listen stand-ins: loudness against the full mix (LU), its lows (dB). */
  devices?: { mode: string; lufs: number | null; lows: number | null }[];
  /** Compared with a reference recording. */
  reference?: ReferenceMeasure;
  errors: string[];
  unplayable?: UnplayableMeasure;
}

/** The mix against a reference: its loudness and stereo picture, and the balance at the same loudness. */
export interface ReferenceMeasure {
  name: string;
  loudness: LoudnessMeasure;
  stereo: StereoMeasure | null;
  /** Third-octave bands 25 Hz to 16 kHz: the mix against the reference at the same loudness (dB). */
  balance: (number | null)[];
  /** The same by range (sub, bass, low mids, mids, upper mids, highs, air). */
  ranges: { name: string; db: number | null }[];
  /** One channel, read as the same on both sides. */
  mono: boolean;
}

export interface TracksMeasure {
  kind: 'tracks';
  tick: number;
  end: number;
  tracks: {
    id: string;
    name: string;
    output: string;
    muted: boolean;
    silent: boolean;
    lufs: number | null;
    peak: number | null;
    truePeak: number | null;
    octaves: (number | null)[];
    /** Third-octave bands 25 Hz to 20 kHz (dB), for one track. */
    thirds?: (number | null)[];
    /** Its stereo picture as it reaches the master; by octave band for one track. */
    stereo?: (Omit<StereoMeasure, 'octaves' | 'lowWorst'> & { octaves?: StereoBandMeasure[] }) | null;
    /** What's left of it on a phone's speaker (the studio's Listen stand-in), against itself (LU). */
    phone?: number | null;
    /** One track: narrow peaks that stay put (Hz, dB over the neighbours, Q, share of the time, a note's harmonic). */
    resonances?: { hz: number; height: number; q: number; share: number; harmonicOf?: number }[];
    /** One audio track: its esses (5–10 kHz bursts) and plosives (bursts under 150 Hz), where. */
    esses?: BurstMeasure[];
    plosives?: BurstMeasure[];
    essLevel?: number | null;
    source?: { lufs: number | null; peak: number | null } | null;
    /** It plays this pack, which isn't installed here: silent, not rendered. */
    missing?: string;
  }[];
  masking: { a: string; b: string; bands: { hz: number; overlap: number; diff: number }[] } | null;
  errors: string[];
  unplayable?: UnplayableMeasure;
}

export interface PluginMeasure {
  kind: 'plugin';
  channel: string;
  plugin: { id: string; type: string; name: string; bypass: boolean };
  method: 'response' | 'signal' | 'match';
  /** A Parametric EQ matched to a reference: the bands, how far from it before and after (dB), its parameters (all, half). */
  match?: {
    reference: string;
    tick: number;
    end: number;
    bands: { kind: 'lowshelf' | 'peak' | 'highshelf'; freq: number; q: number; gain: number }[];
    before: number;
    after: number;
    full: Record<string, number>;
    half: Record<string, number>;
  };
  response?: {
    thirds: (number | null)[];
    /** A width's or a mid/side EQ's gain on the side (what differs between left and right). */
    side?: (number | null)[];
    latency: number;
    decay?: number | null;
    predelay?: number | null;
    echoes?: [number, number][];
  };
  signal?: {
    tick: number;
    end: number;
    in: { lufs: number | null; peak: number | null };
    out: { lufs: number | null; peak: number | null };
    octavesIn: (number | null)[];
    octavesOut: (number | null)[];
    gr: { active: number; median: number; p90: number; max: number } | null;
  };
  errors: string[];
  unplayable?: UnplayableMeasure;
}

export interface MetersMeasure {
  kind: 'meters';
  playing: boolean;
  /** Seconds of play watched, and the seconds `peak` and `gr` cover (the last of play). */
  seconds: number;
  covered: number;
  channels: {
    id: string;
    peak: [number | null, number | null];
    max: [number | null, number | null];
    gr: number | null;
    grMax: number | null;
    clipped: boolean;
  }[];
}

/** A recording's notes as the studio's Notes view finds them (`what: 'notes'`): by its file, whatever the song's revision. */
export interface NotesMeasure {
  kind: 'notes';
  file: string;
  name: string;
  seconds: number;
  notes: AudioNotes;
  /** Each note's drift (cents its held part moves) and vibrato ([Hz, ±cents]) as sung, by index (null: no pitch). */
  shapes: ({ drift: number; vibrato: [number, number] | null } | null)[];
  /** Each note's level as recorded, dB of full scale, by index (null: nothing to read; missing from an older HO[LO]). */
  levels?: (number | null)[];
  /** What kind of recording it looks like: notes are found as one line's for now (a chord's strongest). */
  looks: AudioNotesMode;
}

/**
 * A sung or played line's notes as the studio's note detection finds them (`melody`): seconds into the
 * recording and how long, the pitch with its cents (null: a breath), the consonant before its beat, and
 * how loud (dBFS). @holo/score's `readMelody` reads them as a melody.
 */
export interface MelodyMeasure {
  kind: 'melody';
  name: string;
  seconds: number;
  notes: { t: number; d: number; p: number | null; u?: number; db?: number }[];
  looks: AudioNotesMode;
  /**
   * How clearly it was heard (@holo/agent/speech's `TakeQuality`): `words` says what was heard poorly
   * (quiet, noisy, a rumble, the microphone cutting out, few notes), empty when it was heard clearly.
   * Missing from an older HO[LO].
   */
  quality?: { issues: { kind: string; text: string }[]; words: string };
}

/** What a recording says of its tempo, bars, key and tuning, to match a song to (`tempo`). */
export interface TempoMeasure extends TempoReading {
  kind: 'tempo';
  name: string;
}

/** Where each track sits front to back: dry against what its sends add (LU), its top end and attacks, and the spaces reached. */
export interface DepthMeasure {
  kind: 'depth';
  tick: number;
  end: number;
  tracks: {
    id: string;
    name: string;
    silent: boolean;
    missing?: string;
    sends: string[];
    lufs: number | null;
    wet: number | null;
    top: number | null;
    plr: number | null;
    inserts: string[];
  }[];
  spaces: {
    bus: string;
    plugin: string;
    name: string;
    decay?: number | null;
    predelay?: number | null;
    echoes?: [number, number][];
  }[];
  reacting: string[];
  errors: string[];
  unplayable?: UnplayableMeasure;
}

export type MeasureResult =
  | TakeMeasure
  | MixMeasure
  | TracksMeasure
  | PluginMeasure
  | MetersMeasure
  | NotesMeasure
  | MelodyMeasure
  | TempoMeasure
  | DepthMeasure
  | CheckMeasure;

/** A measurement's answer: its result, or (not done within 40 s) how far it has got and about how many seconds are left. */
export type MeasureAnswer =
  | { done: true; task: string; result: MeasureResult; cached?: boolean }
  | { done: false; task: string; progress: number; eta: number | null; stage: string };

// ---- the user's other songs ----

/** One of the user's songs, as the library lists them (newest first). */
export interface SongListing {
  id: string;
  title: string;
  modified: string;
  artist?: string | null;
  album?: string | null;
  creation?: string | null;
  piece?: string | null;
  creationId?: string | null;
  /** The song these tools work on. */
  here?: boolean;
}

/** What of another song can be reached: read and measured, never changed. */
export type OtherSong = Pick<JobApi, 'song' | 'describe' | 'measure' | 'measureTask'>;

/** One reading of a song's level: integrated loudness and its loudest 3 s (LUFS), range (LU), true peak (dBTP). */
export interface Level {
  lufs: number | null;
  loudest: number | null;
  range: number | null;
  peak: number | null;
}

/** A song's levels as the host keeps them (GET …/levels): as it plays, and as its bounces are. */
export interface LevelRow {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  creation: string | null;
  finish: { lufs: number; ceiling: number } | null;
  levels: { measured: string; seconds: number; played: Level; bounced: Level | null; silent: string[] } | null;
  /** Changed since it was measured. */
  stale: boolean;
  state: 'waiting' | 'measuring' | null;
  progress?: number;
  eta?: number | null;
  error?: string;
}

/** A measuring call waits up to 40 s on the server: the client gives it 50 (a harness cuts a call at 60). */
const MEASURE_TIMEOUT_MS = 50_000;

// ---- import ----

/**
 * What `POST …/import` brings in of an attachment: a recording as one of the song's audio files (kept
 * as WAV), or a MIDI or MusicXML file as a song of its own, to merge; or not done yet (the studio is
 * still converting it: the same call again waits on).
 */
export type ImportAnswer =
  | { done: true; kind: 'audio'; how: 'copied' | 'converted' | 'studio'; file: AudioFile }
  | {
      done: true;
      kind: 'notes';
      format: 'midi' | 'musicxml';
      name: string;
      song: Project;
      warnings: string[];
      /** What the file says of each part's sound, beside the song's tracks (for import's instrument choice). */
      parts?: PartHint[];
    }
  | { done: false; line: string };

// ---- a new song ----

/** A new song started, and the rest of the request handed on to it (`POST …/new-song`). */
export interface NewSongAnswer {
  project: string;
  title: string;
  /** The request started on it. */
  job: string;
  /** Whether the requester's studio opened it (it runs all the same when the studio is away). */
  opened: boolean;
}

// ---- details ----

/** Who a song is by and its album, as the library keeps them beside the song (null: none). */
// ---- freeze ----

/** A track's freeze as the host has it: frozen to its render, waiting its turn, rendering (how far), or failed (why). */
export interface FreezeState {
  track: string;
  /** The host's job: what `freezeJobs` follows. */
  job: string;
  state: 'frozen' | 'waiting' | 'rendering' | 'failed';
  line?: string;
  error?: string;
}

/** What freezing answers: each track's freeze, waited for up to about 40 s, and the tracks that can't be, with why. */
export interface FreezeAnswer {
  freezes: FreezeState[];
  refused: { track: string; error: string }[];
}

export interface SongDetails {
  artist: string | null;
  album: string | null;
}

/**
 * A computer linked to the studio (`holo link` there, approved in Settings › Other devices): whether it's
 * connected, the experiences it offers (as it last offered them, the pieces each has), and its last Send.
 */
export interface LinkedComputer {
  id: string;
  name: string;
  connected: boolean;
  /** When it was last seen (ms since the epoch), or null. */
  seen: number | null;
  creations: {
    id: string;
    name: string;
    title: string;
    layout: 'public' | 'private';
    pieces?: string[];
    /** Whether it's shared now: its computer connected or away, or (its computer linked still) why it isn't. */
    state?: 'connected' | 'offline' | 'stopped' | 'missing' | 'left';
    /** Sends waiting to go into it. */
    waiting?: number;
  }[];
  lastSend: { piece: string; creation: string; at: number; commit: string | null } | null;
}

/** A plugin installed on a computer an open studio reaches (its HO[LO] Engine's), as the agent sees it. */
export interface InstalledPlugin {
  format: string;
  uid: string;
  name: string;
  vendor: string;
  version: string;
  /** instrument, effect, midi (or a kind a format module adds). */
  kind: string;
  category?: string;
}

/** The computers with installed plugins, and what's on each. */
export interface InstalledPlugins {
  hosts: {
    host: { id: string; name: string; platform: string };
    /** Whether plugins' windows open there (a desktop). */
    windows: boolean;
    /** The studio that reaches it. */
    studio: string;
    plugins: InstalledPlugin[];
  }[];
}

/** A plugin's sound kept under a name (data/plugin-sounds), to use in any song. */
export interface PluginSound {
  id: string;
  name: string;
  format: string;
  uid: string;
  plugin: string;
  saved: string;
  bytes: number;
}

/** What's known of one plugin, written by the user or the agent (data/plugin-profiles). */
export interface PluginProfile {
  format: string;
  uid: string;
  name?: string;
  macros?: Record<string, string>;
  outputs?: Record<string, string>;
  realtime?: boolean;
  notes?: string;
}

/** A plugin by its format and id. */
export interface PluginRef {
  format: string;
  uid: string;
}

/** One thing asked of one of the song's installed plugins (HO[LO] Engine's ops, and `status`). */
export interface PluginCommand {
  /** t:<track id> for a track's plugin instrument, or an insert's or MIDI effect's id. */
  key: string;
  op:
    | 'params'
    | 'set'
    | 'text'
    | 'open'
    | 'close'
    | 'front'
    | 'pin'
    | 'look'
    | 'input'
    | 'restart'
    | 'state'
    | 'status';
  args?: Record<string, unknown>;
}

export interface JobApi {
  /** GET …/song: the song, as the studio last saved or sent it. */
  song(): Promise<Project>;
  /** GET …/describe: the song as text (describeSong). */
  describe(): Promise<{ text: string }>;
  /** GET …/state */
  state(): Promise<StudioState>;
  /**
   * POST …/ops: one batch of changes for the requester's studio, merged into the job's undo step (saved
   * on the host while that studio is away, for it to pick up as that step).
   */
  ops(ops: Op[], label: string, batch: string): Promise<{ ok: boolean; revision?: number }>;
  /**
   * POST …/transport; `bar` is a bar number. "cycleFrom" says where Play starts while the cycle is on,
   * in the requester's studio (`from`): that device's setting, not the song's.
   */
  transport(
    body: { action: 'play' | 'stop' | 'locate'; bar?: number } | { action: 'cycleFrom'; from: CycleFrom },
  ): Promise<{ ok: boolean }>;
  /** POST …/audition: MIDI events [delay ms, status, data1, data2] played now, not recorded. */
  audition(body: { track?: string; events: [number, number, number, number][] }): Promise<{ ok: boolean }>;
  /**
   * POST …/listen: one part of a listen to what the user plays (at most 45 s: a harness cuts a tool call
   * at 60 s), until quiet, Done, or maxMs. `last`: the listen ends with this part.
   */
  listen(body: { maxMs: number; quietMs: number; last?: boolean }): Promise<ListenPart>;
  /** GET …/played?seconds=: what was just played (at most 60 s back). */
  played(seconds: number): Promise<{ notes: PlayedNote[] }>;
  /**
   * POST …/capture: what was just played as the operations that would keep it (regions on the tracks
   * that sounded it), not applied: the caller applies them. The studio forgets the phrase as it answers.
   */
  capture(): Promise<Captured>;
  /** POST …/compare: the song before the job, then as it is now, over bars `from` to `to` (bar numbers, `to` not played). */
  compare(body: { from: number; to: number }): Promise<{ ok: boolean }>;
  /** GET …/packs */
  packs(): Promise<PackSummary[]>;
  /** GET …/presets: your own presets, sounds and chains, kept on the host (edits/presets.ts). */
  presets(): Promise<Preset[]>;
  /** GET …/packs/available */
  packsAvailable(): Promise<PacksAvailable>;
  /** GET …/plugins/installed: the computers with installed plugins open studios reach, and what's on each. */
  installedPlugins(query?: { search?: string; kind?: string }): Promise<InstalledPlugins>;
  /** POST …/plugins/command: one thing asked of one of the song's installed plugins, where it plays. */
  pluginCommand(body: PluginCommand): Promise<{ result?: Record<string, unknown> }>;
  /** GET …/plugin-sounds: a plugin's named sounds. */
  pluginSounds(plugin: PluginRef): Promise<{ sounds: PluginSound[] }>;
  /** POST …/plugin-sounds: the song's state file kept as a sound, under a name. */
  keepSound(body: { file: string; name: string }): Promise<PluginSound>;
  /** POST …/plugin-sounds/:id/use: a sound copied into the song: the state file it is there. */
  useSound(plugin: PluginRef, id: string): Promise<{ file: string; sha256: string; bytes: number }>;
  /** GET / PUT …/plugin-profiles: what's known of a plugin. */
  pluginProfile(plugin: PluginRef): Promise<{ profile: PluginProfile | null }>;
  setPluginProfile(
    plugin: PluginRef,
    profile: Omit<PluginProfile, 'format' | 'uid'>,
  ): Promise<{ profile: PluginProfile }>;
  /** GET …/links: the computers linked to the studio, as anyone may see them (read only). */
  links(): Promise<{ links: LinkedComputer[] }>;
  /** GET …/instruments/:pack/:name */
  instrument(pack: string, name: string): Promise<InstrumentInfo>;
  /**
   * GET …/files/:file/hits: where one of the song's recordings has its hits (seconds), for a
   * Sampler's slices. `sensitivity` 0-100; `from` and `to` (seconds) keep to a stretch of it.
   */
  hits(
    file: string,
    opts?: { sensitivity?: number; from?: number; to?: number },
  ): Promise<{ seconds: number; hits: number[] }>;
  /**
   * GET …/drum-hits: where a Drum Replacer (`plugin`, on the audio track `track`) hears hits in the
   * track's recordings as it plays them, found on the host as the studio's Hits to MIDI finds them:
   * each [tick of the song as played, velocity 1–127], in the song's order; and the kit it plays.
   */
  drumHits(track: string, plugin: string): Promise<{ hits: [number, number][]; kit: DrumKit }>;
  /** GET …/scans/:id */
  scan(id: string): Promise<Scan>;
  /** GET …/scans/:id/strip/:page/:system: a system's strip, as an image. */
  scanStrip(id: string, page: number, system: number): Promise<Image>;
  /** PATCH …/scans/:id/systems/:page/:system */
  scanSystem(
    id: string,
    page: number,
    system: number,
    body: { state?: SystemState; written?: [number, number]; flags?: string[] },
  ): Promise<ScanSystem>;
  /** GET …/attachments/:id */
  attachment(id: string): Promise<Attachment>;
  /** POST …/progress: a line (≤ 200 characters) under the bar while the agent works. */
  progress(line: string): Promise<{ ok: boolean }>;
  /** POST …/permission: the job waits for the user's click when the turn ends. */
  permission(body: { kind: PermissionKind; detail: string; pack?: string; format?: 'wav' | 'flac' }): Promise<{
    ok: boolean;
  }>;
  /** POST …/handoff: a brief (≤ 4000 characters) for the user's own harness. */
  handoff(brief: string): Promise<{ ok: boolean }>;
  /**
   * POST …/finish: the undo step's label (≤ 80), the reply under the bar (≤ 600), and what it shows
   * under it (`view`, resolved: view.ts), where the studio goes as it arrives (`go`), and a few of the
   * view's controls again for a phone's tray (`dock`, only with a view).
   */
  finish(label: string, reply: string, view?: Block[], go?: Go, dock?: Block[]): Promise<{ ok: boolean }>;
  /** POST …/version: the song as it is now kept as a version with this name, for the reply's view; its revision. */
  version(name: string): Promise<{ ok: boolean; revision: number }>;
  /** GET …/commands: the commands the requester's studio can run now (the bar's), by id, with their titles. */
  commands(): Promise<{ commands: StudioCommand[] }>;

  // ---- measure ----
  /** POST …/measure: waits up to 40 s; not done, the same body again joins it (or GET …/measure/:task). */
  measure(body: MeasureBody): Promise<MeasureAnswer>;
  /** GET …/measure/:task: a measurement under way, waited for up to 40 s. */
  measureTask(task: string): Promise<MeasureAnswer>;

  // ---- the user's other songs ----
  /** GET …/songs: every song in the library, newest first. */
  songs(): Promise<SongListing[]>;
  /** …/songs/:id/…: another song, to read and measure. */
  other(id: string): OtherSong;
  /** GET …/levels: songs' loudness as last measured (an album's levels). */
  levels(songs: string[]): Promise<LevelRow[]>;
  /** POST …/levels: those never measured or changed since are measured, in the background; waits up to 40 s for them. */
  measureLevels(songs: string[]): Promise<LevelRow[]>;
  /** POST …/songs/:id/request: a request of its own on another song, with its own undo there. */
  requestIn(id: string, request: string): Promise<{ project: string; title: string; job: string }>;

  // ---- import ----
  /** POST …/import: an attachment brought into the song's files (a recording) or read as a song (MIDI, MusicXML). */
  importAttachment(attachment: string): Promise<ImportAnswer>;

  // ---- details ----
  /**
   * PUT …/details: who the song is by and its album (each one given is set, null clears it). Outside
   * undo; refused (400) for a creation's song.
   */
  details(body: { artist?: string | null; album?: string | null }): Promise<{ ok: boolean } & SongDetails>;

  // ---- a new song ----
  /**
   * POST …/new-song: an empty song titled so, the request's attachments (or those named) copied to it,
   * opened in the requester's studio, and `request` started there as a request of its own.
   */
  newSong(body: { title: string; request: string; attachments?: string[] }): Promise<NewSongAnswer>;

  // ---- freeze ----
  /**
   * POST …/freeze: tracks (by id) or a stack's, each rendered on the host and frozen to its render (one
   * undo step each), waited for up to about 40 s. Refused (with why, and `refused`) when none can be.
   */
  freeze(body: { tracks: string[] } | { stack: string }): Promise<FreezeAnswer>;
  /** GET …/freeze?jobs=…: those freezes waited for again, up to about 40 s. */
  freezeJobs(jobs: string[]): Promise<FreezeAnswer>;
}

/** A hits call's options as a query (none: nothing). */
/** A plugin as a query (…/plugin-sounds, …/plugin-profiles). */
export function pluginRefQuery(p: PluginRef): string {
  return `?${new URLSearchParams({ format: p.format, uid: p.uid }).toString()}`;
}

/** The query of …/plugins/installed. */
export function pluginQuery(q: { search?: string; kind?: string }): string {
  const p = new URLSearchParams();
  if (q.search) p.set('search', q.search);
  if (q.kind) p.set('kind', q.kind);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function hitsQuery(opts: { sensitivity?: number; from?: number; to?: number }): string {
  const parts = (['sensitivity', 'from', 'to'] as const)
    .filter((k) => typeof opts[k] === 'number' && Number.isFinite(opts[k]))
    .map((k) => `${k}=${opts[k]}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** An answer from HO[LO] that wasn't OK: its own `error` message, and the status. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** How long a call may take before it's given up: the studio has 60 s to apply ops; a part of a listen up to 45 s. */
const TIMEOUT_MS = 30_000;
const OPS_TIMEOUT_MS = 75_000;
const LISTEN_MAX_MS = 45_000;

/**
 * The job API over HTTP. The token is read once from its file (it's never in argv or the
 * environment) and only ever sent in the Authorization header.
 */
export function httpJobApi(base: string, job: string, tokenFile: string): JobApi {
  const token = readFileSync(tokenFile, 'utf8').trim();
  if (!token) throw new Error(`The job token file ${tokenFile} is empty`);
  const root = `${base.replace(/\/$/, '')}/api/agent/jobs/${encodeURIComponent(job)}`;

  async function request(method: string, path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
        throw new ApiError(504, `HO[LO] didn't answer within ${Math.round(timeout / 1000)} s`);
      throw new ApiError(503, `HO[LO] isn't answering at ${base}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // plain text
      }
      if (res.status === 403 && !message) message = 'This job has ended, or its song is no longer open';
      throw new ApiError(res.status, message || `${res.status} ${res.statusText}`);
    }
    return res;
  }

  async function json<T>(method: string, path: string, body?: unknown, timeout?: number): Promise<T> {
    const res = await request(method, path, body, timeout);
    return (await res.json()) as T;
  }

  const seg = encodeURIComponent;
  return {
    song: () => json('GET', '/song'),
    describe: () => json('GET', '/describe'),
    state: () => json('GET', '/state'),
    ops: (ops, label, batch) => json('POST', '/ops', { ops, label, batch }, OPS_TIMEOUT_MS),
    transport: (body) => json('POST', '/transport', body),
    audition: (body) => json('POST', '/audition', body),
    listen: (body) => json('POST', '/listen', body, Math.min(LISTEN_MAX_MS, body.maxMs) + 10_000),
    played: (seconds) => json('GET', `/played?seconds=${seconds}`),
    capture: () => json('POST', '/capture', {}),
    compare: (body) => json('POST', '/compare', body),
    packs: () => json('GET', '/packs'),
    presets: () => json('GET', '/presets'),
    packsAvailable: () => json('GET', '/packs/available'),
    links: () => json('GET', '/links'),
    installedPlugins: (query = {}) => json('GET', `/plugins/installed${pluginQuery(query)}`),
    pluginCommand: (body) => json('POST', '/plugins/command', body, 70_000),
    pluginSounds: (p) => json('GET', `/plugin-sounds${pluginRefQuery(p)}`),
    keepSound: (body) => json('POST', '/plugin-sounds', body),
    useSound: (p, id) => json('POST', `/plugin-sounds/${seg(id)}/use${pluginRefQuery(p)}`, {}),
    pluginProfile: (p) => json('GET', `/plugin-profiles${pluginRefQuery(p)}`),
    setPluginProfile: (p, profile) => json('PUT', `/plugin-profiles${pluginRefQuery(p)}`, profile),
    instrument: (pack, name) => json('GET', `/instruments/${seg(pack)}/${seg(name)}`),
    hits: (file, opts = {}) => json('GET', `/files/${seg(file)}/hits${hitsQuery(opts)}`),
    drumHits: (track, plugin) =>
      json('GET', `/drum-hits?track=${encodeURIComponent(track)}&plugin=${encodeURIComponent(plugin)}`),
    scan: (id) => json('GET', `/scans/${seg(id)}`),
    async scanStrip(id, page, system) {
      const res = await request('GET', `/scans/${seg(id)}/strip/${page}/${system}`);
      const mime = (res.headers.get('content-type') ?? 'image/png').split(';')[0]?.trim() || 'image/png';
      return { mime, data: Buffer.from(await res.arrayBuffer()).toString('base64') };
    },
    scanSystem: (id, page, system, body) => json('PATCH', `/scans/${seg(id)}/systems/${page}/${system}`, body),
    attachment: (id) => json('GET', `/attachments/${seg(id)}`),
    progress: (line) => json('POST', '/progress', { line: line.slice(0, 200) }),
    permission: (body) => json('POST', '/permission', body),
    handoff: (brief) => json('POST', '/handoff', { brief }),
    finish: (label, reply, view, go, dock) =>
      json('POST', '/finish', {
        label,
        reply,
        ...(view ? { view } : {}),
        ...(go ? { go } : {}),
        ...(dock ? { dock } : {}),
      }),
    version: (name) => json('POST', '/version', { name }),
    commands: () => json('GET', '/commands'),

    // ---- measure ----
    measure: (body) => json('POST', '/measure', body, MEASURE_TIMEOUT_MS),
    measureTask: (task) => json('GET', `/measure/${seg(task)}`, undefined, MEASURE_TIMEOUT_MS),

    // ---- the user's other songs ----
    songs: async () => (await json<{ songs: SongListing[] }>('GET', '/songs')).songs,
    other: (id) => ({
      song: () => json('GET', `/songs/${seg(id)}/song`),
      describe: () => json('GET', `/songs/${seg(id)}/describe`),
      measure: (body) => json('POST', `/songs/${seg(id)}/measure`, body, MEASURE_TIMEOUT_MS),
      measureTask: (task) => json('GET', `/songs/${seg(id)}/measure/${seg(task)}`, undefined, MEASURE_TIMEOUT_MS),
    }),
    levels: async (songs) =>
      (await json<{ rows: LevelRow[] }>('GET', `/levels?songs=${songs.map(seg).join(',')}`)).rows,
    measureLevels: async (songs) =>
      (await json<{ rows: LevelRow[] }>('POST', '/levels', { songs }, MEASURE_TIMEOUT_MS)).rows,
    requestIn: (id, request) => json('POST', `/songs/${seg(id)}/request`, { request }),

    // ---- import ----
    // (the server takes at most about 40 s, then says it isn't done; a harness cuts a call at 60)
    importAttachment: (attachment) => json('POST', '/import', { attachment }, 50_000),

    // ---- details ----
    details: (body) => json('PUT', '/details', body),

    // ---- a new song ----
    // (the studio has up to 15 s to open it)
    newSong: (body) => json('POST', '/new-song', body, 30_000),

    // ---- freeze ----
    freeze: (body) => json('POST', '/freeze', body, MEASURE_TIMEOUT_MS),
    freezeJobs: (jobs) => json('GET', `/freeze?jobs=${jobs.map(seg).join(',')}`, undefined, MEASURE_TIMEOUT_MS),
  };
}

// ---- a stand-in for tests ----

export interface FakeJobApiOptions {
  state?: StudioState;
  packs?: PackSummary[];
  /** Your presets on the host (none when left out). */
  presets?: Preset[];
  available?: PacksAvailable;
  instruments?: Record<string, InstrumentInfo>;
  /** The computers linked to the studio (none when left out). */
  links?: LinkedComputer[];
  /** Installed plugins on the computers open studios reach (none when left out). */
  installed?: InstalledPlugins;
  /** Plugins' named sounds, and the plugin a sound kept is of. */
  sounds?: PluginSound[];
  soundOf?: PluginRef;
  /** Plugins' profiles, by "format|uid". */
  profiles?: Record<string, PluginProfile>;
  /** What each plugin op answers (an Error: it fails with it). */
  pluginAnswers?: Partial<Record<PluginCommand['op'], Record<string, unknown> | Error>>;
  /** Where each recording's hits are, by file id. */
  hits?: Record<string, { seconds: number; hits: number[] }>;
  /** Where a Drum Replacer hears hits, by "track id/plugin id". */
  drumHits?: Record<string, { hits: [number, number][]; kit: DrumKit }>;
  scans?: Record<string, Scan>;
  strips?: Record<string, Image>;
  played?: PlayedNote[];
  /** What Capture gives (nothing played, when left out). */
  captured?: Captured;
  /** What listening hears: each part, in turn (the last given again once they run out). */
  heard?: PlayedNote[] | ListenPart[];
  attachments?: Record<string, Attachment>;

  // ---- measure ----
  /** What measuring answers, by what's measured: one answer, or several in turn (the last again once they run out). */
  measured?: Partial<Record<MeasureWhat, MeasureAnswer | MeasureAnswer[]>>;

  // ---- the user's other songs ----
  /** The library beside the song itself: each one's document, and how the library files it. */
  others?: { project: Project; about?: Partial<SongListing>; measured?: FakeJobApiOptions['measured'] }[];
  /** How the library files the song itself. */
  filed?: Partial<SongListing>;
  /** Songs' levels, by id (never measured when left out). */
  levels?: Record<string, Partial<LevelRow>>;

  // ---- import ----
  /** What importing each attachment brings: an answer, or one a call at a time (the last given again). */
  imports?: Record<string, ImportAnswer | ImportAnswer[]>;

  // ---- details ----
  /** Who the song is by and its album at first; `refuse`: the 400 a creation's song gets. */
  details?: Partial<SongDetails> & { refuse?: string };

  // ---- a new song ----
  /** What starting a new song answers (a made-up song, opened, when left out); `refuse`: a 400 instead. */
  newSong?: Partial<NewSongAnswer> & { refuse?: string };

  // ---- the reply's view ----
  /** The commands the studio offers (a few of the bar's when left out). */
  commands?: StudioCommand[];

  // ---- freeze ----
  /**
   * How freezing goes: 'frozen' (the default: each track frozen at once, to a made-up render), or
   * 'rendering' (still under way when the call answers; a `freezeJobs` call then finds it frozen).
   */
  freezing?: 'frozen' | 'rendering';
}

/** A few of the bar's commands, what the fake studio offers unless a test says otherwise. */
export const FAKE_COMMANDS: StudioCommand[] = [
  { id: 'play', title: 'Play' },
  { id: 'metronome', title: 'Metronome' },
  { id: 'mixer', title: 'Mixer' },
  { id: 'undo', title: 'Undo' },
];

/** Every call the fake took, in order. */
export interface FakeCall {
  method: keyof JobApi;
  args: unknown[];
}

export interface FakeJobApi extends JobApi {
  /** The song as the studio has it: ops apply to it, as the studio would. */
  project: Project;
  calls: FakeCall[];
  /** The `ops` calls alone. */
  batches: { ops: Op[]; label: string; batch: string }[];
}

/**
 * A JobApi over a song in memory: ops apply to it (so a tool's next read sees them), and every call
 * is recorded for the test to look at.
 */
export function fakeJobApi(project: Project, options: FakeJobApiOptions = {}): FakeJobApi {
  const calls: FakeCall[] = [];
  const batches: FakeJobApi['batches'] = [];
  const log = (method: keyof JobApi, ...args: unknown[]) => calls.push({ method, args });
  const missing = (what: string): never => {
    throw new ApiError(404, `No such ${what}`);
  };
  const fake: FakeJobApi = {
    project,
    calls,
    batches,
    async song() {
      log('song');
      return structuredClone(fake.project);
    },
    async describe() {
      log('describe');
      return { text: describeSong(fake.project) };
    },
    async state() {
      log('state');
      return options.state ?? { playhead: 0, playing: false, view: 'arrange', cycle: fake.project.cycle };
    },
    async ops(ops, label, batch) {
      log('ops', ops, label, batch);
      // the label as the server checks it (its /ops route)
      if (!label.trim() || label.trim().length > 80 || /(?!\t)\p{Cc}/u.test(label))
        throw new ApiError(400, 'label is one line of at most 80 characters');
      batches.push({ ops, label, batch });
      fake.project = { ...applyOps(fake.project, ops), revision: fake.project.revision + 1 };
      return { ok: true, revision: fake.project.revision };
    },
    async transport(body) {
      log('transport', body);
      return { ok: true };
    },
    async audition(body) {
      log('audition', body);
      return { ok: true };
    },
    async listen(body) {
      log('listen', body);
      const heard = options.heard ?? [];
      // notes alone: a listen of one part
      if (!heard.length || 'pitch' in (heard[0] as object))
        return { notes: heard as PlayedNote[], done: true, part: 1, pending: 0 };
      const parts = heard as ListenPart[];
      const i = calls.filter((c) => c.method === 'listen').length - 1;
      return parts[Math.min(i, parts.length - 1)] as ListenPart;
    },
    async played(seconds) {
      log('played', seconds);
      return { notes: options.played ?? [] };
    },
    async capture() {
      log('capture');
      return options.captured ?? { nothing: 'Nothing was played to keep' };
    },
    async compare(body) {
      log('compare', body);
      return { ok: true };
    },
    async packs() {
      log('packs');
      return options.packs ?? [];
    },
    async presets() {
      log('presets');
      return options.presets ?? [];
    },
    async packsAvailable() {
      log('packsAvailable');
      return options.available ?? { packs: [] };
    },
    async links() {
      log('links');
      return { links: options.links ?? [] };
    },
    async installedPlugins(query) {
      log('installedPlugins', query);
      return options.installed ?? { hosts: [] };
    },
    async pluginSounds(p) {
      log('pluginSounds', p);
      return { sounds: (options.sounds ?? []).filter((s) => s.format === p.format && s.uid === p.uid) };
    },
    async keepSound(body) {
      log('keepSound', body);
      const sound: PluginSound = {
        id: `snd_${(options.sounds?.length ?? 0) + 1}`,
        name: body.name,
        format: options.soundOf?.format ?? 'clap',
        uid: options.soundOf?.uid ?? 'x',
        plugin: 'A plugin',
        saved: '2026-12-16T00:00:00.000Z',
        bytes: 10,
      };
      options.sounds = [...(options.sounds ?? []), sound];
      return sound;
    },
    async useSound(p, id) {
      log('useSound', p, id);
      return { file: `pst_${id.slice(4)}`, sha256: 'b'.repeat(64), bytes: 10 };
    },
    async pluginProfile(p) {
      log('pluginProfile', p);
      return { profile: options.profiles?.[`${p.format}|${p.uid}`] ?? null };
    },
    async setPluginProfile(p, profile) {
      log('setPluginProfile', p, profile);
      const full = { ...profile, format: p.format, uid: p.uid };
      options.profiles = { ...options.profiles, [`${p.format}|${p.uid}`]: full };
      return { profile: full };
    },
    async pluginCommand(body) {
      log('pluginCommand', body);
      const answer = options.pluginAnswers?.[body.op];
      if (answer instanceof Error) throw answer;
      return { result: answer ?? {} };
    },
    async instrument(pack, name) {
      log('instrument', pack, name);
      return options.instruments?.[`${pack}/${name}`] ?? missing('instrument');
    },
    async hits(file, opts) {
      log('hits', file, opts);
      return options.hits?.[file] ?? missing('file');
    },
    async drumHits(track, plugin) {
      log('drumHits', track, plugin);
      return options.drumHits?.[`${track}/${plugin}`] ?? missing('track');
    },
    async scan(id) {
      log('scan', id);
      return options.scans?.[id] ?? missing('scan');
    },
    async scanStrip(id, page, system) {
      log('scanStrip', id, page, system);
      return options.strips?.[`${id}/${page}/${system}`] ?? missing('strip');
    },
    async scanSystem(id, page, system, body) {
      log('scanSystem', id, page, system, body);
      const found = options.scans?.[id]?.pages.find((p) => p.n === page)?.systems.find((s) => s.k === system);
      return found ? { ...found, ...body } : missing('system');
    },
    async attachment(id) {
      log('attachment', id);
      return options.attachments?.[id] ?? missing('attachment');
    },
    async progress(line) {
      log('progress', line);
      return { ok: true };
    },
    async permission(body) {
      log('permission', body);
      return { ok: true };
    },
    async handoff(brief) {
      log('handoff', brief);
      return { ok: true };
    },
    async finish(label, reply, view, go, dock) {
      // (logged as far as it was given: a plain reply is [label, reply])
      log('finish', label, reply, ...(view || go || dock ? [view, go] : []), ...(dock ? [dock] : []));
      return { ok: true };
    },
    async version(name) {
      log('version', name);
      return { ok: true, revision: fake.project.revision };
    },
    async commands() {
      log('commands');
      return { commands: options.commands ?? FAKE_COMMANDS };
    },

    // ---- measure ----
    async measure(body) {
      log('measure', body);
      const given = options.measured?.[body.what];
      if (!given) throw new ApiError(404, `Nothing to measure (${body.what})`);
      if (!Array.isArray(given)) return given;
      const i = calls.filter((c) => c.method === 'measure' && (c.args[0] as MeasureBody).what === body.what).length - 1;
      return given[Math.min(i, given.length - 1)] as MeasureAnswer;
    },
    async measureTask(task) {
      log('measureTask', task);
      for (const given of Object.values(options.measured ?? {})) {
        const found = (Array.isArray(given) ? given : [given]).find((a) => a.task === task && a.done);
        if (found) return found;
      }
      return missing('measurement');
    },

    // ---- the user's other songs ----
    async songs() {
      log('songs');
      const row = (p: Project, about: Partial<SongListing> = {}): SongListing => ({
        id: p.id,
        title: p.title,
        modified: p.modified,
        ...about,
      });
      return [
        { ...row(fake.project, options.filed), here: true },
        ...(options.others ?? []).map((o) => row(o.project, o.about)),
      ];
    },
    other(id) {
      log('other', id);
      const o = options.others?.find((x) => x.project.id === id);
      if (!o) return missing('song');
      const there = fakeJobApi(o.project, o.measured ? { measured: o.measured } : {});
      return {
        song: there.song,
        describe: there.describe,
        measure: (body) => {
          log('measure', body, id);
          return there.measure(body);
        },
        measureTask: there.measureTask,
      };
    },
    async levels(songs) {
      log('levels', songs);
      return levelRows(songs);
    },
    async measureLevels(songs) {
      log('measureLevels', songs);
      return levelRows(songs).map((r) => (r.levels && !r.stale ? r : { ...r, state: r.state ?? 'waiting' }));
    },
    async requestIn(id, request) {
      log('requestIn', id, request);
      const o = options.others?.find((x) => x.project.id === id);
      return o ? { project: id, title: o.project.title, job: 'agj_other0000001' } : missing('song');
    },

    // ---- import ----
    async importAttachment(attachment) {
      log('importAttachment', attachment);
      const given = options.imports?.[attachment];
      if (!given) return missing('attachment');
      if (!Array.isArray(given)) return given;
      const i = calls.filter((c) => c.method === 'importAttachment' && c.args[0] === attachment).length - 1;
      return given[Math.min(i, given.length - 1)] as ImportAnswer;
    },

    // ---- details ----
    async details(body) {
      log('details', body);
      // (kept in the options, as the library keeps them beside the song)
      options.details ??= {};
      const about = options.details;
      if (about.refuse) throw new ApiError(400, about.refuse);
      for (const field of ['artist', 'album'] as const)
        if (body[field] !== undefined) about[field] = body[field] ?? null;
      return { ok: true, artist: about.artist ?? null, album: about.album ?? null };
    },

    // ---- a new song ----
    async newSong(body) {
      log('newSong', body);
      const o = options.newSong ?? {};
      if (o.refuse) throw new ApiError(400, o.refuse);
      return { project: 'prj_new0000001', title: body.title, job: 'agj_new000000001', opened: true, ...o };
    },

    // ---- freeze ----
    async freeze(body) {
      log('freeze', body);
      const ids =
        'stack' in body ? fake.project.tracks.filter((t) => t.stack === body.stack).map((t) => t.id) : body.tracks;
      const refused: FreezeAnswer['refused'] = [];
      const freezes: FreezeState[] = [];
      for (const id of ids) {
        const why = freezeRefusal(fake.project, id);
        if (why) {
          refused.push({ track: id, error: why });
          continue;
        }
        const job = `bnc_fake${freezeJobs.size + 1}`;
        freezeJobs.set(job, id);
        freezes.push(
          options.freezing === 'rendering'
            ? { track: id, job, state: 'rendering', line: 'Rendering… 40%' }
            : frozeTo(id, job),
        );
      }
      if (!freezes.length) throw new ApiError(400, refused[0]?.error ?? 'Nothing to freeze');
      return { freezes, refused };
    },
    async freezeJobs(jobs) {
      log('freezeJobs', jobs);
      return {
        freezes: jobs.map((job) => {
          const id = freezeJobs.get(job);
          if (!id) return { track: '', job, state: 'failed', error: 'The host has no such freeze' };
          const t = fake.project.tracks.find((x) => x.id === id);
          return t?.frozen?.file === `aud_${job}` ? { track: id, job, state: 'frozen' } : frozeTo(id, job);
        }),
        refused: [],
      };
    },
  };
  const levelRows = (songs: string[]): LevelRow[] =>
    [fake.project, ...(options.others ?? []).map((o) => o.project)]
      .filter((p) => songs.includes(p.id))
      .map((p) => ({
        id: p.id,
        title: p.title,
        artist: null,
        album: null,
        creation: null,
        finish: p.finish ? { lufs: p.finish.lufs, ceiling: p.finish.ceiling } : null,
        levels: null,
        stale: false,
        state: null,
        ...options.levels?.[p.id],
      }));
  /** The fake's freezes started, by job: the track each is of. */
  const freezeJobs = new Map<string, string>();
  /** A track frozen to a made-up render, as the host does once it's rendered: one step. */
  const frozeTo = (id: string, job: string): FreezeState => {
    const file = {
      id: `aud_${job}`,
      name: 'Frozen.wav',
      seconds: 10,
      rate: fake.project.sampleRate ?? 48000,
      channels: 2 as const,
    };
    const op: Op = {
      op: 'setFrozen',
      track: id,
      frozen: { file: file.id, key: freezeKey(fake.project, id) ?? '', rate: file.rate },
      file,
    };
    batches.push({ ops: [op], label: 'Freeze', batch: job });
    fake.project = { ...applyOps(fake.project, [op]), revision: fake.project.revision + 1 };
    return { track: id, job, state: 'frozen' };
  };
  return fake;
}
