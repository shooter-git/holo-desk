/** A session, turned into what the audio thread plays: tempo segments, event lists and the mixer graph. */
import {
  type AudioClip,
  automationTargets,
  type Channel,
  type Instrument,
  PPQ,
  type Project,
  type Track,
  ticksPerBar,
  ticksPerBeat,
} from '@holo/session';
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
  const len = segments.length;
  let seg = segments[0] as TempoSegment;
  if (len > 8) {
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((segments[mid] as TempoSegment).tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    seg = segments[lo] as TempoSegment;
  } else {
    for (let i = 1; i < len; i++) {
      const s = segments[i] as TempoSegment;
      if (s.tick > tick) break;
      seg = s;
    }
  }
  return seg.frame + (tick - seg.tick) * seg.framesPerTick;
}

export function frameToTick(segments: readonly TempoSegment[], frame: number): number {
  const len = segments.length;
  let seg = segments[0] as TempoSegment;
  if (len > 8) {
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((segments[mid] as TempoSegment).frame <= frame) lo = mid;
      else hi = mid - 1;
    }
    seg = segments[lo] as TempoSegment;
  } else {
    for (let i = 1; i < len; i++) {
      const s = segments[i] as TempoSegment;
      if (s.frame > frame) break;
      seg = s;
    }
  }
  return seg.tick + (frame - seg.frame) / seg.framesPerTick;
}

export function instrumentSpec(i: Instrument): InstrumentSpec {
  // a Performance instrument's live notes play on its pack's plain sampler (its parts play as planned)
  if (i.type === 'sampler' && i.params && Object.keys(i.params).length)
    return { kind: 'sampler', key: `${i.pack}/${i.name}`, params: i.params };
  if (i.type === 'sampler' || i.type === 'performance') return { kind: 'sampler', key: `${i.pack}/${i.name}` };
  if (i.type === 'glass') return { kind: 'synth', preset: 'Soft Keys' };
  if (i.type === 'synth') {
    if (i.preset === 'Drum Synth') return { kind: 'drums' };
    return i.params ? { kind: 'synth', preset: i.preset, params: i.params } : { kind: 'synth', preset: i.preset };
  }
  return { kind: 'none' };
}

/** A track's notes and controllers as [frame, kind, a, b, articulation] in frame order. */
export function compileTrack(track: Track, segments: readonly TempoSegment[]): Float64Array {
  let maxEvents = 0;
  for (const region of track.regions) {
    if (region.muted) continue;
    maxEvents += region.notes.length * 2;
    for (const lane in region.cc) maxEvents += (region.cc[lane] as [number, number][]).length;
  }
  if (maxEvents === 0) return new Float64Array(0);
  const raw = new Float64Array(maxEvents * EVENT_SIZE);
  let count = 0;
  const artIndex = track.articulations.length ? new Map(track.articulations.map((a, i) => [a.id, i + 1])) : null;
  for (const region of track.regions) {
    if (region.muted) continue;
    const end = region.start + region.length;
    for (const n of region.notes) {
      const on = region.start + n.t;
      if (on >= end) continue;
      const off = Math.min(end, on + n.d);
      const art = n.art && artIndex ? (artIndex.get(n.art) ?? 0) : 0;
      // note-offs sort before note-ons at the same frame, so a repeated note re-strikes
      const o1 = count * EVENT_SIZE;
      raw[o1] = tickToFrame(segments, on);
      raw[o1 + 1] = EV_ON;
      raw[o1 + 2] = n.p;
      raw[o1 + 3] = n.v;
      raw[o1 + 4] = art;
      const o2 = o1 + EVENT_SIZE;
      raw[o2] = tickToFrame(segments, off) - 0.001;
      raw[o2 + 1] = EV_OFF;
      raw[o2 + 2] = n.p;
      raw[o2 + 3] = 0;
      raw[o2 + 4] = art;
      count += 2;
    }
    for (const lane in region.cc) {
      const points = region.cc[lane] as [number, number][];
      const kind = lane === 'pb' ? EV_BEND : lane === 'at' ? EV_PRESSURE : EV_CC;
      const ccNum = kind === EV_CC ? Number(lane) : 0;
      for (const pt of points) {
        const t = pt[0];
        if (t < 0 || t > region.length) continue;
        const v = pt[1];
        const o = count * EVENT_SIZE;
        raw[o] = tickToFrame(segments, region.start + t);
        raw[o + 1] = kind;
        raw[o + 2] = kind === EV_CC ? ccNum : v;
        raw[o + 3] = kind === EV_CC ? v : 0;
        raw[o + 4] = 0;
        count++;
      }
    }
  }
  if (count === 0) return new Float64Array(0);
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  order.sort((ia, ib) => {
    const oa = ia * EVENT_SIZE;
    const ob = ib * EVENT_SIZE;
    return (raw[oa] as number) - (raw[ob] as number) || (raw[oa + 1] as number) - (raw[ob + 1] as number) || ia - ib;
  });
  const out = new Float64Array(count * EVENT_SIZE);
  for (let i = 0; i < count; i++) {
    const src = (order[i] as number) * EVENT_SIZE;
    const dst = i * EVENT_SIZE;
    out[dst] = raw[src] as number;
    out[dst + 1] = raw[src + 1] as number;
    out[dst + 2] = raw[src + 2] as number;
    out[dst + 3] = raw[src + 3] as number;
    out[dst + 4] = raw[src + 4] as number;
  }
  return out;
}

/** The engine-side key of a clip's audio: the file, or the file stretched. */
export const clipKey = (clip: Pick<AudioClip, 'file' | 'stretch'>): string =>
  Math.abs(clip.stretch - 1) < 1e-4 ? clip.file : `${clip.file}@${clip.stretch.toFixed(4)}`;

/**
 * An audio track's regions as clips in song frames, in start order. Like Logic, a track plays one
 * region at a time: where regions overlap, the later one (drawn on top, the newer take) is heard.
 */
export function compileClips(track: Track, segments: readonly TempoSegment[], sr: number): ClipSpec[] {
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
    for (const [s, e] of pieces) {
      if (e <= s) continue;
      out.push({
        key: clipKey(a),
        start: s,
        end: e,
        source: source + (s - start),
        regionStart: start,
        regionEnd: end,
        gain: 10 ** (a.gain / 20),
        fadeIn: Math.round(a.fadeIn * sr),
        fadeOut: Math.round(a.fadeOut * sr),
      });
    }
    covered.push([start, end]);
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Every clip of a song, one per key: what the engine needs loaded. */
export function songClips(project: Project): AudioClip[] {
  const keys = new Map<string, AudioClip>();
  for (const t of project.tracks) {
    if (t.kind !== 'audio') continue;
    for (const r of t.regions) if (r.audio) keys.set(clipKey(r.audio), r.audio);
  }
  // plugins' data in the song's files: a Wow & Flutter's drift curve
  const channels = [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)];
  for (const c of channels) {
    for (const p of c.inserts) {
      const file = p.type === 'wow' ? p.settings?.curve : undefined;
      if (file)
        keys.set(clipKey({ file, stretch: 1 }), { file, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 });
    }
  }
  return [...keys.values()];
}

interface ChannelCacheEntry {
  num: number;
  id: string;
  segments: readonly TempoSegment[];
  tempoGen: number | undefined;
  volume: number;
  pan: number;
  mute: boolean;
  output: string;
  inserts: Channel['inserts'];
  sends: Channel['sends'];
  automation: Channel['automation'];
  stage: Channel['stage'];
  spec: ChannelSpec;
}

interface TrackCacheEntry {
  channelSpec: ChannelSpec;
  instrument: Track['instrument'];
  articulations: Track['articulations'];
  artInstruments: Instrument[];
  midiFx: Track['midiFx'];
  spec: TrackSpec;
}

const channelCache = new WeakMap<Channel, ChannelCacheEntry>();
const trackCache = new WeakMap<Track, TrackCacheEntry>();

function samePluginsShallow(a: Channel['inserts'], b: readonly PluginSpec[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i] as Channel['inserts'][number];
    const pb = b[i] as PluginSpec;
    if (
      pa.id !== pb.id ||
      pa.type !== pb.type ||
      pa.bypass !== pb.bypass ||
      pa.params !== pb.params ||
      pa.settings !== pb.settings
    )
      return false;
  }
  return true;
}

function sameSendsShallow(a: Channel['sends'], b: readonly ChannelSpec['sends'][number][]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const sa = a[i] as Channel['sends'][number];
    const sb = b[i] as ChannelSpec['sends'][number];
    if (sa.bus !== sb.bus || sa.level !== sb.level || sa.pre !== sb.pre) return false;
  }
  return true;
}

function channelSpec(
  num: number,
  id: string,
  c: Channel,
  project: Project,
  segments: readonly TempoSegment[],
  tempoGen?: number,
): ChannelSpec {
  const cached = channelCache.get(c);
  if (
    cached &&
    cached.num === num &&
    cached.id === id &&
    cached.segments === segments &&
    cached.tempoGen === tempoGen &&
    cached.volume === c.volume &&
    cached.pan === c.pan &&
    cached.mute === c.mute &&
    cached.output === c.output &&
    cached.automation === c.automation &&
    cached.stage === c.stage &&
    cached.inserts === c.inserts &&
    cached.sends === c.sends &&
    samePluginsShallow(c.inserts, cached.spec.inserts) &&
    sameSendsShallow(c.sends, cached.spec.sends)
  ) {
    return cached.spec;
  }
  const targets = c.automation?.length ? automationTargets(project, c) : [];
  const spec: ChannelSpec = {
    num,
    id,
    volume: c.volume,
    pan: c.pan,
    mute: c.mute,
    inserts: c.inserts.map((p) => ({
      id: p.id,
      type: p.type,
      bypass: p.bypass,
      params: p.params,
      ...(p.settings ? { settings: p.settings } : {}),
    })),
    sends: c.sends.map((s) => ({ bus: s.bus, level: s.level, pre: s.pre })),
    output: c.output,
    automation: (c.automation ?? [])
      .filter((a) => a.mode === 'read' && a.points.length)
      .map((a) => ({
        param: a.param,
        // frames as they fall (not rounded), so a curve lands where it's drawn to the sample
        points: a.points.flatMap(([t, v]) => [tickToFrame(segments, t), v]),
        stepped: targets.find((x) => x.param === a.param)?.stepped ?? a.param === 'mute',
        ...(a.curve === 'smooth' ? { smooth: true } : {}),
      })),
    ...(c.stage ? { stage: c.stage } : {}),
  };
  channelCache.set(c, {
    num,
    id,
    segments,
    tempoGen,
    volume: c.volume,
    pan: c.pan,
    mute: c.mute,
    output: c.output,
    inserts: c.inserts,
    sends: c.sends,
    automation: c.automation,
    stage: c.stage,
    spec,
  });
  return spec;
}

function trackSpec(
  t: Track,
  num: number,
  project: Project,
  segments: readonly TempoSegment[],
  tempoGen?: number,
): TrackSpec {
  const ch = channelSpec(num, t.id, t.channel, project, segments, tempoGen);
  const cached = trackCache.get(t);
  if (
    cached &&
    cached.channelSpec === ch &&
    cached.instrument === t.instrument &&
    cached.articulations === t.articulations &&
    cached.midiFx === t.midiFx &&
    cached.artInstruments.length === t.articulations.length &&
    t.articulations.every((a, i) => a.instrument === cached.artInstruments[i]) &&
    samePluginsShallow(t.midiFx, cached.spec.midiFx)
  ) {
    return cached.spec;
  }
  const spec: TrackSpec = {
    ...ch,
    instrument: instrumentSpec(t.instrument),
    articulations: t.articulations.map((a) => instrumentSpec(a.instrument)),
    midiFx: t.midiFx.map((p) => ({ id: p.id, type: p.type, bypass: p.bypass, params: p.params })),
  };
  trackCache.set(t, {
    channelSpec: ch,
    instrument: t.instrument,
    articulations: t.articulations,
    artInstruments: t.articulations.map((a) => a.instrument),
    midiFx: t.midiFx,
    spec,
  });
  return spec;
}

export function compileGraph(
  project: Project,
  numOf: (id: string) => number,
  segments: readonly TempoSegment[],
  tempoGen?: number,
): GraphSpec {
  const tracks: TrackSpec[] = project.tracks.map((t) => trackSpec(t, numOf(t.id), project, segments, tempoGen));
  const anySolo = project.tracks.some((t) => t.channel.solo);
  return {
    tracks,
    buses: mixOrder(project).map((b) => channelSpec(numOf(b.id), b.id, b.channel, project, segments, tempoGen)),
    master: channelSpec(0, 'master', project.master, project, segments, tempoGen),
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

/** Every response a song's spaces need at a rate (Space Designer's, Shimmer's), once each. */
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
    text = JSON.stringify({
      ...c,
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

const sameParams = (a: Record<string, number>, b: Record<string, number>): boolean => {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
};

function sameStringList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * What moved between two graphs when only the mixer's settings did (faders, balances, mutes, solos,
 * sends' levels, plugins' knobs): the `mix` message that says it, with no changes when nothing
 * moved. Null when anything else differs (a strip, a plugin, the routing, a lane, an instrument):
 * that takes the whole graph.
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
    if (moved) changes.push(change);
    return true;
  };
  for (let i = 0; i < next.tracks.length; i++)
    if (!strip(prev.tracks[i] as TrackSpec, next.tracks[i] as TrackSpec)) return null;
  for (let i = 0; i < next.buses.length; i++)
    if (!strip(prev.buses[i] as ChannelSpec, next.buses[i] as ChannelSpec)) return null;
  if (!strip(prev.master, next.master)) return null;
  const soloed = !sameStringList(prev.soloed, next.soloed);
  return soloed ? { changes, soloed: next.soloed } : { changes };
}
