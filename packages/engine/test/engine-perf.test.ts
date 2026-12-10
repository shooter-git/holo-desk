import { Worker } from 'node:worker_threads';
import { newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  AHEAD_BLOCK,
  AheadLink,
  AheadPlayer,
  AheadPool,
  aheadControl,
  aheadData,
  aheadOwners,
  aheadPlan,
  aheadRoom,
} from '../src/ahead.ts';
import {
  compileGraph,
  compileTempo,
  compileTrack,
  frameToTick,
  meterTicks,
  mixChanges,
  tickToFrame,
} from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import { EV_BEND, EV_CC, EV_OFF, EV_ON, EV_PRESSURE, EVENT_SIZE, type ToWorklet } from '../src/protocol.ts';

const SR = 48000;
const BAR = PPQ * 4;

const sameBytes = (a: Float32Array[], b: Float32Array[]): boolean =>
  a.every((c, i) => Buffer.from(c.buffer).equals(Buffer.from((b[i] as Float32Array).buffer)));

function numbering(): (id: string) => number {
  const map = new Map<string, number>();
  return (id) => {
    if (!map.has(id)) map.set(id, map.size + 1);
    return map.get(id) as number;
  };
}

describe('memoized compileGraph and O(1) mixChanges', () => {
  it('reuses unchanged TrackSpec/ChannelSpec references and catches in-place mutations', () => {
    const p = newProject('Memo');
    const hall = newBus('Hall');
    hall.channel.inserts = [newPlugin('eq')];
    const echo = newBus('Echo');
    echo.channel.inserts = [newPlugin('delay')];
    p.buses = [hall, echo];
    p.tracks = Array.from({ length: 8 }, (_, i) => {
      const t = newTrack(`T${i}`, { type: 'synth', preset: 'Soft Keys' });
      t.channel.sends = [{ bus: hall.id, level: -12, pre: false }];
      t.channel.inserts = [newPlugin('eq')];
      if (i === 0) t.midiFx = [newPlugin('scale', { transpose: 5 })];
      return t;
    });
    const nums = numbering();
    const segs = compileTempo(p, SR);
    const g1 = compileGraph(p, nums, segs, 1);

    // Immutable single-track fader edit: only track 2 gets a new Track/Channel object.
    const t2 = p.tracks[2] as Track;
    const edited: Project = {
      ...p,
      tracks: p.tracks.map((t, i) => (i === 2 ? { ...t, channel: { ...t2.channel, volume: -9 } } : t)),
    };
    const g2 = compileGraph(edited, nums, segs, 1);

    // All unchanged tracks, buses, and master return the exact same compiled spec references (O(1) hit in mixChanges).
    for (let i = 0; i < p.tracks.length; i++) {
      if (i === 2) expect(g2.tracks[i]).not.toBe(g1.tracks[i]);
      else expect(g2.tracks[i]).toBe(g1.tracks[i]);
    }
    expect(g2.buses[0]).toBe(g1.buses[0]);
    expect(g2.buses[1]).toBe(g1.buses[1]);
    expect(g2.master).toBe(g1.master);

    const diff = mixChanges(g1, g2);
    expect(diff).toEqual({ changes: [{ num: nums(t2.id), volume: -9 }] });

    // Bumping tempoGen invalidates cached specs.
    const g3 = compileGraph(edited, nums, segs, 2);
    expect(g3.tracks[0]).not.toBe(g2.tracks[0]);
    expect(g3.master).not.toBe(g2.master);

    // In-place mutation (used in tests) must still invalidate the affected strip.
    ((edited.tracks[0] as Track).midiFx[0] as Track['midiFx'][number]).bypass = true;
    const g4 = compileGraph(edited, nums, segs, 2);
    expect(g4.tracks[0]).not.toBe(g3.tracks[0]);
    expect(g4.tracks[0]?.midiFx[0]?.bypass).toBe(true);
    expect(g4.tracks[1]).toBe(g3.tracks[1]);
  });
});

describe('binary-search tempo conversion and allocation-free compileTrack', () => {
  it('matches linear scan bit-for-bit across >8 tempo segments', () => {
    const p = newProject('Tempo');
    p.tempo = Array.from({ length: 32 }, (_, i) => ({ tick: i * BAR, bpm: 80 + ((i * 13) % 90) }));
    const segs = compileTempo(p, SR);
    const linearTickToFrame = (tick: number) => {
      let seg = segs[0] as (typeof segs)[number];
      for (const s of segs) {
        if (s.tick > tick) break;
        seg = s;
      }
      return seg.frame + (tick - seg.tick) * seg.framesPerTick;
    };
    const linearFrameToTick = (frame: number) => {
      let seg = segs[0] as (typeof segs)[number];
      for (const s of segs) {
        if (s.frame > frame) break;
        seg = s;
      }
      return seg.tick + (frame - seg.frame) / seg.framesPerTick;
    };
    const testTicks = [-480, 0, 1, BAR - 1, BAR, BAR + 1, BAR * 15.5, BAR * 31, BAR * 40];
    for (const t of testTicks) {
      const f = tickToFrame(segs, t);
      expect(f).toBe(linearTickToFrame(t));
      expect(frameToTick(segs, f)).toBe(linearFrameToTick(f));
    }
  });

  it('compileTrack matches reference sort bit-for-bit including tie-breaking order', () => {
    const p = newProject('Track');
    p.tempo = Array.from({ length: 12 }, (_, i) => ({ tick: i * BAR, bpm: 100 + i * 5 }));
    const segs = compileTempo(p, SR);
    const t = newTrack('Lead', { type: 'synth', preset: 'Soft Keys' });
    t.articulations = [{ id: 'stacc', name: 'Staccato', instrument: { type: 'synth', preset: 'Pluck' } }];
    t.regions = [
      {
        ...newRegion(0, BAR * 4),
        notes: [
          { t: 0, d: PPQ, p: 60, v: 90 },
          { t: 0, d: PPQ, p: 64, v: 85, art: 'stacc' },
          { t: PPQ, d: PPQ, p: 60, v: 100 },
          { t: PPQ * 2, d: BAR * 5, p: 67, v: 80 }, // clamped to region end
          { t: BAR * 4, d: PPQ, p: 72, v: 70 }, // past region end -> skipped
        ],
        cc: {
          '64': [
            [0, 127],
            [PPQ * 2, 0],
            [-10, 64], // out of bounds -> skipped
          ],
          pb: [
            [0, 1024],
            [PPQ, -512],
          ],
          at: [[PPQ, 80]],
        },
      },
      {
        ...newRegion(BAR * 2, BAR * 2),
        muted: true,
        notes: [{ t: 0, d: PPQ, p: 48, v: 120 }],
      },
    ];

    // Reference implementation matching the original rows.push + rows.sort logic.
    const rows: number[][] = [];
    const artIndex = new Map(t.articulations.map((a, i) => [a.id, i + 1]));
    for (const region of t.regions) {
      if (region.muted) continue;
      const end = region.start + region.length;
      for (const n of region.notes) {
        const on = region.start + n.t;
        if (on >= end) continue;
        const off = Math.min(end, on + n.d);
        const art = n.art ? (artIndex.get(n.art) ?? 0) : 0;
        rows.push([tickToFrame(segs, on), EV_ON, n.p, n.v, art]);
        rows.push([tickToFrame(segs, off) - 0.001, EV_OFF, n.p, 0, art]);
      }
      for (const [lane, points] of Object.entries(region.cc)) {
        for (const [tk, v] of points) {
          if (tk < 0 || tk > region.length) continue;
          const frame = tickToFrame(segs, region.start + tk);
          if (lane === 'pb') rows.push([frame, EV_BEND, v, 0, 0]);
          else if (lane === 'at') rows.push([frame, EV_PRESSURE, v, 0, 0]);
          else rows.push([frame, EV_CC, Number(lane), v, 0]);
        }
      }
    }
    rows.sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
    const expected = new Float64Array(rows.length * EVENT_SIZE);
    for (let i = 0; i < rows.length; i++) expected.set(rows[i] as number[], i * EVENT_SIZE);

    const actual = compileTrack(t, segs);
    expect(Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer))).toBe(true);
  });
});

describe('Strip.seat stationary fast path', () => {
  it('matches the per-frame distance lane path bit-for-bit', () => {
    const makeProject = (withLane: boolean): Project => {
      const p = newProject('Seat');
      p.tempo = [{ tick: 0, bpm: 120 }];
      const hall = newBus('Hall');
      hall.channel.inserts = [newPlugin('delay')];
      p.buses = [hall];
      const t = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
      t.regions = [{ ...newRegion(0, BAR * 2), notes: [{ t: 0, d: BAR, p: 60, v: 95 }] }];
      t.channel.stage = {
        distance: 0.37,
        near: { depth: 0.15, sends: [{ bus: hall.id, level: -10 }] },
        far: { depth: 0.75, sends: [{ bus: hall.id, level: -4 }] },
      };
      if (withLane) {
        t.channel.automation = [
          {
            param: 'distance',
            mode: 'read',
            points: [
              [0, 0.37],
              [BAR * 2, 0.37],
            ],
          },
        ];
      }
      p.tracks = [t];
      return p;
    };

    const renderProject = (p: Project): Float32Array[] => {
      const nums = numbering();
      const segs = compileTempo(p, SR);
      const core = new EngineCore(SR, (m) => {
        if (m.type === 'error') throw new Error(m.message);
      });
      core.receive({ type: 'init', ring: null, meters: null, transport: null });
      core.receive({ type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) });
      core.receive({ type: 'graph', graph: compileGraph(p, nums, segs) });
      for (const t of p.tracks) core.receive({ type: 'sequence', num: nums(t.id), events: compileTrack(t, segs) });
      core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
      const blocks = 120;
      const L = new Float32Array(blocks * AHEAD_BLOCK);
      const R = new Float32Array(blocks * AHEAD_BLOCK);
      const l = new Float32Array(AHEAD_BLOCK);
      const r = new Float32Array(AHEAD_BLOCK);
      for (let k = 0; k < blocks; k++) {
        core.process(l, r, undefined, k * AHEAD_BLOCK);
        L.set(l, k * AHEAD_BLOCK);
        R.set(r, k * AHEAD_BLOCK);
      }
      return [L, R];
    };

    const stationary = renderProject(makeProject(false));
    const perFrame = renderProject(makeProject(true));
    expect(sameBytes(stationary, perFrame)).toBe(true);
  });
});

describe('ahead pool ring sizing, constant-gain edges, lazy dormant strips, and idle sleep', () => {
  it('starts AheadPool with 32 edges (aheadRoom(16)) and grows cleanly', () => {
    expect(aheadRoom(16)).toBe(32);
    expect(aheadRoom(64)).toBe(128);
    const pool = new AheadPool(2, () => ({ post: () => undefined, close: () => undefined }));
    expect(pool.spec(-1).edges).toBe(32);
    pool.close();
  });

  it('uses constant-gain edge marker (silentAt === 2) and stays byte-identical to one engine', () => {
    const p = newProject('ConstGain');
    p.tempo = [{ tick: 0, bpm: 120 }];
    const bus = newBus('Bus');
    bus.channel.inserts = [newPlugin('eq', { b2Gain: 2 })];
    p.buses = [bus];
    const t = newTrack('Lead', { type: 'synth', preset: 'Soft Keys' });
    t.regions = [{ ...newRegion(0, BAR * 2), notes: [{ t: 0, d: BAR, p: 64, v: 100 }] }];
    t.channel.sends = [{ bus: bus.id, level: -6, pre: false }];
    t.channel.stage = {
      distance: 0.5,
      near: { depth: 0.2, sends: [{ bus: bus.id, level: -12 }] },
      far: { depth: 0.7, sends: [{ bus: bus.id, level: -6 }] },
    };
    p.tracks = [t];

    const nums = numbering();
    const segs = compileTempo(p, SR);
    const graph = compileGraph(p, nums, segs);
    const msgs: ToWorklet[] = [
      { type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) },
      { type: 'graph', graph },
      { type: 'sequence', num: nums(t.id), events: compileTrack(t, segs) },
      { type: 'play', frame: 0, record: false, countIn: 0 },
    ];

    // Single engine reference
    const single = new EngineCore(SR, (m) => {
      if (m.type === 'error') throw new Error(m.message);
    });
    single.receive({ type: 'init', ring: null, meters: null, transport: null });
    for (const m of msgs) single.receive(structuredClone(m));

    // Split: track on worker 0, bus on worker 1 -> send & seat send cross threads!
    const owners: number[] = [];
    owners[nums(t.id)] = 0;
    owners[nums(bus.id)] = 1;
    const plan = aheadPlan(graph, owners);
    const sendSlots = (plan.edges[0] ?? []).filter((e) => e.kind !== 0 && e.slot >= 0).map((e) => e.slot);
    expect(sendSlots.length).toBeGreaterThanOrEqual(2);

    const control = aheadControl();
    const room = aheadRoom(16);
    const data = aheadData(room);
    const link = new AheadLink(control, data, room);
    const workers = [0, 1, -1].map((self) => {
      const c = new EngineCore(SR, (m) => {
        if (m.type === 'error') throw new Error(m.message);
      });
      c.receive({
        type: 'init',
        ring: null,
        meters: null,
        transport: null,
        ahead: { control, data, edges: room, workers: 2, self },
      });
      c.receive({ type: 'ahead', owners });
      for (const m of msgs) c.receive(structuredClone(m));
      return c;
    });

    const BLOCKS = 80;
    const refL = new Float32Array(BLOCKS * AHEAD_BLOCK);
    const refR = new Float32Array(BLOCKS * AHEAD_BLOCK);
    const spL = new Float32Array(BLOCKS * AHEAD_BLOCK);
    const spR = new Float32Array(BLOCKS * AHEAD_BLOCK);
    const l = new Float32Array(AHEAD_BLOCK);
    const r = new Float32Array(AHEAD_BLOCK);
    let sawConstGain = 0;

    for (let k = 0; k < BLOCKS; k++) {
      single.process(l, r, undefined, k * AHEAD_BLOCK);
      refL.set(l, k * AHEAD_BLOCK);
      refR.set(r, k * AHEAD_BLOCK);

      link.open(k, 0);
      for (let i = 0; i < workers.length; i++) {
        const c = workers[i] as EngineCore;
        c.aheadBlock(k);
        if (i < 2) {
          c.process(l, r, undefined, 0);
          link.finish(i, k + 1);
        } else {
          c.process(l, r, undefined, k * AHEAD_BLOCK);
          spL.set(l, k * AHEAD_BLOCK);
          spR.set(r, k * AHEAD_BLOCK);
          link.setConsumed(k + 1);
        }
      }
      for (const slot of sendSlots) {
        if (link.i32[link.silentAt(k, slot)] === 2) sawConstGain++;
      }
    }

    expect(sawConstGain).toBe(BLOCKS * sendSlots.length);
    expect(sameBytes([spL, spR], [refL, refR])).toBe(true);
  });

  it('lazily skips instantiating ROLE_NONE strips & worker master while keeping PDC exact and hydrating on recast', () => {
    const p = newProject('Lazy');
    p.tempo = [{ tick: 0, bpm: 120 }];
    p.master.inserts = [newPlugin('eq'), newPlugin('limiter')];
    const t0 = newTrack('Owned', { type: 'synth', preset: 'Soft Keys' });
    t0.channel.inserts = [newPlugin('eq')];
    const t1 = newTrack('Dormant', { type: 'synth', preset: 'Warm Pad' });
    t1.channel.inserts = [newPlugin('limiter', { lookahead: 5 }), newPlugin('replacer', { lookahead: 8 })];
    t1.midiFx = [newPlugin('arpeggiator')];
    p.tracks = [t0, t1];

    const nums = numbering();
    const segs = compileTempo(p, SR);
    const graph = compileGraph(p, nums, segs);

    const refCore = new EngineCore(SR, () => undefined);
    refCore.receive({ type: 'init', ring: null, meters: null, transport: null });
    refCore.receive({ type: 'graph', graph });
    const refLatency = refCore.measureLatency();
    expect(refLatency).toBeGreaterThan(0);

    const control = aheadControl();
    const room = aheadRoom(16);
    const data = aheadData(room);
    const worker = new EngineCore(SR, () => undefined);
    worker.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges: room, workers: 2, self: 0 },
    });
    const owners: number[] = [];
    owners[nums(t0.id)] = 0;
    owners[nums(t1.id)] = 1;
    worker.receive({ type: 'ahead', owners });
    worker.receive({ type: 'graph', graph });

    const internal = worker as unknown as {
      tracks: Map<number, { inserts: unknown[]; instruments: unknown[]; midiFx: unknown[] }>;
      master: { inserts: unknown[] };
    };
    // Owned track hydrated; dormant track and worker master skipped instantiation!
    expect(internal.tracks.get(nums(t0.id))?.inserts.length).toBe(1);
    expect(internal.tracks.get(nums(t0.id))?.instruments.length).toBe(1);
    expect(internal.tracks.get(nums(t1.id))?.inserts.length).toBe(0);
    expect(internal.tracks.get(nums(t1.id))?.instruments.length).toBe(0);
    expect(internal.tracks.get(nums(t1.id))?.midiFx.length).toBe(0);
    expect(internal.master.inserts.length).toBe(0);

    // PDC latency matches single engine even with dormant limiter + replacer + master limiter!
    expect(worker.measureLatency()).toBe(refLatency);

    // Apply a mix change while t1 is dormant, then transfer ownership to worker 0 -> recast hydrates it!
    const limiterId = t1.channel.inserts[0]?.id as string;
    worker.receive({
      type: 'mix',
      changes: [{ num: nums(t1.id), params: [{ id: limiterId, params: { lookahead: 10 } }] }],
    });
    const movedOwners = [...owners];
    movedOwners[nums(t1.id)] = 0;
    worker.receive({ type: 'ahead', owners: movedOwners });
    expect(internal.tracks.get(nums(t1.id))?.inserts.length).toBe(2);
    expect(internal.tracks.get(nums(t1.id))?.instruments.length).toBe(1);
    expect(internal.tracks.get(nums(t1.id))?.midiFx.length).toBe(1);
    // Updated lookahead (10 ms vs 5 ms) increased latency!
    expect(worker.measureLatency()).toBeGreaterThan(refLatency);
  });

  it('sleeps ahead workers when stopped-idle in live rest mode and wakes immediately on play', async () => {
    const p = newProject('Idle');
    p.tempo = [{ tick: 0, bpm: 120 }];
    const t = newTrack('Lead', { type: 'synth', preset: 'Soft Keys' });
    t.regions = [{ ...newRegion(0, BAR * 2), notes: [{ t: 0, d: BAR, p: 64, v: 90 }] }];
    p.tracks = [t];

    const nums = numbering();
    const segs = compileTempo(p, SR);
    const graph = compileGraph(p, nums, segs);
    const workers = 2;
    const control = aheadControl();
    const room = aheadRoom(16);
    const data = aheadData(room);
    const link = new AheadLink(control, data, room);
    const errors: string[] = [];
    const threads = Array.from({ length: workers }, (_, self) => {
      const w = new Worker(new URL('../bench/ahead-thread.ts', import.meta.url), {
        workerData: { sr: SR, ahead: { control, data, edges: room, workers, self }, rest: true },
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
    core.rest = true;
    core.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges: room, workers, self: -1 },
    });
    const player = new AheadPlayer(core, link, workers);
    const send = (m: ToWorklet) => {
      for (const th of threads) th.postMessage(m);
      player.receive(structuredClone(m));
    };

    send({ type: 'ahead', owners: aheadOwners(graph, workers, () => 0.1) });
    send({ type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) });
    send({ type: 'graph', graph });
    send({ type: 'sequence', num: nums(t.id), events: compileTrack(t, segs) });

    const l = new Float32Array(AHEAD_BLOCK);
    const r = new Float32Array(AHEAD_BLOCK);
    // Run enough blocks (>4s hold = 1500 blocks) for workers' strips to enter rest while stopped.
    const deadline = Date.now() + 15_000;
    let enteredIdle = false;
    let lastConsumed = -1;
    let frozenCount = 0;
    while (Date.now() < deadline && !enteredIdle) {
      if (player.process(l, r, undefined, 0)) {
        const c = link.consumed();
        if (c === lastConsumed && c > 0) {
          if (++frozenCount >= 10) enteredIdle = true;
        } else {
          lastConsumed = c;
          frozenCount = 0;
        }
      } else {
        await new Promise((ok) => setTimeout(ok, 1));
      }
    }
    expect(enteredIdle).toBe(true);

    // Wait for worker 0 to finish filling its current lead window and go to sleep too.
    const consumedBefore = link.consumed();
    const settleDeadline = Date.now() + 5_000;
    let settledLeader = link.leader();
    while (Date.now() < settleDeadline) {
      await new Promise((ok) => setTimeout(ok, 15));
      const now = link.leader();
      if (now === settledLeader && now >= consumedBefore + link.lead()) break;
      settledLeader = now;
    }

    // While stopped-idle, continuing to pump the audio thread does NOT advance consumed or leader.
    const leaderBefore = link.leader();
    for (let i = 0; i < 40; i++) expect(player.process(l, r, undefined, 0)).toBe(true);
    await new Promise((ok) => setTimeout(ok, 25));
    expect(link.consumed()).toBe(consumedBefore);
    expect(link.leader()).toBe(leaderBefore);

    // Sending play wakes the workers and starts playing cleanly.
    send({ type: 'play', frame: 0, record: false, countIn: 0 });
    const playDeadline = Date.now() + 10_000;
    while (!core.isPlaying && Date.now() < playDeadline) {
      player.process(l, r, undefined, 0);
      await new Promise((ok) => setTimeout(ok, 1));
    }
    expect(core.isPlaying).toBe(true);
    expect(link.consumed()).toBeGreaterThan(consumedBefore);

    for (const th of threads) th.postMessage({ type: 'aheadQuit' });
    await Promise.all(threads.map((th) => th.terminate()));
    expect(errors).toEqual([]);
  }, 30_000);
});
