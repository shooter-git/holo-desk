/**
 * The stock plugins: every parameter's range, default and unit. The studio's engine, its plugin
 * windows, the command line and the AI all read this one table, so a value means the same thing
 * everywhere. Choice parameters store the option's index.
 */

import { DRUMMER_CYMBALS, DRUMMER_PERCUSSION, GROOVE_VARIATIONS, GROOVES } from './drummer.ts';
import { ECHO_LOOM } from './echoloom.ts';
import { GEODE } from './geode.ts';
import { ORBIT_DEF } from './orbit-plugin.ts';
import { MORE_PRESETS } from './plugin-presets.ts';

export interface ParamDef {
  id: string;
  name: string;
  min: number;
  max: number;
  default: number;
  unit?: string;
  /** "log" for frequencies and times: a knob's travel is even in octaves, not in hertz. */
  scale?: 'lin' | 'log';
  step?: number;
  options?: string[];
  /** At its lowest it's off, and says so (a microphone's level all the way down). */
  offAtMin?: boolean;
  /** At its lowest it works by itself, and says so ("Auto": a threshold that follows the sound). */
  autoAtMin?: boolean;
  /**
   * Not on the plugin's face or among the automation lanes: an exact value a song, the command line
   * or the AI may give (a recreated sound's). At its default it changes nothing.
   */
  hidden?: boolean;
}

/** A plugin's starting point by name: its settings (the ones left out keep their defaults). */
export interface PluginPreset {
  name: string;
  params: Record<string, number>;
}

export interface PluginDef {
  type: string;
  name: string;
  kind: 'audio' | 'midi';
  category: string;
  description: string;
  params: ParamDef[];
  /** Settings to start from, by name (the plugin window's Presets menu). */
  presets?: PluginPreset[];
  /**
   * It can listen to another track or bus in place of its own sound (a side chain): the plugin's
   * `settings.sidechain` is that track's or bus's id. A compressor ducks to it, a gate opens to it.
   */
  sidechain?: boolean;
  /** Its window draws readings from the engine while it's open (a meter, a tuner): `Effect.scope`. */
  scope?: boolean;
}

const onOff = (id: string, name: string, on = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: 1,
  default: on,
  step: 1,
  options: ['Off', 'On'],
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
const db = (id: string, name: string, min: number, max: number, def: number): ParamDef => ({
  id,
  name,
  min,
  max,
  default: def,
  unit: 'dB',
});
const ms = (id: string, name: string, min: number, max: number, def: number, log = true): ParamDef => ({
  id,
  name,
  min,
  max,
  default: def,
  unit: 'ms',
  scale: log ? 'log' : 'lin',
});
const pct = (id: string, name: string, def: number, max = 100): ParamDef => ({
  id,
  name,
  min: 0,
  max,
  default: def,
  unit: '%',
});
const q = (id: string, name: string): ParamDef => ({
  id,
  name,
  min: 0.2,
  max: 10,
  default: 1,
  scale: 'log',
});

export const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Scales as semitones above the key. */
export const SCALES: { name: string; steps: number[] }[] = [
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Natural minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'Melodic minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'Locrian', steps: [0, 1, 3, 5, 6, 8, 10] },
  { name: 'Major pentatonic', steps: [0, 2, 4, 7, 9] },
  { name: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'Chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];

const keyParam: ParamDef = { id: 'key', name: 'Key', min: 0, max: 11, default: 0, step: 1, options: KEYS };
const scaleParam: ParamDef = {
  id: 'scale',
  name: 'Scale',
  min: 0,
  max: SCALES.length - 1,
  default: 0,
  step: 1,
  options: SCALES.map((s) => s.name),
};
const voice = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: -14,
  max: 14,
  default: def,
  step: 1,
  unit: 'steps',
});

/** Convolution Reverb's generated spaces, in its menu's order (the engine makes them: @holo/engine spaces.ts). */
export const SPACE_NAMES = [
  'room',
  'chamber',
  'hall',
  'scoring',
  'concert',
  'epic',
  'cathedral',
  'dark cathedral',
  'plate',
  'forest',
  'field',
  'underwater',
  'sky',
];
/** The space index that means "the impulse response file in its settings". */
export const SPACE_FILE = SPACE_NAMES.length;

/** The Space menu Convolution Reverb and Shimmer share: the generated spaces, then a response file. */
const spaceParam = (def: string): ParamDef => ({
  id: 'space',
  name: 'Space',
  min: 0,
  max: SPACE_FILE,
  default: SPACE_NAMES.indexOf(def),
  step: 1,
  options: [...SPACE_NAMES.map((n) => n.replace(/\b\w/g, (c) => c.toUpperCase())), 'From a file'],
});

/** Parametric EQ: its bands, and what each band can be (the filters are the RBJ cookbook's, one biquad each). */
export const PEQ_BANDS = 8;
export const PEQ_TYPES = ['Off', 'Low Cut', 'Low Shelf', 'Bell', 'Notch', 'Band Pass', 'High Shelf', 'High Cut'];
/** Where a Parametric EQ band works: on both sides as they are, or on the middle (what they share) or the side (what differs). */
export const PEQ_PATHS = ['Stereo', 'Mid', 'Side'];
const PEQ_FREQS = [40, 100, 250, 500, 1000, 2500, 6000, 12000];

function peqParams(): ParamDef[] {
  const out: ParamDef[] = [];
  for (let b = 1; b <= PEQ_BANDS; b++) {
    out.push({
      id: `t${b}`,
      name: `Band ${b} Type`,
      min: 0,
      max: PEQ_TYPES.length - 1,
      default: 0,
      step: 1,
      options: PEQ_TYPES,
    });
    out.push(hz(`f${b}`, `Band ${b} Freq`, 10, 22000, PEQ_FREQS[b - 1] ?? 1000));
    out.push(db(`g${b}`, `Band ${b} Gain`, -30, 30, 0));
    out.push({ id: `q${b}`, name: `Band ${b} Q`, min: 0.1, max: 20, default: Math.SQRT1_2, scale: 'log' });
    out.push(choice(`w${b}`, `Band ${b} Mid/Side`, PEQ_PATHS));
  }
  out.push(db('output', 'Output', -24, 24, 0));
  return out;
}

/** Precision EQ: its bands, their shapes, slopes and where each works, its modes. */
export const PRECISION_BANDS = 24;
export const PRECISION_SHAPES = [
  'Off',
  'Bell',
  'Low Shelf',
  'Low Cut',
  'High Shelf',
  'High Cut',
  'Notch',
  'Band Pass',
  'Tilt Shelf',
  'Flat Tilt',
];
/** dB an octave (a cut's Brickwall: as steep as it goes). */
export const PRECISION_SLOPES = ['6', '12', '18', '24', '30', '36', '48', '72', '96', 'Brickwall'];
export const PRECISION_PLACES = ['Stereo', 'Left', 'Right', 'Mid', 'Side'];
export const PRECISION_MODES = ['Zero Latency', 'Natural Phase', 'Linear Phase'];
export const PRECISION_RESOLUTIONS = ['Low', 'Medium', 'High', 'Very High', 'Maximum'];
export const PRECISION_RANGES = ['±3 dB', '±6 dB', '±12 dB', '±30 dB'];
export const PRECISION_ANALYZER = ['Off', 'Pre', 'Post', 'Pre+Post'];

function precisionParams(): ParamDef[] {
  const out: ParamDef[] = [
    choice('mode', 'Mode', PRECISION_MODES),
    choice('resolution', 'Resolution', PRECISION_RESOLUTIONS, 1),
    ms('attack', 'Dynamic Attack', 0.5, 200, 10),
    ms('release', 'Dynamic Release', 10, 2000, 150),
    { id: 'gainScale', name: 'Gain Scale', min: -100, max: 200, default: 100, unit: '%' },
    onOff('autoGain', 'Auto Gain'),
    db('output', 'Output', -36, 36, 0),
    { id: 'pan', name: 'Pan', min: -100, max: 100, default: 0, unit: 'LR' },
    onOff('invert', 'Phase Invert'),
    // (the window's: how much its display shows, and what its analyzer hears; no sound)
    { ...choice('display', 'Display Range', PRECISION_RANGES, 2), hidden: true },
    { ...choice('analyzer', 'Analyzer', PRECISION_ANALYZER, 2), hidden: true },
  ];
  for (let b = 1; b <= PRECISION_BANDS; b++) {
    out.push({ ...choice(`t${b}`, `Band ${b} Shape`, PRECISION_SHAPES), default: 0 });
    out.push(hz(`f${b}`, `Band ${b} Freq`, 10, 30000, Math.round(30 * 2 ** ((b - 1) * 0.4))));
    out.push(db(`g${b}`, `Band ${b} Gain`, -30, 30, 0));
    out.push({ id: `q${b}`, name: `Band ${b} Q`, min: 0.025, max: 40, default: 1, scale: 'log' });
    out.push(choice(`s${b}`, `Band ${b} Slope`, PRECISION_SLOPES, 1));
    out.push(choice(`w${b}`, `Band ${b} Placement`, PRECISION_PLACES));
    out.push(db(`d${b}`, `Band ${b} Dynamic Range`, -30, 30, 0));
    out.push({ ...db(`h${b}`, `Band ${b} Threshold`, -80, 0, -80), autoAtMin: true });
    out.push(onOff(`e${b}`, `Band ${b} Side Chain`));
    out.push(onOff(`x${b}`, `Band ${b} Bypass`));
  }
  return out;
}

/** Passive EQ: each band's eleven frequencies as the switch reads them, and the filters' steps. */
export const PASSIVE_FREQ_NAMES = [
  ['20', '30', '45', '68', '100', '150', '220', '330', '470', '680', '1k'],
  ['80', '120', '180', '270', '390', '560', '820', '1k2', '1k8', '2k7', '3k9'],
  ['220', '330', '470', '680', '1k', '1k5', '2k2', '3k3', '4k7', '6k8', '10k'],
  ['560', '820', '1k2', '1k8', '2k7', '3k9', '5k6', '8k2', '12k', '16k', '27k'],
];
export const PASSIVE_BAND_NAMES = ['Low', 'Low Mid', 'High Mid', 'High'];

function passiveParams(): ParamDef[] {
  const out: ParamDef[] = [];
  for (const [side, name] of [
    ['l', 'Left'],
    ['r', 'Right'],
  ] as const) {
    for (let k = 1; k <= 4; k++) {
      const band = `${name} ${PASSIVE_BAND_NAMES[k - 1]}`;
      out.push(choice(`${side}${k}mode`, `${band} Boost/Cut`, ['Cut', 'Out', 'Boost'], 1));
      out.push(choice(`${side}${k}shape`, `${band} Shape`, ['Shelf', 'Bell'], k === 1 || k === 4 ? 0 : 1));
      out.push({ id: `${side}${k}gain`, name: `${band} Gain`, min: 0, max: 11, default: 0, step: 0.5, unit: 'dB' });
      out.push({ id: `${side}${k}width`, name: `${band} Bandwidth`, min: 0, max: 10, default: 5, step: 0.5 });
      out.push(choice(`${side}${k}freq`, `${band} Frequency`, PASSIVE_FREQ_NAMES[k - 1] as string[], 5));
    }
    out.push(choice(`${side}hp`, `${name} High-Pass`, ['Off', '12 Hz', '16 Hz', '22 Hz', '30 Hz', '40 Hz']));
    out.push(choice(`${side}lp`, `${name} Low-Pass`, ['Off', '52k', '40k', '27k', '20k', '15k']));
    out.push({ id: `${side}trim`, name: `${name} Trim`, min: -2.5, max: 2.5, default: 0, step: 0.5, unit: 'dB' });
  }
  out.push(onOff('link', 'Link', 1));
  out.push(choice('stereo', 'Stereo', ['Left/Right', 'Mid/Side']));
  return out;
}

export const ARP_MODES = ['Up', 'Down', 'Up/Down', 'As played', 'Random', 'Chord'];
export const ARP_RATES = ['1/4', '1/8', '1/8T', '1/16', '1/16T', '1/32'];
export const DELAY_DIVISIONS = ['1/2', '1/4', '1/4.', '1/8', '1/8.', '1/8T', '1/16'];

/** Rotary Speaker's speeds: the rotors stopped where they are, turning slowly, or quickly. */
export const ROTARY_SPEEDS = ['Brake', 'Slow', 'Fast'];
/** Phaser's all-pass stages (a notch for every two). */
export const PHASER_STAGES = [2, 4, 6, 8, 10, 12];
/** String Resonance's strings below A0 at most: an extended grand's, down to C0. */
export const BASS_STRINGS = 9;

/** The voices Pitch Correction listens for: the pitches it looks between (Hz), a low voice's to a high one's. */
export const PITCH_RANGES: { name: string; low: number; high: number }[] = [
  { name: 'Low', low: 72, high: 520 },
  { name: 'Normal', low: 85, high: 1050 },
  { name: 'High', low: 160, high: 1600 },
];

/** The kit pieces a Drum Replacer can play, each on its General MIDI drum key. */
export const DRUM_PIECES: { name: string; key: number }[] = [
  { name: 'Kick', key: 36 },
  { name: 'Kick 2', key: 35 },
  { name: 'Snare', key: 38 },
  { name: 'Snare 2', key: 40 },
  { name: 'Side Stick', key: 37 },
  { name: 'Clap', key: 39 },
  { name: 'Closed Hi-hat', key: 42 },
  { name: 'Pedal Hi-hat', key: 44 },
  { name: 'Open Hi-hat', key: 46 },
  { name: 'High Tom', key: 50 },
  { name: 'Mid Tom', key: 48 },
  { name: 'Low Tom', key: 45 },
  { name: 'Floor Tom', key: 43 },
  { name: 'Low Floor Tom', key: 41 },
  { name: 'Crash', key: 49 },
  { name: 'Crash 2', key: 57 },
  { name: 'Splash', key: 55 },
  { name: 'China', key: 52 },
  { name: 'Ride', key: 51 },
  { name: 'Ride Bell', key: 53 },
  { name: 'Tambourine', key: 54 },
  { name: 'Cowbell', key: 56 },
];

/** Character Compressor's circuits: how it hears the level and how its gain moves. */
export const COMP_CIRCUITS = ['Clean', 'FET', 'VCA', 'Opto', 'Table', 'Feedback'];
/** What Character Compressor's output stage does to peaks: nothing, round them, round them late, or clip them. */
export const COMP_SATURATION = ['Off', 'Soft', 'Hard', 'Clip'];
/**
 * How the Limiter's gain moves. Window: the least gain the next few milliseconds ask for, reached
 * smoothly in time, so nothing gets past the ceiling. Follower: a level that rises at once and
 * falls over Fall, and a gain that eases toward what it asks for over Attack and back over Release.
 */
export const LIMITER_MODES = ['Window', 'Follower'];
/** The Feedback circuit's gain cell: even in decibels, or a power law. */
export const COMP_CELLS = ['Exponential', 'Power'];

/** Studio EQ's cut slopes (dB an octave): each six is one order of a Butterworth cascade. */
export const EQ_SLOPES = [6, 12, 18, 24, 36, 48];
/** The most sections a Studio EQ cut has (48 dB: four), each of which a song may give on its own. */
export const CUT_SECTIONS = 4;
/**
 * Studio EQ's Proportional Q: how much a bell narrows as its gain grows (Off keeps the Q as set). The
 * asymmetric ones narrow cuts three times as much as boosts: broad lifts, surgical dips.
 */
export const PROPORTIONAL_Q = [
  'Off',
  'Light',
  'Medium',
  'Strong',
  'Asymmetric light',
  'Asymmetric medium',
  'Asymmetric strong',
];
/** Studio EQ's bells, low to high. */
export const STUDIO_EQ_BELLS = 4;

/** Dual Delay's note values, in quarter notes; its groove stretches each (50% straight, 75% dotted, 33% triplet). */
export const DELAY_NOTES: { name: string; beats: number }[] = [
  { name: '1/1', beats: 4 },
  { name: '1/2', beats: 2 },
  { name: '1/4', beats: 1 },
  { name: '1/8', beats: 0.5 },
  { name: '1/16', beats: 0.25 },
  { name: '1/32', beats: 0.125 },
];

const choice = (id: string, name: string, options: string[], def = 0): ParamDef => ({
  id,
  name,
  min: 0,
  max: options.length - 1,
  default: def,
  step: 1,
  options,
});

function studioEqParams(): ParamDef[] {
  const slopes = EQ_SLOPES.map((s) => `${s} dB`);
  const cutQ = (id: string, name: string): ParamDef => ({
    id,
    name,
    min: 0.5,
    max: 6,
    default: Math.SQRT1_2,
    scale: 'log',
  });
  const shelfQ = (id: string, name: string): ParamDef => ({
    id,
    name,
    min: 0.1,
    max: 6,
    default: Math.SQRT1_2,
    scale: 'log',
  });
  // a cut's sections one by one, for an exact sound: each a frequency as a share of the cut's (0: the
  // slope's own section) and a Q (0: first order)
  const sections = (key: string, name: string): ParamDef[] =>
    Array.from({ length: CUT_SECTIONS }, (_, i): ParamDef[] => [
      {
        id: `${key}S${i + 1}F`,
        name: `${name} Section ${i + 1} Freq`,
        min: 0,
        max: 10,
        default: 0,
        unit: '×',
        hidden: true,
      },
      {
        id: `${key}S${i + 1}Q`,
        name: `${name} Section ${i + 1} Q`,
        min: 0,
        max: 100,
        default: Math.SQRT1_2,
        hidden: true,
      },
    ]).flat();
  const bellFreqs = [200, 600, 2000, 6000];
  const bells: ParamDef[] = [];
  for (let b = 1; b <= STUDIO_EQ_BELLS; b++) {
    bells.push(
      onOff(`p${b}On`, `Bell ${b}`, 1),
      hz(`p${b}Freq`, `Bell ${b} Freq`, 20, 20000, bellFreqs[b - 1] ?? 1000),
      db(`p${b}Gain`, `Bell ${b} Gain`, -24, 24, 0),
      { id: `p${b}Q`, name: `Bell ${b} Q`, min: 0.1, max: 100, default: 1, scale: 'log' },
    );
  }
  return [
    onOff('lcOn', 'Low Cut'),
    hz('lcFreq', 'Low Cut Freq', 10, 2000, 80),
    choice('lcSlope', 'Low Cut Slope', slopes, 3),
    cutQ('lcQ', 'Low Cut Q'),
    onOff('lsOn', 'Low Shelf', 1),
    hz('lsFreq', 'Low Shelf Freq', 20, 2000, 100),
    db('lsGain', 'Low Shelf Gain', -24, 24, 0),
    shelfQ('lsQ', 'Low Shelf Q'),
    ...bells,
    onOff('hsOn', 'High Shelf', 1),
    hz('hsFreq', 'High Shelf Freq', 500, 20000, 10000),
    db('hsGain', 'High Shelf Gain', -24, 24, 0),
    shelfQ('hsQ', 'High Shelf Q'),
    onOff('hcOn', 'High Cut'),
    hz('hcFreq', 'High Cut Freq', 500, 22000, 16000),
    choice('hcSlope', 'High Cut Slope', slopes, 1),
    cutQ('hcQ', 'High Cut Q'),
    db('output', 'Output', -24, 24, 0),
    choice('propQ', 'Proportional Q', PROPORTIONAL_Q),
    ...sections('lc', 'Low Cut'),
    ...sections('hc', 'High Cut'),
  ];
}

const noteParam = (id: string, name: string, def: number): ParamDef =>
  choice(
    id,
    name,
    DELAY_NOTES.map((n) => n.name),
    def,
  );
const groove = (id: string, name: string, def: number): ParamDef => ({
  id,
  name,
  min: 10,
  max: 100,
  default: def,
  unit: '%',
});

/** Gain's Mode: what becomes of the two sides. */
export const GAIN_MODES = ['Stereo', 'Mono', 'Left', 'Right', 'Swap', 'Side'];
export const FILTER_TYPES = ['Low Pass', 'High Pass', 'Band Pass', 'Notch'];
export const LFO_SHAPES = ['Sine', 'Triangle', 'Ramp Up', 'Ramp Down', 'Square', 'Random'];
/** How many bands a Vocoder may have, by its Bands option. */
export const VOCODER_BANDS = [8, 12, 16, 20, 24, 32];
export const VOCODER_VOICES = ['Side chain', 'This track'];
export const VOCODER_CARRIERS = ['This track', 'Side chain', 'Noise', 'Buzz'];
export const SHIFT_GRAINS = ['Short', 'Medium', 'Long'];
export const AMP_MODELS = ['Clean', 'Crunch', 'Lead', 'Bass'];
export const AMP_CABINETS = ['Off', '1×12 Combo', '2×12 Open', '4×12 Closed', 'Bass 8×10'];
export const DYNEQ_TYPES = ['Bell', 'Low Shelf', 'High Shelf'];
export const MULTIBAND_NAMES = ['Low', 'Low Mid', 'High Mid', 'High'];
export const ANALYZER_TILTS = [0, 3, 4.5];
/** Chord Trigger's shapes: semitones above the key struck. */
export const CHORD_SHAPES: { name: string; steps: number[] }[] = [
  { name: 'Major', steps: [0, 4, 7] },
  { name: 'Minor', steps: [0, 3, 7] },
  { name: 'Sus2', steps: [0, 2, 7] },
  { name: 'Sus4', steps: [0, 5, 7] },
  { name: 'Diminished', steps: [0, 3, 6] },
  { name: 'Augmented', steps: [0, 4, 8] },
  { name: 'Fifth', steps: [0, 7] },
  { name: 'Octave', steps: [0, 12] },
  { name: 'Major 7', steps: [0, 4, 7, 11] },
  { name: 'Minor 7', steps: [0, 3, 7, 10] },
  { name: 'Dominant 7', steps: [0, 4, 7, 10] },
  { name: 'Minor 7♭5', steps: [0, 3, 6, 10] },
  { name: 'Major 6', steps: [0, 4, 7, 9] },
  { name: 'Minor 6', steps: [0, 3, 7, 9] },
  { name: 'Add 9', steps: [0, 4, 7, 14] },
  { name: 'Major 9', steps: [0, 4, 7, 11, 14] },
  { name: 'Minor 9', steps: [0, 3, 7, 10, 14] },
];
export const REPEAT_RATES = ['1/4', '1/8', '1/8T', '1/16', '1/16T', '1/32', '1/32T', '1/64'];
/** Each of REPEAT_RATES in quarter notes. */
export const REPEAT_BEATS = [1, 0.5, 1 / 3, 0.25, 1 / 6, 0.125, 1 / 12, 0.0625];

const signed = (id: string, name: string, def = 0, unit = '%', range = 100): ParamDef => ({
  id,
  name,
  min: -range,
  max: range,
  default: def,
  unit,
});

/** A Multiband Compressor's four bands: each one's switch, threshold, ratio, attack, release and gain. */
function multibandParams(): ParamDef[] {
  const out: ParamDef[] = [];
  const attacks = [30, 15, 8, 3];
  const releases = [220, 160, 110, 70];
  MULTIBAND_NAMES.forEach((name, i) => {
    const b = i + 1;
    out.push(
      onOff(`on${b}`, `${name} On`, 1),
      db(`t${b}`, `${name} Threshold`, -60, 0, -24),
      { id: `r${b}`, name: `${name} Ratio`, min: 1, max: 20, default: 3, scale: 'log' },
      ms(`a${b}`, `${name} Attack`, 0.1, 200, attacks[i] as number),
      ms(`l${b}`, `${name} Release`, 10, 1000, releases[i] as number),
      db(`g${b}`, `${name} Gain`, -18, 18, 0),
    );
  });
  return out;
}

/** A Dynamic EQ's four bands: each one's switch, shape, frequency, Q, gain, threshold and dynamic gain. */
function dynEqParams(): ParamDef[] {
  const out: ParamDef[] = [];
  const freqs = [110, 450, 3200, 9000];
  const types = [1, 0, 0, 2];
  for (let b = 1; b <= 4; b++) {
    out.push(
      onOff(`on${b}`, `Band ${b}`, 1),
      choice(`t${b}`, `Band ${b} Type`, DYNEQ_TYPES, types[b - 1]),
      hz(`f${b}`, `Band ${b} Freq`, 20, 20000, freqs[b - 1] as number),
      { id: `q${b}`, name: `Band ${b} Q`, min: 0.3, max: 12, default: 1.2, scale: 'log' },
      db(`g${b}`, `Band ${b} Gain`, -18, 18, 0),
      db(`th${b}`, `Band ${b} Threshold`, -70, 0, -30),
      db(`rg${b}`, `Band ${b} Dynamic`, -18, 18, 0),
    );
  }
  return out;
}

export const PLUGINS: PluginDef[] = [
  {
    type: 'eq',
    presets: MORE_PRESETS.eq,
    name: 'Channel EQ',
    kind: 'audio',
    category: 'EQ',
    description: 'Low and high cut, two shelves and three bells, drawn as one curve.',
    params: [
      onOff('hpOn', 'Low Cut'),
      hz('hpFreq', 'Low Cut Freq', 20, 1000, 80),
      hz('lsFreq', 'Low Shelf Freq', 30, 1000, 120),
      db('lsGain', 'Low Shelf Gain', -18, 18, 0),
      hz('b1Freq', 'Low Mid Freq', 40, 16000, 250),
      db('b1Gain', 'Low Mid Gain', -18, 18, 0),
      q('b1Q', 'Low Mid Q'),
      hz('b2Freq', 'Mid Freq', 40, 16000, 1000),
      db('b2Gain', 'Mid Gain', -18, 18, 0),
      q('b2Q', 'Mid Q'),
      hz('b3Freq', 'High Mid Freq', 40, 16000, 4000),
      db('b3Gain', 'High Mid Gain', -18, 18, 0),
      q('b3Q', 'High Mid Q'),
      hz('hsFreq', 'High Shelf Freq', 1000, 16000, 8000),
      db('hsGain', 'High Shelf Gain', -18, 18, 0),
      onOff('lpOn', 'High Cut'),
      hz('lpFreq', 'High Cut Freq', 1000, 20000, 16000),
      db('output', 'Output', -24, 24, 0),
    ],
  },
  {
    type: 'peq',
    presets: MORE_PRESETS.peq,
    name: 'Parametric EQ',
    kind: 'audio',
    category: 'EQ',
    description:
      'Eight free bands, each a cut, shelf, bell, notch or band pass at any frequency and Q, on both sides, or on the middle (what they share) or the side (what differs) alone.',
    params: peqParams(),
  },
  {
    type: 'studioeq',
    name: 'Studio EQ',
    kind: 'audio',
    category: 'EQ',
    description:
      'Low and high cuts from 6 to 48 dB an octave, two shelves and four bells, drawn as one curve. With Proportional Q a bell narrows as it boosts or cuts harder.',
    params: studioEqParams(),
    presets: [
      {
        name: 'Vocal Clarity',
        params: {
          lcOn: 1,
          lcFreq: 90,
          p1Gain: -3,
          p1Freq: 300,
          p1Q: 1.2,
          p3Gain: 2.5,
          p3Freq: 3200,
          p3Q: 0.9,
          hsGain: 3,
          hsFreq: 11000,
          propQ: 2,
        },
      },
      {
        name: 'Vocal De-mud',
        params: {
          lcOn: 1,
          lcFreq: 110,
          p1Gain: -4,
          p1Freq: 350,
          p1Q: 1.5,
          p2Gain: -2.5,
          p2Freq: 850,
          p2Q: 1.6,
          p4Gain: 1.5,
          p4Freq: 7000,
          propQ: 6,
        },
      },
      {
        name: 'Kick',
        params: {
          lcOn: 1,
          lcFreq: 30,
          p1Gain: 4,
          p1Freq: 60,
          p1Q: 1.2,
          p2Gain: -5,
          p2Freq: 380,
          p2Q: 1.4,
          p3Gain: 3,
          p3Freq: 3500,
          p3Q: 1.3,
          propQ: 5,
        },
      },
      {
        name: 'Snare',
        params: {
          lcOn: 1,
          lcFreq: 80,
          p1Gain: 2,
          p1Freq: 200,
          p1Q: 1.2,
          p2Gain: -3,
          p2Freq: 650,
          p2Q: 1.8,
          p3Gain: 3,
          p3Freq: 5000,
          p3Q: 1,
          hsGain: 2,
          hsFreq: 10000,
          propQ: 5,
        },
      },
      {
        name: 'Bass',
        params: {
          lcOn: 1,
          lcFreq: 32,
          lcSlope: 1,
          p1Gain: 3,
          p1Freq: 80,
          p1Q: 1,
          p2Gain: -3,
          p2Freq: 260,
          p2Q: 1.5,
          p3Gain: 2,
          p3Freq: 900,
          p3Q: 1.4,
          hcOn: 1,
          hcFreq: 9000,
        },
      },
      {
        name: 'Acoustic Guitar',
        params: {
          lcOn: 1,
          lcFreq: 85,
          p1Gain: -3,
          p1Freq: 220,
          p1Q: 1.2,
          p3Gain: 2,
          p3Freq: 2600,
          p3Q: 1,
          hsGain: 3,
          hsFreq: 12000,
          propQ: 2,
        },
      },
      { name: 'Air', params: { p4Gain: 1.5, p4Freq: 8000, p4Q: 0.7, hsGain: 4, hsFreq: 13000 } },
      { name: 'Reverb Return', params: { lcOn: 1, lcFreq: 250, hcOn: 1, hcFreq: 8000 } },
      {
        name: 'Telephone',
        params: { lcOn: 1, lcFreq: 450, hcOn: 1, hcFreq: 3200, hcSlope: 3, p2Gain: 4, p2Freq: 1500, p2Q: 1 },
      },
      {
        name: 'Master Polish',
        params: {
          lcOn: 1,
          lcFreq: 24,
          lsGain: 1,
          lsFreq: 80,
          p2Gain: -1,
          p2Freq: 320,
          p2Q: 0.8,
          hsGain: 1.5,
          hsFreq: 12000,
        },
      },
    ],
  },
  {
    type: 'precisioneq',
    name: 'Precision EQ',
    kind: 'audio',
    category: 'EQ',
    description:
      'Up to 24 bands, each any shape and slope, on both sides, one side, the middle or the side; a bell or shelf can move with the sound. Zero Latency, Natural Phase or Linear Phase.',
    params: precisionParams(),
    presets: [
      {
        name: 'Vocal Clean-Up',
        params: {
          t1: 3,
          f1: 90,
          s1: 3,
          t2: 1,
          f2: 300,
          g2: -2.5,
          q2: 1.4,
          t3: 1,
          f3: 3200,
          g3: 1.5,
          q3: 1.2,
          t4: 1,
          f4: 6500,
          g4: 0,
          q4: 3,
          d4: -6,
        },
      },
      {
        name: 'Mix Bus Polish',
        params: {
          mode: 1,
          t1: 3,
          f1: 25,
          s1: 3,
          t2: 2,
          f2: 90,
          g2: 1,
          q2: 0.7,
          t3: 4,
          f3: 12000,
          g3: 1.5,
          q3: 0.7,
          t4: 3,
          f4: 120,
          s4: 1,
          w4: 4,
        },
      },
      {
        name: 'Kick Tight',
        params: {
          t1: 3,
          f1: 30,
          s1: 5,
          t2: 1,
          f2: 55,
          g2: 2.5,
          q2: 1.5,
          t3: 1,
          f3: 380,
          g3: -4,
          q3: 2.5,
          t4: 1,
          f4: 4000,
          g4: 2,
          q4: 1.2,
        },
      },
      {
        name: 'Tame Harsh Peaks',
        params: { t1: 1, f1: 2800, g1: 0, q1: 2.5, d1: -6, t2: 1, f2: 5200, g2: 0, q2: 3, d2: -5 },
      },
      {
        name: 'Mid/Side Master',
        params: {
          mode: 1,
          t1: 3,
          f1: 120,
          s1: 1,
          w1: 4,
          t2: 4,
          f2: 9000,
          g2: 1.5,
          q2: 0.7,
          w2: 4,
          t3: 1,
          f3: 2500,
          g3: 0.8,
          q3: 0.8,
          w3: 3,
        },
      },
      { name: 'Telephone', params: { t1: 7, f1: 1400, q1: 1.2, s1: 3, g1: 0, output: 6 } },
    ],
    sidechain: true,
    scope: true,
  },
  {
    type: 'passiveeq',
    name: 'Passive EQ',
    kind: 'audio',
    category: 'EQ',
    description:
      'A mastering EQ that bends like a passive one: four bands a side, each a shelf or a bell to boost or cut, overlapping boosts sharing rather than adding up, a narrow shelf dipping just inside its corner; stepped, for recall.',
    params: passiveParams(),
    presets: [
      {
        name: 'Weight and Air',
        params: { l1mode: 2, l1freq: 3, l1gain: 2.5, l1width: 3, l4mode: 2, l4freq: 9, l4gain: 2, l4width: 5 },
      },
      {
        name: 'Low End Tidy',
        params: { lhp: 3, l1mode: 2, l1freq: 4, l1gain: 3, l1width: 8, l2mode: 0, l2freq: 4, l2gain: 1.5, l2width: 4 },
      },
      {
        name: 'Gentle Presence',
        params: { l3mode: 2, l3freq: 7, l3gain: 1.5, l3width: 1, l4mode: 2, l4freq: 10, l4gain: 2, l4width: 3 },
      },
      {
        name: 'Calm the Top',
        params: { l3mode: 0, l3freq: 8, l3gain: 2, l3width: 3, l4mode: 2, l4freq: 10, l4gain: 1.5, l4width: 7 },
      },
      {
        name: 'Wide Air (Mid/Side)',
        params: {
          stereo: 1,
          link: 0,
          r4mode: 2,
          r4freq: 9,
          r4gain: 2.5,
          r4width: 4,
          r1mode: 0,
          r1freq: 4,
          r1gain: 3,
          r1width: 2,
        },
      },
    ],
  },
  {
    type: 'dyneq',
    name: 'Dynamic EQ',
    kind: 'audio',
    category: 'EQ',
    sidechain: true,
    scope: true,
    description:
      "Four bands whose gain moves with the sound: each has a gain that's always there and a Dynamic gain that comes in as the band goes over its threshold (down: a harsh or boomy note tamed only while it sounds; up: a band lifted when it speaks). With a side chain the bands listen to another track: a bass that makes room for the kick only where the kick is.",
    params: [
      ...dynEqParams(),
      ms('attack', 'Attack', 0.5, 100, 8),
      ms('release', 'Release', 10, 1000, 120),
      db('output', 'Output', -24, 24, 0),
    ],
    presets: [
      { name: 'Tame Harshness', params: { on1: 0, on2: 0, f3: 3400, q3: 2.2, th3: -34, rg3: -7, on4: 0 } },
      { name: 'De-boom', params: { t1: 0, f1: 140, q1: 1.6, th1: -30, rg1: -8, on2: 0, on3: 0, on4: 0 } },
      {
        name: 'Vocal Smooth',
        params: {
          on1: 0,
          f2: 320,
          q2: 1.4,
          th2: -32,
          rg2: -4,
          f3: 4200,
          q3: 2,
          th3: -36,
          rg3: -6,
          t4: 2,
          f4: 9000,
          g4: 1.5,
        },
      },
      {
        name: 'Duck for the Kick',
        params: { t1: 1, f1: 120, th1: -36, rg1: -9, on2: 0, on3: 0, on4: 0, attack: 2, release: 90 },
      },
      {
        name: 'Bring Out Detail',
        params: { on1: 0, on2: 0, f3: 2800, q3: 1, th3: -40, rg3: 4, t4: 2, f4: 8000, th4: -44, rg4: 3 },
      },
    ],
  },
  {
    type: 'compressor',
    presets: MORE_PRESETS.compressor,
    name: 'Compressor',
    kind: 'audio',
    category: 'Dynamics',
    sidechain: true,
    description: 'A feed-forward compressor with a soft knee and a parallel mix.',
    params: [
      db('threshold', 'Threshold', -60, 0, -18),
      { id: 'ratio', name: 'Ratio', min: 1, max: 20, default: 3, scale: 'log', unit: ':1' },
      ms('attack', 'Attack', 0.1, 200, 10),
      ms('release', 'Release', 5, 2000, 120),
      db('knee', 'Knee', 0, 24, 6),
      db('makeup', 'Make-up', -12, 24, 0),
      pct('mix', 'Mix', 100),
      {
        id: 'detector',
        name: 'Detector',
        min: 0,
        max: 1,
        default: 0,
        step: 1,
        options: ['Log', 'Linear'],
      },
    ],
  },
  {
    type: 'charcomp',
    name: 'Character Compressor',
    kind: 'audio',
    category: 'Dynamics',
    sidechain: true,
    description:
      "One compressor, six circuits: Clean (even and transparent), FET (fast and forward: it hears its own output), VCA (punchy, even in decibels), Opto (slow to let go after long, deep compression), Table (feed-forward through a gain table from Ratio and Knee or from a song's own curve, the gain eased in linear terms; with Detector Time off it follows the waveform) and Feedback (a gain cell in a loop that hears its own output, exponential or a power law with a floor). Then auto gain, a soft or hard output stage, a limiter and a parallel mix.",
    params: [
      choice('circuit', 'Circuit', COMP_CIRCUITS),
      db('threshold', 'Threshold', -60, 0, -20),
      { id: 'ratio', name: 'Ratio', min: 1, max: 30, default: 4, scale: 'log', unit: ':1' },
      ms('attack', 'Attack', 0.05, 200, 10),
      ms('release', 'Release', 5, 3000, 150),
      pct('knee', 'Knee', 40),
      choice('detector', 'Detector', ['Peak', 'RMS']),
      db('makeup', 'Make-up', -12, 24, 0),
      onOff('autoGain', 'Auto Gain'),
      choice('saturation', 'Output', COMP_SATURATION),
      onOff('limiter', 'Limiter'),
      db('limit', 'Limit At', -24, 6, 0),
      pct('mix', 'Mix', 100),
      // Table and Feedback: Table's release once the reduction is light, Feedback's while still over (Off: Release's own)
      { ...ms('release2', 'Release 2', 0, 3000, 0, false), offAtMin: true },
      // Table: the detector's fall (Peak) or average (RMS); Off reads the level as it comes
      { ...ms('detTime', 'Detector Time', 0, 1000, 150, false), offAtMin: true },
      // Table with a song's own curve (settings.curve): where its last point sits, over the threshold
      db('curveTop', 'Curve Top', 0, 60, 30),
      // Feedback: its gain cell, the power law's power, and the deepest the cell goes (Off: no floor)
      choice('cell', 'Gain Cell', COMP_CELLS, 1),
      { id: 'cellPower', name: 'Cell Power', min: 1, max: 8, default: 4 },
      { ...db('cellFloor', 'Cell Floor', -60, -6, -20), offAtMin: true },
    ],
    presets: [
      {
        name: 'Vocal',
        params: { threshold: -20, ratio: 3, attack: 6, release: 120, knee: 60, detector: 1, makeup: 4 },
      },
      {
        name: 'Vocal Upfront',
        params: {
          circuit: 1,
          threshold: -24,
          ratio: 4,
          attack: 1.5,
          release: 80,
          knee: 30,
          makeup: 6,
          saturation: 1,
          limiter: 1,
          limit: -1,
        },
      },
      {
        name: 'Drums',
        params: {
          circuit: 1,
          threshold: -18,
          ratio: 4,
          attack: 8,
          release: 120,
          knee: 30,
          makeup: 5,
          saturation: 1,
          limiter: 1,
        },
      },
      {
        name: 'Drum Crush',
        params: {
          circuit: 1,
          threshold: -36,
          ratio: 20,
          attack: 0.2,
          release: 60,
          knee: 10,
          makeup: 12,
          saturation: 2,
          mix: 35,
        },
      },
      { name: 'Bass', params: { circuit: 3, threshold: -22, ratio: 4, attack: 10, release: 150, knee: 40, makeup: 4 } },
      {
        name: 'Piano',
        params: { circuit: 3, threshold: -20, ratio: 2.5, attack: 15, release: 300, knee: 50, makeup: 3 },
      },
      {
        name: 'Acoustic Guitar',
        params: { threshold: -22, ratio: 3, attack: 12, release: 150, knee: 50, detector: 1, makeup: 4 },
      },
      {
        name: 'Gentle Bus',
        params: { circuit: 2, threshold: -16, ratio: 2, attack: 30, release: 300, knee: 50, makeup: 1.5 },
      },
      {
        name: 'Bus Glue',
        params: { circuit: 2, threshold: -20, ratio: 4, attack: 10, release: 100, knee: 20, makeup: 3, mix: 70 },
      },
      {
        name: 'Leveler',
        params: { circuit: 3, threshold: -28, ratio: 3, attack: 30, release: 800, knee: 70, makeup: 6 },
      },
    ],
  },
  {
    type: 'gate',
    presets: MORE_PRESETS.gate,
    name: 'Noise Gate',
    kind: 'audio',
    category: 'Dynamics',
    sidechain: true,
    description: 'Closes below the threshold, by as much as the range.',
    params: [
      db('threshold', 'Threshold', -90, 0, -50),
      db('range', 'Range', -90, 0, -60),
      ms('attack', 'Attack', 0.1, 50, 1),
      ms('hold', 'Hold', 0, 500, 20, false),
      ms('release', 'Release', 5, 2000, 100),
    ],
  },
  {
    type: 'expander',
    name: 'Expander Gate',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'A gate, an expander, an upward expander or a ducker: six styles, a ratio, range and knee, hold and lookahead, a side chain with its own filters, Wet and Dry, and Delta to hear what it takes away.',
    params: [
      choice('style', 'Style', ['Classic', 'Clean', 'Vocal', 'Guitar', 'Upward', 'Ducking']),
      db('threshold', 'Threshold', -80, 0, -40),
      { id: 'ratio', name: 'Ratio', min: 1, max: 100, default: 100, unit: ':1', scale: 'log' },
      db('range', 'Range', 0, 100, 60),
      ms('attack', 'Attack', 0.01, 1000, 1),
      ms('release', 'Release', 5, 5000, 150),
      ms('hold', 'Hold', 0, 250, 20, false),
      db('knee', 'Knee', 0, 30, 0),
      ms('lookahead', 'Lookahead', 0, 10, 0, false),
      { ...hz('scLow', 'Side Chain Low Cut', 20, 2000, 20), offAtMin: true },
      hz('scHigh', 'Side Chain High Cut', 500, 20000, 20000),
      onOff('audition', 'Audition'),
      choice('channels', 'Channels', ['Stereo', 'Left/Right', 'Mid/Side']),
      db('wet', 'Wet', -36, 12, 0),
      { ...db('dry', 'Dry', -60, 12, -60), offAtMin: true },
      onOff('delta', 'Delta'),
    ],
    presets: [
      {
        name: 'Snare Tight',
        params: {
          threshold: -24,
          ratio: 100,
          range: 40,
          attack: 0.05,
          hold: 40,
          release: 80,
          lookahead: 2,
          scLow: 150,
        },
      },
      {
        name: 'Kick Clean',
        params: {
          threshold: -22,
          ratio: 100,
          range: 60,
          attack: 0.05,
          hold: 30,
          release: 120,
          lookahead: 2,
          scHigh: 2000,
        },
      },
      {
        name: 'Toms Open Up',
        params: { style: 1, threshold: -30, range: 30, attack: 0.5, hold: 80, release: 300, scLow: 60 },
      },
      {
        name: 'Vocal Breaths',
        params: { style: 2, threshold: -50, ratio: 3, range: 12, attack: 5, hold: 50, release: 250, knee: 10 },
      },
      {
        name: 'Guitar Hum Away',
        params: { style: 3, threshold: -55, ratio: 4, range: 30, attack: 2, hold: 60, release: 400 },
      },
      { name: 'Drum Punch Up', params: { style: 4, threshold: -24, ratio: 30, range: 6, attack: 0.5, release: 80 } },
      {
        name: 'Duck Under the Kick',
        params: { style: 5, threshold: -30, range: 8, attack: 1, hold: 10, release: 120 },
      },
      {
        name: 'Room Mic Snap',
        params: { threshold: -28, ratio: 100, range: 50, attack: 0.1, hold: 60, release: 180, dry: -12 },
      },
    ],
    sidechain: true,
  },
  {
    type: 'punchcomp',
    name: 'Punch Compressor',
    kind: 'audio',
    category: 'Dynamics',
    sidechain: true,
    description:
      "A character compressor driven by its input: ratios from colour only to a wall, optical cells, Snap to keep a hit's crack, saturation that leans even then odd, a detector with its own EQ (it can hear another track: a side chain), and Blend.",
    params: [
      db('input', 'Input', 0, 36, 6),
      ms('attack', 'Attack', 0.05, 40, 5),
      ms('release', 'Release', 50, 3000, 200),
      db('output', 'Output', -24, 24, 0),
      choice('ratio', 'Ratio', ['1:1', '1.5:1', '2:1', '3:1', '4:1', '6:1', '8:1', '10:1', '20:1', 'Brick'], 4),
      choice('opto', 'Optical', ['Off', 'Cell 1', 'Cell 2']),
      { id: 'snap', name: 'Snap', min: 0, max: 10, default: 2 },
      { id: 'saturation', name: 'Saturation', min: 0, max: 10, default: 0 },
      { ...hz('detHp', 'Detector Low Cut', 12, 1000, 12), offAtMin: true },
      db('detGain', 'Detector Band', -30, 30, 0),
      hz('detFreq', 'Detector Band Freq', 40, 10000, 3000),
      { id: 'detWidth', name: 'Detector Band Width', min: 0.1, max: 5, default: 1, unit: 'oct' },
      onOff('listen', 'Listen'),
      choice('link', 'Link', ['Linked', 'Summed', 'Dual Mono']),
      pct('blend', 'Blend', 100),
    ],
    presets: [
      {
        name: 'Vocal Upfront',
        params: { input: 10, attack: 5, release: 300, ratio: 3, snap: 2, saturation: 2, output: -2 },
      },
      {
        name: 'Snare Crack',
        params: { input: 20, attack: 0.5, release: 150, ratio: 5, snap: 6, saturation: 3, output: -6 },
      },
      {
        name: 'Room Smash',
        params: { input: 30, attack: 2, release: 80, ratio: 9, snap: 0, saturation: 5, output: -10, blend: 40 },
      },
      {
        name: 'Bass Even',
        params: { input: 12, attack: 10, release: 400, ratio: 4, opto: 1, saturation: 3, detHp: 30 },
      },
      {
        name: 'Esses Drive It',
        params: { input: 8, attack: 1, release: 120, ratio: 3, detGain: 12, detFreq: 6000, detWidth: 2 },
      },
      { name: 'Guitar Sustain', params: { input: 18, attack: 1, release: 600, ratio: 6, saturation: 4, output: -6 } },
      { name: 'Colour Only', params: { input: 0, ratio: 0, saturation: 4 } },
    ],
    scope: true,
  },
  {
    type: 'colorbox',
    name: 'Color Box',
    kind: 'audio',
    category: 'Distortion',
    description:
      'Saturation, then compression in five characters, then density that lifts the quiet parts. Each stage is off at 0, and Auto Gain keeps the level.',
    params: [
      { id: 'saturation', name: 'Saturation', min: 0, max: 10, default: 3 },
      db('headroom', 'Headroom', 0, 24, 12),
      pct('satMix', 'Saturation Mix', 100),
      { id: 'compression', name: 'Compression', min: 0, max: 10, default: 3 },
      choice('style', 'Character', ['Bite', 'Round', 'Glue', 'Pump', 'Smash'], 2),
      { ...hz('compHp', 'Compression Low Cut', 20, 500, 20), offAtMin: true },
      choice('link', 'Link', ['Linked', 'Dual Mono']),
      pct('compMix', 'Compression Mix', 100),
      { id: 'density', name: 'Density', min: 0, max: 10, default: 2 },
      choice('focus', 'Density Range', ['Full', 'Mids', 'Top']),
      onOff('autoGain', 'Auto Gain', 1),
      db('output', 'Output', -18, 18, 0),
      pct('mix', 'Mix', 100),
    ],
    presets: [
      {
        name: 'Mix Bus Weight',
        params: { saturation: 2, headroom: 15, compression: 3, style: 2, compHp: 90, density: 2 },
      },
      {
        name: 'Drum Bus Smack',
        params: { saturation: 5, headroom: 9, compression: 6, style: 0, compMix: 60, density: 3, focus: 1 },
      },
      { name: 'Vocal Forward', params: { saturation: 3, compression: 5, style: 1, density: 4, focus: 2 } },
      { name: 'Bass Thick', params: { saturation: 6, headroom: 8, compression: 4, style: 1, density: 5 } },
      { name: 'Room Pump', params: { saturation: 4, compression: 9, style: 3, compMix: 50, density: 0 } },
      { name: 'Parallel Smash', params: { saturation: 6, compression: 10, style: 4, compMix: 35, density: 0 } },
      {
        name: 'Keys Glow',
        params: { saturation: 4, satMix: 60, compression: 2, style: 2, density: 3, focus: 1 },
      },
      { name: 'Density Only', params: { saturation: 0, compression: 0, density: 6 } },
    ],
    scope: true,
  },
  {
    type: 'softener',
    presets: MORE_PRESETS.softener,
    name: 'Transient Softener',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'Pulls down the first milliseconds of each attack (a close mic’s click, a hammer, a mallet) against the body of the note.',
    params: [
      pct('amount', 'Amount', 50),
      ms('fast', 'Fast', 0.1, 5, 0.4),
      ms('slow', 'Slow', 2, 50, 10),
      ms('release', 'Release', 5, 200, 30),
    ],
  },
  {
    type: 'tamer',
    name: 'Resonance Tamer',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'Finds the narrow peaks that stick out of a sound (harshness, ringing, a whistle) and turns down just those, only while they sound. Delta plays what it takes out.',
    params: [
      choice('mode', 'Mode', ['Relative', 'Absolute']),
      pct('amount', 'Amount', 40),
      pct('focus', 'Focus', 50),
      db('maxCut', 'Max Cut', -36, -1, -12),
      ms('attack', 'Attack', 1, 100, 5),
      ms('release', 'Release', 10, 1000, 80),
      hz('from', 'Listen From', 20, 16000, 20),
      hz('to', 'Listen To', 100, 20000, 20000),
      hz('e1Freq', 'Band 1', 100, 16000, 3000),
      db('e1Gain', 'Band 1 Gain', -12, 12, 0),
      { id: 'e1Width', name: 'Band 1 Width', min: 0.2, max: 4, default: 1, unit: 'oct' },
      hz('e2Freq', 'Band 2', 100, 16000, 8000),
      db('e2Gain', 'Band 2 Gain', -12, 12, 0),
      { id: 'e2Width', name: 'Band 2 Width', min: 0.2, max: 4, default: 1, unit: 'oct' },
      choice('stereo', 'Stereo', ['Left/Right', 'Mid/Side']),
      pct('link', 'Link', 100),
      { id: 'balance', name: 'Balance', min: -100, max: 100, default: 0, unit: '%' },
      onOff('delta', 'Delta'),
      pct('mix', 'Mix', 100),
      db('output', 'Output', -12, 12, 0),
    ],
    presets: [
      {
        name: 'Vocal Harshness',
        params: { amount: 45, focus: 55, from: 900, to: 10000, e1Freq: 3200, e1Gain: 4, e1Width: 1.5 },
      },
      { name: 'Gentle Vocal', params: { amount: 25, focus: 45, from: 600, to: 12000, release: 120, mix: 80 } },
      { name: 'De-ess', params: { amount: 60, focus: 35, from: 4000, to: 12000, attack: 1, release: 40 } },
      { name: 'Cymbal Smooth', params: { amount: 55, focus: 75, from: 2500, to: 16000, attack: 2, release: 60 } },
      { name: 'Guitar Ring', params: { amount: 50, focus: 70, from: 300, to: 6000, release: 150 } },
      { name: 'Room Mic Ring', params: { amount: 45, focus: 80, from: 150, to: 4000, release: 200 } },
      { name: 'Low End Boom', params: { mode: 1, amount: 50, focus: 40, from: 30, to: 300, attack: 10, release: 150 } },
      {
        name: 'Mix Bus Presence',
        params: { amount: 30, focus: 55, from: 1500, to: 7000, e1Freq: 2800, e1Gain: 4, stereo: 1, link: 50, mix: 75 },
      },
    ],
    sidechain: true,
    scope: true,
  },
  {
    type: 'buscomp',
    name: 'Bus Compressor',
    kind: 'audio',
    category: 'Dynamics',
    description:
      "A console bus compressor that glues a mix: stepped attack, release and ratio, Auto release that breathes, a side-chain high-pass so the kick doesn't pump it, Mix, and Auto Fade.",
    params: [
      db('threshold', 'Threshold', -15, 15, 0),
      db('makeup', 'Make-Up', 0, 15, 0),
      choice('attack', 'Attack', ['0.1 ms', '0.3 ms', '1 ms', '3 ms', '10 ms', '30 ms'], 5),
      choice('release', 'Release', ['0.1 s', '0.3 s', '0.6 s', '1.2 s', 'Auto'], 4),
      choice('ratio', 'Ratio', ['2:1', '4:1', '10:1'], 1),
      { ...hz('scFilter', 'Side Chain Filter', 20, 500, 20), offAtMin: true },
      pct('mix', 'Mix', 100),
      onOff('fade', 'Auto Fade'),
      { id: 'rate', name: 'Fade Rate', min: 1, max: 60, default: 10, unit: 's', scale: 'log' },
    ],
    presets: [
      { name: 'Mix Bus Glue', params: { threshold: 4, ratio: 0, attack: 5, release: 4, makeup: 1.5 } },
      { name: 'Classic Punch', params: { threshold: 0, ratio: 1, attack: 4, release: 4, makeup: 3 } },
      { name: 'Kick Stays Out', params: { threshold: 2, ratio: 0, attack: 5, release: 4, scFilter: 90, makeup: 2 } },
      { name: 'Drum Smash', params: { threshold: -10, ratio: 2, attack: 1, release: 0, makeup: 8, mix: 40 } },
      { name: 'Parallel Drums', params: { threshold: -6, ratio: 1, attack: 2, release: 0, makeup: 6, mix: 50 } },
      { name: 'Gentle Master', params: { threshold: 6, ratio: 0, attack: 5, release: 2, makeup: 1 } },
    ],
    sidechain: true,
  },
  {
    type: 'clipper',
    name: 'Clipper',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'Cuts peaks off at a ceiling at once, with no attack or release to pump: before a limiter, it takes the sharpest peaks so the limiter has less to do. Softness rounds the corner; oversampling keeps the overtones it makes from folding back down.',
    params: [
      db('drive', 'Drive', 0, 24, 0),
      db('ceiling', 'Ceiling', -12, 0, -1),
      pct('softness', 'Softness', 30),
      choice('oversample', 'Oversampling', ['Off', '2×', '4×'], 1),
      db('output', 'Output', -12, 12, 0),
    ],
    presets: [
      { name: 'Before Limiter', params: { drive: 2, ceiling: -1, softness: 30, oversample: 1 } },
      { name: 'Drum Bus', params: { drive: 4, ceiling: -3, softness: 10, oversample: 1 } },
      { name: 'Soft', params: { drive: 3, ceiling: -1.5, softness: 80, oversample: 1 } },
      { name: 'Hard', params: { drive: 3, ceiling: -1, softness: 0, oversample: 2 } },
    ],
  },
  {
    type: 'wrecker',
    name: 'Level Wrecker',
    kind: 'audio',
    category: 'Dynamics',
    description:
      "An old PA preamp's automatic level control pushed far past sense: every hit slammed down at once, the room and the tails riding up in the gaps, and the tubes after it breaking up. Crush is how hard it levels, Distortion how hard the tubes are driven. Deluxe adds Darkness, Release (fast pumps, slow breathes), Mix (in parallel) and Character (Tube, Wreck, Broken).",
    params: [
      choice('mode', 'Mode', ['Simple', 'Deluxe']),
      { id: 'crush', name: 'Crush', min: 0, max: 10, default: 5 },
      { id: 'distortion', name: 'Distortion', min: 0, max: 10, default: 3 },
      db('output', 'Output', -24, 12, 0),
      { id: 'darkness', name: 'Darkness', min: 0, max: 10, default: 0 },
      ms('release', 'Release', 15, 1500, 120),
      pct('mix', 'Mix', 100),
      choice('character', 'Character', ['Tube', 'Wreck', 'Broken'], 1),
    ],
    presets: [
      {
        name: 'Drum Room Crush',
        params: { mode: 1, crush: 9, distortion: 4, darkness: 3, release: 90, mix: 100, character: 1, output: -2 },
      },
      {
        name: 'Gritty Vocal',
        params: { mode: 1, crush: 6, distortion: 5, darkness: 2, release: 220, mix: 100, character: 0, output: 0 },
      },
      {
        name: 'Bass Grind',
        params: { mode: 1, crush: 5, distortion: 6, darkness: 5, release: 300, mix: 100, character: 0, output: -1 },
      },
      {
        name: 'Parallel Drum Bus',
        params: { mode: 1, crush: 10, distortion: 6, darkness: 4, release: 60, mix: 35, character: 2, output: 0 },
      },
      { name: 'Simple Smash', params: { mode: 0, crush: 7, distortion: 4, output: 0 } },
    ],
    scope: true,
  },
  {
    type: 'limiter',
    name: 'Limiter',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'A look-ahead brick-wall limiter for the master. With a soft knee it starts to hold peaks back a little below the ceiling, so it eases into the limit. In Follower mode its gain follows the level: Attack, Release and the level’s Fall are each the time to go nine tenths of the way.',
    params: [
      db('gain', 'Gain', 0, 24, 0),
      db('ceiling', 'Ceiling', -12, 0, -1),
      ms('release', 'Release', 1, 1000, 50),
      ms('lookahead', 'Lookahead', 0, 10, 3, false),
      db('knee', 'Soft Knee', 0, 12, 0),
      choice('mode', 'Mode', LIMITER_MODES),
      ms('attack', 'Attack', 0.1, 20, 1.5),
      ms('fall', 'Fall', 1, 2000, 160),
    ],
    presets: [
      { name: 'Master', params: { gain: 2, ceiling: -1, release: 80, lookahead: 3, knee: 3 } },
      { name: 'Loud Master', params: { gain: 6, ceiling: -0.8, release: 60, lookahead: 5, knee: 4 } },
      { name: 'Gentle', params: { gain: 0, ceiling: -1, release: 200, lookahead: 5, knee: 8 } },
      { name: 'Vocal Peaks', params: { gain: 3, ceiling: -1, release: 20, lookahead: 2, knee: 8 } },
      { name: 'Drum Bus', params: { gain: 4, ceiling: -2, release: 30, lookahead: 1, knee: 2 } },
      { name: 'Brick Wall', params: { gain: 0, ceiling: -0.3, release: 50, lookahead: 3, knee: 0 } },
    ],
  },
  {
    type: 'multiband',
    name: 'Multiband Compressor',
    kind: 'audio',
    category: 'Dynamics',
    scope: true,
    sidechain: true,
    description:
      "The sound split at three points into four bands, each with a compressor of its own, then added back together: the low end held steady without the rest pumping, a harsh top tamed without dulling it. With a side chain each band hears that band of the other track (a bass's lows duck under the kick's, its top doesn't).",
    params: [
      hz('xLow', 'Low / Low Mid', 40, 500, 120),
      hz('xMid', 'Low Mid / High Mid', 300, 4000, 900),
      hz('xHigh', 'High Mid / High', 2000, 16000, 5000),
      ...multibandParams(),
      db('knee', 'Knee', 0, 24, 6),
      db('output', 'Output', -24, 24, 0),
      pct('mix', 'Mix', 100),
    ],
    presets: [
      { name: 'Master Glue', params: { t1: -22, r1: 2, t2: -20, r2: 1.8, t3: -20, r3: 1.8, t4: -22, r4: 2, knee: 12 } },
      { name: 'Tighten Lows', params: { xLow: 140, t1: -28, r1: 4, a1: 20, l1: 180, g1: 1.5, on2: 0, on3: 0, on4: 0 } },
      {
        name: 'Drum Bus Punch',
        params: {
          xLow: 100,
          xMid: 600,
          xHigh: 6000,
          t1: -24,
          r1: 4,
          a1: 35,
          t2: -22,
          r2: 3,
          a2: 20,
          t3: -24,
          r3: 3,
          a3: 10,
          t4: -28,
          r4: 2.5,
          a4: 2,
          g1: 1,
          g4: 1,
        },
      },
      {
        name: 'Vocal Control',
        params: {
          xLow: 160,
          xMid: 1200,
          xHigh: 6500,
          t1: -30,
          r1: 3,
          t2: -26,
          r2: 2.5,
          t3: -28,
          r3: 3,
          t4: -32,
          r4: 4,
          a4: 1,
          l4: 60,
        },
      },
      { name: 'De-harsh', params: { on1: 0, on2: 0, xMid: 2000, xHigh: 7000, t3: -30, r3: 4, a3: 3, l3: 80, on4: 0 } },
      {
        name: 'Loud',
        params: {
          t1: -30,
          r1: 4,
          g1: 3,
          t2: -28,
          r2: 3,
          g2: 2.5,
          t3: -28,
          r3: 3,
          g3: 2.5,
          t4: -32,
          r4: 3.5,
          g4: 3,
          knee: 10,
        },
      },
    ],
  },
  {
    type: 'deesser',
    name: 'De-esser',
    kind: 'audio',
    category: 'Dynamics',
    scope: true,
    description:
      'Turns a voice\'s "s" and "sh" down as they happen. It listens around its Frequency and, while that is over the threshold, takes the top of the sound down (Split: only what\'s above it, the body of the voice left alone) or the whole sound (Wide), never by more than its Range. Listen plays what it hears.',
    params: [
      hz('freq', 'Frequency', 2000, 14000, 6500),
      db('threshold', 'Threshold', -60, 0, -32),
      db('range', 'Range', 0, 24, 10),
      ms('release', 'Release', 10, 300, 60),
      choice('mode', 'Mode', ['Split', 'Wide']),
      onOff('listen', 'Listen'),
    ],
    presets: [
      { name: 'Female Vocal', params: { freq: 7200, threshold: -34, range: 9 } },
      { name: 'Male Vocal', params: { freq: 5600, threshold: -32, range: 9 } },
      { name: 'Gentle', params: { freq: 6500, threshold: -28, range: 5, release: 80 } },
      { name: 'Heavy', params: { freq: 6500, threshold: -40, range: 16, release: 45 } },
      { name: 'Cymbals', params: { freq: 9500, threshold: -30, range: 8, mode: 0, release: 90 } },
    ],
  },
  {
    type: 'transient',
    name: 'Transient Shaper',
    kind: 'audio',
    category: 'Dynamics',
    scope: true,
    description:
      "More or less of a sound's attack and of its sustain, whatever its level (no threshold to set): a snare that cracks, a kick with less ring, a room pulled up or pushed away. Attack Time is how long a hit's front is taken to be.",
    params: [
      signed('attack', 'Attack'),
      signed('sustain', 'Sustain'),
      ms('time', 'Attack Time', 5, 80, 20),
      db('output', 'Output', -24, 24, 0),
      onOff('clip', 'Soft Clip'),
      pct('mix', 'Mix', 100),
    ],
    presets: [
      { name: 'Snare Crack', params: { attack: 55, sustain: -15, time: 12, clip: 1 } },
      { name: 'Kick Punch', params: { attack: 45, sustain: -30, time: 25, clip: 1 } },
      { name: 'Tighten Room', params: { attack: 10, sustain: -60, time: 20 } },
      { name: 'Bring Up the Room', params: { attack: -10, sustain: 55, time: 20, output: -2 } },
      { name: 'Soften', params: { attack: -50, sustain: 10, time: 15 } },
      { name: 'Pluck Definition', params: { attack: 35, sustain: 0, time: 8 } },
    ],
  },
  {
    type: 'reverb',
    presets: MORE_PRESETS.reverb,
    name: 'Space Reverb',
    kind: 'audio',
    category: 'Reverb',
    description: 'An algorithmic hall: eight delay lines in a feedback matrix.',
    params: [
      ms('predelay', 'Pre-delay', 0, 250, 20, false),
      pct('size', 'Size', 60),
      { id: 'decay', name: 'Decay', min: 0.2, max: 20, default: 2.2, unit: 's', scale: 'log' },
      hz('damping', 'Damping', 1000, 20000, 7000),
      hz('lowcut', 'Low Cut', 20, 1000, 120),
      pct('width', 'Width', 100),
      pct('mix', 'Mix', 30),
    ],
  },
  {
    type: 'roomreverb',
    name: 'Room Reverb',
    kind: 'audio',
    category: 'Reverb',
    description:
      'A room you shape: its size and number of walls place the early reflections, then a dense tail rings on with its own decay for the lows and highs. From a small room to a church.',
    params: [
      ms('predelay', 'Pre-delay', 0, 200, 8, false),
      { id: 'size', name: 'Size', min: 2, max: 60, default: 14, unit: 'm', scale: 'log' },
      { id: 'walls', name: 'Walls', min: 3, max: 8, default: 6, step: 1 },
      { id: 'decay', name: 'Decay', min: 0.1, max: 20, default: 1.2, unit: 's', scale: 'log' },
      { id: 'lowDecay', name: 'Low Decay', min: 25, max: 300, default: 100, unit: '%', scale: 'log' },
      hz('crossover', 'Crossover', 50, 2000, 400),
      { id: 'highDecay', name: 'High Decay', min: 10, max: 100, default: 60, unit: '%' },
      hz('highcut', 'High Cut', 1000, 20000, 12000),
      db('lowLevel', 'Low Level', -24, 6, 0),
      pct('density', 'Density', 60),
      pct('diffusion', 'Diffusion', 70),
      pct('spread', 'Spread', 100, 200),
      pct('balance', 'Early / Late', 50),
      { ...db('dry', 'Dry', -60, 0, 0), offAtMin: true },
      { ...db('wet', 'Wet', -60, 6, -12), offAtMin: true },
    ],
    presets: [
      {
        name: 'Small Room',
        params: {
          predelay: 2,
          size: 6,
          walls: 4,
          decay: 0.45,
          lowDecay: 90,
          crossover: 300,
          highDecay: 55,
          highcut: 10000,
          lowLevel: -2,
          density: 70,
          spread: 80,
          balance: 40,
        },
      },
      {
        name: 'Studio Room',
        params: {
          predelay: 4,
          size: 10,
          walls: 6,
          decay: 0.7,
          lowDecay: 95,
          highDecay: 60,
          highcut: 11000,
          density: 70,
          diffusion: 75,
          balance: 45,
        },
      },
      {
        name: 'Drum Room',
        params: {
          predelay: 3,
          size: 12,
          walls: 4,
          decay: 0.9,
          lowDecay: 80,
          highDecay: 70,
          density: 80,
          diffusion: 60,
          spread: 120,
          balance: 45,
        },
      },
      {
        name: 'Chamber',
        params: {
          predelay: 8,
          size: 16,
          walls: 5,
          decay: 1.4,
          lowDecay: 105,
          highDecay: 60,
          highcut: 10000,
          diffusion: 85,
          spread: 110,
          balance: 55,
        },
      },
      {
        name: 'Hall',
        params: {
          predelay: 18,
          size: 30,
          walls: 6,
          decay: 2.4,
          lowDecay: 115,
          crossover: 350,
          highDecay: 55,
          highcut: 9000,
          density: 75,
          diffusion: 85,
          spread: 130,
          balance: 60,
        },
      },
      {
        name: 'Church',
        params: {
          predelay: 4,
          size: 40,
          walls: 7,
          decay: 5.5,
          lowDecay: 125,
          crossover: 400,
          highDecay: 55,
          highcut: 8000,
          lowLevel: -6,
          density: 85,
          diffusion: 100,
          spread: 160,
          balance: 65,
        },
      },
      {
        name: 'Cathedral',
        params: {
          predelay: 10,
          size: 60,
          walls: 8,
          decay: 9,
          lowDecay: 120,
          highDecay: 45,
          highcut: 6500,
          lowLevel: -4,
          density: 90,
          diffusion: 100,
          spread: 180,
          balance: 70,
        },
      },
      {
        name: 'Ambience',
        params: { predelay: 0, size: 4, walls: 6, decay: 0.3, highDecay: 70, spread: 120, balance: 25 },
      },
    ],
  },
  {
    type: 'smoothhall',
    name: 'Smooth Hall',
    kind: 'audio',
    category: 'Reverb',
    description:
      'A soft, even hall that blooms and fades without a grain: two crossed loops of slowly moving diffusers. Few settings, and it suits almost anything.',
    params: [
      ms('predelay', 'Pre-delay', 0, 200, 20, false),
      pct('size', 'Size', 60),
      { id: 'decay', name: 'Decay', min: 0.2, max: 20, default: 2, unit: 's', scale: 'log' },
      pct('density', 'Density', 80),
      hz('highcut', 'High Cut', 1000, 20000, 9000),
      hz('lowcut', 'Low Cut', 20, 1000, 100),
      { id: 'modRate', name: 'Motion Rate', min: 0.05, max: 5, default: 0.5, unit: 'Hz', scale: 'log' },
      pct('modDepth', 'Motion', 40),
      pct('spread', 'Spread', 80),
      { ...db('dry', 'Dry', -60, 0, 0), offAtMin: true },
      { ...db('wet', 'Wet', -60, 6, -12), offAtMin: true },
    ],
    presets: [
      {
        name: 'Soft Hall',
        params: {
          predelay: 25,
          size: 70,
          decay: 1.8,
          density: 90,
          highcut: 10000,
          lowcut: 120,
          modRate: 0.6,
          modDepth: 50,
          spread: 70,
        },
      },
      {
        name: 'Vocal Hall',
        params: { predelay: 60, size: 60, decay: 2.2, density: 80, highcut: 8000, lowcut: 200, modDepth: 40 },
      },
      {
        name: 'Plate',
        params: {
          predelay: 10,
          size: 35,
          decay: 1.6,
          density: 100,
          highcut: 12000,
          lowcut: 150,
          modRate: 1.2,
          modDepth: 25,
          spread: 100,
        },
      },
      {
        name: 'Large Hall',
        params: {
          predelay: 30,
          size: 100,
          decay: 3.5,
          density: 85,
          highcut: 7500,
          lowcut: 80,
          modRate: 0.4,
          modDepth: 50,
          spread: 90,
        },
      },
      {
        name: 'Pad Wash',
        params: {
          predelay: 80,
          size: 100,
          decay: 9,
          density: 100,
          highcut: 6000,
          lowcut: 150,
          modRate: 0.3,
          modDepth: 80,
          spread: 100,
        },
      },
      {
        name: 'Short Bloom',
        params: {
          predelay: 5,
          size: 25,
          decay: 0.9,
          density: 70,
          highcut: 11000,
          lowcut: 120,
          modDepth: 30,
          spread: 70,
        },
      },
    ],
  },
  {
    type: 'envreverb',
    name: 'Envelope Reverb',
    kind: 'audio',
    category: 'Reverb',
    description:
      'A reverb drawn as an envelope: after the pre-delay it swells over Attack, falls to Sustain over Decay, holds, dies over Release and stops. Gated drums, reverse swells and short bright rooms from the shape alone.',
    params: [
      ms('predelay', 'Pre-delay', 0, 1000, 10, false),
      ms('attack', 'Attack', 0, 1000, 20, false),
      ms('decay', 'Decay', 0, 1000, 250, false),
      pct('sustain', 'Sustain', 40),
      ms('hold', 'Hold', 0, 1000, 150, false),
      ms('release', 'Release', 0, 1000, 600, false),
      pct('density', 'Density', 100),
      pct('spread', 'Spread', 100, 200),
      hz('highcut', 'High Cut', 1000, 16000, 8000),
      hz('crossover', 'Crossover', 20, 10000, 400),
      { ...db('lowLevel', 'Low Level', -60, 12, 0), offAtMin: true },
      ms('dryDelay', 'Dry Delay', 0, 1000, 0, false),
      { ...db('dry', 'Dry', -60, 0, 0), offAtMin: true },
      { ...db('wet', 'Wet', -60, 12, -9), offAtMin: true },
    ],
    presets: [
      {
        name: 'Gated Snare',
        params: {
          predelay: 0,
          attack: 0,
          decay: 20,
          sustain: 100,
          hold: 160,
          release: 30,
          highcut: 9000,
          crossover: 250,
          lowLevel: -6,
          spread: 120,
        },
      },
      {
        name: 'Reverse Swell',
        params: { predelay: 0, attack: 700, decay: 0, sustain: 100, hold: 0, release: 40, highcut: 7000, spread: 150 },
      },
      {
        name: 'Bright Room',
        params: { predelay: 4, attack: 0, decay: 350, sustain: 0, hold: 0, release: 0, highcut: 12000, crossover: 300 },
      },
      {
        name: 'Long Bloom',
        params: {
          predelay: 30,
          attack: 250,
          decay: 600,
          sustain: 45,
          hold: 300,
          release: 1000,
          highcut: 6000,
          crossover: 400,
          lowLevel: -8,
          spread: 180,
        },
      },
      {
        name: 'Echo Bloom',
        params: {
          predelay: 120,
          attack: 60,
          decay: 200,
          sustain: 30,
          hold: 400,
          release: 500,
          density: 50,
          highcut: 5000,
        },
      },
    ],
  },
  {
    type: 'space',
    presets: MORE_PRESETS.space,
    name: 'Convolution Reverb',
    kind: 'audio',
    category: 'Reverb',
    description:
      'Convolution with a real space: rooms, halls and cathedrals made to a design, or a recorded or exported response.',
    params: [
      spaceParam('concert'),
      { id: 'seed', name: 'Variation', min: 0, max: 99, default: 7, step: 1 },
      { id: 'decay', name: 'Decay', min: 0.5, max: 2, default: 1, unit: '×' },
      ms('predelay', 'Pre-delay', 0, 250, 0, false),
      pct('cross', 'Cross', 55),
      hz('lowcut', 'Low Cut', 20, 1000, 20),
      hz('highcut', 'High Cut', 1000, 20000, 20000),
      db('wet', 'Wet', -60, 12, 0),
      db('dry', 'Dry', -60, 0, -60),
    ],
  },
  {
    type: 'shimmer',
    presets: MORE_PRESETS.shimmer,
    name: 'Shimmer',
    kind: 'audio',
    category: 'Reverb',
    description:
      'A space whose sound is sent back into it an octave up, a generation at a time, each one darker and quieter. With Look-ahead, each octave sounds with what it came from (the mix waits for it).',
    params: [
      spaceParam('cathedral'),
      { id: 'seed', name: 'Variation', min: 0, max: 99, default: 7, step: 1 },
      { id: 'decay', name: 'Decay', min: 0.5, max: 2, default: 1, unit: '×' },
      { id: 'generations', name: 'Generations', min: 0, max: 4, default: 2, step: 1 },
      pct('feedback', 'Feedback', 45, 90),
      pct('cross', 'Cross', 55),
      hz('lowcut', 'Low Cut', 20, 1000, 20),
      db('wet', 'Wet', -60, 12, 0),
      db('dry', 'Dry', -60, 0, -60),
      onOff('lookahead', 'Look-ahead'),
    ],
  },
  {
    type: 'resonance',
    presets: MORE_PRESETS.resonance,
    name: 'String Resonance',
    kind: 'audio',
    category: 'Reverb',
    description:
      'A grand’s strings left free to ring with what the track plays: every string from the top down to A0, and with Bass Strings the longer ones an extended grand has below it, ringing in sympathy.',
    params: [
      pct('amount', 'Amount', 30),
      pct('damping', 'Damping', 40),
      pct('brightness', 'Brightness', 50),
      { id: 'bass', name: 'Bass Strings', min: 0, max: BASS_STRINGS, default: 0, step: 1 },
    ],
  },
  {
    type: 'delay',
    presets: MORE_PRESETS.delay,
    name: 'Tape Delay',
    kind: 'audio',
    category: 'Delay',
    description: 'A stereo or ping-pong delay, free or in time with the song.',
    params: [
      onOff('sync', 'Sync', 1),
      {
        id: 'division',
        name: 'Division',
        min: 0,
        max: DELAY_DIVISIONS.length - 1,
        default: 3,
        step: 1,
        options: DELAY_DIVISIONS,
      },
      ms('time', 'Time', 1, 2000, 375),
      pct('feedback', 'Feedback', 35, 95),
      onOff('pingpong', 'Ping-pong'),
      hz('lowcut', 'Low Cut', 20, 2000, 150),
      hz('highcut', 'High Cut', 1000, 20000, 6000),
      pct('mix', 'Mix', 25),
    ],
  },
  {
    type: 'dualdelay',
    name: 'Dual Delay',
    kind: 'audio',
    category: 'Delay',
    description:
      'Two delays, left and right, each with its own note and groove (50% straight, 75% dotted), feedback, and a crossfeed into the other side. Its filters darken each repeat further; flip a path’s phase for a hollow, wide echo.',
    params: [
      onOff('sync', 'Sync', 1),
      noteParam('noteL', 'Left Note', 3),
      groove('grooveL', 'Left Groove', 75),
      noteParam('noteR', 'Right Note', 2),
      groove('grooveR', 'Right Groove', 50),
      ms('timeL', 'Left Time', 1, 4000, 375),
      ms('timeR', 'Right Time', 1, 4000, 500),
      pct('fbL', 'Left Feedback', 30, 99),
      pct('fbR', 'Right Feedback', 30, 99),
      pct('crossLR', 'Left to Right', 0, 99),
      pct('crossRL', 'Right to Left', 0, 99),
      onOff('invL', 'Invert Left'),
      onOff('invR', 'Invert Right'),
      onOff('invX', 'Invert Cross'),
      hz('lowcut', 'Low Cut', 20, 2000, 80),
      hz('highcut', 'High Cut', 1000, 20000, 8000),
      pct('mix', 'Mix', 30),
      // (on: the low cut passes what's above it at full level, so a repeat loses no more than its
      // lows; off, each pass through it also costs a little level, more the higher it's set)
      { ...onOff('lcUnity', 'Unity Low Cut'), hidden: true },
    ],
    presets: [
      {
        name: 'Dotted Eighth',
        params: {
          noteL: 3,
          grooveL: 75,
          noteR: 3,
          grooveR: 75,
          fbL: 30,
          fbR: 0,
          crossLR: 45,
          crossRL: 0,
          lowcut: 120,
          highcut: 7000,
        },
      },
      {
        name: 'Dotted Quarter',
        params: {
          noteL: 2,
          grooveL: 75,
          noteR: 2,
          grooveR: 50,
          fbL: 25,
          fbR: 25,
          crossLR: 12,
          crossRL: 12,
          lowcut: 80,
          highcut: 6000,
        },
      },
      { name: 'Slapback', params: { sync: 0, timeL: 95, timeR: 110, fbL: 8, fbR: 8, lowcut: 100, highcut: 6000 } },
      {
        name: 'Ping-Pong Eighths',
        params: {
          noteL: 3,
          grooveL: 50,
          noteR: 3,
          grooveR: 50,
          fbL: 0,
          fbR: 0,
          crossLR: 55,
          crossRL: 55,
          lowcut: 150,
          highcut: 8000,
        },
      },
      {
        name: 'Wide Doubler',
        params: { sync: 0, timeL: 12, timeR: 19, fbL: 0, fbR: 0, invR: 1, lowcut: 200, highcut: 12000 },
      },
      {
        name: 'Dub Echo',
        params: {
          noteL: 2,
          grooveL: 75,
          noteR: 2,
          grooveR: 50,
          fbL: 65,
          fbR: 60,
          crossLR: 20,
          crossRL: 20,
          lowcut: 300,
          highcut: 2500,
        },
      },
      {
        name: 'Triplet Echo',
        params: { noteL: 2, grooveL: 33.3, noteR: 2, grooveR: 66.7, fbL: 35, fbR: 35, lowcut: 120, highcut: 7000 },
      },
    ],
  },
  {
    type: 'chorus',
    presets: MORE_PRESETS.chorus,
    name: 'Chorus',
    kind: 'audio',
    category: 'Modulation',
    description: 'Two modulated delay voices, one per side.',
    params: [
      { id: 'rate', name: 'Rate', min: 0.05, max: 5, default: 0.6, unit: 'Hz', scale: 'log' },
      pct('depth', 'Depth', 40),
      ms('delay', 'Delay', 2, 30, 12, false),
      pct('mix', 'Mix', 50),
    ],
  },
  {
    type: 'wow',
    presets: MORE_PRESETS.wow,
    name: 'Wow & Flutter',
    kind: 'audio',
    category: 'Modulation',
    description: 'The slow drift and quick flutter of tape speed: a gentle wobble of pitch, never the same twice.',
    params: [
      { id: 'wow', name: 'Wow', min: 0, max: 0.5, default: 0.07, unit: '%' },
      { id: 'flutter', name: 'Flutter', min: 0, max: 0.2, default: 0.02, unit: '%' },
      { id: 'wowRate', name: 'Wow Rate', min: 0.1, max: 3, default: 0.55, unit: 'Hz', scale: 'log' },
      { id: 'flutterRate', name: 'Flutter Rate', min: 2, max: 20, default: 6.5, unit: 'Hz', scale: 'log' },
      { id: 'seed', name: 'Variation', min: 0, max: 99, default: 0, step: 1 },
    ],
  },
  {
    type: 'rotary',
    presets: MORE_PRESETS.rotary,
    name: 'Rotary Speaker',
    kind: 'audio',
    category: 'Modulation',
    description:
      'A spinning horn for the highs and a drum for the lows, each speeding up and slowing down in its own time, through a valve preamp and picked up by two microphones.',
    params: [
      { id: 'speed', name: 'Speed', min: 0, max: 2, default: 1, step: 1, options: ROTARY_SPEEDS },
      { id: 'hornSlow', name: 'Horn Slow', min: 0.3, max: 2, default: 0.8, unit: 'Hz', scale: 'log' },
      { id: 'hornFast', name: 'Horn Fast', min: 4, max: 9, default: 6.8, unit: 'Hz', scale: 'log' },
      { id: 'drumSlow', name: 'Drum Slow', min: 0.2, max: 2, default: 0.7, unit: 'Hz', scale: 'log' },
      { id: 'drumFast', name: 'Drum Fast', min: 3, max: 8, default: 5.9, unit: 'Hz', scale: 'log' },
      { id: 'hornRamp', name: 'Horn Ramp', min: 0.1, max: 4, default: 0.8, unit: 's', scale: 'log' },
      { id: 'drumRamp', name: 'Drum Ramp', min: 0.5, max: 10, default: 4, unit: 's', scale: 'log' },
      pct('drive', 'Drive', 20),
      pct('distance', 'Mic Distance', 40),
      pct('balance', 'Horn', 60),
      pct('mix', 'Mix', 100),
    ],
  },
  {
    type: 'phaser',
    presets: MORE_PRESETS.phaser,
    name: 'Phaser',
    kind: 'audio',
    category: 'Modulation',
    description: 'Notches swept up and down the sound by a chain of all-pass stages, the two sides a little apart.',
    params: [
      { id: 'rate', name: 'Rate', min: 0.02, max: 10, default: 0.4, unit: 'Hz', scale: 'log' },
      pct('depth', 'Depth', 80),
      hz('low', 'Low', 50, 2000, 300),
      hz('high', 'High', 500, 16000, 3000),
      { id: 'feedback', name: 'Feedback', min: -90, max: 90, default: 40, unit: '%' },
      {
        id: 'stages',
        name: 'Stages',
        min: 0,
        max: PHASER_STAGES.length - 1,
        default: 1,
        step: 1,
        options: PHASER_STAGES.map(String),
      },
      pct('spread', 'Stereo', 25),
      pct('mix', 'Mix', 50),
    ],
  },
  {
    type: 'tremolo',
    presets: MORE_PRESETS.tremolo,
    name: 'Tremolo',
    kind: 'audio',
    category: 'Modulation',
    description:
      'The level rising and falling (Tremolo) or the sound moving side to side (Auto-pan), free or in time with the song.',
    params: [
      { id: 'mode', name: 'Mode', min: 0, max: 1, default: 0, step: 1, options: ['Tremolo', 'Auto-pan'] },
      onOff('sync', 'Sync', 1),
      {
        id: 'division',
        name: 'Division',
        min: 0,
        max: DELAY_DIVISIONS.length - 1,
        default: 3,
        step: 1,
        options: DELAY_DIVISIONS,
      },
      { id: 'rate', name: 'Rate', min: 0.1, max: 20, default: 4, unit: 'Hz', scale: 'log' },
      pct('depth', 'Depth', 50),
      { id: 'shape', name: 'Shape', min: 0, max: 2, default: 0, step: 1, options: ['Sine', 'Triangle', 'Square'] },
    ],
  },
  {
    type: 'flanger',
    name: 'Flanger',
    kind: 'audio',
    category: 'Modulation',
    description:
      'The sound against a copy of itself a few milliseconds late, the lateness swept up and down: a comb of notches moving through it. Feedback sharpens the comb into a pitch (negative: hollow). Through-zero lets the copy pass through the sound and out the other side, the tape flange.',
    params: [
      { id: 'rate', name: 'Rate', min: 0.02, max: 10, default: 0.25, unit: 'Hz', scale: 'log' },
      pct('depth', 'Depth', 70),
      ms('delay', 'Delay', 0.2, 10, 2),
      signed('feedback', 'Feedback', 50, '%', 95),
      { id: 'stereo', name: 'Stereo', min: 0, max: 180, default: 90, unit: '°' },
      choice('mode', 'Mode', ['Classic', 'Through-zero']),
      pct('mix', 'Mix', 50),
    ],
    presets: [
      { name: 'Slow Sweep', params: { rate: 0.12, depth: 80, delay: 2.5, feedback: 55 } },
      { name: 'Jet', params: { rate: 0.08, depth: 100, delay: 1.2, feedback: 80, stereo: 0 } },
      { name: 'Tape Flange', params: { rate: 0.1, depth: 100, delay: 3, feedback: 20, mode: 1, stereo: 0 } },
      { name: 'Hollow', params: { rate: 0.3, depth: 60, delay: 3.5, feedback: -70 } },
      { name: 'Wide Shimmer', params: { rate: 0.6, depth: 35, delay: 5, feedback: 25, stereo: 180, mix: 40 } },
      { name: 'Metallic', params: { rate: 0.05, depth: 25, delay: 6, feedback: 90, stereo: 40 } },
    ],
  },
  {
    type: 'autofilter',
    name: 'Auto Filter',
    kind: 'audio',
    category: 'Filter',
    sidechain: true,
    scope: true,
    description:
      "A resonant filter that moves: by an LFO (free or in time with the song), and by an envelope that follows the sound's own level or, with a side chain, another track's. Both move the cutoff in octaves, up or down: a wah, a sweep, a pad that opens to the kick.",
    params: [
      choice('type', 'Type', FILTER_TYPES),
      choice('slope', 'Slope', ['12 dB', '24 dB'], 1),
      hz('cutoff', 'Cutoff', 20, 20000, 800),
      pct('resonance', 'Resonance', 30),
      db('drive', 'Drive', 0, 24, 0),
      signed('lfoDepth', 'LFO Depth', 50),
      onOff('sync', 'Sync', 0),
      choice('division', 'Division', DELAY_DIVISIONS, 1),
      { id: 'rate', name: 'Rate', min: 0.02, max: 20, default: 0.5, unit: 'Hz', scale: 'log' },
      choice('shape', 'Shape', LFO_SHAPES),
      { id: 'stereo', name: 'Stereo', min: 0, max: 180, default: 0, unit: '°' },
      signed('envDepth', 'Envelope', 0),
      ms('attack', 'Env Attack', 0.5, 200, 5),
      ms('release', 'Env Release', 10, 2000, 150),
      pct('mix', 'Mix', 100),
    ],
    presets: [
      { name: 'Slow Sweep', params: { cutoff: 600, resonance: 35, lfoDepth: 60, rate: 0.1 } },
      {
        name: 'Auto Wah',
        params: { type: 2, slope: 0, cutoff: 220, resonance: 60, lfoDepth: 0, envDepth: 42, attack: 4, release: 120 },
      },
      { name: 'Wobble', params: { cutoff: 300, resonance: 50, lfoDepth: 65, sync: 1, division: 3, drive: 6 } },
      {
        name: 'Opens to the Side Chain',
        params: { cutoff: 250, resonance: 25, lfoDepth: 0, envDepth: 70, attack: 2, release: 220 },
      },
      {
        name: 'Closes under the Side Chain',
        params: { cutoff: 9000, resonance: 15, lfoDepth: 0, envDepth: -60, attack: 2, release: 180 },
      },
      { name: 'Random Steps', params: { cutoff: 900, resonance: 55, lfoDepth: 55, shape: 5, sync: 1, division: 6 } },
      { name: 'Telephone', params: { type: 2, slope: 1, cutoff: 1400, resonance: 20, lfoDepth: 0 } },
      {
        name: 'Wide Phase',
        params: { type: 3, slope: 0, cutoff: 1200, resonance: 40, lfoDepth: 45, rate: 0.25, stereo: 120 },
      },
    ],
  },
  ORBIT_DEF,
  {
    type: 'vocoder',
    name: 'Vocoder',
    kind: 'audio',
    category: 'Filter',
    sidechain: true,
    scope: true,
    description:
      "One sound speaking through another. Put it on a pad or a synth and set its side chain to a vocal: the synth keeps its notes and takes on the voice's words. With no side chain the track is its own voice, through Noise (a whisper) or Buzz (a sawtooth on one note: the robot). Formant makes the voice smaller or larger; Sibilance lets its own consonants through.",
    params: [
      choice('voice', 'Voice', VOCODER_VOICES),
      choice('carrier', 'Carrier', VOCODER_CARRIERS),
      { id: 'note', name: 'Buzz Note', min: 24, max: 84, default: 45, step: 1 },
      choice('bands', 'Bands', VOCODER_BANDS.map(String), 2),
      hz('low', 'Low', 60, 500, 100),
      hz('high', 'High', 2000, 14000, 9000),
      ms('attack', 'Attack', 0.5, 50, 3),
      ms('release', 'Release', 5, 500, 40),
      { id: 'formant', name: 'Formant', min: -12, max: 12, default: 0, unit: 'st' },
      pct('resonance', 'Resonance', 50),
      pct('sibilance', 'Sibilance', 20),
      { ...db('dry', 'Dry', -60, 6, -60), offAtMin: true },
      db('output', 'Output', -24, 24, 0),
    ],
    presets: [
      { name: 'Classic', params: { bands: 2, attack: 3, release: 40, sibilance: 20 } },
      { name: 'Clear Words', params: { bands: 5, attack: 1.5, release: 25, resonance: 65, sibilance: 35 } },
      { name: 'Vintage Eight', params: { bands: 0, low: 150, high: 5000, attack: 6, release: 80, resonance: 35 } },
      { name: 'Robot', params: { voice: 1, carrier: 3, note: 45, bands: 2, release: 30 } },
      { name: 'Whisper', params: { voice: 1, carrier: 2, bands: 4, release: 60, sibilance: 30 } },
      { name: 'Small Voice', params: { formant: 5, bands: 3 } },
      { name: 'Giant', params: { formant: -5, bands: 3, release: 70 } },
    ],
  },
  {
    type: 'width',
    presets: MORE_PRESETS.width,
    name: 'Stereo Width',
    kind: 'audio',
    category: 'Imaging',
    description:
      'Narrows or widens the image (mid and side), places it left or right at constant power, and can ease the lows toward mono.',
    params: [
      pct('width', 'Width', 100, 300),
      { id: 'position', name: 'Position', min: -100, max: 100, default: 0, unit: 'LR' },
      onOff('mono', 'Bass Mono'),
      hz('monoFreq', 'Mono Below', 20, 500, 120),
    ],
  },
  {
    type: 'imager',
    name: 'Imager',
    kind: 'audio',
    category: 'Imaging',
    scope: true,
    description:
      "Width by frequency: the sound split into four bands, and in each the side (what differs between left and right) narrowed or widened against the middle. Lows to mono, the top opened up, the middle as it is; what's heard in mono stays as it was.",
    params: [
      hz('xLow', 'Low / Low Mid', 40, 500, 120),
      hz('xMid', 'Low Mid / High Mid', 300, 4000, 1000),
      hz('xHigh', 'High Mid / High', 2000, 16000, 6000),
      pct('w1', 'Low Width', 100, 200),
      pct('w2', 'Low Mid Width', 100, 200),
      pct('w3', 'High Mid Width', 100, 200),
      pct('w4', 'High Width', 100, 200),
    ],
    presets: [
      { name: 'Tight Lows', params: { xLow: 120, w1: 0 } },
      { name: 'Master Width', params: { xLow: 120, xMid: 1000, xHigh: 6000, w1: 0, w2: 100, w3: 110, w4: 120 } },
      { name: 'Wide Top', params: { xHigh: 5000, w3: 120, w4: 140 } },
      { name: 'Narrower', params: { w1: 40, w2: 70, w3: 75, w4: 80 } },
      { name: 'Mono', params: { w1: 0, w2: 0, w3: 0, w4: 0 } },
    ],
  },
  {
    type: 'bandspread',
    name: 'Band Spread',
    kind: 'audio',
    category: 'Imaging',
    description:
      'Width made from the middle: the sound split into bands from Low Freq up toward High Freq, every other band leaning left and the rest right, each by an amount that runs from Low Amount to High Amount (negative: the other side). A mono sound comes out wide, and summed back to mono it is as it was.',
    params: [
      hz('low', 'Low Freq', 20, 20000, 300),
      hz('high', 'High Freq', 20, 20000, 12000),
      { id: 'bands', name: 'Bands', min: 2, max: 12, default: 8, step: 1 },
      { id: 'lowAmount', name: 'Low Amount', min: -100, max: 100, default: 20, unit: '%' },
      { id: 'highAmount', name: 'High Amount', min: -100, max: 100, default: 40, unit: '%' },
    ],
    presets: [
      { name: 'Gentle', params: { low: 300, high: 12000, bands: 8, lowAmount: 15, highAmount: 30 } },
      { name: 'Airy Top', params: { low: 2000, high: 16000, bands: 8, lowAmount: 10, highAmount: 55 } },
      { name: 'Mono to Wide', params: { low: 120, high: 14000, bands: 12, lowAmount: 50, highAmount: 70 } },
      { name: 'Drum Room', params: { low: 80, high: 9000, bands: 6, lowAmount: 30, highAmount: 45 } },
      {
        name: 'Lows One Way, Highs the Other',
        params: { low: 60, high: 10000, bands: 8, lowAmount: 30, highAmount: -50 },
      },
    ],
  },
  {
    type: 'tape',
    presets: MORE_PRESETS.tape,
    name: 'Tape Warmth',
    kind: 'audio',
    category: 'Distortion',
    description: 'Gentle tape saturation with a touch of even harmonics, a little low-mid body and a rounded top.',
    params: [
      { id: 'drive', name: 'Drive', min: 1, max: 4, default: 1.5, unit: '×' },
      pct('even', 'Even', 8, 30),
      pct('mix', 'Mix', 100),
      db('input', 'Input', -24, 24, 0),
      db('body', 'Body', -6, 6, 0),
      db('top', 'Top', -12, 6, 0),
      onOff('dcBlock', 'DC Block', 1),
    ],
  },
  {
    type: 'tapecolor',
    name: 'Tape Color',
    kind: 'audio',
    category: 'Distortion',
    description:
      "Tape's color without its hiss: the harder the sound hits the tape, the more it adds. Drive pushes it without making it louder; Amount blends it in.",
    params: [
      choice('character', 'Character', ['Clear', 'Full', 'Firm', 'Dark', 'Bloom'], 1),
      choice('tone', 'Tone', ['Warm', 'Flat', 'Bright'], 1),
      db('drive', 'Drive', -12, 12, 0),
      pct('amount', 'Amount', 50),
      db('output', 'Output', -12, 12, 0),
    ],
    presets: [
      { name: 'Mix Bus Glue', params: { character: 4, tone: 1, drive: 0, amount: 15, output: 0 } },
      { name: 'Vocal Body', params: { character: 1, tone: 1, drive: 2, amount: 40, output: 0 } },
      { name: 'Drum Bus', params: { character: 2, tone: 1, drive: 4, amount: 50, output: 0 } },
      { name: 'Room Squash', params: { character: 0, tone: 0, drive: 10, amount: 80, output: -1 } },
      { name: 'Bass Weight', params: { character: 1, tone: 1, drive: 3, amount: 60, output: 0 } },
      { name: 'Tame the Top', params: { character: 3, tone: 1, drive: 3, amount: 40, output: 0 } },
      { name: 'Piano Sheen', params: { character: 4, tone: 2, drive: 0, amount: 55, output: 0 } },
      { name: 'Hot Tape', params: { character: 3, tone: 1, drive: 8, amount: 100, output: -2 } },
    ],
    scope: true,
  },
  {
    type: 'vinylcolor',
    name: 'Vinyl Color',
    kind: 'audio',
    category: 'Distortion',
    description:
      "A record's color without the crackle: a fuller low middle, loud highs held back first, and the stylus's soft edge. Color goes from Light to Heavy.",
    params: [
      choice('color', 'Color', ['Light', 'Pressed', 'Warm', 'Thick', 'Heavy'], 1),
      pct('harmonics', 'Harmonics', 50),
      pct('motion', 'Motion', 0),
      db('output', 'Output', -12, 12, 0),
    ],
    presets: [
      { name: 'Record Mix', params: { color: 1, harmonics: 40, motion: 20, output: 0 } },
      { name: 'Vintage Vocal', params: { color: 2, harmonics: 55, motion: 30, output: 0 } },
      { name: 'Fat Snare', params: { color: 3, harmonics: 60, motion: 65, output: 0 } },
      { name: 'Gentle Glue', params: { color: 0, harmonics: 20, motion: 10, output: 0 } },
      { name: 'Small Speaker Bass', params: { color: 4, harmonics: 50, motion: 0, output: 0 } },
      { name: 'Soft Tambourine', params: { color: 0, harmonics: 17, motion: 16, output: 0 } },
    ],
  },
  {
    type: 'shaper',
    name: 'Curve Shaper',
    kind: 'audio',
    category: 'Distortion',
    description:
      'The sound through a curve you bend: Detail lifts the quiet parts, Peaks rounds the loud ones (Hardness sets how soon), Top and Bottom round each half of the wave.',
    params: [
      db('drive', 'Drive', -12, 12, 0),
      pct('detail', 'Detail', 0),
      pct('peaks', 'Peaks', 0),
      pct('hardness', 'Hardness', 50),
      pct('top', 'Top', 0),
      pct('bottom', 'Bottom', 0),
      db('output', 'Output', -12, 12, 0),
    ],
    presets: [
      { name: 'More Detail', params: { detail: 60, peaks: 0, top: 0, bottom: 0 } },
      { name: 'Snare Smack', params: { detail: 95, peaks: 80, hardness: 100, output: 3 } },
      { name: 'Bass Round', params: { detail: 40, peaks: 60, hardness: 40, bottom: 35 } },
      { name: 'Drum Bus', params: { detail: 30, peaks: 40, hardness: 30 } },
      { name: 'Warm Even', params: { top: 40, detail: 20 } },
      { name: 'Catch the Overs', params: { peaks: 100, hardness: 0 } },
    ],
  },
  {
    type: 'kiln',
    name: 'Kiln',
    kind: 'audio',
    category: 'Distortion',
    description:
      "An analog saturator in five styles: Tape (a tape machine's tube preamp), Console (a British transistor desk), Preamp (a class-A transformer preamp), Triode (warm, even, blooming) and Pentode (bright and aggressive). Drive pushes it from warmth to fuzz while Auto Gain keeps the level; Tone tilts it dark or bright; Punish adds 20 dB more.",
    params: [
      choice('style', 'Style', ['Tape', 'Console', 'Preamp', 'Triode', 'Pentode'], 0),
      db('drive', 'Drive', 0, 30, 6),
      { id: 'tone', name: 'Tone', min: -100, max: 100, default: 0 },
      pct('mix', 'Mix', 100),
      onOff('autoGain', 'Auto Gain', 1),
      db('output', 'Output', -24, 12, 0),
      { ...hz('lowCut', 'Low Cut', 10, 1000, 10), offAtMin: true },
      pct('thump', 'Thump', 0),
      hz('highCut', 'High Cut', 1000, 20000, 20000),
      choice('slope', 'Slope', ['6 dB', '12 dB', '24 dB'], 0),
      onOff('punish', 'Punish', 0),
    ],
    presets: [
      { name: 'Drum Bus Crunch', params: { style: 1, drive: 10, tone: 10, mix: 60 } },
      { name: 'Snare Grit', params: { style: 4, drive: 14, tone: 15, mix: 45, lowCut: 120, thump: 30 } },
      { name: 'Kick Thump', params: { style: 2, drive: 9, tone: -20, lowCut: 40, thump: 70 } },
      { name: 'Room Smash', params: { style: 3, drive: 20, mix: 35, highCut: 9000, slope: 1 } },
      { name: 'Parallel Punish', params: { style: 4, drive: 8, punish: 1, mix: 20, highCut: 7000, slope: 2 } },
      { name: 'Bass Weight', params: { style: 2, drive: 8, tone: -15 } },
      { name: 'Bass Growl', params: { style: 1, drive: 16, tone: 20, mix: 60, lowCut: 45 } },
      { name: 'Fuzz Bass', params: { style: 4, drive: 18, mix: 50, highCut: 6000, slope: 2 } },
      { name: 'Vocal Warmth', params: { style: 0, drive: 6 } },
      { name: 'Vocal Presence', params: { style: 1, drive: 7, tone: 25, mix: 70, lowCut: 90 } },
      { name: 'Radio Voice', params: { style: 4, drive: 12, lowCut: 300, highCut: 4500, slope: 2 } },
      { name: 'Vocal Edge', params: { style: 3, drive: 14, tone: 20, mix: 40 } },
      { name: 'Synth Bloom', params: { style: 3, drive: 10, tone: -10 } },
      { name: 'Lead Bite', params: { style: 4, drive: 12, tone: 10 } },
      { name: 'Pad Glow', params: { style: 0, drive: 9, tone: -25, highCut: 12000 } },
      { name: 'Mix Bus Glue', params: { style: 0, drive: 3, mix: 40 } },
      { name: 'Mix Bus Console', params: { style: 1, drive: 4, tone: 5, mix: 50 } },
      { name: 'Mix Bus Warmth', params: { style: 2, drive: 3, tone: -10, mix: 35 } },
    ],
    scope: true,
  },
  {
    type: 'saturator',
    presets: MORE_PRESETS.saturator,
    name: 'Saturation',
    kind: 'audio',
    category: 'Distortion',
    description: 'Soft tape-like saturation with a tone control.',
    params: [
      db('drive', 'Drive', 0, 36, 6),
      hz('tone', 'Tone', 1000, 20000, 12000),
      pct('mix', 'Mix', 100),
      db('output', 'Output', -24, 12, 0),
    ],
  },
  {
    type: 'lofi',
    presets: MORE_PRESETS.lofi,
    name: 'Lo-fi',
    kind: 'audio',
    category: 'Distortion',
    description:
      'Fewer bits and a lower sample rate, with the wow of a worn tape and a little hiss: an old sampler or a cassette.',
    params: [
      { id: 'bits', name: 'Bits', min: 2, max: 16, default: 12, unit: 'bit' },
      hz('rate', 'Sample Rate', 1000, 48000, 22050),
      pct('wow', 'Wow', 10),
      db('noise', 'Noise', -90, -20, -90),
      hz('tone', 'Tone', 1000, 20000, 20000),
      pct('mix', 'Mix', 100),
    ],
  },
  {
    type: 'hearth',
    name: 'Hearth',
    kind: 'audio',
    category: 'Distortion',
    description:
      "A 1960s valve mixer-preamp: an input transformer that thickens the lows as it's pushed, two triode stages that warm, round and gently squeeze the sound the harder it's driven, and a broad bass and treble between them. Drive into the sweet spot for warmth, past it for grit; Hot for plain distortion. Auto gain keeps the level where it was.",
    params: [
      { id: 'drive', name: 'Drive', min: 0, max: 10, default: 5 },
      db('output', 'Output', -18, 18, 0),
      pct('mix', 'Mix', 100),
      db('bass', 'Bass', -10, 10, 0),
      db('treble', 'Treble', -10, 10, 0),
      onOff('hot', 'Hot'),
      onOff('autoGain', 'Auto Gain', 1),
      choice('noise', 'Noise', ['Off', 'Hiss', 'Hiss & 60 Hz hum', 'Hiss & 50 Hz hum']),
    ],
    presets: [
      { name: 'Gentle Glow', params: { drive: 5, output: 0, mix: 100, bass: 0, treble: 0 } },
      { name: 'Vocal Warmth', params: { drive: 4.5, output: 0, mix: 100, bass: 1, treble: 1.5 } },
      { name: 'Drum Glue', params: { drive: 6.5, output: 0, mix: 75, bass: 0.5, treble: 1 } },
      { name: 'Bass Thickener', params: { drive: 6, output: 0, mix: 100, bass: 2.5, treble: -2 } },
      { name: 'Lo-Fi Crunch', params: { drive: 8.5, output: -3, mix: 100, bass: -4, treble: -6, hot: 1, noise: 1 } },
      { name: 'Mix Bus Touch', params: { drive: 2.5, output: 0, mix: 100, bass: 0.5, treble: 0.5 } },
    ],
    scope: true,
  },
  {
    type: 'amp',
    name: 'Amp',
    kind: 'audio',
    category: 'Distortion',
    description:
      "A guitar or bass amplifier and its speaker cabinet: a preamp of valve stages (Clean, Crunch, Lead, Bass), tone controls, a power amp that gives under load, and a cabinet with a microphone you can move from the cone's center (bright) to its edge (dark). Gate quietens the hum between notes. With Cabinet off, a Convolution Reverb after it can play a cabinet's own response.",
    params: [
      choice('model', 'Model', AMP_MODELS),
      pct('gain', 'Gain', 50),
      pct('bass', 'Bass', 50),
      pct('mid', 'Mid', 50),
      pct('treble', 'Treble', 50),
      pct('presence', 'Presence', 50),
      db('output', 'Output', -24, 12, 0),
      choice('cabinet', 'Cabinet', AMP_CABINETS, 2),
      pct('mic', 'Mic', 30),
      pct('gate', 'Gate', 0),
    ],
    presets: [
      {
        name: 'Glassy Clean',
        params: { model: 0, gain: 30, bass: 45, mid: 40, treble: 62, presence: 60, cabinet: 2, mic: 20, output: 6 },
      },
      { name: 'Edge of Breakup', params: { model: 0, gain: 78, bass: 50, mid: 55, treble: 55, cabinet: 1, mic: 30 } },
      {
        name: 'Classic Crunch',
        params: { model: 1, gain: 50, bass: 50, mid: 62, treble: 58, presence: 55, cabinet: 3, mic: 30 },
      },
      {
        name: 'Rhythm Stack',
        params: { model: 1, gain: 72, bass: 58, mid: 50, treble: 60, presence: 60, cabinet: 3, mic: 25, gate: 25 },
      },
      {
        name: 'Singing Lead',
        params: { model: 2, gain: 62, bass: 45, mid: 65, treble: 52, presence: 50, cabinet: 3, mic: 40, gate: 35 },
      },
      {
        name: 'Scooped Metal',
        params: { model: 2, gain: 80, bass: 65, mid: 22, treble: 66, presence: 62, cabinet: 3, mic: 20, gate: 50 },
      },
      {
        name: 'Round Bass',
        params: { model: 3, gain: 30, bass: 60, mid: 45, treble: 40, cabinet: 4, mic: 45, output: 5 },
      },
      {
        name: 'Bass Growl',
        params: { model: 3, gain: 75, bass: 55, mid: 62, treble: 55, presence: 55, cabinet: 4, mic: 30 },
      },
      { name: 'Small Combo', params: { model: 1, gain: 35, bass: 42, mid: 60, treble: 50, cabinet: 1, mic: 55 } },
    ],
  },
  {
    type: 'replacer',
    presets: MORE_PRESETS.replacer,
    name: 'Drum Replacer',
    kind: 'audio',
    category: 'Drums',
    description:
      'Hears each hit on a drum track and plays a kit piece in its place, as hard as it was hit: in place of the recording or blended with it.',
    params: [
      {
        id: 'piece',
        name: 'Piece',
        min: 0,
        max: DRUM_PIECES.length - 1,
        default: 0,
        step: 1,
        options: DRUM_PIECES.map((p) => p.name),
      },
      db('threshold', 'Threshold', -60, 0, -30),
      pct('sensitivity', 'Sensitivity', 50),
      ms('hold', 'Retrigger', 10, 500, 50),
      ms('lookahead', 'Look-ahead', 0, 10, 5, false),
      hz('lowcut', 'Detect Low', 20, 5000, 30),
      hz('highcut', 'Detect High', 200, 20000, 12000),
      pct('dynamics', 'Dynamics', 80),
      { id: 'curve', name: 'Curve', min: -100, max: 100, default: 0 },
      pct('mix', 'Mix', 100),
      db('level', 'Level', -24, 12, 0),
    ],
  },
  {
    type: 'pitch',
    presets: MORE_PRESETS.pitch,
    name: 'Pitch Correction',
    kind: 'audio',
    category: 'Pitch',
    description:
      'Hears the pitch of one voice as it sings and pulls it to the nearest note of a key and scale: at once for a hard, robotic tune, or more slowly so its slides and vibrato stay.',
    params: [
      keyParam,
      { ...scaleParam, default: SCALES.length - 1 },
      ms('response', 'Response', 0, 200, 40, false),
      pct('amount', 'Amount', 100),
      {
        id: 'range',
        name: 'Range',
        min: 0,
        max: PITCH_RANGES.length - 1,
        default: 1,
        step: 1,
        options: PITCH_RANGES.map((r) => r.name),
      },
      { id: 'tune', name: 'Reference', min: 415, max: 466, default: 440, unit: 'Hz' },
    ],
  },
  {
    type: 'pitchshift',
    name: 'Pitch Shifter',
    kind: 'audio',
    category: 'Pitch',
    description:
      'The sound played higher or lower without getting shorter or longer: by semitones and cents. Spread tunes the left a little under and the right a little over (on its own, the classic thickener). Delay and Feedback send the shifted sound round again, shifted once more each time: an echo that climbs or falls. Grain: Short for drums, Long for chords.',
    params: [
      { id: 'semitones', name: 'Semitones', min: -24, max: 24, default: 0, step: 1, unit: 'st' },
      { id: 'cents', name: 'Cents', min: -100, max: 100, default: 0, unit: 'ct' },
      { id: 'spread', name: 'Spread', min: 0, max: 50, default: 0, unit: 'ct' },
      choice('grain', 'Grain', SHIFT_GRAINS, 1),
      ms('delay', 'Delay', 1, 500, 120),
      pct('feedback', 'Feedback', 0, 90),
      pct('mix', 'Mix', 100),
    ],
    presets: [
      { name: 'Octave Up', params: { semitones: 12, mix: 50 } },
      { name: 'Octave Down', params: { semitones: -12, mix: 50 } },
      { name: 'Fifth Up', params: { semitones: 7, mix: 40 } },
      { name: 'Thicken', params: { spread: 9, grain: 1, mix: 50 } },
      { name: 'Wide Detune', params: { spread: 18, grain: 2, mix: 45 } },
      { name: 'Climbing Echo', params: { semitones: 12, delay: 280, feedback: 55, mix: 35, grain: 2 } },
      { name: 'Falling Echo', params: { semitones: -5, delay: 320, feedback: 60, mix: 35, grain: 2 } },
      { name: 'Deep Voice', params: { semitones: -4, grain: 1 } },
    ],
  },
  GEODE,
  {
    type: 'gain',
    presets: MORE_PRESETS.gain,
    name: 'Gain',
    kind: 'audio',
    category: 'Utility',
    description:
      "A level (moved smoothly, so it can be automated), each side's polarity, and what becomes of the two sides: as they are, summed to mono, the left or the right on both, swapped, or only what differs between them (Side). The DC filter takes out an offset.",
    params: [
      db('gain', 'Gain', -48, 48, 0),
      choice('mode', 'Mode', GAIN_MODES),
      onOff('invL', 'Invert Left'),
      onOff('invR', 'Invert Right'),
      onOff('dc', 'DC Filter'),
    ],
  },
  {
    type: 'tuner',
    presets: MORE_PRESETS.tuner,
    name: 'Tuner',
    kind: 'audio',
    category: 'Utility',
    scope: true,
    description:
      'Shows the note being played and how far off it is, to a cent: a guitar, a bass, a voice, anything with one note at a time. A4 is the pitch it tunes to. Mute silences the track while you tune.',
    params: [{ id: 'ref', name: 'A4', min: 415, max: 466, default: 440, unit: 'Hz' }, onOff('mute', 'Mute')],
  },
  {
    type: 'analyzer',
    presets: MORE_PRESETS.analyzer,
    name: 'Analyzer',
    kind: 'audio',
    category: 'Utility',
    scope: true,
    description:
      "Shows the sound and changes nothing: its spectrum, each side's level, its loudness as streaming services measure it (momentary, short-term and integrated since the song started, in LUFS), its true peak, and its stereo picture. Tilt leans the spectrum so an even mix reads level; Target draws a line on the loudness meter.",
    params: [
      choice('speed', 'Speed', ['Slow', 'Medium', 'Fast'], 1),
      choice('tilt', 'Tilt', ['Flat', '3 dB/oct', '4.5 dB/oct'], 2),
      onOff('hold', 'Peak Hold', 1),
      { id: 'target', name: 'Target', min: -30, max: -6, default: -14, unit: 'LUFS' },
    ],
  },
  {
    type: 'arpeggiator',
    presets: MORE_PRESETS.arpeggiator,
    name: 'Arpeggiator',
    kind: 'midi',
    category: 'MIDI FX',
    description: 'Plays held notes one at a time, in time with the song.',
    params: [
      { id: 'mode', name: 'Mode', min: 0, max: ARP_MODES.length - 1, default: 0, step: 1, options: ARP_MODES },
      { id: 'rate', name: 'Rate', min: 0, max: ARP_RATES.length - 1, default: 3, step: 1, options: ARP_RATES },
      { id: 'octaves', name: 'Octaves', min: 1, max: 4, default: 1, step: 1 },
      pct('gate', 'Gate', 80, 200),
      onOff('latch', 'Latch'),
      pct('swing', 'Swing', 0, 75),
    ],
  },
  {
    type: 'harmonizer',
    presets: MORE_PRESETS.harmonizer,
    name: 'Harmonizer',
    kind: 'midi',
    category: 'MIDI FX',
    description: 'Adds up to three voices a number of scale steps from each note played (0 is off).',
    params: [
      keyParam,
      scaleParam,
      voice('voice1', 'Voice 1', 2),
      voice('voice2', 'Voice 2', 0),
      voice('voice3', 'Voice 3', 0),
      pct('velocity', 'Voice Velocity', 80, 150),
      onOff('original', 'Play Original', 1),
    ],
  },
  {
    type: 'scale',
    presets: MORE_PRESETS.scale,
    name: 'Scale Quantizer',
    kind: 'midi',
    category: 'MIDI FX',
    description: 'Transposes, and moves every note onto the nearest note of a scale.',
    params: [
      { id: 'transpose', name: 'Transpose', min: -24, max: 24, default: 0, step: 1, unit: 'st' },
      keyParam,
      scaleParam,
      onOff('quantize', 'Snap to Scale', 1),
    ],
  },
  {
    type: 'velocity',
    presets: MORE_PRESETS.velocity,
    name: 'Velocity Processor',
    kind: 'midi',
    category: 'MIDI FX',
    description: 'Scales, offsets, randomizes and limits how hard notes play.',
    params: [
      pct('scale', 'Scale', 100, 200),
      { id: 'offset', name: 'Offset', min: -64, max: 64, default: 0, step: 1 },
      { id: 'random', name: 'Random', min: 0, max: 64, default: 0, step: 1 },
      { id: 'min', name: 'Min', min: 1, max: 127, default: 1, step: 1 },
      { id: 'max', name: 'Max', min: 1, max: 127, default: 127, step: 1 },
    ],
  },
  {
    type: 'drummer',
    presets: MORE_PRESETS.drummer,
    name: 'Session Drummer',
    kind: 'midi',
    category: 'MIDI FX',
    description:
      'A drummer that plays along while the song plays: a groove in a style, as busy and as hard as you ask, with fills into each new phrase. Put it on a kit.',
    params: [
      {
        id: 'genre',
        name: 'Style',
        min: 0,
        max: GROOVES.length - 1,
        default: 0,
        step: 1,
        options: GROOVES.map((g) => g.name),
      },
      pct('complexity', 'Complexity', 40),
      pct('loudness', 'Loudness', 60),
      pct('fills', 'Fills', 40),
      pct('swing', 'Swing', 0, 75),
      { id: 'kick', name: 'Kick & Snare', min: 1, max: GROOVE_VARIATIONS, default: 1, step: 1 },
      {
        id: 'cymbal',
        name: 'Cymbals',
        min: 0,
        max: DRUMMER_CYMBALS.length - 1,
        default: 0,
        step: 1,
        options: DRUMMER_CYMBALS,
      },
      {
        id: 'perc',
        name: 'Percussion',
        min: 0,
        max: DRUMMER_PERCUSSION.length - 1,
        default: 0,
        step: 1,
        options: DRUMMER_PERCUSSION,
      },
    ],
  },
  {
    type: 'chord',
    name: 'Chord Trigger',
    kind: 'midi',
    category: 'MIDI FX',
    description:
      'One key plays a chord: the same shape on every key (Fixed), or the chord the key and scale have on that note (In key: a triad, a seventh or a ninth). Inversion, an open or wide voicing, a bass note below, and Strum to roll it.',
    params: [
      choice(
        'chord',
        'Chord',
        CHORD_SHAPES.map((c) => c.name),
      ),
      choice('mode', 'Mode', ['Fixed', 'In key']),
      choice('size', 'In Key', ['Triad', 'Seventh', 'Ninth']),
      keyParam,
      scaleParam,
      { id: 'inversion', name: 'Inversion', min: 0, max: 3, default: 0, step: 1 },
      choice('voicing', 'Voicing', ['Close', 'Open', 'Wide']),
      onOff('bass', 'Bass Note'),
      ms('strum', 'Strum', 0, 120, 0, false),
      choice('direction', 'Strum Direction', ['Up', 'Down', 'Alternate']),
      pct('velocity', 'Chord Velocity', 85),
    ],
    presets: [
      { name: 'Major Triads', params: { chord: 0 } },
      { name: 'Minor Sevenths', params: { chord: 9, voicing: 1 } },
      { name: 'In Key Triads', params: { mode: 1, size: 0 } },
      { name: 'In Key Sevenths, Open', params: { mode: 1, size: 1, voicing: 1 } },
      { name: 'Strummed Guitar', params: { mode: 1, size: 0, voicing: 2, strum: 28, direction: 2, velocity: 80 } },
      { name: 'Power Chords', params: { chord: 6, bass: 1 } },
      { name: 'Lush Ninths', params: { mode: 1, size: 2, voicing: 2, strum: 12, velocity: 75 } },
    ],
  },
  {
    type: 'repeat',
    name: 'Note Repeat',
    kind: 'midi',
    category: 'MIDI FX',
    description:
      "A held key struck again and again in time with the song's tempo: a roll, a run of hats from one finger. Each repeat can be softer or harder (Ramp) and a step higher or lower (Pitch). With Repeats at 0 it goes on while the key is held; with a number, that many follow every note: an echo made of notes.",
    params: [
      choice('rate', 'Rate', REPEAT_RATES, 3),
      pct('gate', 'Gate', 50),
      { id: 'count', name: 'Repeats', min: 0, max: 16, default: 0, step: 1 },
      signed('ramp', 'Ramp', 0, '%', 50),
      { id: 'pitch', name: 'Pitch', min: -12, max: 12, default: 0, step: 1, unit: 'st' },
      pct('swing', 'Swing', 0),
    ],
    presets: [
      { name: 'Sixteenths', params: { rate: 3 } },
      { name: 'Trap Hats', params: { rate: 5, gate: 40 } },
      { name: 'Triplet Roll', params: { rate: 4, ramp: 6 } },
      { name: 'Fading Echo', params: { rate: 1, count: 5, ramp: -30, gate: 60 } },
      { name: 'Climbing Echo', params: { rate: 3, count: 6, ramp: -18, pitch: 3 } },
      { name: 'Swung Eighths', params: { rate: 1, swing: 55 } },
    ],
  },
  ECHO_LOOM,
];

const BY_TYPE = new Map(PLUGINS.map((p) => [p.type, p]));

/**
 * The track or bus a plugin listens to in place of its own sound (its side chain), if it has one
 * set and is a plugin that can (`PluginDef.sidechain`).
 */
export function sidechainOf(plugin: { type: string; settings?: Record<string, string> }): string | undefined {
  const id = plugin.settings?.sidechain;
  return id && pluginDef(plugin.type)?.sidechain ? id : undefined;
}

export function pluginDef(type: string): PluginDef | undefined {
  return BY_TYPE.get(type);
}

/**
 * The settings a preset leaves where they are unless it names them: how loud an effect is in its
 * place (a reverb on a bus keeps its dry signal off, a send's delay its wet-only mix), and the key a
 * plugin follows.
 */
const PRESET_KEEPS: Record<string, string[]> = {
  reverb: ['mix'],
  roomreverb: ['dry', 'wet'],
  smoothhall: ['dry', 'wet'],
  envreverb: ['dry', 'wet'],
  space: ['dry', 'wet'],
  shimmer: ['dry', 'wet'],
  delay: ['mix'],
  dualdelay: ['mix'],
  echoloom: ['mix'],
  geode: ['mix'],
  // (a plugin that follows a key keeps the song's: a preset is a voicing, not a key)
  pitch: ['key', 'scale', 'tune'],
  harmonizer: ['key', 'scale'],
  scale: ['key', 'scale'],
  chord: ['key', 'scale'],
};

/**
 * A preset's whole set of settings: its own over the plugin's defaults, keeping from `current` the
 * mix levels it doesn't name (undefined: no such preset).
 */
export function presetParams(
  type: string,
  name: string,
  current: Record<string, number> = {},
): Record<string, number> | undefined {
  const def = BY_TYPE.get(type);
  const preset = def?.presets?.find((p) => p.name === name);
  if (!def || !preset) return undefined;
  const out: Record<string, number> = Object.fromEntries(def.params.map((p) => [p.id, p.default]));
  for (const id of PRESET_KEEPS[type] ?? []) if (current[id] !== undefined) out[id] = current[id] as number;
  return { ...out, ...preset.params };
}

/** The preset a plugin's settings are now, if they are one's to the letter (defaults standing in for what's left out). */
export function presetNamed(type: string, params: Record<string, number>): string | undefined {
  const def = BY_TYPE.get(type);
  for (const preset of def?.presets ?? []) {
    const want = presetParams(type, preset.name, params);
    if (want && def?.params.every((p) => Math.abs(paramValue(type, params, p.id) - (want[p.id] ?? p.default)) < 1e-6))
      return preset.name;
  }
  return undefined;
}

export function defaultParams(type: string): Record<string, number> {
  const def = BY_TYPE.get(type);
  if (!def) throw new Error(`Unknown plugin type "${type}"`);
  return Object.fromEntries(def.params.map((p) => [p.id, p.default]));
}

/** Each plugin type's parameters by id (the engine asks for them every time a setting moves). */
const PARAMS_BY_ID = new Map(PLUGINS.map((p) => [p.type, new Map(p.params.map((x) => [x.id, x]))]));

/** A parameter's value, from its stored value or its default, kept inside its range. */
export function paramValue(type: string, params: Record<string, number>, id: string): number {
  const p = PARAMS_BY_ID.get(type)?.get(id);
  if (!p) return params[id] ?? 0;
  const v = params[id] ?? p.default;
  return Math.min(p.max, Math.max(p.min, v));
}

export function formatParam(p: ParamDef, v: number): string {
  if (p.options) return p.options[Math.round(v)] ?? String(v);
  if (p.offAtMin && v <= p.min) return 'Off';
  if (p.autoAtMin && v <= p.min) return 'Auto';
  if (p.unit === 'Hz') {
    if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz`;
    // (a slow rate: a wobble's, a rotor's)
    return v < 10 ? `${v.toFixed(v < 1 ? 2 : 1)} Hz` : `${Math.round(v)} Hz`;
  }
  if (p.unit === 'dB') return `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  if (p.unit === 'ms') return v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`;
  if (p.unit === 's') return `${v.toFixed(v < 10 ? 2 : 1)} s`;
  if (p.unit === '%') return v !== 0 && Math.abs(v) < 1 ? `${v.toFixed(2)}%` : `${Math.round(v)}%`;
  if (p.unit === 'LR') return Math.abs(v) < 0.5 ? 'Center' : `${v < 0 ? 'L' : 'R'} ${Math.round(Math.abs(v))}`;
  if (p.unit === ':1') return `${v.toFixed(1)}:1`;
  if (p.unit === 'st') return `${v > 0 ? '+' : ''}${v.toFixed(1)} st`;
  if (p.unit) return `${Math.round(v * 100) / 100} ${p.unit}`;
  return String(Math.round(v * 100) / 100);
}

/** Knob position 0–1 for a value, and back: even in octaves for log parameters. */
export function toUnit(p: ParamDef, v: number): number {
  if (p.scale === 'log' && p.min > 0) return Math.log(v / p.min) / Math.log(p.max / p.min);
  return (v - p.min) / (p.max - p.min);
}

export function fromUnit(p: ParamDef, u: number): number {
  const x = Math.min(1, Math.max(0, u));
  let v = p.scale === 'log' && p.min > 0 ? p.min * (p.max / p.min) ** x : p.min + x * (p.max - p.min);
  if (p.step) v = Math.round(v / p.step) * p.step;
  return Math.min(p.max, Math.max(p.min, v));
}
