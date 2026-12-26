/**
 * Playing a plugin on another computer, live (NetLink): a plugin host linked to the studio's HO[LO]
 * (HO[LO] Engine --serve) plays it, block by block, for this computer's HO[LO] Engine.
 *
 * - **In time.** Its sound comes back a lead late (twice the measured round trip and two blocks, to
 *   begin with), so the song's events go to it that far ahead (the engine reads them ahead: core.ts
 *   gatherAhead) and the song stays in time; what's played live on it is heard that late. A block that
 *   doesn't come back in time is silence there, never a wait: the lead deepens, and eases back after a
 *   calm minute.
 * - **Between threads.** The render thread never waits on the network: it writes each block's events
 *   into a channel of shared memory (`NetChannel`) and reads back what came for the block a lead ago;
 *   this computer's main thread sends and receives (`NetClient`). On the plugin host, `NetServer`
 *   plays each block through its plugin helper as soon as it arrives.
 * - **The way in.** The studio asks its HO[LO] for a ticket (single-use, a minute), which the plugin host
 *   is told of, and hands it to its Engine with the host's addresses; the Engine connects straight to
 *   the plugin host (port 47831 by default), which takes only connections from this computer's local
 *   network or tailnet that show a ticket it was told of.
 */
import { createServer, type Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { HostedBridge, HostedEvents, HostedParamChange, HostedTransport } from '@holo/engine';
import { decodeMessage, encodeMessage, privateHost } from '@holo/engine/companion';
import { EventList } from '@holo/engine/midifx';
import { WebSocket, WebSocketServer } from 'ws';

/** Blocks of requests and answers a channel keeps. */
export const NET_SLOTS = 128;
const MAX_EV = 256;
const MAX_PAR = 64;
/** Channels of sound back (its main pair, and up to 7 more pairs). */
export const NET_CH = 16;
const BLOCK = 128;
const TRANSPORT = 11;
const REQ_HEAD = 6 + TRANSPORT;
const REQ = REQ_HEAD + MAX_EV * 4 + MAX_PAR * 3;
const RESP = NET_CH * BLOCK;
/** The default port a plugin host plays on. */
export const NET_PORT = 47831;

/** Header words: the last block asked for, connected, lead (blocks), blocks late, channels back, a bell. */
const H_REQ = 0;
const H_READY = 1;
const H_LEAD = 2;
const H_LATE = 3;
const H_CH = 4;
const H_BELL = 5;
const HEAD = 16;

/** A plugin's channel between the render thread and the main thread. */
export class NetChannel {
  readonly sab: SharedArrayBuffer;
  readonly h: Int32Array;
  readonly req: Float64Array;
  readonly respK: Int32Array;
  readonly resp: Float32Array;
  constructor(sab?: SharedArrayBuffer) {
    const bytes = HEAD * 4 + NET_SLOTS * REQ * 8 + NET_SLOTS * 4 + NET_SLOTS * RESP * 4;
    this.sab = sab ?? new SharedArrayBuffer(bytes);
    let at = 0;
    this.h = new Int32Array(this.sab, at, HEAD);
    at += HEAD * 4;
    this.req = new Float64Array(this.sab, at, NET_SLOTS * REQ);
    at += NET_SLOTS * REQ * 8;
    this.respK = new Int32Array(this.sab, at, NET_SLOTS);
    at += NET_SLOTS * 4;
    this.resp = new Float32Array(this.sab, at, NET_SLOTS * RESP);
    if (!sab) {
      this.h[H_REQ] = -1;
      this.respK.fill(-1);
      this.h[H_CH] = 2;
    }
  }
}

const transportArray = (t: HostedTransport): number[] => [
  t.playing ? 1 : 0,
  t.recording ? 1 : 0,
  t.frame,
  t.tempo,
  t.ppq,
  t.barPpq,
  t.num,
  t.den,
  t.cycle ? 1 : 0,
  t.cycleStart,
  t.cycleEnd,
];
const transportOf = (a: ArrayLike<number>, at = 0): HostedTransport => ({
  playing: a[at] === 1,
  recording: a[at + 1] === 1,
  frame: a[at + 2] as number,
  tempo: a[at + 3] as number,
  ppq: a[at + 4] as number,
  barPpq: a[at + 5] as number,
  num: a[at + 6] as number,
  den: a[at + 7] as number,
  cycle: a[at + 8] === 1,
  cycleStart: a[at + 9] as number,
  cycleEnd: a[at + 10] as number,
});

// ---- the render thread's side ----

/**
 * Plugins on networked hosts, for the render thread (a HostedBridge for their keys): each block's
 * events written to its channel, and the sound that came back for the block a lead ago taken.
 */
export class NetBridge implements HostedBridge {
  private readonly ch = new Map<string, { c: NetChannel; k: number }>();
  private transport: HostedTransport | null = null;

  has(key: string): boolean {
    return this.ch.has(key);
  }
  attach(key: string, sab: SharedArrayBuffer): void {
    this.ch.set(key, { c: new NetChannel(sab), k: -1 });
  }
  detach(key: string): void {
    this.ch.delete(key);
  }
  ready(key: string): boolean {
    const x = this.ch.get(key);
    return !!x && Atomics.load(x.c.h, H_READY) === 1;
  }
  latency(): number {
    return 0;
  }
  ahead(key: string): number {
    const x = this.ch.get(key);
    return x && Atomics.load(x.c.h, H_READY) === 1 ? Atomics.load(x.c.h, H_LEAD) * BLOCK : 0;
  }
  setTransport(t: HostedTransport): void {
    this.transport = t;
  }
  start(
    key: string,
    n: number,
    events: HostedEvents | null,
    channel: number,
    params: HostedParamChange[] | null,
    _inputs: (Float32Array | null)[] | null,
    reset: boolean,
    more?: { events: HostedEvents; channel: number }[],
  ): boolean {
    const x = this.ch.get(key);
    if (!x) return false;
    const k = ++x.k;
    const r = x.c.req;
    const at = (k % NET_SLOTS) * REQ;
    const ev = events?.count ?? 0;
    // (parts that play it on channels of their own: their events with theirs, by channel)
    let nev = 0;
    const put = (list: HostedEvents, count: number, ch: number) => {
      for (let i = 0; i < count && nev < MAX_EV; i++, nev++) {
        const o = at + REQ_HEAD + nev * 4;
        r[o] = list.offset[i] as number;
        r[o + 1] = (list.kind[i] as number) | (ch << 8);
        r[o + 2] = list.a[i] as number;
        r[o + 3] = list.b[i] as number;
      }
    };
    if (events) put(events, ev, channel);
    for (const m of more ?? []) put(m.events, m.events.count, m.channel);
    const np = Math.min(MAX_PAR, params?.length ?? 0);
    for (let i = 0; i < np; i++) {
      const p = params?.[i] as HostedParamChange;
      const o = at + REQ_HEAD + MAX_EV * 4 + i * 3;
      r[o] = p.index;
      r[o + 1] = p.value;
      r[o + 2] = p.offset;
    }
    r[at] = k;
    r[at + 1] = n;
    r[at + 2] = nev;
    r[at + 3] = np;
    r[at + 4] = reset ? 1 : 0;
    r[at + 5] = channel;
    const t = this.transport;
    if (t) r.set(transportArray(t), at + 6);
    Atomics.store(x.c.h, H_REQ, k);
    Atomics.add(x.c.h, H_BELL, 1);
    Atomics.notify(x.c.h, H_BELL);
    return true;
  }
  finish(key: string, outs: Float32Array[], n: number, add: boolean): boolean {
    const x = this.ch.get(key);
    if (!x) return false;
    const want = x.k - Atomics.load(x.c.h, H_LEAD);
    const slot = ((want % NET_SLOTS) + NET_SLOTS) % NET_SLOTS;
    if (want < 0 || Atomics.load(x.c.respK, slot) !== want) {
      // (not back in time: silence here, and the main thread hears of it)
      if (want >= 0) Atomics.add(x.c.h, H_LATE, 1);
      if (!add) for (const o of outs) o.fill(0, 0, n);
      return want >= 0;
    }
    const channels = Math.min(outs.length, Atomics.load(x.c.h, H_CH), NET_CH);
    const base = slot * RESP;
    for (let c = 0; c < channels; c++) {
      const o = outs[c] as Float32Array;
      const from = base + c * BLOCK;
      if (add) for (let i = 0; i < n; i++) o[i] = (o[i] as number) + (x.c.resp[from + i] as number);
      else for (let i = 0; i < n; i++) o[i] = x.c.resp[from + i] as number;
    }
    return true;
  }
  sleeping(): boolean {
    return false;
  }
}

/**
 * Plugins here and on networked hosts, for one engine: each key to the bridge that plays it. All a bridge may
 * have is passed on (`Required`: what's left out here, the engine playing live would never ask).
 */
export class SplitBridge implements Required<HostedBridge> {
  readonly local: HostedBridge;
  readonly net: NetBridge;
  constructor(local: HostedBridge, net: NetBridge) {
    this.local = local;
    this.net = net;
  }
  private of(key: string): HostedBridge {
    return this.net.has(key) ? this.net : this.local;
  }
  ready(key: string): boolean {
    return this.of(key).ready(key);
  }
  latency(key: string): number {
    return this.of(key).latency(key);
  }
  ahead(key: string): number {
    return this.net.has(key) ? this.net.ahead(key) : 0;
  }
  setTransport(t: HostedTransport): void {
    this.local.setTransport(t);
    this.net.setTransport(t);
  }
  start(
    key: string,
    n: number,
    events: HostedEvents | null,
    channel: number,
    params: HostedParamChange[] | null,
    inputs: (Float32Array | null)[] | null,
    reset: boolean,
    more?: { events: HostedEvents; channel: number }[],
  ): boolean {
    return this.of(key).start(key, n, events, channel, params, inputs, reset, more);
  }
  finish(key: string, outs: Float32Array[], n: number, add: boolean): boolean {
    return this.of(key).finish(key, outs, n, add);
  }
  sleeping(key: string): boolean {
    return this.of(key).sleeping(key);
  }
  events(key: string, out: { push(offset: number, kind: number, a: number, b: number): void }): void {
    if (!this.net.has(key)) this.local.events?.(key, out);
  }
  free(key: string, wait: boolean): boolean {
    return this.net.has(key) || (this.local.free?.(key, wait) ?? true);
  }
  unrun(key: string): boolean {
    return !this.net.has(key) && (this.local.unrun?.(key) ?? false);
  }
}

// ---- the main thread's side: this computer, playing plugins on a host ----

export interface NetHostAsk {
  /** The plugin host's id (hst_…). */
  host: string;
  /** Where to reach it: ws://address:port, the first that answers. */
  urls: string[];
  ticket: string;
}

interface HostConn {
  host: string;
  ws: WebSocket | null;
  rtt: number;
  base: number;
  lead: number;
  calmSince: number;
  late: Map<string, number>;
  keys: Map<string, { c: NetChannel; sent: number; channels: number }>;
  timer: NodeJS.Timeout | null;
}

/** This computer's Engine, playing plugins on networked hosts: their connections, and each plugin's channel. */
export class NetClient {
  private readonly hosts = new Map<string, HostConn>();
  private readonly rate: () => number;
  /** A plugin's channel made (the render thread is told), or let go of. */
  private readonly toRender: (
    msg: { type: 'netAttach'; key: string; sab: SharedArrayBuffer } | { type: 'netDetach'; key: string },
  ) => void;
  private readonly said: (host: string, connected: boolean, leadMs: number, error?: string) => void;
  private readonly log: (line: string) => void;

  constructor(o: {
    rate: () => number;
    toRender: NetClient['toRender'];
    said: NetClient['said'];
    log: (line: string) => void;
  }) {
    this.rate = o.rate;
    this.toRender = o.toRender;
    this.said = o.said;
    this.log = o.log;
  }

  /** Connects to a plugin host (again), with a ticket the studio got for it. */
  async connect(ask: NetHostAsk): Promise<void> {
    const had = this.hosts.get(ask.host);
    if (had?.ws?.readyState === WebSocket.OPEN) return;
    const conn: HostConn = had ?? {
      host: ask.host,
      ws: null,
      rtt: 0,
      base: 4,
      lead: 4,
      calmSince: Date.now(),
      late: new Map(),
      keys: new Map(),
      timer: null,
    };
    this.hosts.set(ask.host, conn);
    for (const url of ask.urls) {
      const ws = await open(url).catch(() => null);
      if (!ws) continue;
      ws.binaryType = 'arraybuffer';
      const opened = await request(ws, { type: 'open', ticket: ask.ticket, rate: this.rate() }, 5000).catch(
        (err: Error) => ({ type: 'refused', error: err.message }),
      );
      if ((opened as { type?: string }).type !== 'opened') {
        ws.close();
        this.said(ask.host, false, 0, String((opened as { error?: string }).error ?? 'refused'));
        continue;
      }
      // the round trip, measured: the lead begins at twice it and two blocks
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        await request(ws, { type: 'ping' }, 2000).catch(() => null);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      conn.rtt = times[Math.floor(times.length / 2)] ?? 5;
      const blockMs = (BLOCK / this.rate()) * 1000;
      conn.base = Math.min(96, Math.ceil((2 * conn.rtt) / blockMs) + 2);
      conn.lead = conn.base;
      conn.ws = ws;
      ws.on('message', (data: ArrayBuffer) => this.heard(conn, data));
      ws.on('close', () => this.lost(conn));
      for (const [, k] of conn.keys) {
        Atomics.store(k.c.h, H_LEAD, conn.lead);
        Atomics.store(k.c.h, H_READY, 1);
        k.sent = Atomics.load(k.c.h, H_REQ);
      }
      conn.timer = setInterval(() => this.watch(conn), 1000);
      this.log(
        `Playing plugins on ${ask.host} live: ${conn.rtt.toFixed(1)} ms there and back, ${((conn.lead * blockMs) | 0).toString()} ms ahead`,
      );
      this.said(ask.host, true, conn.lead * blockMs);
      return;
    }
    this.said(ask.host, false, 0, 'It couldn’t be reached from this computer');
  }

  /** The plugins the song plays on networked hosts, by key: channels made and let go of to match. */
  sync(specs: { key: string; host: string; outs?: number }[]): void {
    const want = new Map(specs.map((s) => [s.key, s]));
    for (const conn of this.hosts.values())
      for (const key of [...conn.keys.keys()])
        if (want.get(key)?.host !== conn.host) {
          conn.keys.delete(key);
          this.toRender({ type: 'netDetach', key });
        }
    for (const s of specs) {
      const conn = this.hosts.get(s.host);
      if (!conn) continue;
      const channels = Math.min(NET_CH, 2 * Math.max(1, s.outs ?? 1));
      const had = conn.keys.get(s.key);
      if (had) {
        // (its other outputs into buses of their own since, or back in its track: as many come back)
        if (had.channels !== channels) {
          had.channels = channels;
          Atomics.store(had.c.h, H_CH, channels);
        }
        continue;
      }
      const c = new NetChannel();
      c.h[H_CH] = channels;
      const open = conn.ws?.readyState === WebSocket.OPEN;
      c.h[H_LEAD] = conn.lead;
      c.h[H_READY] = open ? 1 : 0;
      const k = { c, sent: -1, channels: c.h[H_CH] as number };
      conn.keys.set(s.key, k);
      this.toRender({ type: 'netAttach', key: s.key, sab: c.sab });
      void this.pump(conn, s.key, k);
    }
  }

  /** Each block the render thread writes, sent as it's written. */
  private async pump(conn: HostConn, key: string, k: { c: NetChannel; sent: number; channels: number }): Promise<void> {
    let bell = Atomics.load(k.c.h, H_BELL);
    while (conn.keys.get(key) === k) {
      const w = waitAsync(k.c.h, H_BELL, bell, 1000);
      if (w.async) await w.value;
      bell = Atomics.load(k.c.h, H_BELL);
      const last = Atomics.load(k.c.h, H_REQ);
      if (conn.ws?.readyState !== WebSocket.OPEN) {
        k.sent = last;
        continue;
      }
      // (fallen far behind: from the newest it keeps)
      if (last - k.sent > NET_SLOTS) k.sent = last - NET_SLOTS;
      for (let b = k.sent + 1; b <= last; b++) {
        const at = (b % NET_SLOTS) * REQ;
        const r = k.c.req;
        if (r[at] !== b) continue;
        const nev = r[at + 2] as number;
        const np = r[at + 3] as number;
        conn.ws.send(
          encodeMessage({
            type: 'block',
            key,
            k: b,
            n: r[at + 1],
            reset: r[at + 4] === 1,
            channel: r[at + 5],
            channels: k.channels,
            transport: Array.from(r.subarray(at + 6, at + 6 + TRANSPORT)),
            events: r.slice(at + REQ_HEAD, at + REQ_HEAD + nev * 4),
            params: r.slice(at + REQ_HEAD + MAX_EV * 4, at + REQ_HEAD + MAX_EV * 4 + np * 3),
          }),
        );
      }
      k.sent = last;
    }
  }

  private heard(conn: HostConn, data: ArrayBuffer): void {
    let m: { type?: string; key?: string; k?: number; outs?: Float32Array };
    try {
      m = decodeMessage(data) as typeof m;
    } catch {
      return;
    }
    if (m.type !== 'out' || typeof m.key !== 'string' || typeof m.k !== 'number' || !m.outs) return;
    const k = conn.keys.get(m.key);
    if (!k) return;
    const slot = m.k % NET_SLOTS;
    k.c.resp.set(m.outs.subarray(0, RESP), slot * RESP);
    Atomics.store(k.c.respK, slot, m.k);
  }

  /** Blocks late since the last look: the lead deepens; a calm minute and it eases back. */
  private watch(conn: HostConn): void {
    let late = 0;
    for (const [key, k] of conn.keys) {
      const now = Atomics.load(k.c.h, H_LATE);
      late += now - (conn.late.get(key) ?? 0);
      conn.late.set(key, now);
    }
    const before = conn.lead;
    if (late > 0) {
      conn.lead = Math.min(128, conn.lead + Math.max(2, Math.ceil(conn.lead / 4)));
      conn.calmSince = Date.now();
    } else if (conn.lead > conn.base && Date.now() - conn.calmSince > 60_000) {
      conn.lead -= 1;
      conn.calmSince = Date.now();
    }
    if (conn.lead !== before) {
      for (const k of conn.keys.values()) Atomics.store(k.c.h, H_LEAD, conn.lead);
      this.said(conn.host, true, (conn.lead * BLOCK * 1000) / this.rate());
    }
  }

  private lost(conn: HostConn): void {
    if (conn.timer) clearInterval(conn.timer);
    conn.timer = null;
    conn.ws = null;
    for (const k of conn.keys.values()) Atomics.store(k.c.h, H_READY, 0);
    this.log(`The connection to plugin host ${conn.host} went: its plugins play their renders`);
    this.said(conn.host, false, 0, 'The connection went');
  }

  close(): void {
    for (const conn of this.hosts.values()) {
      conn.ws?.close();
      if (conn.timer) clearInterval(conn.timer);
      for (const key of conn.keys.keys()) this.toRender({ type: 'netDetach', key });
      conn.keys.clear();
    }
    this.hosts.clear();
  }
}

/** Atomics.waitAsync (Node has it; this TypeScript's library doesn't say so). */
const waitAsync = (
  Atomics as unknown as {
    waitAsync(a: Int32Array, i: number, v: number, ms: number): { async: boolean; value: Promise<string> | string };
  }
).waitAsync.bind(Atomics);

function open(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 3000 });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

let asked = 0;
/** One request on a connection and its answer (by id). */
function request(ws: WebSocket, msg: Record<string, unknown>, ms: number): Promise<Record<string, unknown>> {
  const id = ++asked;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', on);
      reject(new Error('No answer'));
    }, ms);
    const on = (data: ArrayBuffer) => {
      let m: Record<string, unknown>;
      try {
        m = decodeMessage(data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (m.id !== id) return;
      clearTimeout(timer);
      ws.off('message', on);
      resolve(m);
    };
    ws.on('message', on);
    ws.send(encodeMessage({ ...msg, id }));
  });
}

// ---- the plugin host's side ----

/** What a plugin host plays blocks with: its plugin bridge, and its rate set from the asker's. */
export interface NetServerOptions {
  bridge: HostedBridge;
  /** The rate the asker plays at (its plugins activated at it). */
  setRate: (rate: number) => void;
  port?: number;
  log: (line: string) => void;
}

/** A plugin host's addresses on its local networks and tailnet, where it can be reached. */
export function netAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && privateHost(a.address)) out.push(a.address);
  return out;
}

/** The plugin host's side: connections with a ticket, each block played as it arrives. */
export class NetServer {
  private readonly o: NetServerOptions;
  private readonly tickets = new Map<string, number>();
  private http: Server | null = null;
  private wss: WebSocketServer | null = null;
  port = 0;

  constructor(o: NetServerOptions) {
    this.o = o;
  }

  /** How many studios' Engines are connected to play its plugins live. */
  get live(): number {
    return this.wss?.clients.size ?? 0;
  }

  /** A ticket the studio's HO[LO] gave out for this host (good once, until it expires). */
  allow(ticket: string, expires: number): void {
    this.tickets.set(ticket, expires);
  }

  listen(): Promise<number> {
    const http = createServer((_req, res) => {
      res.statusCode = 426;
      res.end();
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
    http.on('upgrade', (req, socket, head) => {
      // (this computer's networks and tailnet only)
      const from = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      if (!privateHost(from) && from !== '127.0.0.1' && from !== '::1') {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.take(ws));
    });
    this.http = http;
    this.wss = wss;
    return new Promise((resolve, reject) => {
      http.once('error', reject);
      http.listen(this.o.port ?? NET_PORT, '0.0.0.0', () => {
        const a = http.address();
        this.port = typeof a === 'object' && a ? a.port : 0;
        resolve(this.port);
      });
    });
  }

  private take(ws: WebSocket): void {
    ws.binaryType = 'arraybuffer';
    let opened = false;
    const outs: Float32Array[] = Array.from({ length: NET_CH }, () => new Float32Array(BLOCK));
    const list = new EventList();
    ws.on('message', (data: ArrayBuffer) => {
      let m: Record<string, unknown>;
      try {
        m = decodeMessage(data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (m.type === 'open') {
        const t = String(m.ticket ?? '');
        const until = this.tickets.get(t);
        this.tickets.delete(t);
        if (!until || until < Date.now()) {
          ws.send(encodeMessage({ type: 'refused', id: m.id, error: 'That ticket isn’t good here' }));
          ws.close();
          return;
        }
        opened = true;
        if (typeof m.rate === 'number' && m.rate > 0) this.o.setRate(m.rate);
        this.o.log('A studio is playing this computer’s plugins live');
        ws.send(encodeMessage({ type: 'opened', id: m.id }));
        return;
      }
      if (!opened) return;
      if (m.type === 'ping') {
        ws.send(encodeMessage({ type: 'pong', id: m.id }));
        return;
      }
      if (m.type !== 'block') return;
      const key = String(m.key ?? '');
      const n = Math.min(BLOCK, Number(m.n) || BLOCK);
      const b = this.o.bridge;
      if (!b.ready(key)) return;
      b.setTransport(transportOf((m.transport as number[]) ?? []));
      // its events, back into a list (each with the channel it's on, a part's own)
      const ev = (m.events as Float64Array) ?? new Float64Array(0);
      const byChannel = new Map<number, EventList>();
      list.clear();
      const own = Number(m.channel) || 0;
      for (let i = 0; i + 3 < ev.length; i += 4) {
        const word = ev[i + 1] as number;
        const ch = word >> 8;
        const target = ch === own ? list : (byChannel.get(ch) ?? byChannel.set(ch, new EventList()).get(ch));
        target?.push(ev[i] as number, word & 0xff, ev[i + 2] as number, ev[i + 3] as number);
      }
      const p = (m.params as Float64Array) ?? new Float64Array(0);
      const params: HostedParamChange[] = [];
      for (let i = 0; i + 2 < p.length; i += 3)
        params.push({ index: p[i] as number, value: p[i + 1] as number, offset: p[i + 2] as number });
      const more = [...byChannel].map(([channel, events]) => ({ events, channel }));
      const channels = Math.min(NET_CH, Number(m.channels) || 2);
      for (const o of outs) o.fill(0);
      if (
        b.start(
          key,
          n,
          list,
          own,
          params.length ? params : null,
          null,
          m.reset === true,
          more.length ? more : undefined,
        )
      )
        b.finish(key, outs.slice(0, channels), n, false);
      const back = new Float32Array(channels * BLOCK);
      for (let c = 0; c < channels; c++) back.set(outs[c] as Float32Array, c * BLOCK);
      ws.send(encodeMessage({ type: 'out', key, k: m.k, outs: back }));
    });
  }

  async close(): Promise<void> {
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
  }
}
