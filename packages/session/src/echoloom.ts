/**
 * Echo Loom's settings: a character echo with voiced styles (tape, a multi-head tape echo, a tube
 * tape loop, an oil can, a bucket brigade, early and clean digital, and blends of them), four modes
 * (one time, a time a side, ping-pong, a swung rhythm of taps) and the feedback past 100% that sings.
 * Its own file, so the plugin table only lists it.
 */
import type { ParamDef, PluginDef } from './plugins.ts';

/** Echo Loom's note values in quarter notes: straight, dotted (.) and triplet (T). */
export const ECHO_NOTES: { name: string; beats: number }[] = [
  { name: '1/1', beats: 4 },
  { name: '1/2', beats: 2 },
  { name: '1/2.', beats: 3 },
  { name: '1/2T', beats: 4 / 3 },
  { name: '1/4', beats: 1 },
  { name: '1/4.', beats: 1.5 },
  { name: '1/4T', beats: 2 / 3 },
  { name: '1/8', beats: 0.5 },
  { name: '1/8.', beats: 0.75 },
  { name: '1/8T', beats: 1 / 3 },
  { name: '1/16', beats: 0.25 },
  { name: '1/16.', beats: 0.375 },
  { name: '1/16T', beats: 1 / 6 },
  { name: '1/32', beats: 0.125 },
];

/** Its styles, in the order of its Style switch. */
export const ECHO_STYLES = [
  'Studio Tape',
  'Space Heads',
  'Tube Loop',
  'Oil Can',
  'Bucket Brigade',
  'Early Digital',
  'Clean Digital',
  'Worn Cassette',
  'Dub Space',
  'Diffuse Digital',
];

/** Its modes: one time on both sides, a time a side, ping-pong, a rhythm of taps. */
export const ECHO_MODES = ['Single', 'Dual', 'Ping-Pong', 'Rhythm'];

/** Its wobble's shapes ("Style": the style's own). */
export const ECHO_WOBBLES = ['Style', 'Sine', 'Triangle', 'Drift', 'Warble'];

const choice = (id: string, name: string, options: string[], def = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: options.length - 1,
  default: def,
  step: 1,
  options,
});
const pct = (id: string, name: string, def: number, max = 100, min = 0): ParamDef => ({
  id,
  name,
  min,
  max,
  default: def,
  unit: '%',
});
const hz = (id: string, name: string, min: number, max: number, def: number): ParamDef => ({
  id,
  name,
  min,
  max,
  default: def,
  unit: 'Hz',
  scale: 'log',
});
const db = (id: string, name: string, def = 0): ParamDef => ({ id, name, min: -24, max: 24, default: def, unit: 'dB' });
const ms = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: 1,
  max: 4000,
  default: def,
  unit: 'ms',
  scale: 'log',
});

const notes = ECHO_NOTES.map((n) => n.name);
const note = (name: string) => notes.indexOf(name);

export const ECHO_LOOM: PluginDef = {
  type: 'echoloom',
  name: 'Echo Loom',
  kind: 'audio',
  category: 'Delay',
  description:
    'A character echo. Each style is a machine: tape with its wow and warm saturation, a multi-head tape echo, a tube tape loop, an oil can, a bucket brigade that darkens, early and clean digital. Single, Dual, Ping-Pong or a swung Rhythm of taps; feedback past 100% sings without running away, and a new time glides like tape.',
  params: [
    choice('style', 'Style', ECHO_STYLES, 0),
    choice('mode', 'Mode', ECHO_MODES, 0),
    { ...choice('sync', 'Sync', ['Off', 'On'], 1) },
    choice('note', 'Note', notes, note('1/8.')),
    ms('time', 'Time', 375),
    choice('noteR', 'Right Note', notes, note('1/4')),
    ms('timeR', 'Right Time', 500),
    pct('feedback', 'Feedback', 35, 120),
    pct('mix', 'Mix', 30),
    pct('saturation', 'Saturation', 30),
    pct('wobble', 'Wobble', 25),
    hz('lowcut', 'Low Cut', 20, 2000, 80),
    hz('highcut', 'High Cut', 1000, 20000, 9000),
    // ---- the deeper page ----
    pct('character', 'Character', 50),
    { ...hz('wobbleRate', 'Wobble Rate', 0.05, 12, 0.05), autoAtMin: true },
    choice('wobbleShape', 'Wobble Shape', ECHO_WOBBLES, 0),
    pct('diffusion', 'Diffusion', 0),
    pct('swing', 'Swing', 50, 75, 50),
    pct('accent', 'Accent', 25),
    pct('duck', 'Duck', 0),
    db('input', 'Input'),
    db('output', 'Output'),
  ],
  presets: [
    {
      name: 'Slapback',
      params: {
        style: 0,
        mode: 0,
        sync: 0,
        time: 110,
        feedback: 8,

        saturation: 40,
        wobble: 15,
        lowcut: 120,
        highcut: 7000,
      },
    },
    {
      name: 'Dub Echo',
      params: {
        style: 8,
        mode: 0,
        sync: 1,
        note: note('1/4.'),
        feedback: 72,

        saturation: 55,
        wobble: 30,
        lowcut: 180,
        highcut: 3500,
        diffusion: 20,
      },
    },
    {
      name: 'Ambient Wash',
      params: {
        style: 9,
        mode: 2,
        sync: 1,
        note: note('1/4'),
        feedback: 78,

        saturation: 10,
        wobble: 35,
        lowcut: 200,
        highcut: 6000,
        diffusion: 70,
        duck: 30,
      },
    },
    {
      name: 'Dotted Lead',
      params: {
        style: 0,
        mode: 0,
        sync: 1,
        note: note('1/8.'),
        feedback: 38,

        saturation: 25,
        wobble: 18,
        lowcut: 150,
        highcut: 7500,
        duck: 35,
      },
    },
    {
      name: 'Ping-Pong',
      params: {
        style: 6,
        mode: 2,
        sync: 1,
        note: note('1/8'),
        feedback: 50,

        saturation: 10,
        wobble: 8,
        lowcut: 140,
        highcut: 9000,
      },
    },
    {
      name: 'Space Gallop',
      params: {
        style: 1,
        mode: 0,
        sync: 1,
        note: note('1/4'),
        feedback: 55,

        saturation: 45,
        wobble: 28,
        lowcut: 110,
        highcut: 5000,
        character: 70,
      },
    },
    {
      name: 'Tube Loop Vocal',
      params: {
        style: 2,
        mode: 0,
        sync: 1,
        note: note('1/4'),
        feedback: 30,

        saturation: 50,
        wobble: 22,
        lowcut: 160,
        highcut: 6000,
        duck: 40,
      },
    },
    {
      name: 'Oil Can Swirl',
      params: {
        style: 3,
        mode: 0,
        sync: 1,
        note: note('1/8T'),
        feedback: 55,

        saturation: 30,
        wobble: 50,
        lowcut: 150,
        highcut: 5000,
      },
    },
    {
      name: 'Bucket Chorus Echo',
      params: {
        style: 4,
        mode: 1,
        sync: 0,
        time: 280,
        timeR: 340,
        feedback: 45,

        saturation: 20,
        wobble: 35,
        lowcut: 100,
        highcut: 8000,
      },
    },
    {
      name: 'Wide Dual',
      params: {
        style: 0,
        mode: 1,
        sync: 1,
        note: note('1/8.'),
        noteR: note('1/4'),
        feedback: 35,

        saturation: 25,
        wobble: 18,
      },
    },
    {
      name: 'Swung Rhythm',
      params: {
        style: 0,
        mode: 3,
        sync: 1,
        note: note('1/2'),
        feedback: 35,

        saturation: 30,
        wobble: 15,
        swing: 62,
        accent: 45,
      },
    },
    {
      name: 'Early Sampler Echo',
      params: {
        style: 5,
        mode: 0,
        sync: 1,
        note: note('1/8'),
        feedback: 45,

        saturation: 20,
        wobble: 0,
        lowcut: 100,
        highcut: 12000,
      },
    },
    {
      name: 'Worn Cassette',
      params: {
        style: 7,
        mode: 0,
        sync: 1,
        note: note('1/4'),
        feedback: 40,

        saturation: 45,
        wobble: 55,
        lowcut: 120,
        highcut: 4500,
      },
    },
    {
      name: 'Runaway Loop',
      params: {
        style: 2,
        mode: 0,
        sync: 1,
        note: note('1/4.'),
        feedback: 104,

        saturation: 60,
        wobble: 30,
        lowcut: 250,
        highcut: 3500,
      },
    },
  ],
  scope: true,
};
