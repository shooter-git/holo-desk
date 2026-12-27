/**
 * Automation: how a channel's settings move through the song. One lane per setting, a line through
 * its points. The engine, the screen, the command line and the AI share these helpers, so a lane
 * means the same thing everywhere.
 */
import { DYNAMICS, hasDynamics, playedDynamics } from './performance-player.ts';
import { pluginDef } from './plugins.ts';
import type { AutomationLane, AutomationMode, Channel, Project } from './types.ts';

export interface AutomationTarget {
  param: string;
  name: string;
  min: number;
  max: number;
  unit: string;
  /** Mute and plugin choices step; everything else moves smoothly. */
  stepped: boolean;
  /** The value the setting has without automation. */
  value: number;
  /** Kept as 0 to 1 and said as 0 to 100% (a Performance part's dynamics). */
  percent?: boolean;
}

/** Every setting of a channel that can be automated, with its range. */
export function automationTargets(project: Project, channel: Channel): AutomationTarget[] {
  const out: AutomationTarget[] = [
    { param: 'volume', name: 'Volume', min: -60, max: 6, unit: 'dB', stepped: false, value: channel.volume },
    { param: 'pan', name: 'Pan', min: -1, max: 1, unit: '', stepped: false, value: channel.pan },
    { param: 'mute', name: 'Mute', min: 0, max: 1, unit: '', stepped: true, value: channel.mute ? 1 : 0 },
  ];
  if (channel.stage)
    out.push({
      param: 'distance',
      name: 'Distance',
      min: 0,
      max: 1,
      unit: '',
      stepped: false,
      value: channel.stage.distance,
    });
  for (const s of channel.sends) {
    const bus = project.buses.find((b) => b.id === s.bus);
    out.push({
      param: `send:${s.bus}`,
      name: `Send to ${bus?.name ?? 'bus'}`,
      min: -60,
      max: 6,
      unit: 'dB',
      stepped: false,
      value: s.level,
    });
  }
  const owner = project.tracks.find((t) => t.channel === channel);
  // how hard a Performance part is played, by its player (without a lane, each note as hard as its velocity)
  if (owner && hasDynamics(owner))
    out.push({
      param: DYNAMICS,
      name: 'Dynamics',
      min: 0,
      max: 1,
      unit: '%',
      stepped: false,
      value: playedDynamics(owner),
      percent: true,
    });
  // an installed plugin playing the track: the parameters it has lanes named for (inst:<its place>)
  if (owner?.instrument.type === 'plugin')
    for (const [index, name] of Object.entries(owner.instrument.params ?? {}))
      out.push({
        param: `inst:${index}`,
        name: `${owner.instrument.plugin.name}: ${name}`,
        min: 0,
        max: 1,
        unit: '',
        stepped: false,
        value: 0,
      });
  for (const p of channel.inserts) {
    // an installed plugin: its parameters by their place in its list, normalized 0-1
    if (p.type === 'hosted' && p.hosted) {
      for (const [index, name] of Object.entries(p.hosted.params ?? {}))
        out.push({
          param: `fx:${p.id}:${index}`,
          name: `${p.hosted.plugin.name}: ${name}`,
          min: 0,
          max: 1,
          unit: '',
          stepped: false,
          value: p.params[index] ?? 0,
        });
      continue;
    }
    const def = pluginDef(p.type);
    if (!def) continue;
    for (const d of def.params) {
      // (an exact sound's values have no lane)
      if (d.hidden) continue;
      out.push({
        param: `fx:${p.id}:${d.id}`,
        name: `${def.name}: ${d.name}`,
        min: d.min,
        max: d.max,
        unit: d.unit ?? '',
        stepped: !!d.options || !!d.step,
        value: p.params[d.id] ?? d.default,
      });
    }
  }
  return out;
}

/**
 * A lane's value at a tick: linear between points (or eased, for a smooth lane: a cosine), held
 * outside them, stepped if asked.
 */
export function automationAt(
  lane: Pick<AutomationLane, 'points' | 'curve'>,
  tick: number,
  stepped = false,
): number | null {
  const pts = lane.points;
  if (!pts.length) return null;
  const first = pts[0] as [number, number];
  if (tick <= first[0]) return first[1];
  for (let i = 1; i < pts.length; i++) {
    const [t1, v1] = pts[i] as [number, number];
    if (tick < t1) {
      const [t0, v0] = pts[i - 1] as [number, number];
      if (stepped || t1 === t0) return v0;
      let u = (tick - t0) / (t1 - t0);
      if (lane.curve === 'smooth') u = 0.5 - 0.5 * Math.cos(Math.PI * u);
      return v0 + (v1 - v0) * u;
    }
  }
  return (pts[pts.length - 1] as [number, number])[1];
}

/**
 * A lane's value as it comes to a tick: where it steps or jumps right on the tick, that hasn't happened
 * yet (automationAt gives what it steps to). What a stretch of it that ends there ends on.
 */
export function automationBefore(
  lane: Pick<AutomationLane, 'points' | 'curve'>,
  tick: number,
  stepped = false,
): number | null {
  const i = lane.points.findIndex((p) => p[0] >= tick);
  if (i < 0) return automationAt(lane, tick, stepped);
  const [t, v] = lane.points[i] as [number, number];
  if (stepped) return (lane.points[Math.max(0, i - 1)] as [number, number])[1];
  return t === tick ? v : automationAt(lane, tick);
}

/** A channel's own lane for a setting (a track's, its dynamics too: `trackLane`). */
export function findLane(channel: Channel, param: string): AutomationLane | undefined {
  return channel.automation?.find((a) => a.param === param);
}

/** A mode's name, as the studio shows it: "Off", "Read", "Touch", "Latch", "Write". */
export function automationModeName(mode: AutomationMode): string {
  return mode.charAt(0).toUpperCase() + mode.slice(1);
}

/** Whether a lane in this mode plays (all but Off: Touch, Latch and Write play as Read). */
export const lanePlays = (mode: AutomationMode): boolean => mode !== 'off';

/** Whether a hand on the control records over a lane in this mode, as the song plays in the studio. */
export const laneRecords = (mode: AutomationMode): boolean => mode === 'touch' || mode === 'latch' || mode === 'write';
