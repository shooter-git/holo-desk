/**
 * HO[LO] Engine, the companion app, when it runs on this device: the studio's sound comes from it
 * (native audio, every USB MIDI instrument read natively), and the browser's own audio stays quiet.
 * It's found by itself on 127.0.0.1; without it nothing changes (browser audio and Web MIDI).
 *
 * The engine talks to it as it talks to its own audio thread: this link takes the same messages.
 */
import type { FromWorklet, ToWorklet } from '@holo/engine';
import {
  COMPANION_PORT,
  type CompanionDevice,
  type CompanionPort,
  type CompanionStats,
  type Depth,
  decodeMessage,
  type EngineUpdate,
  encodeMessage,
  type FromCompanion,
  type HostedInstanceSpec,
  type HostedOp,
  type LiveRoutes,
  type PluginHostInfo,
  privateHost,
  type ToCompanion,
} from '@holo/engine/companion';

/** The fingerprint of the engine this studio was built with (liveSource): an Engine's own is compared with it. */
export const STUDIO_ENGINE: string = import.meta.env.VITE_HOLO_ENGINE ?? '';

export interface CompanionSnapshot {
  /** Its sound device once it has opened it for this studio: the studio then plays through it. */
  device: CompanionDevice | null;
  ports: CompanionPort[];
  stats: CompanionStats | null;
  version: string;
  /** Its computer (platform-arch, as Node names them: "win32-x64"), once it has said hello. */
  target: string;
  /**
   * Whether it carries the engine this studio was built with (null until it says): one built from
   * another may play the newest instruments wrong, or not at all.
   */
  matches: boolean | null;
  /** Something to tell (another tab took it, the device wouldn't open). */
  note: string | null;
  /** This computer as a plugin host, when its Engine hosts installed plugins (null: an Engine from before them). */
  host: PluginHostInfo | null;
  /** Looking for it by itself (a public site waits to be asked, as browsers then ask the user). */
  looking: boolean;
  /** How keeping itself up to date goes (null: an Engine that doesn't, or from before it did). */
  update: EngineUpdate | null;
}

export interface Measured {
  roundTrip: number | null;
  heard: number;
  input: number | null;
}

class Companion {
  private snap: CompanionSnapshot = {
    device: null,
    ports: [],
    stats: null,
    version: '',
    target: '',
    matches: null,
    note: null,
    looking: false,
    host: null,
    update: null,
  };
  private ws: WebSocket | null = null;
  private exclusive = true;
  /** The studio's latency setting as a floor under the companion's buffer depth. */
  private floor: Depth = 1;
  private routes: LiveRoutes = { armed: [], selected: null };
  private retry = 2000;
  private timer = 0;
  private listeners = new Set<() => void>();
  private measuring: ((m: Measured) => void) | null = null;
  private measureFailed: ((err: Error) => void) | null = null;
  /** The engine's own answers (what its audio thread would say). */
  onmessage: ((msg: FromWorklet) => void) | null = null;
  /** Notes and controllers played on its MIDI devices: [slot, status, d1, d2, frame] each. */
  onmidi: ((events: number[]) => void) | null = null;
  /** What it says of installed plugins: the ones on this computer, and how each one the song plays is doing. */
  onhosted: ((msg: HostedFromEngine) => void) | null = null;
  /** How a networked plugin host stands, as HO[LO] Engine reaches it (live playing). */
  onnet: ((msg: Extract<FromCompanion, { type: 'netStatus' }>) => void) | null = null;
  private asked = new Map<number, { resolve: (r: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private nextAsk = 1;
  /**
   * Before it opens the sound device: the browser lets go of it first (WASAPI's exclusive mode can't
   * be had while any app, the browser included, has the device open).
   */
  beforeOpen: (() => Promise<void>) | null = null;

  get device(): CompanionDevice | null {
    return this.snap.device;
  }

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  readonly snapshot = (): CompanionSnapshot => this.snap;

  private set(patch: Partial<CompanionSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  /**
   * Start looking: now, again after a while (less and less often), and whenever this window comes
   * back to the front (someone has just started it, most likely). `ask` looks even from a public
   * site, where the browser asks the user first.
   */
  async find(exclusive: boolean, ask = false): Promise<void> {
    this.exclusive = exclusive;
    if (!ask && !(await mayLook())) return;
    if (!this.snap.looking) {
      this.set({ looking: true });
      window.addEventListener('focus', () => this.wake());
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.wake());
    }
    // asked for: a fresh start, whatever came of the looking so far
    if (ask) this.failing = 0;
    this.connect();
  }

  /**
   * The window came to the front: worth another look (someone may just have started it), but not
   * every time: at most one a half minute, and once the looking has given up, only after a long while
   * away (the browser logs each failed connection as an error).
   */
  private wake(): void {
    if (this.ws || !this.snap.looking) return;
    const since = Date.now() - this.tried;
    if (this.timer === 0 && this.failing) {
      if (since < LONG_AWAY) return;
      this.failing = 0;
    } else if (since < 30_000) return;
    this.connect();
  }

  /** Exclusive mode (the lowest latency, no other app's sound) or the shared device. */
  setExclusive(on: boolean): void {
    this.exclusive = on;
    if (this.snap.device) this.send({ type: 'open', exclusive: on, floor: this.floor, manual: true });
  }
  /** The studio's latency setting: Lowest lets the companion start at the shortest period; Balanced and Safe start deeper. */
  setFloor(mode: 'lowest' | 'balanced' | 'safe'): void {
    const floor: Depth = mode === 'safe' ? 4 : mode === 'balanced' ? 2 : 1;
    if (floor === this.floor) return;
    this.floor = floor;
    if (this.snap.device) this.send({ type: 'open', exclusive: this.exclusive, floor });
  }

  /** Where live MIDI from its devices goes (sent again whenever it connects). */
  setRoutes(routes: LiveRoutes): void {
    const key = JSON.stringify(routes);
    if (key === this.routesKey) return;
    this.routesKey = key;
    this.routes = routes;
    if (this.snap.device) this.send({ type: 'routes', routes });
  }
  private routesKey = '';

  /** As a MessagePort: the engine posts the audio thread's messages here while the companion plays. */
  postMessage(msg: ToWorklet, _transfer?: Transferable[]): void {
    this.send(msg);
  }

  /** The round trip through its own device and the default microphone. */
  measure(seconds: number): Promise<Measured> {
    return new Promise((resolve, reject) => {
      if (!this.snap.device) return reject(new Error('HO[LO] Engine isn’t connected'));
      this.measuring = resolve;
      this.measureFailed = reject;
      this.send({ type: 'measure', seconds });
    });
  }

  private send(msg: ToCompanion): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encodeMessage(msg));
  }

  private connect(): void {
    if (this.ws || !this.snap.looking) return;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.tried = Date.now();
    if (!this.failing) this.failing = this.tried;
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://127.0.0.1:${COMPANION_PORT}`);
    } catch {
      this.later();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return;
      this.receive(decodeMessage(e.data) as FromCompanion);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const was = this.snap.device !== null;
      this.set({ device: null, ports: [], stats: null, matches: null, update: null });
      // (its renders went with it)
      for (const r of [...this.renders.values()])
        r.done({ type: 'renderDone', id: '', error: 'HO[LO] Engine went away' });
      if (was) this.retry = 2000;
      if (this.snap.note !== REPLACED) this.later();
    };
  }

  /**
   * Again after a while, less and less often; after a few minutes of nothing there, no more until the
   * window comes back from a long while away or Settings › Audio asks (each try the browser
   * logs as a failed connection).
   */
  private later(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    if (this.failing && Date.now() - this.failing > GIVE_UP) return;
    this.timer = window.setTimeout(() => this.connect(), this.retry);
    this.retry = Math.min(60_000, this.retry * 2);
  }
  /** When the last try was made, and when the run of tries that found nothing began (0: none). */
  private tried = 0;
  private failing = 0;

  /** The installed plugins the song plays on this computer (the Engine loads and lets go of them to match). */
  setHosted(instances: HostedInstanceSpec[]): void {
    this.send({ type: 'hosted', instances });
  }

  /** One thing for one installed plugin: its window, its parameters, its state. */
  hosted(key: string, op: HostedOp, args?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextAsk++;
    return new Promise((resolve, reject) => {
      this.asked.set(id, { resolve, reject });
      this.send({ type: 'hostedCmd', id, key, op, ...(args ? { args } : {}) });
      window.setTimeout(() => {
        if (!this.asked.delete(id)) return;
        reject(new Error('HO[LO] Engine didn’t answer'));
      }, 60_000);
    });
  }

  /** Renders under way in HO[LO] Engine (through installed plugins), by id. */
  private renders = new Map<
    string,
    {
      answer: (ask: Extract<FromCompanion, { type: 'renderAsk' }>) => Promise<{ bytes?: Uint8Array; json?: unknown }>;
      progress: (line: string) => void;
      done: (m: Extract<FromCompanion, { type: 'renderDone' }>) => void;
    }
  >();

  /**
   * A song rendered by HO[LO] Engine through its installed plugins: what it asks for besides (a pack's
   * instrument, a sample, a song's file, a space) answered by `answer`. Its channels, or why not.
   */
  render(
    job: Omit<Extract<ToCompanion, { type: 'render' }>, 'type' | 'id'>,
    answer: (ask: Extract<FromCompanion, { type: 'renderAsk' }>) => Promise<{ bytes?: Uint8Array; json?: unknown }>,
    progress: (line: string) => void,
  ): {
    done: Promise<{ channels: Float32Array[]; sampleRate: number; taps?: Record<string, Float32Array[]> }>;
    stop(): void;
  } {
    const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const done = new Promise<{
      channels: Float32Array[];
      sampleRate: number;
      taps?: Record<string, Float32Array[]>;
    }>((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('HO[LO] Engine isn’t connected'));
        return;
      }
      this.renders.set(id, {
        answer,
        progress,
        done: (m) => {
          this.renders.delete(id);
          if (m.error || !m.channels) reject(new Error(m.error ?? 'The render came back empty'));
          // (views of the frame it came in: copied, so they outlive it)
          else
            resolve({
              channels: m.channels.map((c) => c.slice()),
              sampleRate: m.sampleRate ?? 48000,
              ...(m.taps
                ? { taps: Object.fromEntries(Object.entries(m.taps).map(([k, cs]) => [k, cs.map((c) => c.slice())])) }
                : {}),
            });
        },
      });
      this.send({ type: 'render', id, ...job });
    });
    return { done, stop: () => this.send({ type: 'renderStop', id }) };
  }

  private renderAsk(m: Extract<FromCompanion, { type: 'renderAsk' }>): void {
    const r = this.renders.get(m.id);
    if (!r) return;
    r.answer(m).then(
      (a) => this.send({ type: 'renderAnswer', id: m.id, ask: m.ask, ...a }),
      (err: unknown) =>
        this.send({
          type: 'renderAnswer',
          id: m.id,
          ask: m.ask,
          error: err instanceof Error ? err.message : String(err),
        }),
    );
  }

  /** Play plugins on a networked plugin host live: where to reach it, and the ticket its HO[LO] gave out. */
  netHost(host: string, urls: string[], ticket: string): void {
    this.send({ type: 'netHost', host, urls, ticket });
  }

  /** Have it move to the update it has ready now (it starts again, and this studio finds it again). */
  restartEngine(): void {
    this.send({ type: 'engineRestart' });
  }

  /** Look for plugins again (`all`: every file; `retry`: files set aside, by name). */
  scanPlugins(opts: { all?: boolean; retry?: string[] } = {}): void {
    this.send({ type: 'pluginScan', ...opts });
  }

  setPluginFolders(format: string, dirs: string[]): void {
    this.send({ type: 'pluginFolders', format, dirs });
  }

  private receive(msg: FromCompanion): void {
    switch (msg.type) {
      case 'hello':
        this.failing = 0;
        this.set({
          version: msg.version,
          target: `${msg.platform}-${msg.arch ?? 'x64'}`,
          // an Engine from before the fingerprint says nothing of its engine: another one, then
          matches: msg.engine === STUDIO_ENGINE,
          note: null,
          host: msg.caps?.plugins && msg.host ? msg.host : null,
        });
        void (this.beforeOpen?.() ?? Promise.resolve()).finally(() =>
          this.send({ type: 'open', exclusive: this.exclusive, floor: this.floor }),
        );
        return;
      case 'device':
        this.retry = 2000;
        this.set({ device: msg.device, note: msg.device.note ?? null });
        this.send({ type: 'routes', routes: this.routes });
        return;
      case 'deviceError':
        this.set({ device: null, note: `HO[LO] Engine couldn’t open the sound device: ${msg.message}` });
        return;
      case 'midiPorts':
        this.set({ ports: msg.ports });
        return;
      case 'midi':
        this.onmidi?.(msg.events);
        return;
      case 'stats':
        this.set({ stats: msg.stats });
        return;
      case 'measured':
        if (msg.error) this.measureFailed?.(new Error(msg.error));
        else this.measuring?.({ roundTrip: msg.roundTrip, heard: msg.heard, input: msg.input });
        this.measuring = this.measureFailed = null;
        return;
      case 'replaced':
        this.set({ note: REPLACED });
        return;
      case 'hostedReply': {
        const w = this.asked.get(msg.id);
        if (!w) return;
        this.asked.delete(msg.id);
        if (msg.ok) w.resolve(msg.result ?? {});
        else w.reject(new Error(msg.error ?? 'HO[LO] Engine couldn’t do that'));
        return;
      }
      case 'catalog':
      case 'hostedStatus':
      case 'hostedState':
      case 'hostedEdits':
        this.onhosted?.(msg);
        return;
      case 'renderAsk':
        this.renderAsk(msg);
        return;
      case 'netStatus':
        this.onnet?.(msg);
        return;
      case 'engineUpdate':
        this.set({ update: msg.update });
        return;
      case 'renderProgress':
        this.renders.get(msg.id)?.progress(msg.line);
        return;
      case 'renderDone':
        this.renders.get(msg.id)?.done(msg);
        return;
      default:
        this.onmessage?.(msg);
    }
  }
}

const REPLACED = 'HO[LO] Engine is playing another studio tab now: reload this one to bring it back here.';
/** How long to keep looking for it when it isn't there, and how long away makes another look worth it. */
const GIVE_UP = 5 * 60_000;
const LONG_AWAY = 2 * 60_000;

/**
 * Browsers ask before a public site reaches this computer's own addresses, so from one the studio
 * only looks once asked (or allowed). From this computer, the local network or a tailnet it just looks.
 */
async function mayLook(): Promise<boolean> {
  if (privateHost(location.hostname)) return true;
  try {
    const p = await navigator.permissions.query({ name: 'loopback-network' as PermissionName });
    return p.state === 'granted';
  } catch {
    return true; // a browser that doesn't ask
  }
}

/** What HO[LO] Engine says of installed plugins. */
export type HostedFromEngine = Extract<
  FromCompanion,
  { type: 'catalog' } | { type: 'hostedStatus' } | { type: 'hostedState' } | { type: 'hostedEdits' }
>;

export const companion = new Companion();
