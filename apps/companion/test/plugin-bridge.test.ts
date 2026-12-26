/**
 * The Engine's side of a plugin helper's shared memory, over a stand-in helper: what a MIDI effect plays is
 * there with its block, or, where it was late, with the next one, and nothing it was sent or said is lost.
 */
import { EV_OFF, EV_ON, HostedMidiEffect } from '@holo/engine';
import { EventList } from '@holo/engine/midifx';
import { describe, expect, it } from 'vitest';
import type { Native } from '../src/native.ts';
import { type BridgeReport, PluginBridge } from '../src/plugins/bridge.ts';
import { HP, helperBytes, LAYOUT } from '../src/plugins/layout.ts';
import { NetBridge, SplitBridge } from '../src/plugins/net.ts';

const BLOCK = 128;

/**
 * A helper with one plugin that plays what it's sent an octave up. `late`: its answer isn't there by the
 * block's end; `busy`: nor as the next one starts; `silent`: it never ran the block (its state being set).
 * `live`: through the bridge the Engine plays with, which has networked hosts' plugins beside these.
 */
function studio(live: boolean, outs: 'notes' | 'sound', offline = false) {
  const buffer = new ArrayBuffer(helperBytes(1));
  const u32 = new Uint32Array(buffer);
  const u16 = new Uint16Array(buffer);
  const i32 = new Int32Array(buffer);
  const f32 = new Float32Array(buffer);
  const slot = LAYOUT.header;
  const h = { late: false, busy: false, silent: false, given: [] as number[][], resets: 0 };
  let kicks = 0;
  const native = {
    pluginAttach: () => 1,
    pluginBuffer: () => buffer,
    pluginDetach: () => {},
    pluginKick: () => {
      kicks++;
      i32[(slot + LAYOUT.status) / 4] = h.silent ? HP.ST_SILENT : HP.ST_OK;
      u32[(slot + LAYOUT.out_n_events) / 4] = 0;
      if (h.silent) return kicks;
      if ((u32[(slot + LAYOUT.flags) / 4] as number) & HP.RUN_RESET) h.resets++;
      const n = u32[(slot + LAYOUT.n_events) / 4] as number;
      for (let i = 0; i < n; i++) {
        const from = slot + LAYOUT.events + i * LAYOUT.event_size;
        const to = slot + LAYOUT.out_events + i * LAYOUT.event_size;
        const type = u16[(from + 4) / 2] as number;
        const key = u16[(from + 12) / 2] as number;
        h.given.push([u32[from / 4] as number, type, key]);
        u32[to / 4] = u32[from / 4] as number;
        u16[(to + 4) / 2] = type;
        u16[(to + 12) / 2] = key + 12;
        f32[(to + 16) / 4] = f32[(from + 16) / 4] as number;
      }
      u32[(slot + LAYOUT.out_n_events) / 4] = n;
      return kicks;
    },
    // (the end of a block waits longer than the start of the next)
    pluginWait: (_id: number, _go: number, us: number) => ((us > 1000 ? h.late || h.busy : h.busy) ? 0 : 1),
  } as unknown as Native;
  const reports: BridgeReport[] = [];
  const bridge = new PluginBridge(native, (m) => reports.push(m));
  bridge.attach({
    type: 'hostedAttach',
    key: 'fx_x',
    shm: 'x',
    slots: 1,
    slot: 0,
    ins: 0,
    outs: 2,
    latency: 0,
    offline,
  } as Parameters<PluginBridge['attach']>[0]);
  const sound = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const played = live ? new SplitBridge(bridge, new NetBridge()) : bridge;
  const fx = new HostedMidiEffect('fx_x', { hosted: played });
  /** One block: what it's sent ([offset, kind, key]), and what's heard of it by the block's end. */
  const block = (...events: [number, number, number][]) => {
    const list = new EventList();
    for (const [offset, kind, key] of events) list.push(offset, kind, key, kind === EV_ON ? 100 : 0);
    if (outs === 'sound') {
      if (played.start('fx_x', BLOCK, list, 0, null, null, false)) played.finish('fx_x', sound, BLOCK, false);
      return [];
    }
    const out = new EventList();
    fx.process(list, out, BLOCK);
    return Array.from({ length: out.count }, (_, i) => [out.offset[i], out.kind[i], out.a[i]]);
  };
  return { h, bridge, reports, fx, block };
}

describe.each([
  ['an export', false],
  ['the Engine playing live', true],
])('a MIDI effect in a plugin helper, in %s', (_, live) => {
  it('plays in its own block when it’s on time', () => {
    const { block, h } = studio(live, 'notes');
    expect(block([20, EV_ON, 60])).toEqual([[20, EV_ON, 72]]);
    expect(block()).toEqual([]);
    expect(block([7, EV_OFF, 60])).toEqual([[7, EV_OFF, 72]]);
    expect(h.given).toEqual([
      [20, 1, 60],
      [7, 2, 60],
    ]);
  });

  it('has what it said too late heard with the next block, from its start, once', () => {
    const { block, h } = studio(live, 'notes');
    h.late = true;
    expect(block([20, EV_ON, 60])).toEqual([]);
    // (late twice running: the first answer needn't wait for the second)
    expect(block([5, EV_ON, 64])).toEqual([[0, EV_ON, 72]]);
    h.late = false;
    expect(block([9, EV_OFF, 60])).toEqual([
      [0, EV_ON, 76],
      [9, EV_OFF, 72],
    ]);
    expect(block()).toEqual([]);
  });

  it('still at the block before, has this one’s notes with the next', () => {
    const { block, h } = studio(live, 'notes');
    h.busy = true;
    expect(block([20, EV_ON, 60])).toEqual([]);
    expect(block([30, EV_ON, 64])).toEqual([]);
    expect(block([40, EV_OFF, 60])).toEqual([]);
    h.busy = false;
    expect(block()).toEqual([
      [0, EV_ON, 72],
      [0, EV_ON, 76],
      [0, EV_OFF, 72],
    ]);
  });

  it('that didn’t run a block isn’t sent its notes again: they went past it', () => {
    const { block, h } = studio(live, 'notes');
    h.silent = true;
    expect(block([20, EV_ON, 60])).toEqual([[20, EV_ON, 60]]);
    h.silent = false;
    expect(block([30, EV_ON, 64])).toEqual([[30, EV_ON, 76]]);
    // (late, and not run either: past it as soon as that's known)
    h.silent = true;
    h.late = true;
    expect(block([40, EV_ON, 65])).toEqual([]);
    h.silent = false;
    h.late = false;
    expect(block()).toEqual([[0, EV_ON, 65]]);
    expect(h.given).toEqual([[30, 1, 64]]);
  });

  it('told to start afresh, says nothing more of what was before', () => {
    const { block, fx, h } = studio(live, 'notes');
    block();
    h.late = true;
    block([20, EV_ON, 60]);
    h.late = false;
    h.resets = 0;
    fx.reset();
    expect(block([3, EV_ON, 65])).toEqual([
      [0, EV_OFF, 72],
      [3, EV_ON, 77],
    ]);
    expect(h.resets).toBe(1);
  });

  it('is waited for in an export, where nothing is late', () => {
    const { block } = studio(live, 'notes', true);
    expect(block([20, EV_ON, 60])).toEqual([[20, EV_ON, 72]]);
  });
});

describe.each([false, true])('an instrument in a plugin helper (live: %s)', (live) => {
  it('late with a block, isn’t sent its notes twice', () => {
    const { block, h } = studio(live, 'sound');
    h.late = true;
    block([20, EV_ON, 60]);
    h.late = false;
    block([40, EV_OFF, 60]);
    expect(h.given).toEqual([
      [20, 1, 60],
      [40, 2, 60],
    ]);
    h.silent = true;
    block([1, EV_ON, 62]);
    h.silent = false;
    block();
    expect(h.given).toHaveLength(2);
  });
});
