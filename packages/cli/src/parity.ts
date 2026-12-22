/**
 * The terminal and the in-app agent: for each of the agent's tools (packages/agent/src/tools), the
 * `holo` commands that do the same, or why it has none: it belongs to how a request in the studio's
 * bar runs (a turn, its attachments, the user's click), which a terminal doesn't have.
 *
 * Every tool with commands also runs as itself through `holo tool NAME` (the agent's own code, the
 * agent's own answer), unless `asTool` is false because its command does all of it and more; `rest`
 * says what of a tool its named commands leave to `holo tool`. The parity test
 * (test/parity.test.ts) fails when a tool has no line here, so a new tool comes with its line.
 */
export type Parity =
  | {
      /** The `holo` commands (as main.ts takes them) that do what the tool does. */
      commands: readonly string[];
      /** What of the tool those commands don't do, done through `holo tool NAME`. */
      rest?: string;
      /** false: `holo tool` doesn't run it (its command does all of it, and more, from a terminal). */
      asTool?: false;
    }
  | {
      /** Why it belongs to a request in the bar, with no command of its own. */
      conversation: string;
    };

export const TOOL_PARITY: Readonly<Record<string, Parity>> = {
  // ---- the song ----
  song_status: { commands: ['status', 'links', 'creations'] },
  song_show: { commands: ['show'] },
  song_set: {
    commands: ['details', 'tempo', 'meter', 'key', 'transpose', 'warmth'],
    rest: 'a key change later in the song (--at)',
  },
  marker: { commands: ['marker'] },
  chords: { commands: ['chords'] },
  cycle: { commands: ['loop'] },
  looping: { commands: ['looping'] },
  ops_apply: { commands: ['ops'] },
  timeline: { commands: ['timeline'] },

  // ---- notes and regions ----
  notes_show: { commands: ['show'] },
  notes_write: { commands: ['write'] },
  notes_clear: { commands: ['clear'] },
  regions: { commands: ['regions', 'articulations', 'shape', 'match'] },
  steps: { commands: ['steps'] },
  stack: { commands: ['stack', 'freeze'] },
  audio_notes: { commands: ['notes'] },

  // ---- tracks, sounds and the mix ----
  track_add: {
    commands: ['track'],
    rest: "a palette's sound (--sound), a new track's fader and pan, and the stack it starts in (holo stack add puts a track in one)",
  },
  track_set: {
    commands: ['track', 'freeze'],
    rest: "a track's place in the list (--index), its sends and output, its stack (holo stack add and remove do that), and a bus's mix and place among the buses (--track a bus's name)",
  },
  synth_set: { commands: ['synth'] },
  kit_set: { commands: ['kit', 'sampler'] },
  instruments: { commands: ['instruments'], rest: 'narrowing the list (--search)' },
  plugins: { commands: ['plugins'] },
  fx: {
    commands: ['fx'],
    rest: "a plugin's settings that are text (an impulse response file, a Drum Replacer's kit, a Character Compressor's curve)",
  },
  automate: { commands: ['automate'], rest: 'listing what can move on a channel, and showing a lane' },
  finish_master: { commands: ['finish'] },

  // ---- scores and packs ----
  score_show: { commands: ['score'] },
  score_parts: { commands: ['score'] },
  score_write: { commands: ['score'] },
  score_part: { commands: ['score'] },
  score_meta: { commands: ['score'] },
  packs: { commands: ['packs'] },

  // ---- playing and listening ----
  transport: { commands: ['play', 'stop', 'locate'] },
  audition: { commands: ['audition'] },
  listen: { commands: ['listen'], asTool: false },
  played: { commands: ['played'] },
  capture: { commands: ['capture'] },
  analyze_played: { commands: ['played', 'listen'] },
  compare: {
    conversation:
      'A/B against the song as it was before the request: the studio plays from the undo step the request began with, which only a request in the bar has (from a terminal, holo play plays any bars)',
  },

  // ---- measuring ----
  measure: { commands: ['measure'] },

  // ---- scans ----
  scan_show: { commands: ['scan'], asTool: false },
  scan_status: { commands: ['scan'] },

  // ---- files ----
  import: { commands: ['import', 'audio'] },

  // ---- the conversation ----
  attachment_get: {
    conversation:
      "reads what the user dropped on the bar with their request (as the studio measured it); a terminal reads files itself, and holo import and holo measure take a file's path",
  },
  look: {
    conversation:
      'asks the user, with a button in the bar, for a screenshot, a photo or a recording, and ends the turn until they answer; in a terminal the user is there to ask',
  },
  ask_permission: {
    conversation:
      "asks the user's click in the bar (a pack, sending to the creation or taking the song's piece out of it, a bounce, the song's stems, a creation's render, a capture) and ends the turn; in a terminal the user is asked directly, and holo bounce, holo stems (each with --format wav|flac, as the agent's format), holo send, holo bin --from-experience (with the song to the bin, as the studio asks it) and holo render do those",
  },
  hand_off: {
    conversation:
      "writes a brief for the user's own coding agent when a request is for HO[LO]'s code, holo-packs or a creation; a terminal is that agent",
  },
  version: {
    conversation:
      "keeps the song as it is now under a name for the buttons of a reply in the studio's bar (play it, keep it); a terminal has no reply to put buttons in",
  },
  finish: {
    conversation:
      "ends a request's turn with the undo step's label, the reply under the bar and what it shows under it; a command has no turn",
  },
};

/**
 * What `holo` does that the in-app agent only uses, and why: the user's own things, kept for them. (The
 * parity test checks each is a command and says why.)
 */
export const TERMINAL_ONLY: Readonly<Record<string, string>> = {
  preset:
    "the user's own presets are theirs: the in-app agent changes the open song only, so it uses them (fx preset by name, fx add chain:NAME) but never saves, renames or deletes one",
  sound:
    'a track saved as one of the user\'s own sounds is theirs: the agent adds one (track_add sound "Your sounds/NAME") but never saves one',
  presets: "moving the user's presets to another HO[LO] is theirs to do, from a terminal",
};

/**
 * What the studio does that neither the agent nor `holo` does, and why: a person's performance, or a
 * device's own settings rather than the song's. (The parity test checks each says why.)
 */
export const STUDIO_ONLY: Readonly<Record<string, string>> = {
  'recording automation':
    "a pass is a person's hand on a control as the song plays; the agent and holo automate write the same shapes (a lane's mode, a thinned pass written over its stretch)",
  "Show other tracks' notes in the Piano Roll":
    "a device's own view (off, the selected tracks', or all, kept in holo:view), not in the song: the agent and holo read any track's notes whenever they need them",
  "MIDI learn's studio controls":
    "kept on each device (the selected track's, the open plugin's, the transport's), not in the song; a song's own MIDI controls are its midiMap, which song_show shows and ops sets",
};
