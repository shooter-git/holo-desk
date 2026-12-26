/** A session, turned into what the audio thread plays: tempo segments, event lists and the mixer graph. */
import {
  type AudioClip,
  automationTargets,
  type Channel,
  type Instrument,
  instrumentKey,
  PPQ,
  type Project,
  sampleKey,
  stackLevel,
  type Track,
  ticksPerBar,
  ticksPerBeat,
  warmthHeard,
  warmthPlace,
} from '@holo/session';
import { type PatchJob, regionPatches } from './notes/plan.ts';
import {
  type ChannelSpec,
  type ClipSpec,
  EV_BEND,
  EV_CC,
  EV_OFF,
  EV_ON,
  EV_PRESSURE,
  EVENT_SIZE,
  type GraphSpec,
  type InstrumentSpec,
  type MeterSpan,
  type MixChange,
  OWN_END,
  type PluginSpec,
  type TempoSegment,
  type TrackSpec,
} from './protocol.ts';
import { type ImpulseSource, pluginImpulses } from './space.ts';

export function compileTempo(project: Project, sr: number): TempoSegment[] {
  const out: TempoSegment[] = [];
  let frame = 0;
  project.tempo.forEach((t, i) => {
    const framesPerTick = (60 / t.bpm / PPQ) * sr;
    out.push({ frame, tick: t.tick, framesPerTick });
    const next = project.tempo[i + 1];
    if (next) frame += (next.tick - t.tick) * framesPerTick;
  });
  return out;
}

export function tickToFrame(segments: readonly TempoSegment[], tick: number): number {
  let seg = segments[0] as TempoSegment;
  for (const s of segments) {
    if (s.tick > tick) break;
    seg = s;
  }
  return seg.frame + (tick - seg.tick) * seg.framesPerTick;
}

export function frameToTick(segments: readonly TempoSegment[], frame: number): number {
  let seg = segments[0] as TempoSegment;
  for (const s of segments) {
    if (s.frame > frame) break;
    seg = s;
  }
  return seg.tick + (frame - seg.frame) / seg.framesPerTick;
}

export function instrumentSpec(i: Instrument, trackId = ''): InstrumentSpec {
  // an installed plugin: HO[LO] Engine has it under the track's key (another track's, for a part of it)
  if (i.type === 'plugin') return { kind: 'hosted', key: instrumentKey(trackId), channel: (i.channel ?? 1) - 1 };
  if (i.type === 'plugin-of')
    return { kind: 'hosted', key: instrumentKey(i.track), channel: i.channel - 1, feed: true };
  // a Performance instrument's live notes play on its pack's plain sampler (its parts play as planned)
  if (i.type === 'sampler' && i.params && Object.keys(i.params).length)
    return { kind: 'sampler', key: `${i.pack}/${i.name}`, params: i.params };
  if (i.type === 'sampler' || i.type === 'performance') return { kind: 'sampler', key: `${i.pack}/${i.name}` };
  // one of the song's own files, played from the keys: a sampler built from it (sample-instrument.ts)
  if (i.type === 'sample') return i.file ? { kind: 'sampler', key: sampleKey(i) } : { kind: 'none' };
  if (i.type === 'glass') return { kind: 'synth', preset: 'Soft Keys' };
  if (i.type === 'synth') {
    if (i.preset === 'Drum Synth') return { kind: 'drums' };
    return i.params ? { kind: 'synth', preset: i.preset, params: i.params } : { kind: 'synth', preset: i.preset };
  }
  return { kind: 'none' };
}

/** A track's notes and controllers as [frame, kind, a, b, articulation] in frame order (a controller's: OWN_END, or 0). */
export function compileTrack(track: Track, segments: readonly TempoSegment[]): Float64Array {
  const rows: number[][] = [];
  const artIndex = new Map(track.articulations.map((a, i) => [a.id, i + 1]));
  for (const region of track.regions) {
    if (region.muted) continue;
    const end = region.start + region.length;
    let cut: boolean | undefined;
    const isCut = () => {
      cut ??= region.notes.some((n) => n.t >= region.length);
      return cut;
    };
    // (what's right on the end of a region that was longer is what came next there, not what it ends on: there's
    // more of the lane past it, or it's the lane's first with notes past it)
    const endsOn = (points: readonly (readonly [number, number])[]) =>
      !points.some(([t]) => t > region.length) && (points.some(([t]) => t < region.length) || !isCut());
    for (const n of region.notes) {
      const on = region.start + n.t;
      if (on >= end) continue;
      const off = Math.min(end, on + n.d);
      const art = n.art ? (artIndex.get(n.art) ?? 0) : 0;
      // note-offs sort before note-ons at the same frame, so a repeated note re-strikes
      rows.push([tickToFrame(segments, on), EV_ON, n.p, n.v, art]);
      rows.push([tickToFrame(segments, off) - 0.001, EV_OFF, n.p, 0, art]);
    }
    for (const [lane, points] of Object.entries(region.cc)) {
      for (const [t, v] of points) {
        if (t < 0 || t > region.length) continue;
        const frame = tickToFrame(segments, region.start + t);
        const own = t === region.length && endsOn(points) ? OWN_END : 0;
        if (lane === 'pb') rows.push([frame, EV_BEND, v, 0, own]);
        else if (lane === 'at') rows.push([frame, EV_PRESSURE, v, 0, own]);
        else rows.push([frame, EV_CC, Number(lane), v, own]);
      }
    }
  }
  // (what a region ends on is before what the next one starts with, whichever was drawn first)
  const ending = (r: number[]) => ((r[1] as number) >= EV_CC ? (r[4] as number) : 0);
  rows.sort(
    (a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number) || ending(b) - ending(a),
  );
  const out = new Float64Array(rows.length * EVENT_SIZE);
  for (let i = 0; i < rows.length; i++) out.set(rows[i] as number[], i * EVENT_SIZE);
  return out;
}

/** The engine-side key of a clip's audio: the file, or the file stretched. */
export const clipKey = (clip: Pick<AudioClip, 'file' | 'stretch'>): string =>
  Math.abs(clip.stretch - 1) < 1e-4 ? clip.file : `${clip.file}@${clip.stretch.toFixed(4)}`;

/**
 * An audio track's regions as clips in song frames, in start order. A track plays one region
 * at a time: where regions overlap, the later one (drawn on top, the newer take) is heard.
 *
 * A region whose notes are edited plays its patches in place (notes/plan.ts): its pieces split where
 * a patch starts and ends, joined sample to sample. `ready` says which patches have their sound (the
 * studio renders them as they're asked for: until one is, the recording plays there as it was); left
 * out, every patch is played (a bounce renders them all first).
 */
export function compileClips(
  track: Track,
  segments: readonly TempoSegment[],
  sr: number,
  ready?: (key: string) => boolean,
): ClipSpec[] {
  if (track.kind !== 'audio') return [];
  const out: ClipSpec[] = [];
  const covered: [number, number][] = [];
  for (let i = track.regions.length - 1; i >= 0; i--) {
    const r = track.regions[i] as Track['regions'][number];
    const a = r.audio;
    if (!a || r.muted) continue;
    const start = Math.round(tickToFrame(segments, r.start));
    const end = Math.round(tickToFrame(segments, r.start + r.length));
    let pieces: [number, number][] = [[start, end]];
    for (const [c0, c1] of covered) {
      pieces = pieces.flatMap(([s, e]): [number, number][] =>
        c1 <= s || c0 >= e
          ? [[s, e]]
          : [...(c0 > s ? [[s, c0] as [number, number]] : []), ...(c1 < e ? [[c1, e] as [number, number]] : [])],
      );
    }
    const source = Math.round(a.offset * a.stretch * sr);
    const patches = a.notes ? regionPatches(a, sr).filter((p) => !ready || ready(p.key)) : [];
    for (const [s, e] of pieces) {
      if (e <= s) continue;
      const piece: ClipSpec = {
        key: clipKey(a),
        start: s,
        end: e,
        source: source + (s - start),
        regionStart: start,
        regionEnd: end,
        gain: 10 ** (a.gain / 20),
        fadeIn: Math.round(a.fadeIn * sr),
        fadeOut: Math.round(a.fadeOut * sr),
      };
      if (patches.length) out.push(...withPatches(piece, patches));
      else out.push(piece);
    }
    covered.push([start, end]);
  }
  return out.sort((x, y) => x.start - y.start);
}

/**
 * A piece of a region split where its patches start and end: the recording's frames it plays, then a
 * patch's, then the recording's again, each joined to the next sample to sample (`seamIn`, `seamOut`).
 */
function withPatches(piece: ClipSpec, patches: readonly PatchJob[]): ClipSpec[] {
  const x0 = piece.source;
  const x1 = piece.source + (piece.end - piece.start);
  const out: ClipSpec[] = [];
  const add = (from: number, to: number, patch: PatchJob | null) => {
    if (to <= from) return;
    const spec: ClipSpec = {
      ...piece,
      start: piece.start + (from - x0),
      end: piece.start + (to - x0),
      source: patch ? from - patch.spec.a : from,
    };
    if (patch) {
      spec.key = patch.key;
      spec.base = piece.key;
      spec.at = from;
    }
    if (from > x0) spec.seamIn = true;
    if (to < x1) spec.seamOut = true;
    out.push(spec);
  };
  let at = x0;
  for (const p of patches) {
    if (p.spec.b <= at) continue;
    if (p.spec.a >= x1) break;
    add(at, Math.max(at, p.spec.a), null);
    const from = Math.max(at, p.spec.a);
    const to = Math.min(x1, p.spec.b);
    add(from, to, p);
    at = to;
  }
  add(at, x1, null);
  return out;
}

/**
 * Plugins' data in the song's files, as clips: a Wow & Flutter's drift curve. A plugin reads them as
 * the numbers they are (seconds of delay, not sound), so whoever loads a song's audio keeps them as
 * floats, whatever it does with a recording (and a region playing the same file with them).
 */
export function pluginClips(project: Project): AudioClip[] {
  const out: AudioClip[] = [];
  const channels = [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)];
  for (const c of channels) {
    for (const p of c.inserts) {
      const file = p.type === 'wow' ? p.settings?.curve : undefined;
      if (file) out.push({ file, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 });
    }
  }
  return out;
}

/** Every clip of a song, one per key: what the engine needs loaded. */
export function songClips(project: Project): AudioClip[] {
  const keys = new Map<string, AudioClip>();
  for (const t of project.tracks) {
    if (t.kind !== 'audio') continue;
    for (const r of t.regions) if (r.audio) keys.set(clipKey(r.audio), r.audio);
  }
  for (const clip of pluginClips(project)) keys.set(clipKey(clip), clip);
  return [...keys.values()];
}

/**
 * Console Warmth on a strip that takes it (the song's, heard): a plugin of its own, before the strip's
 * plugins or after them. Its id is the strip's, so it's the same plugin from one graph to the next
 * (Drive and Tone move it as a knob does).
 */
function withWarmth(
  inserts: PluginSpec[],
  id: string,
  c: Channel,
  kind: 'track' | 'bus' | 'master',
  project: Project,
): PluginSpec[] {
  const heard = warmthHeard(project);
  const place = warmthPlace(c, kind);
  if (!heard || place === 'off') return inserts;
  const w: PluginSpec = {
    id: `warmth~${id}`,
    type: 'warmth',
    bypass: false,
    params: { drive: Math.round(heard.drive), tone: Math.round(heard.tone) },
  };
  return place === 'before' ? [w, ...inserts] : [...inserts, w];
}

/**
 * A lane, compiled: kept for the lane, while the tempo and its kind are the same. An edit keeps every
 * lane it leaves alone, so a fader's drag (a graph a frame) neither works a long lane out again nor
 * reads through it to compare (mixChanges). Graphs share what this returns: never write into one.
 */
function laneSpec(
  a: NonNullable<Channel['automation']>[number],
  stepped: boolean,
  segments: readonly TempoSegment[],
): LaneSpec {
  const had = laneSpecs.get(a);
  if (had?.segments === segments && had.spec.stepped === stepped) return had.spec;
  const spec: LaneSpec = {
    param: a.param,
    // frames as they fall (not rounded), so a curve lands where it's drawn to the sample
    points: a.points.flatMap(([t, v]) => [tickToFrame(segments, t), v]),
    stepped,
    ...(a.curve === 'smooth' ? { smooth: true } : {}),
  };
  laneSpecs.set(a, { segments, spec });
  return spec;
}
type LaneSpec = ChannelSpec['automation'][number];
const laneSpecs = new WeakMap<object, { segments: readonly TempoSegment[]; spec: LaneSpec }>();

function channelSpec(
  num: number,
  id: string,
  c: Channel,
  project: Project,
  segments: readonly TempoSegment[],
  kind: 'track' | 'bus' | 'master',
): ChannelSpec {
  const targets = c.automation?.length ? automationTargets(project, c) : [];
  return {
    num,
    id,
    volume: c.volume,
    pan: c.pan,
    mute: c.mute,
    inserts: withWarmth(
      c.inserts.map((p) => ({
        id: p.id,
        type: p.type,
        bypass: p.bypass,
        params: p.params,
        // (an installed plugin: HO[LO] Engine has it under its id)
        ...(p.type === 'hosted'
          ? { settings: { ...p.settings, key: p.id } }
          : p.settings
            ? { settings: p.settings }
            : {}),
      })),
      id,
      c,
      kind,
      project,
    ),
    sends: c.sends.map((s) => ({ bus: s.bus, level: s.level, pre: s.pre })),
    output: c.output,
    automation: (c.automation ?? [])
      // (Touch, Latch and Write play as Read: they only say how the studio records over a lane)
      .filter((a) => a.mode !== 'off' && a.points.length)
      .map((a) => laneSpec(a, targets.find((x) => x.param === a.param)?.stepped ?? a.param === 'mute', segments)),
    ...(c.stage ? { stage: c.stage } : {}),
  };
}

export function compileGraph(
  project: Project,
  numOf: (id: string) => number,
  segments: readonly TempoSegment[],
): GraphSpec {
  const tracks: TrackSpec[] = project.tracks.map((t) => ({
    ...channelSpec(numOf(t.id), t.id, t.channel, project, segments, 'track'),
    // (its stack's level, as a VCA: on top of its fader, without moving it)
    ...(stackLevel(project, t) ? { trim: stackLevel(project, t) } : {}),
    instrument: instrumentSpec(t.instrument, t.id),
    articulations: t.articulations.map((a) => instrumentSpec(a.instrument)),
    midiFx: t.midiFx.map((p) => ({ id: p.id, type: p.type, bypass: p.bypass, params: p.params })),
    // (an installed plugin's other outputs, into the buses there are)
    ...(t.instrument.type === 'plugin' && t.instrument.outputs?.some((o) => project.buses.some((b) => b.id === o.bus))
      ? { outputs: t.instrument.outputs.filter((o) => o.pair >= 1 && project.buses.some((b) => b.id === o.bus)) }
      : {}),
  }));
  const anySolo = project.tracks.some((t) => t.channel.solo);
  return {
    tracks,
    buses: mixOrder(project).map((b) => channelSpec(numOf(b.id), b.id, b.channel, project, segments, 'bus')),
    master: channelSpec(0, 'master', project.master, project, segments, 'master'),
    // buses stay audible when something is soloed (a soloed track still reaches its reverb)
    soloed: anySolo
      ? [...project.tracks.filter((t) => t.channel.solo).map((t) => t.id), ...project.buses.map((b) => b.id)]
      : null,
  };
}

/**
 * The buses in the order they're mixed: each after every bus that feeds it (by its output, its sends
 * or a stage's seats), so whatever reaches a bus arrives in the same block. A loop of buses keeps the
 * session's order where it closes.
 */
function mixOrder(project: Project): Project['buses'] {
  const feeds = new Map<string, Set<string>>();
  for (const b of project.buses) {
    const c = b.channel;
    const to = [
      c.output,
      ...c.sends.map((s) => s.bus),
      ...(c.stage ? [c.stage.near, c.stage.far] : []).flatMap((s) => s.sends.map((x) => x.bus)),
    ];
    for (const d of to) {
      if (!d || d === b.id) continue;
      if (!feeds.has(d)) feeds.set(d, new Set());
      feeds.get(d)?.add(b.id);
    }
  }
  const out: Project['buses'] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const byId = new Map(project.buses.map((b) => [b.id, b]));
  const visit = (id: string) => {
    if (state.get(id)) return;
    state.set(id, 'visiting');
    for (const src of feeds.get(id) ?? []) if (!state.get(src)) visit(src);
    state.set(id, 'done');
    const b = byId.get(id);
    if (b) out.push(b);
  };
  for (const b of project.buses) visit(b.id);
  return out;
}

/**
 * The song's beat and bar for the metronome: the first meter's (what engines before meter changes
 * read), and every meter from where it starts.
 */
export function meterTicks(project: Project): { beatTicks: number; barTicks: number; meters: MeterSpan[] } {
  const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
  return {
    beatTicks: ticksPerBeat(m),
    barTicks: ticksPerBar(m),
    meters: project.meter.map((x) => ({ tick: x.tick, beatTicks: ticksPerBeat(x), barTicks: ticksPerBar(x) })),
  };
}

/**
 * The pack kit a plugin plays, as its instrument key (`pack/name`): a Drum Replacer's, unless it plays
 * a built-in kit. Loaded as the song's instruments are, and kept while a plugin plays it.
 */
export function insertKit(p: { type: string; settings?: Record<string, string> }): string | null {
  if (p.type !== 'replacer') return null;
  const kit = (p.settings?.kit ?? '').trim();
  return kit && !kit.startsWith('synth:') && kit.includes('/') ? kit : null;
}

/** Every pack kit a song's plugins play (Drum Replacers'), once each. */
export function songKits(project: Project): string[] {
  const out = new Set<string>();
  const channels = [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)];
  for (const c of channels) {
    for (const p of c.inserts) {
      const kit = insertKit(p);
      if (kit) out.add(kit);
    }
  }
  return [...out];
}

/** The same, from a compiled mixer (what the studio's engine keeps samples for). */
export function graphKits(graph: GraphSpec): string[] {
  const out = new Set<string>();
  for (const c of [graph.master, ...graph.buses, ...graph.tracks]) {
    for (const p of c.inserts) {
      const kit = insertKit(p);
      if (kit) out.add(kit);
    }
  }
  return [...out];
}

/** Every response a song's spaces need at a rate (Convolution Reverb's, Shimmer's), once each. */
export function songImpulses(project: Project, rate: number): { key: string; source: ImpulseSource }[] {
  const out = new Map<string, ImpulseSource>();
  const channels = [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)];
  for (const c of channels) {
    for (const p of c.inserts) {
      for (const want of pluginImpulses(p.type, p.params, p.settings, rate)) out.set(want.key, want.source);
    }
  }
  return [...out].map(([key, source]) => ({ key, source }));
}

/**
 * A strip's spec with the settings a `mix` message carries taken out: what's left must be the same
 * for one to do. (Kept for each spec: the graph last sent is compared against again and again.)
 */
function withoutSettings(c: ChannelSpec | TrackSpec): string {
  let text = restOf.get(c);
  if (text === undefined) {
    // (a trim is a setting wherever it falls among the spec's keys: there or not, the rest is the
    // same; so are the lanes, which a `mix` carries whole)
    const { trim: _trim, automation: _automation, ...rest } = c;
    text = JSON.stringify({
      ...rest,
      volume: 0,
      pan: 0,
      mute: false,
      sends: c.sends.map((x) => [x.bus, x.pre]),
      inserts: c.inserts.map((p) => [p.id, p.type, p.bypass, p.settings ?? null]),
    });
    restOf.set(c, text);
  }
  return text;
}
const restOf = new WeakMap<ChannelSpec, string>();

/** A strip's lanes as text (kept for each spec, as withoutSettings is). */
function lanesOf(c: ChannelSpec): string {
  let text = lanesText.get(c);
  if (text === undefined) {
    text = JSON.stringify(c.automation);
    lanesText.set(c, text);
  }
  return text;
}
const lanesText = new WeakMap<ChannelSpec, string>();

/** The very same lanes (laneSpec keeps them): the same text, without writing it out. */
const sameLanes = (a: ChannelSpec, b: ChannelSpec): boolean =>
  a.automation.length === b.automation.length && a.automation.every((x, i) => x === b.automation[i]);

const sameParams = (a: Record<string, number>, b: Record<string, number>): boolean => {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
};

/**
 * What moved between two graphs when only the mixer's settings did (faders, balances, mutes, solos,
 * sends' levels, plugins' knobs, a strip's lanes): the `mix` message that says it, with no changes
 * when nothing moved. Null when anything else differs (a strip, a plugin, the routing, an
 * instrument): that takes the whole graph.
 */
export function mixChanges(
  prev: GraphSpec,
  next: GraphSpec,
): { changes: MixChange[]; soloed?: string[] | null } | null {
  if (prev.tracks.length !== next.tracks.length || prev.buses.length !== next.buses.length) return null;
  const changes: MixChange[] = [];
  const strip = (a: ChannelSpec, b: ChannelSpec): boolean => {
    if (a === b) return true;
    if (a.num !== b.num || a.id !== b.id) return false;
    if (a.sends.length !== b.sends.length || a.inserts.length !== b.inserts.length) return false;
    if (withoutSettings(a) !== withoutSettings(b)) return false;
    const change: MixChange = { num: b.num };
    let moved = false;
    if (a.volume !== b.volume) {
      change.volume = b.volume;
      moved = true;
    }
    if ((a.trim ?? 0) !== (b.trim ?? 0)) {
      change.trim = b.trim ?? 0;
      moved = true;
    }
    if (a.pan !== b.pan) {
      change.pan = b.pan;
      moved = true;
    }
    if (a.mute !== b.mute) {
      change.mute = b.mute;
      moved = true;
    }
    const sends = b.sends.flatMap((s, index) => (s.level !== a.sends[index]?.level ? [{ index, level: s.level }] : []));
    if (sends.length) {
      change.sends = sends;
      moved = true;
    }
    const params = b.inserts.flatMap((p, i) =>
      sameParams(p.params, (a.inserts[i] as PluginSpec).params) ? [] : [{ id: p.id, params: p.params }],
    );
    if (params.length) {
      change.params = params;
      moved = true;
    }
    if (!sameLanes(a, b) && lanesOf(a) !== lanesOf(b)) {
      change.automation = b.automation;
      moved = true;
    }
    if (moved) changes.push(change);
    return true;
  };
  for (let i = 0; i < next.tracks.length; i++)
    if (!strip(prev.tracks[i] as TrackSpec, next.tracks[i] as TrackSpec)) return null;
  for (let i = 0; i < next.buses.length; i++)
    if (!strip(prev.buses[i] as ChannelSpec, next.buses[i] as ChannelSpec)) return null;
  if (!strip(prev.master, next.master)) return null;
  const soloed = JSON.stringify(prev.soloed) !== JSON.stringify(next.soloed);
  return soloed ? { changes, soloed: next.soloed } : { changes };
}
