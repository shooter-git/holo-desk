/**
 * A plugin played live on a networked plugin host (net.ts): as many channels come back from it as its
 * outputs the song plays, its first pair or each pair into a bus of its own, and that follows the song
 * while it plays (outputs routed into buses, or back into the track) without a new channel.
 */
import { describe, expect, it } from 'vitest';
import { NET_CH, NetClient } from '../src/plugins/net.ts';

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
});
