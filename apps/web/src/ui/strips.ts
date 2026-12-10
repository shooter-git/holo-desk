/**
 * The channel strips' layout, wherever they stand in a row (the mixer, the Inspector). The strips
 * share one grid, so every strip's pan, fader, buttons and name sit on the same lines; the fader keeps
 * a share of the height whatever a strip holds, and the slots above it take what's left and scroll.
 * The row tells its style how tall it is, and whether it is too short for all of that at once.
 */

import type { Project } from '@holo/session';

/**
 * Where a plugin stands on its channel: its place in its own list, and how long that list is. A
 * track's MIDI effects are one list and its audio effects another, each counted from its own top
 * (moving a plugin moves it within its list). Null when the channel hasn't got it.
 */
export function pluginPlace(
  project: Pick<Project, 'tracks' | 'buses' | 'master'>,
  target: string,
  id: string,
): { index: number; count: number } | null {
  const track = project.tracks.find((t) => t.id === target);
  const lists =
    target === 'master'
      ? [project.master.inserts]
      : [track?.midiFx, track?.channel.inserts, project.buses.find((b) => b.id === target)?.channel.inserts];
  for (const list of lists) {
    const index = list?.findIndex((x) => x.id === id) ?? -1;
    if (list && index >= 0) return { index, count: list.length };
  }
  return null;
}

/**
 * A plugin's name on a strip's slot, where there's room for about nine letters: the names that don't
 * fit go by the word a mixer would use. The whole name is the slot's tip and the plugin window's title.
 */
const SLOT_NAMES: Record<string, string> = {
  eq: 'EQ',
  peq: 'Param EQ',
  compressor: 'Comp',
  charcomp: 'Char Comp',
  studioeq: 'Studio EQ',
  gate: 'Gate',
  softener: 'Softener',
  reverb: 'Reverb',
  roomreverb: 'Room',
  smoothhall: 'Hall',
  envreverb: 'Envelope',
  space: 'Space',
  resonance: 'Reson.',
  delay: 'Delay',
  dualdelay: 'Delay L/R',
  wow: 'Wow',
  rotary: 'Rotary',
  width: 'Width',
  imager: 'Imager',
  bandspread: 'Spread',
  clipper: 'Clipper',
  tape: 'Tape',
  tapecolor: 'Tape Col.',
  vinylcolor: 'Vinyl',
  shaper: 'Curve',
  tamer: 'Tamer',
  precisioneq: 'Precision',
  buscomp: 'Bus Comp',
  passiveeq: 'Passive',
  expander: 'Expander',
  punchcomp: 'Punch',
  colorbox: 'Color Box',
  saturator: 'Saturate',
  replacer: 'Replacer',
  pitch: 'Pitch',
  arpeggiator: 'Arp',
  harmonizer: 'Harmony',
  scale: 'Scale',
  velocity: 'Velocity',
  drummer: 'Drummer',
  dyneq: 'Dyn EQ',
  multiband: 'Multiband',
  transient: 'Transient',
  autofilter: 'Filter',
  pitchshift: 'Shifter',
  chord: 'Chord',
  repeat: 'Repeat',
};

export function slotName(type: string, name: string): string {
  return SLOT_NAMES[type] ?? name;
}

/**
 * A row of strips, as a ref: its height goes to its style (--strips-h, which the fader's share is
 * worked out from), and under the height its style names (--strips-short) it is marked data-short.
 * A short row holds the strips' feet (fader, buttons, name) as one screen and the rest above it:
 * it opens on the faders.
 */
export function stripRows(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  let short = false;
  const measure = () => {
    const h = el.clientHeight;
    if (!h) return;
    // (read before the height is set: read after, the whole row's style is worked out again first)
    const limit = Number.parseFloat(getComputedStyle(el).getPropertyValue('--strips-short')) || 360;
    el.style.setProperty('--strips-h', `${h}px`);
    const now = h < limit;
    el.toggleAttribute('data-short', now);
    if (now && !short) el.scrollTop = el.scrollHeight;
    short = now;
  };
  const watch = new ResizeObserver(measure);
  watch.observe(el);
  measure();
  return () => watch.disconnect();
}
