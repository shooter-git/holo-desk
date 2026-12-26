/**
 * Edits the studio and the agent make the same way: each is worked out here once, and the studio's
 * control and the agent's tool both call it. Plain functions of the song (they import @holo/session,
 * the score's tempo steps, and the engine's MIDI effects for turning one's playing into notes), so
 * they run in the browser, on the host and in the `holo` command alike.
 */
export * from './articulations.ts';
export * from './automation.ts';
export * from './chords.ts';
export * from './copy.ts';
export * from './drum-hits.ts';
export * from './fit-instruments.ts';
export * from './freeze.ts';
export * from './match-recording.ts';
export * from './midi-to-notes.ts';
export * from './note-shapes.ts';
export * from './pitch.ts';
export * from './presets.ts';
export * from './refit.ts';
export * from './regions.ts';
export * from './sections.ts';
export * from './stems.ts';
export * from './steps.ts';
export * from './tempo.ts';
export * from './timing.ts';
export * from './transpose.ts';
