/**
 * A plugin played live on a networked plugin host (net.ts): as many channels come back from it as its
 * outputs the song plays, its first pair or each pair into a bus of its own, and that follows the song
 * while it plays (outputs routed into buses, or back into the track) without a new channel. Blocks that
 * aren't back in time are counted, and it plays further ahead for those and nothing else.
 */
import { describe, expect, it } from 'vitest';
import { NET_CH, NetBridge, type NetChannel, NetClient } from '../src/plugins/net.ts';

type Kept = { c: { h: Int32Array }; channels: number };

describe('a plugin played live on a plugin host', () => {
  it('has as many channels back as its outputs the song plays, as they change', () => {
    const told: { type: string }[] = [];
    const client = new NetClient({ rate: () => 48000, toRender: (m) => told.push(m), said: () => {}, log: () => {} });
    // (a host it's connected to, as connect() leaves one: no socket needed to make channels)
    const keys = new Map<string, Kept>();
    (client as unknown as { hosts: Map<string, unknown> }).hosts.set('hst_a', {
      host: 'hst_a',
      ws: null,
      rtt: 0,
      base: 0,
      lead: 4,
      calmSince: 0,
      late: new Map(),
      keys,
      timer: null,
    });
    client.sync([{ key: 't:keys', host: 'hst_a' }]);
    const k = keys.get('t:keys') as Kept;
    expect(k.channels).toBe(2);
    // its other outputs into buses of their own while it plays: 8 pairs come back, on the same channel
    client.sync([{ key: 't:keys', host: 'hst_a', outs: 8 }]);
    expect(keys.get('t:keys')).toBe(k);
    expect(k.channels).toBe(16);
    expect(Atomics.load(k.c.h, 4)).toBe(16);
    // (no more than the link carries)
    client.sync([{ key: 't:keys', host: 'hst_a', outs: 32 }]);
    expect(k.channels).toBe(NET_CH);
    // back in its track
    client.sync([{ key: 't:keys', host: 'hst_a' }]);
    expect(k.channels).toBe(2);
    expect(told.filter((m) => m.type === 'netAttach')).toHaveLength(1);
    // (let go of: its sending stops)
    client.sync([]);
    expect(keys.size).toBe(0);
  });

  it('counts a block that isn’t back in time, and only then plays further ahead', () => {
    const said: number[] = [];
    const client = new NetClient({
      rate: () => 48000,
      toRender: () => {},
      said: (_h, _c, leadMs) => said.push(leadMs),
      log: () => {},
    });
    const conn = {
      host: 'hst_a',
      ws: null,
      rtt: 0,
      base: 4,
      lead: 4,
      calmSince: Date.now(),
      late: new Map(),
      keys: new Map<string, Kept>(),
      timer: null,
    };
    const inside = client as unknown as { hosts: Map<string, unknown>; watch: (c: typeof conn) => void };
    inside.hosts.set('hst_a', conn);
    client.sync([{ key: 't:keys', host: 'hst_a' }]);
    const c = (conn.keys.get('t:keys') as Kept).c as unknown as NetChannel;
    const bridge = new NetBridge();
    bridge.attach('t:keys', c.sab);
    const out = [new Float32Array(128)];
    /** A block asked for, and the one a lead ago taken, back from the host or not. */
    const block = (k: number, back: boolean) => {
      bridge.start('t:keys', 128, null, 0, null, null, false);
      const due = k - conn.lead;
      if (back && due >= 0) Atomics.store(c.respK, due, due);
      bridge.finish('t:keys', out, 128, false);
    };
    const late = () => Atomics.load(c.h, 3);
    // the first blocks have none a lead ago to be late, then all are back: nothing changes, look after look
    let k = 0;
    for (; k < 20; k++) block(k, true);
    inside.watch(conn);
    inside.watch(conn);
    expect([late(), conn.lead, said.length]).toEqual([0, 4, 0]);
    // three aren't back: counted, and the lead deepens once for them
    for (; k < 23; k++) block(k, false);
    inside.watch(conn);
    expect([late(), conn.lead, Atomics.load(c.h, 2), said.length]).toEqual([3, 6, 6, 1]);
    inside.watch(conn);
    expect(conn.lead).toBe(6);
    // a calm minute and it eases back, no further than where it began
    for (const lead of [5, 4, 4]) {
      conn.calmSince = Date.now() - 61_000;
      inside.watch(conn);
      expect(conn.lead).toBe(lead);
    }
  });
});
