import { Worker } from 'node:worker_threads';
import { newAudioTrack, newProject, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { AHEAD_BLOCK, AheadLink, AheadPlayer, aheadControl, aheadData, aheadRoom } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import type { ClipSpec, ToWorklet } from '../src/protocol.ts';
import { streamCounts, streamMemory } from '../src/stream.ts';

// Recordings from the device's storage with the workers as real threads and the store read on a
// thread of its own, each page a while after it's asked for (and nothing read at all for a moment):
// whatever the timing, every block the audio thread plays is the block one engine with the
// recordings held plays, and the song waits (a stall of the storage's, not the workers') where a
// page is late.

const SR = 48000;
const BLOCK = AHEAD_BLOCK;

function noise(n: number, seed: number): Float32Array {
  const out = new Float32Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = ((x >>> 16) - 32768) / 40000;
  }
  return out;
}
const same = (a: Float32Array, b: Float32Array) =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const at = (seconds: number) => Math.round(seconds * SR);

const RECORDINGS: Record<string, Float32Array[]> = {
  a: [noise(SR * 6, 1), noise(SR * 6, 2)],
  b: [noise(SR * 6, 3)],
};
const FILES: Record<string, number> = { a: 1, b: 2 };

function song(): Project {
  const p = newProject('Threads');
  p.buses = [];
  p.master.inserts = [];
  p.tracks = [0, 1].map((i) => {
    const t = { ...newAudioTrack(`Take ${i + 1}`), id: `trk_${i}` };
    t.channel.sends = [];
    return t;
  });
  return p;
}

const piece = (key: string, start: number, end: number, source: number, gain: number): ClipSpec => ({
  key,
  start,
  end,
  source,
  regionStart: start,
  regionEnd: end,
  gain,
  fadeIn: 500,
  fadeOut: 500,
});

/** The song's set-up: recordings held, or from the store. */
function setup(p: Project, streamed: boolean): ToWorklet[] {
  const segments = compileTempo(p, SR);
  const out: ToWorklet[] = [{ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) }];
  for (const [key, channels] of Object.entries(RECORDINGS))
    out.push(
      streamed
        ? {
            type: 'stream',
            key,
            file: FILES[key] as number,
            frames: (channels[0] as Float32Array).length,
            channels: channels.length,
          }
        : { type: 'audio', key, channels },
    );
  out.push({ type: 'graph', graph: compileGraph(p, (id) => Number(id.slice(4)) + 1, segments) });
  p.tracks.forEach((t, i) => {
    out.push({ type: 'sequence', num: i + 1, events: compileTrack(t, segments) });
  });
  out.push(
    { type: 'clips', num: 1, clips: [piece('a', 0, at(4), 1000, 0.7), piece('b', at(4), at(6), 0, 0.9)] },
    { type: 'clips', num: 2, clips: [piece('b', at(0.5), at(5.5), 2000, 0.5)] },
  );
  return out;
}

/** What's sent as the audio thread reaches each block: a jump, a cycle around page edges, a crossfade, a stop and a start elsewhere. */
const SCRIPT: Record<number, ToWorklet[]> = {
  0: [{ type: 'play', frame: 0, record: false, countIn: 0 }],
  300: [{ type: 'locate', frame: at(3.2) }],
  600: [{ type: 'cycle', on: true, start: at(1.05), end: at(1.4) }],
  900: [{ type: 'clips', num: 2, clips: [piece('a', 0, at(6), 7000, 0.6)], fade: 2400 }],
  1100: [{ type: 'stop' }, { type: 'cycle', on: false, start: 0, end: 0 }],
  1150: [{ type: 'play', frame: at(2.5), record: false, countIn: 0 }],
};
const BLOCKS = 1500;
/** The store hangs a moment just as the song lands somewhere new: the worker waits longer than it's ahead. */
const HANG_AT = 300;

/** One engine, the recordings held, each message before the block the workers took it in at. */
function one(batches: Map<number, ToWorklet[]>, blocks: number): Float32Array[] {
  const core = new EngineCore(SR, (m) => {
    if (m.type === 'error') throw new Error(m.message);
  });
  core.transportFades = true;
  core.receive({ type: 'init', ring: null, meters: null, transport: null });
  const L = new Float32Array(blocks * BLOCK);
  const R = new Float32Array(blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let k = 0; k < blocks; k++) {
    for (const m of batches.get(k) ?? []) core.receive(structuredClone(m));
    core.process(l, r, undefined, k * BLOCK);
    L.set(l, k * BLOCK);
    R.set(r, k * BLOCK);
  }
  return [L, R];
}

describe('recordings from the device’s storage, the workers and the store on threads of their own', () => {
  it('play every block as one engine with them held, however late the pages, the song waiting for them', async () => {
    const p = song();
    const workers = 2;
    const control = aheadControl();
    const room = aheadRoom(64);
    const data = aheadData(room);
    const link = new AheadLink(control, data, room);
    const spec = streamMemory([16, 48, 48], SR);
    const pause = new SharedArrayBuffer(4);
    const hang = new Int32Array(pause);
    const errors: string[] = [];
    const files: Record<number, Float32Array[]> = {};
    for (const [key, file] of Object.entries(FILES)) files[file] = RECORDINGS[key] as Float32Array[];
    const store = new Worker(new URL('../bench/store-thread.ts', import.meta.url), {
      workerData: { spec, files, delay: 25, pause },
    });
    store.on('error', (e) => errors.push(String(e)));
    const threads = Array.from({ length: workers }, (_, self) => {
      const w = new Worker(new URL('../bench/ahead-thread.ts', import.meta.url), {
        workerData: { sr: SR, ahead: { control, data, edges: room, workers, self, stream: spec }, fades: true },
      });
      w.on('message', (m: { type: string; message?: string }) => {
        if (m.type === 'error') errors.push(m.message ?? '');
      });
      w.on('error', (e) => errors.push(String(e)));
      return w;
    });
    const core = new EngineCore(SR, (m) => {
      if (m.type === 'error') errors.push(m.message);
    });
    core.transportFades = true;
    core.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges: room, workers, self: -1, stream: spec },
    });
    const player = new AheadPlayer(core, link, workers);
    // what was sent, as one engine with the recordings held is sent it (a page from the store for a page held)
    const sent: ToWorklet[] = [];
    const replayAs: ToWorklet[] = [];
    const send = (m: ToWorklet, held?: ToWorklet) => {
      for (const t of threads) t.postMessage(m);
      player.receive(structuredClone(m));
      sent.push(m);
      replayAs.push(held ?? m);
    };
    send({ type: 'ahead', owners: [-1, 0, 1] });
    const heldSetup = setup(p, false);
    setup(p, true).forEach((m, i) => {
      send(m, heldSetup[i]);
    });
    const counts: number[] = [];
    const played: number[] = [];
    const L = new Float32Array(BLOCKS * BLOCK);
    const R = new Float32Array(BLOCKS * BLOCK);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    let k = 0;
    let sentUpTo = -1;
    let hung = 0;
    while (k < BLOCKS && !errors.length) {
      for (let b = sentUpTo + 1; b <= k; b++) for (const m of SCRIPT[b] ?? []) send(m);
      if (sentUpTo < HANG_AT && k >= HANG_AT) {
        Atomics.store(hang, 0, 1);
        hung = Date.now();
      }
      if (hung && Date.now() - hung > 250) {
        Atomics.store(hang, 0, 0);
        hung = 0;
      }
      sentUpTo = k;
      if (player.process(l, r, undefined, k * BLOCK)) {
        counts.push(player.taken);
        played.push(link.consumed() - 1);
        L.set(l, k * BLOCK);
        R.set(r, k * BLOCK);
        k++;
      } else await new Promise((done) => setTimeout(done, 1));
    }
    Atomics.store(hang, 0, 0);
    for (const t of threads) t.postMessage({ type: 'aheadQuit' });
    await Promise.all([...threads.map((t) => t.terminate()), store.terminate()]);
    expect(errors).toEqual([]);

    // the replay: each message before the block the workers took it in at
    const replay = new Map<number, ToWorklet[]>();
    let taken = 0;
    counts.forEach((count, i) => {
      if (count > taken)
        replay.set(
          played[i] as number,
          replayAs.slice(taken, count).filter((m) => m.type !== 'ahead'),
        );
      taken = count;
    });
    expect(taken).toBe(sent.length);
    const ref = one(replay, (played.at(-1) as number) + 1);
    const heard = ref.map((c) => {
      const out = new Float32Array(played.length * BLOCK);
      played.forEach((b, i) => {
        out.set(c.subarray(b * BLOCK, (b + 1) * BLOCK), i * BLOCK);
      });
      return out;
    });
    expect(same(L, heard[0] as Float32Array)).toBe(true);
    expect(same(R, heard[1] as Float32Array)).toBe(true);
    expect(peak(L)).toBeGreaterThan(0.1);
    // the pages were waited for, and the song waited for them: counted as the storage's stalls
    expect(streamCounts(spec).waits).toBeGreaterThan(0);
    expect(link.ioStalls()).toBeGreaterThan(0);
  }, 60_000);
});
