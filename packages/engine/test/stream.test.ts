import { newAudioTrack, newProject, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { AHEAD_BLOCK, AheadLink, AheadPool, aheadControl, aheadData } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import type { ClipSpec, StreamSpec, ToWorklet } from '../src/protocol.ts';
import { StreamServer, streamCounts, streamMemory, streamPageFrames } from '../src/stream.ts';

// Recordings played from the device's storage: read a page at a time into slots as they play, in
// place of every frame held. They're the same frames, so the song is the same numbers: wherever the
// engine reads a clip (the song's clips with their fades and cuts, a crossfade between two lists, a
// patch beside its recording, an audition, the transport's own fades), and however late the pages.

const SR = 48000;
const BLOCK = AHEAD_BLOCK;

/** Noise, the same every run. */
function noise(n: number, seed: number): Float32Array {
  const out = new Float32Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = ((x >>> 16) - 32768) / 40000;
  }
  return out;
}
const tone = (n: number, hz: number, level: number) =>
  Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));

const same = (a: Float32Array, b: Float32Array) =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const at = (seconds: number) => Math.round(seconds * SR);

/** A song of `tracks` audio tracks: no plugins, no buses, so the mix is the clips' sum. */
function song(tracks = 1): Project {
  const p = newProject('Streamed');
  p.buses = [];
  p.master.inserts = [];
  p.tracks = Array.from({ length: tracks }, (_, i) => {
    const t = { ...newAudioTrack(`Take ${i + 1}`), id: `trk_${i}` };
    t.channel.sends = [];
    return t;
  });
  return p;
}

/** The recordings, by key: a stereo take, a mono one (its last page part full), two tones a crossfade goes between. */
const RECORDINGS: Record<string, Float32Array[]> = {
  take: [noise(SR * 2, 1), noise(SR * 2, 2)],
  mono: [noise(SR + 3000, 3)],
  old: [tone(SR * 2, 220, 0.4)],
  new: [tone(SR * 2, 330, 0.3)],
  other: [noise(SR * 3, 4), noise(SR * 3, 5)],
};
/** The store's number for each one's file. */
const FILES: Record<string, number> = { take: 1, mono: 2, old: 3, new: 4, other: 5 };
/** A note edit's patch of the take: held (patches always are), its recording played from the store. */
const PATCH = [
  Float32Array.from({ length: 4800 }, (_, i) => 0.2 * Math.sin(i / 9)),
  Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.sin(i / 7)),
];

/**
 * A region of the take cut in three (the middle piece a patch, ending where the take itself ends:
 * no ramp there), with fades and cuts, a region of the mono one, and one starting before its
 * recording does (the frames before it are nothing).
 */
const REGION: ClipSpec[] = [
  {
    key: 'take',
    start: at(0.1),
    end: at(0.4),
    source: 700,
    regionStart: at(0.1),
    regionEnd: at(0.9),
    gain: 0.8,
    fadeIn: 2000,
    fadeOut: 3000,
    seamOut: true,
  },
  {
    key: 'take#patch',
    base: 'take',
    at: SR * 2 - 4800,
    start: at(0.4),
    end: at(0.5),
    source: 0,
    regionStart: at(0.1),
    regionEnd: at(0.9),
    gain: 0.8,
    fadeIn: 2000,
    fadeOut: 3000,
    seamIn: true,
    seamOut: true,
  },
  {
    key: 'take',
    start: at(0.5),
    end: at(0.9),
    source: 700 + at(0.4),
    regionStart: at(0.1),
    regionEnd: at(0.9),
    gain: 0.8,
    fadeIn: 2000,
    fadeOut: 3000,
    seamIn: true,
  },
  {
    key: 'mono',
    start: at(1),
    end: at(1.6),
    source: 0,
    regionStart: at(1),
    regionEnd: at(1.6),
    gain: 1.3,
    fadeIn: 0,
    fadeOut: 4000,
  },
  {
    key: 'take',
    start: at(1.7),
    end: at(2),
    source: -500,
    regionStart: at(1.7),
    regionEnd: at(2),
    gain: 0.5,
    fadeIn: 100,
    fadeOut: 100,
  },
];

const tones = (key: string): ClipSpec[] => [
  { key, start: 0, end: SR * 2, source: 0, regionStart: 0, regionEnd: SR * 2, gain: 0.9, fadeIn: 0, fadeOut: 0 },
];
const heard = (key: string, source: number, length: number): ClipSpec => ({
  key,
  start: 0,
  end: length,
  source,
  regionStart: 0,
  regionEnd: length,
  gain: 0.7,
  fadeIn: 0,
  fadeOut: 0,
  seamIn: true,
  seamOut: true,
});
const start = (frame: number): ToWorklet => ({ type: 'play', frame, record: false, countIn: 0 });

/** Everything the engine does with a clip: through the region, a jump back, a stop, two auditions, crossfades both ways, a cycle around a page's edge. */
const SCRIPT: Record<number, ToWorklet[]> = {
  0: [{ type: 'clips', num: 1, clips: REGION }, start(0)],
  500: [{ type: 'locate', frame: at(0.3) }],
  790: [{ type: 'stop' }],
  810: [{ type: 'audition', num: 1, clips: [heard('take', 5000, 9000)] }],
  840: [{ type: 'audition', num: 1, clips: [heard('mono', 300, 6000), heard('take#patch', 0, 2000)] }],
  930: [{ type: 'clips', num: 1, clips: tones('old') }, start(0)],
  950: [{ type: 'clips', num: 1, clips: tones('new'), fade: 960 }],
  1050: [{ type: 'clips', num: 1, clips: tones('old'), fade: 960 }],
  1150: [{ type: 'cycle', on: true, start: 16000, end: 33500 }],
  1500: [{ type: 'stop' }, { type: 'cycle', on: false, start: 0, end: 0 }],
};
const BLOCKS = 1540;

/** The messages that set a song up: tempo, its recordings (held, or from the store), the graph, its tracks. */
function setup(p: Project, streamed: boolean, keys = Object.keys(RECORDINGS)): ToWorklet[] {
  const segments = compileTempo(p, SR);
  const out: ToWorklet[] = [{ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) }];
  for (const key of keys) {
    const channels = RECORDINGS[key] as Float32Array[];
    const frames = (channels[0] as Float32Array).length;
    out.push(
      streamed
        ? { type: 'stream', key, file: FILES[key] as number, frames, channels: channels.length }
        : { type: 'audio', key, channels },
    );
  }
  out.push({ type: 'audio', key: 'take#patch', channels: PATCH });
  out.push({ type: 'graph', graph: compileGraph(p, (id) => Number(id.slice(4)) + 1, segments) });
  p.tracks.forEach((t, i) => {
    out.push({ type: 'sequence', num: i + 1, events: compileTrack(t, segments) });
  });
  return out;
}

/** The store: each file's frames, read a page at a time as the engines' slots hold them (a stereo page's left, then its right). */
class Store {
  readonly files = new Map<number, Float32Array[]>();
  readonly server: StreamServer;
  reads = 0;
  /** A test of the test: the page read in place of the one asked for. */
  wrong: ((file: number, page: number) => number) | null = null;
  /** A test of the test: what's done to a page once it's read. */
  spoil: ((file: number, page: number, into: Float32Array) => void) | null = null;
  constructor(spec: StreamSpec) {
    for (const [key, file] of Object.entries(FILES)) this.files.set(file, RECORDINGS[key] as Float32Array[]);
    this.server = new StreamServer(spec, (file, page, into) => {
      const channels = this.files.get(file);
      if (!channels) return 'failed';
      const pf = streamPageFrames(channels.length);
      const read = this.wrong ? this.wrong(file, page) : page;
      into.fill(0);
      channels.forEach((c, i) => {
        into.set(c.subarray(read * pf, Math.min(c.length, (read + 1) * pf)), i * pf);
      });
      this.spoil?.(file, page, into);
      this.reads++;
      return 'ok';
    });
  }
}

interface Run {
  out: Float32Array[];
  waits: number;
  /** Blocks the audio thread found pages missing for (and the song waited). */
  stalls: number;
  store: Store | null;
}

/**
 * The song split between workers and the audio thread, every engine in this thread one after the
 * other, its recordings held or (`streamed`) played from a store. A worker waiting for a page has the
 * store served every `late`th time it would sleep (a page that comes late); `keepUp`, the store is
 * served after each block as well (as it reads ahead). The audio thread's blocks wait for its pages
 * (streamReady) by having the store served, counted as stalls.
 */
function split(o: {
  p?: Project;
  workers: number;
  owners: number[];
  batches: Record<number, ToWorklet[]>;
  blocks: number;
  streamed: boolean;
  late?: number;
  keepUp?: boolean;
  shares?: { audio: number; worker: number; ahead: number };
  wrong?: Store['wrong'];
  spoil?: Store['spoil'];
  before?: (k: number, engines: EngineCore[], store: Store | null) => void;
}): Run {
  const p = o.p ?? song();
  const control = aheadControl();
  const room = 64;
  const data = aheadData(room);
  const link = new AheadLink(control, data, room);
  const sh = o.shares ?? { audio: 64, worker: 96, ahead: SR };
  const spec = o.streamed
    ? streamMemory([sh.audio, ...Array.from({ length: o.workers }, () => sh.worker)], sh.ahead)
    : undefined;
  const store = spec ? new Store(spec) : null;
  if (store && o.spoil) store.spoil = o.spoil;
  if (store && o.wrong) store.wrong = o.wrong;
  let sleeps = 0;
  const engines = Array.from({ length: o.workers + 1 }, (_, i) => {
    const self = i < o.workers ? i : -1;
    const core = new EngineCore(SR, (m) => {
      if (m.type === 'error') throw new Error(m.message);
    });
    core.transportFades = true;
    core.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges: room, workers: o.workers, self, ...(spec ? { stream: spec } : {}) },
    });
    core.receive({ type: 'ahead', owners: o.owners });
    for (const m of setup(p, o.streamed)) core.receive(structuredClone(m));
    const pool = core.streamPool;
    if (pool && store)
      pool.onWait = () => {
        if (++sleeps % (o.late ?? 1) === 0) store.server.serve(true);
      };
    return core;
  });
  const L = new Float32Array(o.blocks * BLOCK);
  const R = new Float32Array(o.blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  const sl = new Float32Array(BLOCK);
  const sr = new Float32Array(BLOCK);
  let stalls = 0;
  for (let k = 0; k < o.blocks; k++) {
    link.open(k, 0);
    o.before?.(k, engines, store);
    engines.forEach((core, i) => {
      const batch = o.batches[k] ?? [];
      for (const m of batch) core.receive(structuredClone(m));
      // (an audition's pages, asked for as it came, are read before it's heard)
      if (i === o.workers && batch.some((m) => m.type === 'audition')) store?.server.serve();
      core.aheadBlock(k);
      if (i < o.workers) {
        core.process(sl, sr, undefined, 0);
        link.finish(i, k + 1);
        return;
      }
      if (!core.streamReady()) {
        stalls++;
        store?.server.serve();
        if (!core.streamReady()) throw new Error(`block ${k}: its pages still missing once read`);
      }
      core.process(l, r, undefined, k * BLOCK);
      link.setConsumed(k + 1);
    });
    if (o.keepUp) store?.server.serve();
    L.set(l, k * BLOCK);
    R.set(r, k * BLOCK);
  }
  return { out: [L, R], waits: spec ? streamCounts(spec).waits : 0, stalls, store };
}

/** One engine, every recording held: what a bounce plays. */
function one(batches: Record<number, ToWorklet[]>, blocks: number, p = song()): Float32Array[] {
  const core = new EngineCore(SR, (m) => {
    if (m.type === 'error') throw new Error(m.message);
  });
  core.transportFades = true;
  core.receive({ type: 'init', ring: null, meters: null, transport: null });
  for (const m of setup(p, false)) core.receive(structuredClone(m));
  const L = new Float32Array(blocks * BLOCK);
  const R = new Float32Array(blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let k = 0; k < blocks; k++) {
    for (const m of batches[k] ?? []) core.receive(structuredClone(m));
    core.process(l, r, undefined, k * BLOCK);
    L.set(l, k * BLOCK);
    R.set(r, k * BLOCK);
  }
  return [L, R];
}

const both = (a: Float32Array[], b: Float32Array[]) =>
  same(a[0] as Float32Array, b[0] as Float32Array) && same(a[1] as Float32Array, b[1] as Float32Array);

/** Track 1 on worker 0 (the master is always the audio thread's). */
const ON_WORKER = [-1, 0];

describe('a recording played from the device’s storage', () => {
  const held = one(SCRIPT, BLOCKS);

  it('plays exactly as held, wherever a clip is read', () => {
    const run = split({ workers: 1, owners: ON_WORKER, batches: SCRIPT, blocks: BLOCKS, streamed: true });
    expect(both(run.out, held)).toBe(true);
    // the same as the song split with its recordings held, too
    expect(
      both(split({ workers: 1, owners: ON_WORKER, batches: SCRIPT, blocks: BLOCKS, streamed: false }).out, held),
    ).toBe(true);
    // (and it is something: every stretch of the script sounds, and pages were read)
    const [L] = held as [Float32Array];
    for (const [from, to] of [
      [40, 330],
      [380, 470],
      [810, 840],
      [840, 900],
      [930, 1500],
    ] as const)
      expect(peak(L.subarray(from * BLOCK, to * BLOCK))).toBeGreaterThan(0.01);
    expect(run.store?.reads).toBeGreaterThan(10);
  });

  it('plays the same however late its pages come, the worker waiting for each', () => {
    const run = split({ workers: 1, owners: ON_WORKER, batches: SCRIPT, blocks: BLOCKS, streamed: true, late: 7 });
    expect(run.waits).toBeGreaterThan(10);
    expect(both(run.out, held)).toBe(true);
  });

  it('is asked for ahead: with the store keeping up, a worker seldom waits', () => {
    const lazy = split({ workers: 1, owners: ON_WORKER, batches: SCRIPT, blocks: BLOCKS, streamed: true });
    const ahead = split({
      workers: 1,
      owners: ON_WORKER,
      batches: SCRIPT,
      blocks: BLOCKS,
      streamed: true,
      keepUp: true,
    });
    expect(both(ahead.out, held)).toBe(true);
    // (waiting only where the song lands somewhere new and plays at once: never as it plays on)
    expect(ahead.waits).toBeLessThan(lazy.waits / 4);
    expect(ahead.waits).toBeLessThan(12);
  });

  it('plays the same with its share of the slots small: the pages ahead are fewer', () => {
    const run = split({
      workers: 1,
      owners: ON_WORKER,
      batches: SCRIPT,
      blocks: BLOCKS,
      streamed: true,
      keepUp: true,
      shares: { audio: 4, worker: 6, ahead: SR },
    });
    expect(both(run.out, held)).toBe(true);
  });

  it('plays the same on a track the audio thread plays itself: its block waits for its pages', () => {
    const run = split({ workers: 1, owners: [-1, -1], batches: SCRIPT, blocks: BLOCKS, streamed: true });
    expect(run.stalls).toBeGreaterThan(0);
    // (a worker reads only where a crossfade starts: every one of them finds where the two lists agree)
    expect(run.waits).toBeLessThan(8);
    // as the same split plays it held (the audio thread starts a crossfade where it's asked to, not
    // where the lists agree, as ever: one engine's differs there)
    const heldSplit = split({ workers: 1, owners: [-1, -1], batches: SCRIPT, blocks: BLOCKS, streamed: false });
    expect(both(run.out, heldSplit.out)).toBe(true);
    const upTo = 950 * BLOCK;
    expect(same((run.out[0] as Float32Array).subarray(0, upTo), (held[0] as Float32Array).subarray(0, upTo))).toBe(
      true,
    );
  });

  it('plays the same split over three workers, a track each, one recording on two of them', () => {
    const p = song(3);
    const script: Record<number, ToWorklet[]> = {
      0: [
        { type: 'clips', num: 1, clips: REGION },
        { type: 'clips', num: 2, clips: tones('other') },
        { type: 'clips', num: 3, clips: [{ ...(tones('take')[0] as ClipSpec), source: 3000, gain: 0.4 }] },
        start(0),
      ],
      300: [{ type: 'locate', frame: at(1.2) }],
      500: [{ type: 'clips', num: 2, clips: tones('take'), fade: 2000 }],
      700: [{ type: 'stop' }],
    };
    const want = one(script, 760, p);
    const run = split({ p, workers: 3, owners: [-1, 0, 1, 2], batches: script, blocks: 760, streamed: true, late: 3 });
    expect(both(run.out, want)).toBe(true);
    expect(peak((want[0] as Float32Array).subarray(0, 300 * BLOCK))).toBeGreaterThan(0.05);
  });

  it('takes over from a 16-bit copy under the same key at its own level, and gives way to floats again', () => {
    const run = (stream: boolean) => {
      const script: Record<number, ToWorklet[]> = {
        0: [{ type: 'clips', num: 1, clips: tones('old') }, start(0)],
        // (before: a 16-bit copy of something else, its step four times a sample's)
        40: stream
          ? [{ type: 'stream', key: 'old', file: FILES.old as number, frames: SR * 2, channels: 1 }]
          : [{ type: 'audio', key: 'old', channels: RECORDINGS.old as Float32Array[] }],
        120: [{ type: 'audio', key: 'old', channels: RECORDINGS.new as Float32Array[] }],
      };
      return split({
        workers: 1,
        owners: ON_WORKER,
        batches: script,
        blocks: 200,
        streamed: true,
        before: (k, engines) => {
          if (k === 0)
            for (const e of engines)
              e.receive({ type: 'audio', key: 'old', channels: [new Int16Array(SR * 2).fill(900)], scale: 2 ** -13 });
        },
      }).out;
    };
    const streamed = run(true);
    const heldThen = run(false);
    expect(
      same((streamed[0] as Float32Array).subarray(40 * BLOCK), (heldThen[0] as Float32Array).subarray(40 * BLOCK)),
    ).toBe(true);
    expect(peak((streamed[0] as Float32Array).subarray(41 * BLOCK, 119 * BLOCK))).toBeGreaterThan(0.3);
  });

  it('is silent once forgotten, and a file of the same number later plays its own frames', () => {
    const script = (stream: boolean): Record<number, ToWorklet[]> => ({
      0: [{ type: 'clips', num: 1, clips: tones('old') }, start(0)],
      60: [{ type: 'forgetAudio', key: 'old' }],
      // (the store's number for it now stands for other frames: none of the old pages may be heard)
      90: stream
        ? [{ type: 'stream', key: 'old', file: FILES.old as number, frames: SR * 2, channels: 1 }]
        : [{ type: 'audio', key: 'old', channels: RECORDINGS.new as Float32Array[] }],
    });
    const want = one(script(false), 200);
    const run = split({
      workers: 1,
      owners: ON_WORKER,
      batches: script(true),
      blocks: 200,
      streamed: true,
      keepUp: true,
      before: (k, _engines, store) => {
        if (k === 89) store?.files.set(FILES.old as number, RECORDINGS.new as Float32Array[]);
      },
    });
    const out = run.out[0] as Float32Array;
    expect(peak(out.subarray(61 * BLOCK, 90 * BLOCK))).toBe(0);
    expect(both(run.out, want)).toBe(true);
    // a file the store can't read plays nothing
    const gone = split({
      workers: 1,
      owners: ON_WORKER,
      batches: {
        0: [{ type: 'clips', num: 1, clips: tones('old') }, start(0)],
        30: [{ type: 'stream', key: 'old', file: 77, frames: SR * 2, channels: 1 }],
      },
      blocks: 80,
      streamed: true,
    });
    expect(peak((gone.out[0] as Float32Array).subarray(31 * BLOCK))).toBe(0);
  });

  it('allocates nothing as it plays, waits, reads ahead and is auditioned', () => {
    const p = song();
    const control = aheadControl();
    const data = aheadData(64);
    const link = new AheadLink(control, data, 64);
    const spec = streamMemory([8, 12], SR / 2);
    const store = new Store(spec);
    const engines = [0, -1].map((self) => {
      const core = new EngineCore(SR, (m) => {
        if (m.type === 'error') throw new Error(m.message);
      });
      core.transportFades = true;
      core.receive({
        type: 'init',
        ring: null,
        meters: null,
        transport: null,
        ahead: { control, data, edges: 64, workers: 1, self, stream: spec },
      });
      core.receive({ type: 'ahead', owners: ON_WORKER });
      for (const m of setup(p, true)) core.receive(structuredClone(m));
      const pool = core.streamPool;
      if (pool) pool.onWait = () => store.server.serve();
      return core;
    });
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const block = (k: number, when?: ToWorklet) => {
      link.open(k, 0);
      engines.forEach((core, i) => {
        if (when) core.receive(when);
        store.server.serve();
        core.aheadBlock(k);
        if (i === 0) {
          core.process(l, r, undefined, 0);
          link.finish(0, k + 1);
        } else {
          if (!core.streamReady()) store.server.serve();
          core.process(l, r, undefined, k * BLOCK);
          link.setConsumed(k + 1);
        }
      });
    };
    for (let k = 0; k < 4; k++)
      block(k, k === 0 ? { type: 'clips', num: 1, clips: tones('old') } : k === 1 ? start(0) : undefined);
    const when: Record<number, ToWorklet> = {
      10: { type: 'clips', num: 1, clips: tones('new'), fade: 960 },
      60: { type: 'cycle', on: true, start: at(0.5), end: at(0.8) },
      90: { type: 'stop' },
      100: { type: 'audition', num: 1, clips: [heard('take', 5000, 9000)] },
    };
    const saved = [globalThis.Float32Array, globalThis.Float64Array, globalThis.Array, globalThis.Map, globalThis.Set];
    const refuse = () => {
      throw new Error('allocated while playing');
    };
    let loudest = 0;
    try {
      Object.assign(globalThis, {
        Float32Array: refuse,
        Float64Array: refuse,
        Array: refuse,
        Map: refuse,
        Set: refuse,
      });
      for (let k = 4; k < 200; k++) {
        block(k, when[k]);
        for (let i = 0; i < BLOCK; i++) loudest = Math.max(loudest, Math.abs(l[i] as number));
      }
    } finally {
      const [f32, f64, arr, map, set] = saved;
      Object.assign(globalThis, { Float32Array: f32, Float64Array: f64, Array: arr, Map: map, Set: set });
    }
    expect(loudest).toBeGreaterThan(0.1);
    expect(streamCounts(spec).waits).toBeGreaterThan(0);
  });
});

describe('the test of the test', () => {
  const held = one(SCRIPT, 600);

  it('sees one changed frame in a page read', () => {
    let done = false;
    const run = split({
      workers: 1,
      owners: ON_WORKER,
      batches: SCRIPT,
      blocks: 600,
      streamed: true,
      spoil: (file, page, into) => {
        // (the take's second page, the first time it's read: a frame of its left channel the region plays)
        if (done || file !== FILES.take || page !== 1) return;
        done = true;
        into[3000] = (into[3000] as number) + 1e-3;
      },
    });
    expect(done).toBe(true);
    expect(both(run.out, held)).toBe(false);
  });

  it('sees a wrong page read in place of the right one', () => {
    const run = split({
      workers: 1,
      owners: ON_WORKER,
      batches: SCRIPT,
      blocks: 600,
      streamed: true,
      wrong: (file, page) => (file === FILES.take && page === 2 ? 3 : page),
    });
    expect(both(run.out, held)).toBe(false);
  });

  it('never plays a block the audio thread is short of: the song waits for it', () => {
    const control = aheadControl();
    const data = aheadData(64);
    const spec = streamMemory([16, 16], SR);
    const core = new EngineCore(SR, (m) => {
      if (m.type === 'error') throw new Error(m.message);
    });
    core.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges: 64, workers: 1, self: -1, stream: spec },
    });
    core.receive({ type: 'ahead', owners: [-1, -1] });
    for (const m of setup(song(), true)) core.receive(structuredClone(m));
    core.receive({ type: 'clips', num: 1, clips: tones('old') });
    core.receive(start(0));
    // nothing serves the store: its block is never ready
    for (let k = 0; k < 20; k++) expect(core.streamReady()).toBe(false);
    // once read, it is
    new Store(spec).server.serve();
    expect(core.streamReady()).toBe(true);
  });
});

describe('waiting for the device’s storage', () => {
  it('is counted apart from the workers being late, and moves no strips', () => {
    const pool = new AheadPool(1, () => ({ post() {}, close() {} }), SR);
    const before = pool.stalls();
    for (let i = 0; i < 50; i++) pool.link.ioStall();
    expect(pool.ioStalls()).toBe(50);
    expect(pool.stalls()).toBe(before);
    expect(pool.check(true, 1000)).toEqual([]);
    expect(pool.check(true, 3000)).toEqual([]);
  });

  it('gives each engine slots of its own', () => {
    const pool = new AheadPool(2, () => ({ post() {}, close() {} }), SR, { audio: 8, worker: 32, ahead: SR });
    const spec = pool.spec(1).stream as StreamSpec;
    expect(spec.shares).toEqual([8, 32, 32]);
    expect(pool.spec(-1).stream).toBe(spec);
    expect(new AheadPool(2, () => ({ post() {}, close() {} }), SR).spec(0).stream).toBeUndefined();
  });
});
