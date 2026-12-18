/**
 * How each plugin's window looks: not one template, but a design of its own. A skin (a channel strip's
 * charcoal with colored caps, a modern channel's graphite, a machined faceplate, a cream vintage one, an
 * industrial enamel, a black rack unit, an amp, a walnut-and-aluminum deck), its colors, its knobs'
 * caps, and the picture it carries (tape reels, a turntable, a valve). Set as CSS variables and
 * classes on the window; the displays' canvases read the same colors back from their own element
 * (glass()), so a drawing follows the window it's in.
 */
import { pluginDef } from '@holo/session';
import type { CSSProperties } from 'react';
import type { KnobStyle } from './knob-faces.tsx';

export type Skin =
  | 'plate'
  | 'cream'
  | 'industrial'
  | 'console'
  | 'rack'
  | 'studio'
  | 'amp'
  | 'wood'
  // (instruments' fronts)
  | 'analog'
  | 'organ'
  | 'ep'
  | 'digital'
  | 'machine'
  | 'choir'
  | 'bronze';

/** The picture a window carries above its settings. */
export type Art = 'reels' | 'turntable' | 'valve';

export interface Design {
  skin: Skin;
  /** The panel's color, its lamp's (what's lit), and what a display sets against the lamp (a quiet grey). */
  plate: string;
  lamp: string;
  alt?: string;
  /** Dark lettering, on a light panel. */
  dark?: boolean;
  /** A console's knob caps, by setting, by the start of its id ("b1*": a band's), or by its end ("Gain"). */
  caps?: Record<string, string>;
  art?: Art;
  /** An amp's control panel, and a cabinet of wood rather than tolex. */
  panel?: string;
  wood?: boolean;
}

// a channel strip's caps, as such consoles color theirs
const WHITE = '#e4e2dc';
const GREY = '#8d9196';
const BROWN = '#7b5438';
const BLUE = '#3866a8';
const GREEN = '#3c8a4c';
const RED = '#b8392f';
const ORANGE = '#c96f2a';
const YELLOW = '#c9a43a';
// what's lit: a console's orange, an LED's red, a meter's amber, a display's warm white
const CONSOLE_ORANGE = '#ff8a1e';
const LED = '#ff3b2f';
const AMBER = '#f2b049';
const WARM = '#efe3c8';

const DESIGNS: Record<string, Design> = {
  // ---- EQ: channel strips, colored caps by band ----
  eq: {
    skin: 'console',
    plate: '#3a3b3e',
    lamp: CONSOLE_ORANGE,
    caps: {
      'hp*': WHITE,
      'ls*': BROWN,
      'b1*': BLUE,
      'b2*': GREEN,
      'b3*': ORANGE,
      'hs*': RED,
      'lp*': WHITE,
      output: GREY,
    },
  },
  peq: { skin: 'console', plate: '#36383b', lamp: CONSOLE_ORANGE, caps: { output: RED } },
  studioeq: { skin: 'console', plate: '#333438', lamp: AMBER, caps: { output: RED, propQ: GREY } },
  precisioneq: { skin: 'studio', plate: '#232427', lamp: '#f0c27a' },
  passiveeq: { skin: 'industrial', plate: '#8f9ca6', lamp: '#ff7a2f', dark: true },
  dyneq: { skin: 'studio', plate: '#2b2c30', lamp: '#e9b062' },
  // ---- dynamics ----
  compressor: {
    skin: 'console',
    plate: '#38393c',
    lamp: CONSOLE_ORANGE,
    caps: { threshold: WHITE, ratio: GREY, attack: GREY, release: GREY, knee: GREY, makeup: RED, mix: YELLOW },
  },
  charcomp: { skin: 'plate', plate: '#a4a9ae', lamp: AMBER, dark: true },
  gate: {
    skin: 'console',
    plate: '#3a3b3e',
    lamp: '#53d769',
    caps: { threshold: GREEN, range: GREEN, attack: GREY, hold: GREY, release: GREY },
  },
  expander: {
    skin: 'console',
    plate: '#343538',
    lamp: '#53d769',
    caps: { threshold: GREEN, ratio: GREY, range: GREEN, wet: RED, dry: WHITE, 'sc*': BLUE },
  },
  punchcomp: { skin: 'rack', plate: '#121213', lamp: LED },
  softener: { skin: 'studio', plate: '#2e2c2b', lamp: '#e8b57a' },
  tamer: { skin: 'studio', plate: '#28292c', lamp: '#e6a44e', alt: '#c9ccd0' },
  buscomp: {
    skin: 'console',
    plate: '#3a3b3e',
    lamp: AMBER,
    caps: {
      threshold: RED,
      makeup: GREY,
      attack: BLUE,
      release: BLUE,
      ratio: GREY,
      scFilter: GREEN,
      mix: YELLOW,
      rate: GREY,
    },
  },
  clipper: { skin: 'studio', plate: '#2a2a2d', lamp: '#ff6a3d' },
  wrecker: { skin: 'studio', plate: '#1f1415', lamp: '#ff6a3d', alt: '#ffb877' },
  limiter: { skin: 'studio', plate: '#c7c9cc', lamp: '#e2701f', dark: true },
  multiband: { skin: 'studio', plate: '#26282c', lamp: '#e9b062' },
  deesser: {
    skin: 'console',
    plate: '#38393c',
    lamp: CONSOLE_ORANGE,
    caps: { freq: BLUE, threshold: WHITE, range: GREY, release: GREY },
  },
  transient: {
    skin: 'console',
    plate: '#3a3b3e',
    lamp: CONSOLE_ORANGE,
    caps: { attack: RED, sustain: BLUE, time: GREY, output: GREY, mix: YELLOW },
  },
  // ---- color ----
  colorbox: { skin: 'rack', plate: '#1c1c1d', lamp: '#ffc400' },
  tape: { skin: 'cream', plate: '#d8ccb2', lamp: '#c4401c', dark: true },
  tapecolor: { skin: 'plate', plate: '#1d1d1f', lamp: '#f0a35a', art: 'reels' },
  vinylcolor: { skin: 'wood', plate: '#5a3a22', lamp: '#ffb347', art: 'turntable', dark: true },
  shaper: { skin: 'studio', plate: '#2c2d30', lamp: '#ff9a4a' },
  saturator: { skin: 'studio', plate: '#313236', lamp: '#ff7a33' },
  lofi: { skin: 'plate', plate: '#b9b3a6', lamp: LED, dark: true },
  amp: { skin: 'amp', plate: '#151515', lamp: '#ffcf6b', panel: '#c9a44a', dark: true },
  hearth: { skin: 'plate', plate: '#3b1a16', lamp: '#ffb05a' },
  // ---- spaces ----
  reverb: { skin: 'studio', plate: '#2d2f33', lamp: '#d9c7a3' },
  roomreverb: { skin: 'rack', plate: '#151515', lamp: '#ff9d1c' },
  smoothhall: { skin: 'plate', plate: '#3a3f45', lamp: '#bcd6f2' },
  envreverb: { skin: 'studio', plate: '#2a2b2f', lamp: '#d9c7a3' },
  space: { skin: 'rack', plate: '#161716', lamp: '#9fd36b' },
  shimmer: { skin: 'studio', plate: '#2f3034', lamp: WARM },
  resonance: { skin: 'wood', plate: '#4a2218', lamp: '#ffcf7a', dark: true },
  // ---- time ----
  delay: { skin: 'studio', plate: '#2f3033', lamp: '#ff8a2a', art: 'reels' },
  dualdelay: { skin: 'rack', plate: '#131414', lamp: AMBER },
  echoloom: { skin: 'plate', plate: '#1b1513', lamp: '#f0a35a' },
  // ---- motion ----
  chorus: { skin: 'plate', plate: '#c3c7cb', lamp: '#3a7bd5', dark: true },
  wow: { skin: 'cream', plate: '#cdbf9f', lamp: '#b84a2b', dark: true, art: 'reels' },
  rotary: { skin: 'amp', plate: '#5a3a22', lamp: '#ffcf6b', panel: '#e3d3ad', dark: true, wood: true },
  phaser: { skin: 'wood', plate: '#3a2618', lamp: '#ff8a2a', dark: true },
  tremolo: { skin: 'amp', plate: '#1a1a1a', lamp: '#ff5a3a', panel: '#cfcac0', dark: true },
  flanger: { skin: 'rack', plate: '#1a1b1d', lamp: '#7fb3ff' },
  // ---- filters ----
  autofilter: { skin: 'studio', plate: '#2c2e31', lamp: '#9fd36b' },
  orbit: { skin: 'studio', plate: '#1f1d29', lamp: '#ffae5e', alt: '#7fd6ff' },
  vocoder: { skin: 'rack', plate: '#151417', lamp: '#ff8c42' },
  // ---- image ----
  width: { skin: 'studio', plate: '#c5c8cb', lamp: '#2f6fc0', dark: true },
  imager: { skin: 'studio', plate: '#2a2c30', lamp: '#8fb6e8' },
  bandspread: { skin: 'studio', plate: '#2c2d31', lamp: '#8fb6e8' },
  // ---- the rest ----
  replacer: { skin: 'rack', plate: '#141414', lamp: LED },
  pitch: { skin: 'studio', plate: '#2d2e32', lamp: '#7fd3a0' },
  pitchshift: { skin: 'rack', plate: '#18181a', lamp: '#ff5a4a' },
  geode: { skin: 'studio', plate: '#1b1724', lamp: '#c9b2ff', alt: '#86e3dc' },
  gain: { skin: 'console', plate: '#3a3b3e', lamp: CONSOLE_ORANGE, caps: { gain: RED, mode: GREY } },
  tuner: { skin: 'studio', plate: '#26272a', lamp: '#7fd3a0' },
  analyzer: { skin: 'studio', plate: '#232427', lamp: '#d9c7a3' },
  // ---- MIDI effects: a sequencer's light grey and its one color ----
  arpeggiator: { skin: 'studio', plate: '#d0d1d3', lamp: '#e0662b', dark: true },
  harmonizer: { skin: 'studio', plate: '#d0d1d3', lamp: '#2f7fbf', dark: true },
  scale: { skin: 'studio', plate: '#d0d1d3', lamp: '#2f9a6a', dark: true },
  velocity: { skin: 'studio', plate: '#d0d1d3', lamp: '#c98a14', dark: true },
  drummer: { skin: 'studio', plate: '#d0d1d3', lamp: '#d4472f', dark: true },
  chord: { skin: 'studio', plate: '#d0d1d3', lamp: '#6a56b8', dark: true },
  repeat: { skin: 'studio', plate: '#d0d1d3', lamp: '#2a6fd0', dark: true },
  // ---- Console Warmth's window ----
  warmth: { skin: 'plate', plate: '#262220', lamp: AMBER, art: 'valve' },
  // ---- Kiln: its face draws its own material, by style ----
  kiln: { skin: 'plate', plate: '#1e1a17', lamp: '#ff8a3d' },
};

const KNOBS: Record<Skin, KnobStyle> = {
  plate: 'plate',
  cream: 'plate',
  industrial: 'skirt',
  console: 'console',
  rack: 'skirt',
  studio: 'xs',
  amp: 'chicken',
  wood: 'alu',
  analog: 'console',
  organ: 'chicken',
  ep: 'console',
  digital: 'console',
  machine: 'console',
  choir: 'alu',
  bronze: 'alu',
};

/** The family's name a panel is engraved with. */
const FAMILY: Record<string, string> = {
  EQ: 'Equalizer',
  Dynamics: 'Dynamics',
  Distortion: 'Color',
  Reverb: 'Space',
  Delay: 'Time',
  Modulation: 'Motion',
  Filter: 'Filter',
  Imaging: 'Image',
  Drums: 'Drums',
  Pitch: 'Pitch',
  Utility: 'Utility',
  'MIDI FX': 'MIDI',
};

export type RGB = [number, number, number];
/** A wooden deck's brushed aluminum, at the foot of its gradient (app.css, .skin-wood .plugin-body). */
const DECK_ALUMINUM: RGB = [185, 190, 193];
const parse = (hex: string): RGB => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const hex = ([r, g, b]: RGB) =>
  `#${[r, g, b]
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const luminance = (c: RGB) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** Two colors' contrast, as a ratio (1 to 21). */
export const contrast = (a: RGB, b: RGB) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/**
 * How strong a see-through ink must be (its alpha) to stand `ratio` from every one of its grounds: no
 * fainter than `least`, as strong as it must be past that (all of it, where even that isn't enough).
 */
export function inkStrength(ink: RGB, grounds: RGB[], least: number, ratio: number): number {
  for (let a = least; a < 1; a += 0.02)
    if (grounds.every((g) => contrast(mix(g, ink, a), g) >= ratio)) return Math.round(a * 100) / 100;
  return 1;
}
export interface PluginLook {
  skin: Skin;
  knob: KnobStyle;
  family: string;
  art?: Art;
  /** The window's classes and CSS variables. */
  className: string;
  style: CSSProperties;
  /** A setting's knob cap, on a console. */
  cap: (id: string) => string | undefined;
  /** What the knobs and settings in it are drawn as (the same object every time, for a context). */
  panel: { skin: Skin; knob: KnobStyle };
}

const looks = new Map<string, PluginLook>();

/** A plugin's look, by its type ("warmth": Console Warmth's window). */
export function pluginLook(type: string): PluginLook {
  const cached = looks.get(type);
  if (cached) return cached;
  const def = pluginDef(type);
  const look = buildLook(
    `pl-${type}`,
    DESIGNS[type] ?? { skin: 'studio', plate: '#2c2d30', lamp: '#ff8a1e' },
    type === 'warmth' ? 'Console' : (FAMILY[def?.category ?? ''] ?? 'Utility'),
  );
  looks.set(type, look);
  return look;
}

/** A window's look from its design: its classes (`own` its own one), its colors, its knobs. */
export function buildLook(own: string, d: Design, family: string): PluginLook {
  const plate = parse(d.plate);
  const lamp = parse(d.lamp);
  const alt = parse(d.alt ?? '#c4c7cb');
  const black: RGB = [6, 7, 8];
  const white: RGB = [255, 255, 255];
  const steel: RGB = [138, 143, 150];
  // (a light display line where the lamp is dark: a lamp on a light panel)
  const lit = (lamp[0] + lamp[1] + lamp[2]) / 3 < 140 ? mix(lamp, white, 0.55) : lamp;
  const ink = d.dark ? '29,27,24' : '239,228,204';
  // (its quieter inks as strong as what they're printed on needs: the second, a panel's words, at 4.5:1 at
  // least wherever they're set (aimed higher on the plate, for the sections inset in it a shade lighter or
  // darker); the third, its marks and scales, at 3:1. On a dark plate they're as quiet as ever, on a
  // mid-tone one firmer. An amp's lettering is on its control panel, a wooden deck's on its aluminum at
  // its darker end, not on the cabinet)
  const inkRgb = ink.split(',').map(Number) as RGB;
  const grounds =
    d.skin === 'amp'
      ? [parse(d.panel ?? d.plate)]
      : d.skin === 'wood'
        ? [DECK_ALUMINUM]
        : [plate, parse(d.panel ?? d.plate)];
  const caps = d.caps ?? {};
  return {
    skin: d.skin,
    knob: KNOBS[d.skin],
    family,
    ...(d.art ? { art: d.art } : {}),
    className: `skin-${d.skin} ${own}${d.dark ? ' ink-dark' : ''}${d.wood ? ' cab-wood' : ''}`,
    cap: (id) =>
      caps[id] ??
      Object.entries(caps).find(([k]) => k.endsWith('*') && id.startsWith(k.slice(0, -1)))?.[1] ??
      Object.entries(caps).find(([end]) => !end.endsWith('*') && id.endsWith(end))?.[1],
    panel: { skin: d.skin, knob: KNOBS[d.skin] },
    style: {
      '--plate': d.plate,
      '--plate-hi': hex(mix(plate, white, 0.1)),
      '--plate-lo': hex(mix(plate, black, 0.35)),
      '--plate-rgb': plate.join(','),
      '--panel': d.panel ?? d.plate,
      '--lamp': hex(lit),
      '--lamp-rgb': lit.join(','),
      // (the lamp as it is, unlightened: what's lit on a light panel)
      '--lamp-deep': d.lamp,
      '--lamp-light-rgb': mix(lit, white, 0.42).map(Math.round).join(','),
      '--lamp-alt-rgb': alt.join(','),
      '--ink-rgb': ink,
      '--ink-2-a': String(inkStrength(inkRgb, grounds, 0.68, 5.8)),
      '--ink-3-a': String(inkStrength(inkRgb, grounds, 0.42, 3.4)),
      // (what's written on a key lit in the lamp as it is: white, or near black where that reads better)
      '--on-lamp': contrast(white, lamp) >= contrast([31, 18, 6], lamp) ? '#fff' : '#1f1206',
      // (a display's glass is near black, its grid a quiet grey: only what it draws is lit)
      '--glass': hex(mix([17, 18, 19], lit, 0.02)),
      '--glass-grid': 'rgba(255,255,255,0.065)',
      '--glass-zero': `rgba(${lit.map(Math.round).join(',')},0.3)`,
      '--glass-label': hex(mix(steel, lit, 0.15)),
    } as CSSProperties,
  };
}

export interface Glass {
  /** A display's background, its grid, its zero line, its words, and its lamp ("r,g,b" too). */
  lcd: string;
  grid: string;
  zero: string;
  label: string;
  lamp: string;
  lampRgb: string;
  /** The lamp's light tint (a display's main line) and a quiet grey set against it, "r,g,b". */
  lightRgb: string;
  altRgb: string;
}

const PLAIN: Glass = {
  lcd: '#07090b',
  grid: 'rgba(255,255,255,0.06)',
  zero: 'rgba(92,184,255,0.25)',
  label: '#4f7d8c',
  lamp: '#5cb8ff',
  lampRgb: '92,184,255',
  lightRgb: '166,236,255',
  altRgb: '255,176,92',
};
const read = new WeakMap<HTMLCanvasElement, { at: number; glass: Glass }>();

/**
 * The colors a display draws in: its window's (read from the canvas's own element, a few times a
 * second at most), or the studio's plain ones outside a plugin's window.
 */
export function glass(ctx: CanvasRenderingContext2D): Glass {
  const el = ctx.canvas;
  if (!(el instanceof HTMLCanvasElement)) return PLAIN;
  const now = performance.now();
  const got = read.get(el);
  if (got && now - got.at < 400) return got.glass;
  const css = getComputedStyle(el);
  const v = (name: string, plain: string) => css.getPropertyValue(name).trim() || plain;
  const out: Glass = {
    lcd: v('--glass', PLAIN.lcd),
    grid: v('--glass-grid', PLAIN.grid),
    zero: v('--glass-zero', PLAIN.zero),
    label: v('--glass-label', PLAIN.label),
    lamp: v('--lamp', PLAIN.lamp),
    lampRgb: v('--lamp-rgb', PLAIN.lampRgb),
    lightRgb: v('--lamp-light-rgb', PLAIN.lightRgb),
    altRgb: v('--lamp-alt-rgb', PLAIN.altRgb),
  };
  read.set(el, { at: now, glass: out });
  return out;
}
