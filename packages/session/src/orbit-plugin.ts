/**
 * The Orbit Filter's settings: one or two analog-style filters (a transistor ladder, a state-variable
 * or a Sallen-Key circuit, a drive stage before them) whose cutoff an LFO, a rhythm of steps and the
 * sound's own envelope move. Kept in a file of its own; plugins.ts lists it with the rest.
 */
import type { ParamDef, PluginDef } from './plugins.ts';

/** One filter, or two: one after the other, or side by side. */
export const ORBIT_MODES = ['Single', 'Series', 'Parallel'];
/** The circuit both filters are built as. */
export const ORBIT_CIRCUITS = ['Ladder', 'State-variable', 'Sallen-Key'];
export const ORBIT_TYPES = ['Low Pass', 'High Pass', 'Band Pass', 'Band Reject'];
export const ORBIT_SLOPES = ['6 dB', '12 dB', '18 dB', '24 dB'];
/** What moves the cutoff, besides the envelope. */
export const ORBIT_MOTIONS = ['Off', 'LFO', 'Rhythm'];
export const ORBIT_SHAPES = ['Sine', 'Triangle', 'Saw Up', 'Saw Down', 'Square', 'Random', 'Smooth Random'];
/** The LFO's length in time with the song, and each one in quarter notes. */
export const ORBIT_DIVISIONS = [
  '4 bars',
  '2 bars',
  '1 bar',
  '1/2',
  '1/4',
  '1/4.',
  '1/8',
  '1/8.',
  '1/8T',
  '1/16',
  '1/16T',
  '1/32',
];
export const ORBIT_DIVISION_BEATS = [16, 8, 4, 2, 1, 1.5, 0.5, 0.75, 1 / 3, 0.25, 1 / 6, 0.125];
/** A step's length in the rhythm, and each one in quarter notes. */
export const ORBIT_STEP_RATES = ['1/4', '1/8', '1/8T', '1/16', '1/16T', '1/32'];
export const ORBIT_STEP_BEATS = [1, 0.5, 1 / 3, 0.25, 1 / 6, 0.125];
/** The rhythm's most steps. */
export const ORBIT_STEPS = 16;
/** Octaves a full Amount (or Envelope) moves the cutoff: an LFO swings half of it either way. */
export const ORBIT_OCTAVES = 7;
/** A rhythm that leans on the one and the three, for when no preset has said otherwise. */
const STEP_DEFAULTS = [100, 25, 60, 15, 85, 20, 70, 0, 100, 30, 55, 20, 90, 45, 35, 10];

const choice = (id: string, name: string, options: string[], def = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: options.length - 1,
  default: def,
  step: 1,
  options,
});
const pct = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: 0,
  max: 100,
  default: def,
  unit: '%',
});
const signed = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: -100,
  max: 100,
  default: def,
  unit: '%',
});
const hz = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: 20,
  max: 20000,
  default: def,
  unit: 'Hz',
  scale: 'log',
});
const ms = (id: string, name: string, min: number, max: number, def: number): ParamDef => ({
  id,
  name,
  min,
  max,
  default: def,
  unit: 'ms',
  scale: 'log',
});

/** A step's level, s1 … s16: set on the step editor, not by a knob of its own. */
const steps = (): ParamDef[] =>
  STEP_DEFAULTS.map((d, i) => ({
    id: `s${i + 1}`,
    name: `Step ${i + 1}`,
    min: 0,
    max: 100,
    default: d,
    unit: '%',
    hidden: true,
  }));

/** A rhythm's levels as presets give them: s1 … for each. */
const pattern = (levels: number[]): Record<string, number> =>
  Object.fromEntries(Array.from({ length: ORBIT_STEPS }, (_, i) => [`s${i + 1}`, levels[i % levels.length] as number]));

export const ORBIT_DEF: PluginDef = {
  type: 'orbit',
  name: 'Orbit Filter',
  kind: 'audio',
  category: 'Filter',
  scope: true,
  description:
    'A rhythmic analog filter: a transistor ladder, a state-variable or a Sallen-Key circuit with a drive stage before it, its cutoff moved by an LFO in time with the song, by a rhythm of steps (each at its own level, with a swing) and by the sound’s own envelope. Two filters, one after the other or side by side, make vowels and moving formants. Pushed to the top, the resonance sings on its own.',
  params: [
    choice('mode', 'Mode', ORBIT_MODES),
    choice('circuit', 'Circuit', ORBIT_CIRCUITS),
    choice('type', 'Type', ORBIT_TYPES),
    choice('slope', 'Slope', ORBIT_SLOPES, 3),
    hz('cutoff', 'Cutoff', 700),
    pct('resonance', 'Resonance', 50),
    { id: 'drive', name: 'Drive', min: 0, max: 30, default: 3, unit: 'dB' },
    // the second filter
    choice('type2', 'Type 2', ORBIT_TYPES, 2),
    choice('slope2', 'Slope 2', ORBIT_SLOPES, 1),
    hz('cutoff2', 'Cutoff 2', 1800),
    pct('resonance2', 'Resonance 2', 50),
    choice('link', 'Link', ['Off', 'On'], 1),
    { id: 'offset', name: 'Offset', min: -48, max: 48, default: 12, unit: 'st' },
    signed('mod2', 'Motion 2', 100),
    // what moves them
    choice('motion', 'Motion', ORBIT_MOTIONS, 1),
    signed('amount', 'Amount', 40),
    choice('shape', 'Shape', ORBIT_SHAPES),
    choice('sync', 'Sync', ['Off', 'On'], 1),
    choice('division', 'Division', ORBIT_DIVISIONS, 2),
    { id: 'rate', name: 'Rate', min: 0.02, max: 20, default: 0.5, unit: 'Hz', scale: 'log' },
    { id: 'stereo', name: 'Stereo', min: 0, max: 180, default: 0, unit: '°' },
    { id: 'steps', name: 'Steps', min: 2, max: ORBIT_STEPS, default: 16, step: 1 },
    choice('stepRate', 'Step', ORBIT_STEP_RATES, 3),
    pct('smooth', 'Smooth', 20),
    pct('groove', 'Groove', 0),
    signed('envAmount', 'Envelope', 0),
    { id: 'sensitivity', name: 'Sensitivity', min: -24, max: 24, default: 0, unit: 'dB' },
    ms('attack', 'Attack', 0.5, 200, 5),
    ms('release', 'Release', 10, 2000, 150),
    { id: 'output', name: 'Output', min: -24, max: 12, default: 0, unit: 'dB' },
    pct('mix', 'Mix', 100),
    ...steps(),
  ],
  presets: [
    {
      name: 'Envelope Wah',
      params: {
        circuit: 2,
        type: 2,
        slope: 1,
        cutoff: 320,
        resonance: 72,
        drive: 4,
        motion: 0,
        envAmount: 55,
        sensitivity: 6,
        attack: 3,
        release: 110,
      },
    },
    {
      name: 'Envelope Bass',
      params: {
        circuit: 0,
        type: 0,
        slope: 3,
        cutoff: 110,
        resonance: 58,
        drive: 8,
        motion: 0,
        envAmount: 62,
        sensitivity: 3,
        attack: 2,
        release: 180,
      },
    },
    {
      name: 'Sixteenth Gate',
      params: {
        circuit: 0,
        type: 0,
        slope: 3,
        cutoff: 55,
        resonance: 25,
        motion: 2,
        amount: 100,
        steps: 16,
        stepRate: 3,
        smooth: 8,
        ...pattern([100, 0, 100, 100, 0, 100, 0, 100, 100, 0, 100, 0, 100, 100, 0, 60]),
      },
    },
    {
      name: 'Swung Chop',
      params: {
        circuit: 1,
        type: 0,
        slope: 3,
        cutoff: 70,
        resonance: 35,
        motion: 2,
        amount: 95,
        steps: 8,
        stepRate: 3,
        smooth: 14,
        groove: 55,
        ...pattern([100, 45, 80, 0, 100, 60, 0, 70]),
      },
    },
    {
      name: 'Dub Sweep',
      params: {
        circuit: 0,
        type: 0,
        slope: 3,
        cutoff: 420,
        resonance: 74,
        drive: 7,
        motion: 1,
        amount: 55,
        shape: 0,
        sync: 1,
        division: 1,
        smooth: 30,
      },
    },
    {
      name: 'Dub Siren Rise',
      params: {
        circuit: 2,
        type: 1,
        slope: 1,
        cutoff: 160,
        resonance: 78,
        drive: 5,
        motion: 1,
        amount: 60,
        shape: 2,
        sync: 1,
        division: 2,
        smooth: 25,
      },
    },
    {
      name: 'Talking Vowels',
      params: {
        mode: 2,
        circuit: 1,
        type: 2,
        slope: 1,
        cutoff: 440,
        resonance: 80,
        type2: 2,
        slope2: 1,
        cutoff2: 1580,
        resonance2: 78,
        link: 0,
        mod2: -75,
        motion: 1,
        amount: 21,
        shape: 1,
        sync: 1,
        division: 3,
        drive: 2,
      },
    },
    {
      name: 'Vowel Steps',
      params: {
        mode: 2,
        circuit: 1,
        type: 2,
        slope: 1,
        cutoff: 300,
        resonance: 82,
        type2: 2,
        slope2: 1,
        resonance2: 80,
        link: 1,
        offset: 19,
        mod2: -60,
        motion: 2,
        amount: 22,
        steps: 8,
        stepRate: 1,
        smooth: 35,
        ...pattern([0, 100, 40, 80, 20, 100, 60, 0]),
      },
    },
    {
      name: 'Series Ripple',
      params: {
        mode: 1,
        circuit: 0,
        type: 0,
        slope: 3,
        cutoff: 2400,
        resonance: 40,
        type2: 1,
        slope2: 1,
        link: 1,
        offset: -24,
        resonance2: 55,
        motion: 1,
        amount: 45,
        shape: 1,
        sync: 1,
        division: 6,
        stereo: 90,
      },
    },
    {
      name: 'Random Steps',
      params: {
        circuit: 2,
        type: 0,
        slope: 1,
        cutoff: 900,
        resonance: 66,
        drive: 6,
        motion: 1,
        amount: 50,
        shape: 5,
        sync: 1,
        division: 9,
        smooth: 12,
      },
    },
    {
      name: 'Liquid Drift',
      params: {
        circuit: 1,
        type: 0,
        slope: 1,
        cutoff: 1100,
        resonance: 60,
        motion: 1,
        amount: 45,
        shape: 6,
        sync: 1,
        division: 4,
        stereo: 120,
        smooth: 40,
      },
    },
    {
      name: 'Singing Ladder',
      params: {
        circuit: 0,
        type: 0,
        slope: 3,
        cutoff: 600,
        resonance: 96,
        drive: 9,
        motion: 1,
        amount: 30,
        shape: 0,
        sync: 1,
        division: 2,
        mix: 80,
      },
    },
  ],
};
