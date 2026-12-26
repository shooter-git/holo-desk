/**
 * The Engine's side of a plugin helper's shared memory, over a stand-in helper: what a MIDI effect plays is
 * there with its block, or, where it was late, with the next one, and nothing it was sent or said is lost.
 */
import { EV_OFF, EV_ON } from '@holo/engine';
import { EventList } from '@holo/engine/midifx';
import { describe, expect, it } from 'vitest';
import type { Native } from '../src/native.ts';
import { type BridgeReport, PluginBridge } from '../src/plugins/bridge.ts';
import { HP, helperBytes, LAYOUT } from '../src/plugins/layout.ts';

const BLOCK = 128;

/**
 * A helper with one plugin that plays what it's sent an octave up. `late`: its answer isn't there by the
 * block's end; `busy`: nor as the next one starts; `silent`: it never ran the block (its state being set).
 */
function studio(outs: 'notes' | 'sound', offline = false) {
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
  /** One block: what it's sent ([offset, kind, key]), and what it's heard to play by the block's end. */
  const block = (events: [number, number, number][] = [], reset = false) => {
    const list = new EventList();
    for (const [offset, kind, key] of events) list.push(offset, kind, key, kind === EV_ON ? 100 : 0);
    const started = bridge.start('fx_x', BLOCK, list, 0, null, null, reset);
    const answered = started && bridge.finish('fx_x', outs === 'notes' ? [] : sound, BLOCK, false);
    const out = new EventList();
    bridge.events('fx_x', out);
    const heard = Array.from({ length: out.count }, (_, i) => [out.offset[i], out.kind[i], out.a[i]]);
    return { answered, heard };
  };
  return { h, bridge, reports, block };
}

describe('a MIDI effect in a plugin helper', () => {
  it('plays in its own block when it’s on time', () => {
    const { block, h } = studio('notes');
    expect(block([[20, EV_ON, 60]])).toEqual({ answered: true, heard: [[20, EV_ON, 72]] });
    expect(block()).toEqual({ answered: true, heard: [] });
    expect(block([[7, EV_OFF, 60]])).toEqual({ answered: true, heard: [[7, EV_OFF, 72]] });
    expect(h.given).toEqual([
      [20, 1, 60],
      [7, 2, 60],
    ]);
  });

  it('has what it said too late heard with the next block, from its start, once', () => {
    const { block, h } = studio('notes');
    h.late = true;
    expect(block([[20, EV_ON, 60]])).toEqual({ answered: false, heard: [] });
    // (late twice running: the first answer needn't wait for the second)
    expect(block([[5, EV_ON, 64]])).toEqual({ answered: false, heard: [[0, EV_ON, 72]] });
    h.late = false;
    expect(block([[9, EV_OFF, 60]])).toEqual({
      answered: true,
      heard: [
        [0, EV_ON, 76],
        [9, EV_OFF, 72],
      ],
    });
    expect(block()).toEqual({ answered: true, heard: [] });
  });

  it('still at the block before, has this one’s notes with the next, and says what it owes', () => {
    const { block, h } = studio('notes');
    h.busy = true;
    expect(block([[20, EV_ON, 60]])).toEqual({ answered: false, heard: [] });
    expect(block([[30, EV_ON, 64]])).toEqual({ answered: false, heard: [] });
    expect(block([[40, EV_OFF, 60]])).toEqual({ answered: false, heard: [] });
    h.busy = false;
    expect(block()).toEqual({
      answered: true,
      heard: [
        [0, EV_ON, 72],
        [0, EV_ON, 76],
        [0, EV_OFF, 72],
      ],
    });
  });

  it('that didn’t run a block is sent its notes again with the next', () => {
    const { block, h } = studio('notes');
    h.silent = true;
    expect(block([[20, EV_ON, 60]])).toEqual({ answered: false, heard: [] });
    expect(block([[30, EV_ON, 64]])).toEqual({ answered: false, heard: [] });
    h.silent = false;
    expect(block([[40, EV_OFF, 60]])).toEqual({
      answered: true,
      heard: [
        [0, EV_ON, 72],
        [0, EV_ON, 76],
        [40, EV_OFF, 72],
      ],
    });
    // (and late as well as not run)
    h.silent = true;
    h.late = true;
    expect(block([[1, EV_OFF, 64]])).toEqual({ answered: false, heard: [] });
    h.silent = false;
    h.late = false;
    expect(block()).toEqual({ answered: true, heard: [[0, EV_OFF, 76]] });
  });

  it('told to start afresh, says nothing more of what was before', () => {
    const { block, h } = studio('notes');
    h.late = true;
    block([[20, EV_ON, 60]]);
    h.late = false;
    expect(block([[3, EV_ON, 65]], true)).toEqual({ answered: true, heard: [[3, EV_ON, 77]] });
    expect(h.resets).toBe(1);
  });

  it('is waited for in an export, where nothing is late', () => {
    const { block } = studio('notes', true);
    expect(block([[20, EV_ON, 60]])).toEqual({ answered: true, heard: [[20, EV_ON, 72]] });
  });
});

describe('an instrument in a plugin helper', () => {
  it('late with a block, isn’t sent its notes twice', () => {
    const { block, h } = studio('sound');
    h.late = true;
    block([[20, EV_ON, 60]]);
    h.late = false;
    block([[40, EV_OFF, 60]]);
    expect(h.given).toEqual([
      [20, 1, 60],
      [40, 2, 60],
    ]);
    h.silent = true;
    block([[1, EV_ON, 62]]);
    h.silent = false;
    block();
    expect(h.given).toHaveLength(2);
  });
});
