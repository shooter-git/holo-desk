/**
 * Turn into notes: what a track's MIDI effect plays (the Session Drummer's hits, an arpeggio, a note
 * repeated, a chord triggered, harmonies, a scale's notes, velocities), written as the notes it plays,
 * the effect bypassed after, in one undo step (Undo brings the effect back). The studio's Mixer, the
 * agent's `fx` and `holo fx to-notes` all run this.
 *
 * The effect is the engine's own (createMidiEffect), run here offline as the engine runs it: block by
 * block (128 frames), its clock the song's (where each block starts, in quarter notes and in bars,
 * and the tempo there), the track's notes and controllers fed in at the frames they'd come in at,
 * from the start of the span. What comes out is collected into notes. So the notes play as the effect
 * played them from there: the drummer's choices follow the song's position, and an arpeggio's random
 * mode starts afresh with the song, as it does on Play.
 */
import {
  compileTempo,
  compileTrack,
  EV_OFF,
  EV_ON,
  frameToTick,
  meterTicks,
  type TempoSegment,
  tickToFrame,
} from '@holo/engine';
import { createMidiEffect, EventList, type MidiHost } from '@holo/engine/midifx';
import {
  meterAt,
  type Note,
  newRegion,
  type Op,
  type Plugin,
  type Project,
  pluginDef,
  type Region,
  type Track,
  ticksPerBar,
} from '@holo/session';

/** The rate and block the effect is run at (the engine's block; the notes come out in ticks, whatever the rate). */
const SR = 48000;
const BLOCK = 128;
const PPQ = 960;

/** The MIDI effects that can be turned into notes (every one the engine has). */
export const TO_NOTES = ['drummer', 'arpeggiator', 'repeat', 'chord', 'harmonizer', 'scale', 'velocity'] as const;

/** Why a track's effect can't be turned into notes, or null when it can. */
export function toNotesRefusal(track: Track, plugin: Plugin): string | null {
  if (!(TO_NOTES as readonly string[]).includes(plugin.type))
    return `${plugin.type} isn't a MIDI effect that plays notes`;
  if (plugin.bypass) return `${pluginName(plugin)} is bypassed: it plays nothing to turn into notes`;
  const before = track.midiFx.slice(0, track.midiFx.indexOf(plugin)).filter((p) => !p.bypass);
  if (before.length)
    return `${pluginName(plugin)} plays what ${pluginName(before[0] as Plugin)} gives it: turn that into notes first (or bypass it)`;
  return null;
}

const pluginName = (p: Plugin) => pluginDef(p.type)?.name ?? p.type;

/** The span a track's effect is turned into notes over: the cycle while it's on, else from its first region to its last's end. */
export function toNotesSpan(project: Project, track: Track): { from: number; to: number } | null {
  if (project.cycle.on && project.cycle.end > project.cycle.start)
    return { from: project.cycle.start, to: project.cycle.end };
  const regions = track.regions.filter((r) => !r.audio);
  if (!regions.length) return null;
  return {
    from: Math.min(...regions.map((r) => r.start)),
    to: Math.max(...regions.map((r) => r.start + r.length)),
  };
}

/** The quarter notes and bars of the song at a tick, as the engine's MIDI host says them. */
function clockAt(project: Project, meters: ReturnType<typeof meterTicks>, tick: number) {
  const spans = meters.meters;
  let bar = tick / meters.barTicks;
  if (spans.length) {
    let bars = 0;
    for (let i = 0; i < spans.length; i++) {
      const m = spans[i] as (typeof spans)[number];
      const next = spans[i + 1];
      if (!next || tick < next.tick) {
        bar = bars + (tick - m.tick) / m.barTicks;
        break;
      }
      bars += (next.tick - m.tick) / m.barTicks;
    }
  }
  return { beat: tick / PPQ, bar, barBeats: ticksPerBar(meterAt(project.meter, tick)) / PPQ };
}

/**
 * What a track's MIDI effect plays over [from, to) (song ticks), as notes in song ticks, played as the
 * engine plays it from `from`. A note it holds past the end ends there.
 */
export function effectNotes(project: Project, track: Track, plugin: Plugin, from: number, to: number): Note[] {
  const segments: TempoSegment[] = compileTempo(project, SR);
  const meters = meterTicks(project);
  const f0 = Math.round(tickToFrame(segments, Math.max(0, from)));
  const f1 = Math.round(tickToFrame(segments, Math.max(from, to)));
  let pos = f0;
  const segAt = (frame: number) => {
    let s = segments[0] as TempoSegment;
    for (const x of segments) {
      if (x.frame > frame) break;
      s = x;
    }
    return s;
  };
  const host: MidiHost = {
    sr: SR,
    beatSeconds: () => (segAt(pos).framesPerTick * PPQ) / SR,
    beatAt: () => clockAt(project, meters, frameToTick(segments, pos)).beat,
    playing: () => true,
    // (from the nearest whole frame to where the span starts, up to the one where it ends)
    landed: () => pos === f0,
    ends: (n) => f1 <= pos + n,
    stops: () => f1 - pos,
    bends: (n) => segAt(pos) !== segAt(pos + n),
    beatIn: (n) => frameToTick(segments, pos + n) / PPQ,
    frameOf: (beat) => tickToFrame(segments, beat * PPQ) - pos,
    barAt: () => clockAt(project, meters, frameToTick(segments, pos)).bar,
    barBeats: (n = 0) => clockAt(project, meters, frameToTick(segments, pos + n)).barBeats,
  };
  const fx = createMidiEffect(plugin.type, host);
  if (!fx) return [];
  fx.setParams(plugin.params);
  // the track's notes and controllers, at the frames the engine would feed them in
  const events = compileTrack(track, segments);
  const input = new EventList();
  const output = new EventList();
  const held = new Map<number, { at: number; v: number }[]>();
  const out: Note[] = [];
  const tickOf = (frame: number) => Math.max(from, Math.round(frameToTick(segments, frame)));
  const end = (key: number, frame: number) => {
    const list = held.get(key);
    const on = list?.shift();
    if (!on) return;
    const t = tickOf(on.at);
    // (one right on the span's end is what comes after it)
    if (t >= to) return;
    out.push({ t, d: Math.max(1, tickOf(frame) - t), p: key, v: Math.max(1, Math.min(127, Math.round(on.v))) });
  };
  let e = 0;
  // (a note right on the span's start is at a fraction of a frame, up to half of one before it)
  while (e < events.length && (events[e] as number) < f0 - 0.50001) e += 5;
  for (pos = f0; pos < f1; pos += BLOCK) {
    const n = Math.min(BLOCK, f1 - pos);
    input.clear();
    output.clear();
    for (; e < events.length && (events[e] as number) < pos + n; e += 5) {
      const frame = events[e] as number;
      // (the end of one from before it ends nothing here)
      if (frame < f0 && events[e + 1] === EV_OFF) continue;
      input.push(
        Math.max(0, Math.floor(frame - pos)),
        events[e + 1] as number,
        events[e + 2] as number,
        events[e + 3] as number,
        events[e + 4] as number,
      );
    }
    fx.process(input, output, n, true);
    for (let i = 0; i < output.count; i++) {
      const kind = output.kind[i] as number;
      const frame = pos + (output.offset[i] as number);
      const key = output.a[i] as number;
      if (kind === EV_ON) {
        const list = held.get(key) ?? [];
        list.push({ at: frame, v: output.b[i] as number });
        held.set(key, list);
      } else if (kind === EV_OFF) end(key, frame);
    }
  }
  for (const [key, list] of held) while (list.length) end(key, f1);
  return out.sort((a, b) => a.t - b.t || a.p - b.p);
}

/**
 * Turn a track's MIDI effect into notes over a span: what it played there written in place of the
 * notes that started there (into the regions there; a new one where none is), and the effect
 * bypassed. One undo step's ops, and how many notes it wrote.
 */
export function toNotesOps(
  project: Project,
  track: Track,
  plugin: Plugin,
  span: { from: number; to: number },
): { ops: Op[]; notes: number } {
  const played = effectNotes(project, track, plugin, span.from, span.to);
  const ops: Op[] = [];
  const regions = track.regions.filter((r) => !r.audio && r.start < span.to && r.start + r.length > span.from);
  const into = new Map<string, Note[]>();
  const loose: Note[] = [];
  for (const n of played) {
    const r = regions.find((x) => n.t >= x.start && n.t < x.start + x.length);
    if (r) into.set(r.id, [...(into.get(r.id) ?? []), { ...n, t: n.t - r.start }]);
    else loose.push(n);
  }
  for (const r of regions)
    ops.push({
      op: 'setNotesIn',
      track: track.id,
      region: r.id,
      from: Math.max(0, span.from - r.start),
      to: span.to - r.start,
      notes: into.get(r.id) ?? [],
    });
  if (loose.length) {
    const first = Math.min(...loose.map((n) => n.t));
    const last = Math.max(...loose.map((n) => n.t + n.d));
    const bar = ticksPerBar(meterAt(project.meter, first));
    const start = Math.floor(first / bar) * bar;
    const region: Region = {
      ...newRegion(start, Math.max(bar, Math.ceil((last - start) / bar) * bar), pluginName(plugin)),
      notes: loose.map((n) => ({ ...n, t: n.t - start })),
    };
    ops.push({ op: 'addRegion', track: track.id, region });
  }
  ops.push({ op: 'updatePlugin', target: track.id, plugin: plugin.id, patch: { bypass: true } });
  return { ops, notes: played.length };
}
