/**
 * MIDI learn's mappings: a controller's knob, fader or button that moves a setting. A song keeps its
 * own (`midiMap`); the studio keeps those that work in every song on each device. Read here, from a
 * song or an operation, and said in words.
 */
import { automationTargets } from './automation.ts';
import type { MidiMapping, Project } from './types.ts';

/** The most mappings a song keeps. */
export const MIDI_MAP_MAX = 512;

const unit = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : undefined;

/** A mapping read from anywhere (a song, an operation), or null where it isn't one. */
export function readMidiMapping(v: unknown): MidiMapping | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const message = o.message === 'cc' || o.message === 'note' || o.message === 'pb' ? o.message : null;
  if (!message || typeof o.target !== 'string' || typeof o.param !== 'string' || !o.target || !o.param) return null;
  const number = typeof o.number === 'number' && Number.isInteger(o.number) ? o.number : message === 'pb' ? 0 : -1;
  if (number < 0 || number > 127) return null;
  const channel = typeof o.channel === 'number' && Number.isInteger(o.channel) ? o.channel : 0;
  if (channel < 0 || channel > 16) return null;
  const min = unit(o.min);
  const max = unit(o.max);
  return {
    port: typeof o.port === 'string' && o.port ? o.port.slice(0, 200) : '*',
    channel,
    message,
    number: message === 'pb' ? 0 : number,
    ...(o.fine === true && message === 'cc' && number < 32 ? { fine: true } : {}),
    target: o.target.slice(0, 200),
    param: o.param.slice(0, 200),
    ...(min !== undefined && min !== 0 ? { min } : {}),
    ...(max !== undefined && max !== 1 ? { max } : {}),
    ...(o.invert === true ? { invert: true } : {}),
    ...(o.pickup === true ? { pickup: true } : {}),
    ...(o.relative === 'twos' || o.relative === 'offset' ? { relative: o.relative } : {}),
    ...(o.button === 'toggle' || o.button === 'momentary' ? { button: o.button } : {}),
    ...(o.through === true ? { through: true } : {}),
  };
}

/** The message in words: "CC 74 on Knobs", "CC 7 (14-bit)", "note 36, channel 10", "pitch bend". */
export function midiMessageWords(m: Pick<MidiMapping, 'message' | 'number' | 'fine' | 'channel' | 'port'>): string {
  const what =
    m.message === 'cc'
      ? `CC ${m.number}${m.fine ? ' (14-bit)' : ''}`
      : m.message === 'pb'
        ? 'pitch bend'
        : `note ${m.number}`;
  const where = m.port === '*' ? '' : ` on ${m.port}`;
  // (channel 1, where nearly every controller sends, goes without saying)
  return `${what}${m.channel > 1 ? `, channel ${m.channel}` : ''}${where}`;
}

/** What a song's mapping moves, in words ("Lead: Channel EQ: High Shelf Gain"), or null where it's gone. */
export function midiTargetWords(project: Project, m: Pick<MidiMapping, 'target' | 'param'>): string | null {
  if (m.target.startsWith('stack:')) {
    const stack = project.stacks?.find((s) => s.id === m.target.slice(6));
    return stack ? `${stack.name}: level` : null;
  }
  const owner =
    m.target === 'master'
      ? { name: 'Stereo Out', channel: project.master }
      : (project.tracks.find((t) => t.id === m.target) ?? project.buses.find((b) => b.id === m.target));
  if (!owner) return null;
  const t = automationTargets(project, owner.channel).find((x) => x.param === m.param);
  return t ? `${owner.name}: ${t.name.charAt(0).toLowerCase()}${t.name.slice(1)}` : null;
}
