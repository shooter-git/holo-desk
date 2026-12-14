/**
 * Automation written in passes: a recorded move (a fader ridden as the song plays) or a shape the
 * agent or the `holo` command hands over. The points are thinned to the few that keep the shape
 * within a setting's tolerance, then written over a stretch of the lane, joining what's on either
 * side of it. The studio's recording, the agent's `automate` and `holo automate` all come here, so
 * a pass is written the same wherever it comes from.
 */
import {
  type AutomationLane,
  type AutomationTarget,
  automationAt,
  type Channel,
  type Project,
  pluginDef,
  secondsToTick,
  type TempoPoint,
  tickToSeconds,
  toUnit,
} from '@holo/session';

/** A control let go comes back to its lane over this, seconds (as HO[LO] Engine glides it back). */
export const GLIDE_SECONDS = 0.1;

/**
 * How far a thinned lane may stray from the points it was made from, and in what: a fader's or a
 * send's 0.1 dB, half a percent of a pan's or a plugin parameter's travel (along its knob: a
 * frequency's octaves, not its hertz), and nothing at all for a setting in steps.
 */
export interface Tolerance {
  /** The value in the units the tolerance is in. */
  measure: (v: number) => number;
  within: number;
  stepped: boolean;
}

export function laneTolerance(channel: Channel, target: AutomationTarget): Tolerance {
  if (target.stepped) return { measure: (v) => v, within: 0, stepped: true };
  if (target.unit === 'dB' && (target.param === 'volume' || target.param.startsWith('send:')))
    return { measure: (v) => v, within: 0.1, stepped: false };
  const fx = /^fx:([^:]+):([^:]+)$/.exec(target.param);
  if (fx) {
    const plugin = channel.inserts.find((p) => p.id === fx[1]);
    const def = plugin ? pluginDef(plugin.type)?.params.find((d) => d.id === fx[2]) : undefined;
    if (def) return { measure: (v) => toUnit(def, v), within: 0.005, stepped: false };
  }
  const span = target.max - target.min || 1;
  return { measure: (v) => (v - target.min) / span, within: 0.005, stepped: false };
}

/**
 * The fewest points that keep a line within a tolerance of every point it was made from
 * (Ramer–Douglas–Peucker, by how far each point is above or below the line at its own time). A
 * setting in steps keeps exactly the points where it changes. The first and the last always stay.
 */
export function thinPoints(points: readonly [number, number][], tolerance: Tolerance): [number, number][] {
  const pts = points.slice().sort((a, b) => a[0] - b[0]);
  if (pts.length <= 2) return pts.map((p) => [p[0], p[1]]);
  if (tolerance.stepped) {
    const out: [number, number][] = [];
    for (const p of pts)
      if (!out.length || (out[out.length - 1] as [number, number])[1] !== p[1]) out.push([p[0], p[1]]);
    const last = pts[pts.length - 1] as [number, number];
    // (the last point says where the pass ends, even with the value it already had)
    if ((out[out.length - 1] as [number, number])[0] !== last[0]) out.push([last[0], last[1]]);
    return out;
  }
  const m = pts.map((p) => tolerance.measure(p[1]));
  const keep = new Uint8Array(pts.length);
  // (the line is the lane's, straight in the setting's own units; how far off it is, in the tolerance's)
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    const [ta, va] = pts[a] as [number, number];
    const [tb, vb] = pts[b] as [number, number];
    let worst = -1;
    let far = tolerance.within;
    for (let i = a + 1; i < b; i++) {
      const t = (pts[i] as [number, number])[0];
      const line = tb === ta ? vb : va + ((vb - va) * (t - ta)) / (tb - ta);
      const off = Math.abs((m[i] as number) - tolerance.measure(line));
      if (off > far) {
        far = off;
        worst = i;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([a, worst], [worst, b]);
  }
  return pts.filter((_, i) => keep[i]).map((p) => [p[0], p[1]]);
}

/** Ticks of a glide that starts at `tick`, at the song's tempo there. */
export function glideTicks(tempo: readonly TempoPoint[], tick: number, seconds = GLIDE_SECONDS): number {
  return Math.max(1, Math.round(secondsToTick(tempo, tickToSeconds(tempo, tick) + seconds) - tick));
}

export interface Splice {
  /** The written points, in order, first to last (thinned or not). */
  points: readonly [number, number][];
  /**
   * After the last point, ticks over which the lane comes back to what it had (a control let go
   * gliding back); 0 or absent steps straight back at the last point.
   */
  glide?: number;
}

/**
 * A lane's points with a stretch of them written over: what was between the first and the last
 * written point (and over the glide after) is replaced, and a point at each edge joins the lane as
 * it was on either side. With no lane, the setting's value without automation is what it joins.
 */
export function spliceLane(
  lane: Pick<AutomationLane, 'points' | 'curve'> | undefined,
  value: number,
  splice: Splice,
  stepped = false,
): [number, number][] {
  const written = splice.points;
  if (!written.length) return lane ? lane.points.map((p) => [p[0], p[1]]) : [];
  const from = (written[0] as [number, number])[0];
  const lastPoint = written[written.length - 1] as [number, number];
  const glide = stepped ? 0 : Math.max(0, splice.glide ?? 0);
  const to = lastPoint[0] + glide;
  const old = (tick: number) => (lane?.points.length ? (automationAt(lane, tick, stepped) ?? value) : value);
  const before = (lane?.points ?? []).filter((p) => p[0] < from).map((p): [number, number] => [p[0], p[1]]);
  const after = (lane?.points ?? []).filter((p) => p[0] > to).map((p): [number, number] => [p[0], p[1]]);
  const out: [number, number][] = [...before];
  // the lane as it was, up to where the pass begins (where it begins somewhere else, a step)
  const was = old(from);
  if (was !== (written[0] as [number, number])[1]) out.push([from, was]);
  for (const p of written) out.push([p[0], p[1]]);
  // and back to it from the end: at once, or after the glide
  const back = old(to);
  if (glide > 0 || back !== lastPoint[1]) out.push([to, back]);
  out.push(...after);
  return out;
}

/**
 * A pass written over a channel's lane of a setting, thinned within the setting's tolerance: the
 * lane's new points. `glide` as in Splice. An empty pass leaves the lane as it was.
 */
export function writePass(
  project: Project,
  channel: Channel,
  target: AutomationTarget,
  points: readonly [number, number][],
  glide = 0,
): [number, number][] {
  const lane = channel.automation?.find((a) => a.param === target.param);
  const thin = thinPoints(points, laneTolerance(channel, target));
  // (a glide is in seconds where the pass ends: the song's tempo makes it ticks)
  const last = thin[thin.length - 1];
  const ticks = glide > 0 && last ? glideTicks(project.tempo, last[0], glide) : 0;
  return spliceLane(lane, target.value, { points: thin, glide: ticks }, target.stepped);
}
