/**
 * The stock plugins: every parameter's range, default and unit. The studio's engine, its plugin
 * windows, the command line and the AI all read this one table, so a value means the same thing
 * everywhere. Choice parameters store the option's index.
 */
import { DRUMMER_CYMBALS, DRUMMER_PERCUSSION, GROOVE_VARIATIONS, GROOVES } from './drummer.ts';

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

/** Space Designer's generated spaces, in its menu's order (the engine makes them: @holo/engine spaces.ts). */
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

/** The Space menu Space Designer and Shimmer share: the generated spaces, then a response file. */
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
  }
  out.push(db('output', 'Output', -24, 24, 0));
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
export const COMP_CIRCUITS = ['Clean', 'FET', 'VCA', 'Opto'];
/** What Character Compressor's output stage does to peaks: nothing, round them, round them late, or clip them. */
export const COMP_SATURATION = ['Off', 'Soft', 'Hard', 'Clip'];

/** Studio EQ's cut slopes (dB an octave): each six is one order of a Butterworth cascade. */
export const EQ_SLOPES = [6, 12, 18, 24, 36, 48];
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
    min: 0.3,
    max: 6,
    default: Math.SQRT1_2,
    scale: 'log',
  });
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

export const PLUGINS: PluginDef[] = [
  {
    type: 'eq',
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
    name: 'Parametric EQ',
    kind: 'audio',
    category: 'EQ',
    description: 'Eight free bands, each a cut, shelf, bell, notch or band pass at any frequency and Q.',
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
    type: 'compressor',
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
      'One compressor, four circuits: Clean (even and transparent), FET (fast and forward: it hears its own output), VCA (punchy, even in decibels) and Opto (slow to let go after long, deep compression). Then auto gain, a soft or hard output stage, a limiter and a parallel mix.',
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
    type: 'softener',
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
    type: 'limiter',
    name: 'Limiter',
    kind: 'audio',
    category: 'Dynamics',
    description:
      'A look-ahead brick-wall limiter for the master. With a soft knee it starts to hold peaks back a little below the ceiling, so it eases into the limit.',
    params: [
      db('gain', 'Gain', 0, 24, 0),
      db('ceiling', 'Ceiling', -12, 0, -1),
      ms('release', 'Release', 1, 1000, 50),
      ms('lookahead', 'Lookahead', 0, 10, 3, false),
      db('knee', 'Soft Knee', 0, 12, 0),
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
    type: 'reverb',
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
    type: 'space',
    name: 'Space Designer',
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
    type: 'width',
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
    type: 'tape',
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
    type: 'saturator',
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
    type: 'replacer',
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
    type: 'arpeggiator',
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
 * place (a reverb on a bus keeps its dry signal off, a send's delay its wet-only mix).
 */
const PRESET_KEEPS: Record<string, string[]> = {
  roomreverb: ['dry', 'wet'],
  smoothhall: ['dry', 'wet'],
  dualdelay: ['mix'],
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
