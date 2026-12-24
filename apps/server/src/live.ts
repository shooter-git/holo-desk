/**
 * The live channel: the open studio (the "editor"), remotes (a phone by the instruments, running
 * HO[LO] Remote) and the AI's command line all meet here. The editor reports what it's doing
 * (playhead, tracks, selection), and remotes see it as it changes, with the studio's levels; the AI's
 * changes are sent to the editor, which applies them as undoable steps and saves; a remote's commands
 * (play, record, faders…) and the notes it plays go straight to the studio it controls.
 */
import type { WebSocket } from 'ws';
import { sameKey } from './agent/keys.ts';
import type { EngineWarning, OfferedCreation } from './links.ts';

export interface EditorState {
  project: string | null;
  title: string | null;
  revision: number;
  playing: boolean;
  recording: boolean;
  tick: number;
  position: string;
  bpm: number;
  selection: { track: string | null; regions: string[]; notes: number };
  /** `from`: where Play starts while it's on, on that device (a studio before this leaves it out). */
  cycle: { on: boolean; start: number; end: number; from?: 'playhead' | 'top' };
  middleC: 'C4' | 'C3';
  midiPorts: string[];
  latencyMs: number | null;
  device: string;
  updated: number;
}

export interface PlayedNote {
  /** Song tick when played (null when the song wasn't playing). */
  tick: number | null;
  /** ms since the listen began. */
  time: number;
  pitch: number;
  velocity: number;
  /** Length in ms (null if still held when the listen ended). */
  length: number | null;
  port: string;
}

/**
 * A song sent into a creation the server doesn't write itself: a private one, written by the runner on
 * its computer (the server writes nothing into a private project), or one on another computer, written
 * by the link that offers it. Checked there against the piece's file as the song last had it (`base`;
 * null: write regardless), and committed in its .holo/ when its music is private. Or (`remove`) the
 * song's piece taken out of it there, with the same checks.
 */
export interface MusicJob {
  id: string;
  project: string;
  creation: string;
  creationId: string | null;
  piece: string;
  base: string | null;
  /** The piece is taken out of the creation (`music-remove`), not written. */
  remove?: true;
  /** The link it goes to (by id), or null: the runner on this computer. */
  link: string | null;
  /** The studio's computer, for the commit's message ("from …"). */
  from?: string;
  /** The packs the studio pins, and where its packs' maps are, for the runner to pin the ones the song plays. */
  studioPacks?: Record<string, string>;
  mapsDir?: string | null;
}

/** A piece brought into the studio through the link that offers its creation: its file, and its recordings uploaded. */
export interface PieceJob {
  id: string;
  creation: string;
  creationId: string;
  piece: string;
  /** The song it becomes (new, or the one it replaces): where its recordings are uploaded to. */
  project: string;
  /** The recordings that song has already, by id: their sha256 (those the link needn't upload). */
  have: Record<string, string>;
}

export type PieceResult =
  | { ok: true; text: string; sha: string; renamed: Record<string, string> }
  | { ok: false; error: string };

export type MusicResult =
  | {
      ok: true;
      path: string;
      sha: string;
      commit: string | null;
      note?: string;
      packs?: unknown;
      /** A piece taken out: whether there was one to take (false: it was gone already). */
      removed?: boolean;
    }
  | { ok: false; reason: 'changed' | 'leak' | 'missing' | 'failed'; error: string; current?: string | null };

/**
 * A creation rendering a piece itself, on the host, through the creation runner (`pnpm runner`): the
 * creation's own sound of the song as it is in the studio, brought back as an audio track.
 */
export interface RenderJob {
  id: string;
  project: string;
  creation: string;
  /** The creation's id, when it has one: the runner or link that offers it renders it. */
  creationId?: string | null;
  piece: string;
  title: string;
  state: 'waiting' | 'running' | 'done' | 'failed';
  started: number;
  finished: number | null;
  /** The last lines the renderer printed. */
  lines: string[];
  error: string | null;
}

/**
 * What a runner can do: renders, the agent's jobs. (An older runner also says what it had for Scan's
 * old AI buttons, `ai`: that's left out.)
 */
export interface RunnerCaps {
  render: boolean;
  /** It runs the in-app agent's jobs (it says which harnesses it has in a `harnesses` message). */
  agent: boolean;
  /** It reads and drives Tailscale on its computer for Settings › Other devices (`host-tailnet`). */
  tailnet: boolean;
  /** It starts a sign-in to Tailscale when asked (`host-tailnet` `login`: a runner before this didn't). */
  tailnetLogin: boolean;
  /**
   * It takes API keys for its harnesses (`agent-key`) and keeps them: a runner before this didn't, and one
   * that reaches the server where a key could be read on the way (plain http across a network) says no.
   */
  keys: boolean;
  /**
   * It runs a job on a harness's API key (`agent-run {auth:'key'}`): a runner that keeps keys but doesn't
   * say this would run such a job on the plan, so it's never handed one.
   */
  keyRuns: boolean;
  /** It sets up speech to text and writes out recordings' words (`speech-*`, @holo/agent/speech). */
  speech: boolean;
  /** It takes keys for speech-to-text services (`speech-key`): it reaches the server where one can't be read on the way. */
  speechKeys: boolean;
  /** It writes songs into private creations on its computer, and commits them there (`music-send`). */
  music: boolean;
  /** It takes pieces out of them too (`music-remove`): a runner before this only wrote them. */
  musicRemove: boolean;
}

export interface LiveClient {
  ws: WebSocket;
  role: 'editor' | 'remote' | 'agent' | 'runner' | 'link';
  caps?: RunnerCaps;
  /** A link's id (its token said in its hello). */
  link?: string;
  /** A link that takes pieces out of the creations it offers (`music-remove`): one before this didn't. */
  removes?: boolean;
  /** The creations a runner or a link offers: by id (and name, for a creation from before ids). */
  offers?: { id: string | null; name: string }[];
  /** What a link's hello or offer said, as it said it: a computer may be connected twice, each sharing its own. */
  offer?: { creations: unknown[]; missing: unknown[] };
  /** When a link that says it's still there (`ping`) was last heard: one that went quiet is let go. */
  heard?: number;
  /** A link that runs in the background, and comes back by itself when its computer starts again. */
  stays?: boolean;
  /** When it said hello (the newest connection of a link is the one used). */
  since?: number;
  /** A runner that said the runner key: the only kind handed the agent's jobs. */
  keyed?: boolean;
  /** A runner's key as its hello said it: the key, none, or another. */
  key?: 'ok' | 'missing' | 'wrong';
  name: string;
  state: EditorState | null;
  /** The song this studio was last brought up to date about (on joining, or opening another). */
  caughtUp: string | null;
  /** A studio on a device allowed to use the agent (its hello carried the device's token): that device. */
  device: string | null;
  /** A studio whose HO[LO] Engine hosts installed plugins: that computer, and what's installed there. */
  plugins?: StudioPlugins;
}
type Client = LiveClient;

/** A plugin installed on a studio's computer, as the studio says it (never where it is). */
export interface InstalledPlugin {
  format: string;
  uid: string;
  name: string;
  vendor: string;
  version: string;
  kind: string;
  category?: string;
  /** Its outputs (a studio offers a multi-out plugin's into buses of their own). */
  caps?: { outs: { name: string; channels: number; main?: boolean }[] };
}

/** A plugin's outputs as its computer says them, what isn't one left out (none: nothing said). */
function pluginOuts(v: unknown): InstalledPlugin['caps'] | undefined {
  const outs = (v as { outs?: unknown } | null)?.outs;
  if (!Array.isArray(outs)) return undefined;
  return {
    outs: outs.slice(0, 64).flatMap((o) => {
      const b = o as { name?: unknown; channels?: unknown; main?: unknown } | null;
      const channels = Number(b?.channels);
      if (!Number.isInteger(channels) || channels < 1 || channels > 64) return [];
      return [
        {
          name: typeof b?.name === 'string' ? b.name.slice(0, 60) : '',
          channels,
          ...(b?.main === true ? { main: true } : {}),
        },
      ];
    }),
  };
}

/** What a studio says of its HO[LO] Engine's plugins: the computer, whether windows open there, what's installed. */
export interface StudioPlugins {
  host: { id: string; name: string; platform: string };
  windows: boolean;
  plugins: InstalledPlugin[];
  /** A plugin host's: where a studio's HO[LO] Engine plays its plugins live (its port, its addresses). */
  net?: { port: number; addresses: string[] };
}

function studioPlugins(v: unknown): StudioPlugins | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const host = o.host as Record<string, unknown> | undefined;
  if (!host || typeof host.id !== 'string' || !/^hst_[a-z0-9]{8,40}$/.test(host.id)) return undefined;
  const text = (x: unknown, n: number) => (typeof x === 'string' ? x.slice(0, n) : '');
  const list = Array.isArray(o.plugins) ? (o.plugins as Record<string, unknown>[]).slice(0, 5000) : [];
  const net = o.net as { port?: unknown; addresses?: unknown } | undefined;
  const port = Number(net?.port);
  const addresses = Array.isArray(net?.addresses)
    ? (net.addresses as unknown[])
        .filter((a): a is string => typeof a === 'string' && /^[0-9.]{7,15}$|^[0-9a-f:]{2,39}$/i.test(a))
        .slice(0, 8)
    : [];
  return {
    host: { id: host.id, name: text(host.name, 80) || 'A computer', platform: text(host.platform, 20) },
    windows: o.windows === true,
    ...(Number.isInteger(port) && port > 0 && port < 65536 && addresses.length ? { net: { port, addresses } } : {}),
    plugins: list
      .filter((p) => p && typeof p.format === 'string' && typeof p.uid === 'string' && typeof p.name === 'string')
      .map((p) => ({
        format: text(p.format, 16),
        uid: text(p.uid, 300),
        name: text(p.name, 120),
        vendor: text(p.vendor, 120),
        version: text(p.version, 40),
        kind: text(p.kind, 20),
        ...(typeof p.category === 'string' ? { category: text(p.category, 80) } : {}),
        ...(pluginOuts(p.caps) ? { caps: pluginOuts(p.caps) } : {}),
      })),
  };
}

/**
 * The agent's part of the live channel (agent/jobs.ts): the devices' studios, and the runners that
 * run its jobs. Set once the agent is set up; until then nothing of the agent's is accepted.
 */
/**
 * How the runners stand, for the agent: `ready` (one said the key), `old` (one from before keys, which
 * doesn't know to say it), `no-key` (a current one that couldn't read it), `wrong-key` (one that read
 * another HO[LO]'s), or `none`.
 */
export type RunnerState = 'none' | 'ready' | 'old' | 'no-key' | 'wrong-key';

/** The computer a runner is on, from its hello's name (`runner on <host>`): letters, digits, `.`, `-`, `_`. */
export function runnerHost(name: string): string | null {
  const host = /^runner on (.+)$/.exec(name)?.[1] ?? name;
  return /^[\w.-]{1,64}$/.test(host) ? host : null;
}

export interface AgentHooks {
  /** The device an agent token belongs to (null: no device, or not allowed). */
  device(token: string): string | null;
  /** A message for the agent: from a runner (`harnesses`, `agent-*`) or a studio (`history`). */
  message(client: LiveClient, msg: Record<string, unknown>): void;
  /** A studio on an allowed device reported its state; `before` is what it last reported (the song it had open then). */
  state(client: LiveClient, before: EditorState | null): void;
  /** A runner with the key, able to run the agent's jobs, said hello. */
  runner(client: LiveClient): void;
  /** A studio on an allowed device said hello (on connecting, and each time it says it again). */
  hello(client: LiveClient): void;
  /** A connection closed. */
  gone(client: LiveClient): void;
}

/** The messages of the agent's that the live channel hands to it. */
const AGENT_MESSAGES = new Set([
  'harnesses',
  'agent-queued',
  'agent-started',
  'agent-progress',
  'agent-session',
  'agent-done',
  'agent-failed',
  'agent-harness',
  'history',
]);

export type Answer = { ok: boolean; revision?: number; error?: string } & Record<string, unknown>;

/** What `request` answers when the studio doesn't in time. */
export const NO_ANSWER = 'The studio did not answer in time';
/** The answer of a studio whose connection closed (a reload, its network) before it answered. */
export const GONE = 'The studio went away before it answered';

interface Pending {
  resolve: (v: Answer) => void;
  timer: NodeJS.Timeout;
  /** Only the connection asked may answer. */
  client: Client;
  /** Answered GONE as soon as that connection closes (otherwise it waits for its timeout). */
  early: boolean;
}

interface Listener {
  notes: PlayedNote[];
  start: number;
  held: Map<number, PlayedNote>;
  /**
   * Only what these studios report they played (the agent listens to the studio that asked); null:
   * everything, from every studio and the network, as the holo command's listen hears it.
   */
  from: ((c: Client) => boolean) | null;
  /** Told after each note on or off it took in: how many are held, and how many it has. */
  heard: ((held: number, notes: number) => void) | null;
}

/** The links' part of the live channel (links.ts): who a link is, and what it offers. */
export interface LinkHooks {
  /** A link's hello: its token checked and its offer kept; or why it's refused. */
  hello(
    token: unknown,
    offer: unknown,
    missing?: unknown,
  ):
    | {
        ok: true;
        id: string;
        name: string;
        /** What it shares, those whose sharing was stopped here (`stopped`) left out. */
        offer: OfferedCreation[];
        stopped: string[];
        warnings: EngineWarning[];
      }
    | { ok: false; error: string };
  /** It offers anew (its pieces changed), and the creations whose folder isn't there any more (`missing`). */
  offer(id: string, offer: unknown, missing?: unknown): OfferedCreation[];
  /** Whether a link shares a creation (by its id) now. */
  shares(id: string, creation: string): boolean;
  /** What a link shares now. */
  shared(id: string): OfferedCreation[];
  /** A link connected or went (`warnings`: its creations pinned to an engine newer than the studio's). */
  presence(id: string, connected: boolean, name: string, warnings: EngineWarning[]): void;
}

/** What a link may say once it's linked: the answers to the jobs handed to it, and its offer. */
const LINK_MESSAGES = new Set([
  'offer',
  'ping',
  // (a plugin host's: what's installed on its computer, what its plugins say, its answers)
  'plugins',
  'plugin-event',
  'ack',
  'music-done',
  'music-failed',
  'piece',
  'piece-failed',
  'render-progress',
  'render-done',
  'render-failed',
]);

/** A link that says it's still there every few seconds and hasn't for this long is gone (its computer asleep, say). */
const LINK_QUIET_MS = 45_000;
/** How long a piece may take to come through a link (its recordings are uploaded first). */
const PIECE_MS = 10 * 60 * 1000;

/** What a studio asks a plugin host to play: its song, the plugins, and when it asked (an order). */
interface PluginAsk {
  project: unknown;
  instances: unknown[];
  at: number;
}

export interface LiveOptions {
  /** The runner key (agent/keys.ts); with none, no runner is handed the agent's jobs. */
  key?: string | null;
  /** Where the server's own notices go (a runner without the key, say). */
  log?: (line: string) => void;
  /**
   * How long a plugin host keeps a song's plugins loaded once no studio asks for them (ms): a page
   * reloaded asks again in time, and finds them still loaded.
   */
  keepPluginsMs?: number;
}

export class Live {
  private clients = new Set<Client>();
  private pending = new Map<string, Pending>();
  private listeners = new Set<Listener>();
  private counter = 0;
  private readonly key: string | null;
  private readonly log: (line: string) => void;
  private readonly keepPluginsMs: number;
  /** Notices already given (each once). */
  private told = new Set<string>();
  readonly renders = new Map<string, RenderJob>();
  /** The runner or link each render was handed to: only it may say how it goes. */
  private renderTo = new Map<string, Client>();
  /**
   * Sends a runner or a link is writing (`to`), and those waiting for theirs to connect (`to` null): a
   * link's wait for that link, the rest for a runner on this computer.
   */
  private music = new Map<
    string,
    { job: MusicJob; done: (r: MusicResult) => void; waits: (() => void) | undefined; to: Client | null }
  >();
  private musicWaiting: MusicJob[] = [];
  /** Pieces asked of links, until they come. */
  private pieces = new Map<
    string,
    { job: PieceJob; to: Client; done: (r: PieceResult) => void; timer: NodeJS.Timeout }
  >();
  /**
   * What a studio missed while it wasn't connected (a newer save of its song): asked when it joins or
   * opens another song, so a dropped connection never leaves it showing an old version.
   */
  latestRevision: (project: string) => number | null = () => null;
  /** The in-app agent (agent/jobs.ts), once it's set up. */
  agent: AgentHooks | null = null;
  /** What a keyed runner said of Tailscale on its computer (host-devices.ts), once that's set up. */
  hostTailnet: ((client: LiveClient, msg: Record<string, unknown>) => void) | null = null;
  /** The links (links.ts), once they're set up: until then a link's hello is refused. */
  links: LinkHooks | null = null;
  /** The sends waiting changed (one more, or some gone in): the studios' Songs say so. */
  waitingChanged: (() => void) | null = null;
  /** What a runner says of speech to text (speech.ts), and that one went. */
  speech: {
    message(client: LiveClient, msg: Record<string, unknown>): void;
    gone(client: LiveClient): void;
  } | null = null;

  constructor(options: LiveOptions = {}) {
    this.key = options.key ?? null;
    this.keepPluginsMs = options.keepPluginsMs ?? 2 * 60 * 1000;
    this.log = options.log ?? ((line) => console.warn(line));
  }

  attach(ws: WebSocket): void {
    const client: Client = { ws, role: 'remote', name: 'device', state: null, caughtUp: null, device: null };
    this.clients.add(client);
    ws.on('message', (raw: Buffer) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      this.onMessage(client, msg);
    });
    ws.on('close', () => {
      this.clients.delete(client);
      // what was asked of it and asked to hear at once that it went, hears it now
      for (const [id, p] of this.pending) {
        if (p.client !== client || !p.early) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve({ ok: false, error: GONE });
      }
      if (client.role === 'editor') this.toRemotes({ type: 'studio-gone', name: client.name });
      this.agent?.gone(client);
      this.speech?.gone(client);
      this.lost(client);
      // (a studio gone: what it asked plugin hosts to play stands no more)
      if (client.role === 'editor') for (const [host, asks] of this.asks) if (asks.delete(client)) this.playFor(host);
      // (a plugin host gone: its plugins play their renders in every studio; back, it's told again)
      if (client.role === 'link' && client.plugins) this.playing.delete(client.plugins.host.id);
      if (client.role === 'link' && client.plugins) this.toEditors({ type: 'plugin-hosts', hosts: this.linkedHosts() });
      this.broadcastPeers();
    });
  }

  private onMessage(client: Client, msg: Record<string, unknown>): void {
    // a link says only what its token allows: its offer, and the answers to its own jobs
    if (client.role === 'link' && !LINK_MESSAGES.has(String(msg.type))) return;
    switch (msg.type) {
      case 'hello':
        // a link is who its token says, or nothing: refused, and its connection closed
        if (msg.role === 'link') {
          this.linkHello(client, msg);
          break;
        }
        client.role =
          msg.role === 'editor' || msg.role === 'agent' || msg.role === 'runner'
            ? (msg.role as Client['role'])
            : 'remote';
        client.name = typeof msg.name === 'string' ? msg.name.slice(0, 80) : client.role;
        client.since = Date.now();
        if (client.role === 'runner') {
          client.caps = runnerCaps(msg.caps);
          client.key = this.keyed(msg.key);
          client.keyed = client.key === 'ok';
          client.offers = offers(msg.creations);
        } else client.keyed = false;
        // a studio on a device allowed to use the agent (each hello says it again, or it's no longer one)
        client.device =
          client.role === 'editor' && typeof msg.agentToken === 'string' && msg.agentToken.length <= 200
            ? (this.agent?.device(msg.agentToken) ?? null)
            : null;
        this.broadcastPeers();
        if (client.role === 'runner' && client.keyed && client.caps?.agent) this.agent?.runner(client);
        // sends that waited for a runner that writes private creations go to it now
        if (client.role === 'runner' && client.keyed && client.caps?.music) this.flushMusic(client);
        if (client.device) this.agent?.hello(client);
        // a studio arriving hears which plugin hosts are linked here
        if (client.role === 'editor') this.send(client, { type: 'plugin-hosts', hosts: this.linkedHosts() });
        // a remote arriving sees every open studio at once
        if (client.role === 'remote') {
          for (const c of this.clients) {
            if (c.role === 'editor' && c.state) this.send(client, { type: 'studio', name: c.name, state: c.state });
          }
        }
        break;
      case 'state':
        if (client.role === 'editor') {
          const before = client.state;
          client.state = { ...(msg.state as EditorState), updated: Date.now() };
          if (client.device) this.agent?.state(client, before);
          this.toRemotes({ type: 'studio', name: client.name, state: client.state });
          const project = client.state.project;
          if (project && client.caughtUp !== project) {
            client.caughtUp = project;
            const latest = this.latestRevision(project);
            if (latest !== null && latest > client.state.revision) {
              this.send(client, { type: 'saved', project, revision: latest });
            }
            // a render of this song under way (or just finished) carries on showing
            for (const job of this.renders.values()) {
              if (job.project === project && (job.finished === null || Date.now() - job.finished < 60_000)) {
                this.send(client, { type: 'render-status', job });
              }
            }
          }
        }
        break;
      case 'meters':
        if (client.role === 'editor') this.toRemotes({ type: 'meters', name: client.name, levels: msg.levels });
        break;
      case 'plugins':
        // (a studio's HO[LO] Engine and what's installed on its computer: the agent and holo reach them
        // through it; or a plugin host's, linked here, which plays its plugins for every studio)
        if (client.role === 'editor' || client.role === 'link') {
          const first = !client.plugins;
          client.plugins = studioPlugins(msg.plugins);
          if (client.role === 'link') this.toEditors({ type: 'plugin-hosts', hosts: this.linkedHosts() });
          // (a plugin host back: it plays what a studio asks of it still)
          if (client.role === 'link' && first && client.plugins) this.playFor(client.plugins.host.id);
        }
        break;
      case 'plugin-event': {
        // what a plugin host's plugin says (how it's doing, a new state to keep): the studio whose song it
        // plays hears it (one studio keeps a new state, not every one open)
        if (client.role !== 'link' || !client.plugins) break;
        const event = { type: 'plugin-event', host: client.plugins.host.id, event: msg.event };
        const to = this.syncedBy.get(client.plugins.host.id);
        if (to && this.clients.has(to)) this.send(to, event);
        else this.toEditors(event);
        break;
      }
      case 'plugin-sync': {
        // a studio's song's plugins that a plugin host plays: it loads and lets go of them to match (an
        // empty list: the studio asks nothing of it now)
        const host = typeof msg.host === 'string' ? msg.host : '';
        if (client.role !== 'editor' || !this.pluginHostLink(host)) break;
        const instances = Array.isArray(msg.instances) ? (msg.instances as unknown[]) : [];
        const asks = this.asks.get(host) ?? new Map<Client, PluginAsk>();
        this.asks.set(host, asks);
        if (instances.length) asks.set(client, { project: msg.project, instances, at: ++this.counter });
        else asks.delete(client);
        this.playFor(host);
        break;
      }
      case 'command': {
        // a remote's button or fader: to the studio it chose, or the one most recently active
        const name = typeof msg.studio === 'string' ? msg.studio : null;
        const target = (name && [...this.clients].find((c) => c.role === 'editor' && c.name === name)) || this.editor();
        if (!target) {
          this.send(client, { type: 'notice', text: 'No studio is open. Open HO[LO] on the computer first.' });
          break;
        }
        const { type: _t, studio: _s, ...command } = msg;
        this.send(target, { type: 'command', ...command, from: client.name });
        break;
      }
      case 'ack': {
        const p = this.pending.get(String(msg.id));
        if (p && p.client === client) {
          clearTimeout(p.timer);
          this.pending.delete(String(msg.id));
          const { type: _t, id: _i, ...rest } = msg;
          p.resolve({ ...rest, ok: msg.ok === true });
        }
        break;
      }
      case 'midi': {
        // a device on the network: every open studio hears it (and so does a listening AI, once)
        const data = Array.isArray(msg.data) ? (msg.data as number[]) : [];
        const playing = this.editor()?.state;
        this.recordPlayed([
          {
            status: data[0] ?? 0,
            d1: data[1] ?? 0,
            d2: data[2] ?? 0,
            tick: playing?.playing ? playing.tick : null,
            port: client.name,
          },
        ]);
        for (const c of this.clients) {
          if (c.role === 'editor' && c !== client) {
            this.send(c, { type: 'midi', port: `${client.name}`, data: msg.data, sent: msg.sent });
          }
        }
        break;
      }
      case 'offer': {
        if (client.role !== 'link' || !client.link) break;
        client.offer = { creations: list(msg.creations), missing: list(msg.missing) };
        this.reoffer(client.link);
        // (what waited for a creation it shares again goes to it)
        this.flushMusic(client);
        break;
      }
      case 'ping':
        if (client.role !== 'link') break;
        client.heard = Date.now();
        this.send(client, { type: 'pong' });
        break;
      case 'piece':
      case 'piece-failed': {
        const id = String(msg.id);
        const p = this.pieces.get(id);
        if (!p || p.to !== client) break;
        this.pieces.delete(id);
        clearTimeout(p.timer);
        if (msg.type === 'piece-failed' || typeof msg.text !== 'string' || typeof msg.sha !== 'string')
          p.done({ ok: false, error: String(msg.error ?? 'The piece couldn’t be read there') });
        else p.done({ ok: true, text: msg.text, sha: msg.sha, renamed: renames(msg.renamed) });
        break;
      }
      case 'music-done':
      case 'music-failed': {
        const id = String(msg.id);
        const m = this.music.get(id);
        // only the runner or link it was handed to answers it
        if (!m || m.to !== client) break;
        // a link whose folder for it is gone (moved, say): kept until it's back, never lost
        if (client.role === 'link' && msg.type === 'music-failed' && msg.reason === 'missing') {
          m.to = null;
          this.musicWaiting.push(m.job);
          m.waits?.();
          this.waitingChanged?.();
          break;
        }
        this.music.delete(id);
        if (msg.type === 'music-done')
          m.done({
            ok: true,
            path: String(msg.path ?? ''),
            sha: String(msg.sha ?? ''),
            commit: typeof msg.commit === 'string' ? msg.commit : null,
            ...(typeof msg.note === 'string' ? { note: msg.note } : {}),
            ...(msg.packs ? { packs: msg.packs } : {}),
            ...(typeof msg.removed === 'boolean' ? { removed: msg.removed } : {}),
          });
        else
          m.done({
            ok: false,
            reason: (['changed', 'leak', 'missing'].includes(String(msg.reason)) ? msg.reason : 'failed') as
              | 'changed'
              | 'leak'
              | 'missing'
              | 'failed',
            error: String(msg.error ?? 'The send failed'),
            current: typeof msg.current === 'string' ? msg.current : null,
          });
        break;
      }
      case 'render-progress':
      case 'render-done':
      case 'render-failed': {
        const job = this.renders.get(String(msg.id));
        // only the runner or link it was handed to says how it goes
        if (!job || this.renderTo.get(job.id) !== client) break;
        if (msg.type === 'render-progress') {
          job.state = 'running';
          job.lines = [...job.lines, String(msg.line ?? '')].slice(-12);
        } else {
          job.state = msg.type === 'render-done' ? 'done' : 'failed';
          job.finished = Date.now();
          if (msg.type === 'render-failed') job.error = String(msg.error ?? 'The render failed');
        }
        this.tell({ type: 'render-status', job }, job.project);
        break;
      }
      case 'host-tailnet-state':
        // only a runner with the key speaks for this computer
        if (client.role === 'runner' && client.keyed && client.caps?.tailnet) this.hostTailnet?.(client, msg);
        break;
      case 'speech-state':
      case 'speech-done':
      case 'speech-failed':
        // only a runner with the key speaks for this computer
        if (client.role === 'runner' && client.keyed && client.caps?.speech) this.speech?.message(client, msg);
        break;
      case 'played':
        // a studio reports what was played on its own device; notes from the network are counted below
        if (client.role === 'editor' && Array.isArray(msg.events)) this.recordPlayed(msg.events as unknown[], client);
        break;
      default:
        // (anything else goes unheard: an old runner's word on Scan's AI jobs, `job-*`, among it)
        if (typeof msg.type === 'string' && AGENT_MESSAGES.has(msg.type)) this.agent?.message(client, msg);
    }
  }

  /** What was played, for those listening: `from` is the studio that reported it (null: from the network). */
  private recordPlayed(events: unknown[], from: Client | null = null): void {
    if (!this.listeners.size) return;
    const told = new Set<Listener>();
    for (const e of events) {
      const ev = e as { status: number; d1: number; d2: number; tick: number | null; port: string };
      const kind = ev.status & 0xf0;
      for (const l of this.listeners) {
        if (l.from && (!from || !l.from(from))) continue;
        if (l.heard) told.add(l);
        const now = Date.now() - l.start;
        if (kind === 0x90 && ev.d2 > 0) {
          const note: PlayedNote = {
            tick: ev.tick,
            time: now,
            pitch: ev.d1,
            velocity: ev.d2,
            length: null,
            port: ev.port,
          };
          l.notes.push(note);
          l.held.set(ev.d1, note);
        } else if (kind === 0x80 || kind === 0x90) {
          const note = l.held.get(ev.d1);
          if (note) {
            note.length = now - note.time;
            l.held.delete(ev.d1);
          }
        }
      }
    }
    for (const l of told) l.heard?.(l.held.size, l.notes.length);
  }

  private send(c: Client, msg: unknown): void {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  /** Send one connection a message (the agent's: a runner its job, a studio its status). */
  sendTo(c: Client, msg: Record<string, unknown>): void {
    this.send(c, msg);
  }

  /** The studios open on an allowed device (its connections that said its token). */
  studiosOf(device: string): Client[] {
    return [...this.clients].filter((c) => c.role === 'editor' && c.device === device);
  }

  /** The device's studio with a song open (the most recently active one if several are), or null. */
  studioFor(device: string, project: string): Client | null {
    let best: Client | null = null;
    for (const c of this.studiosOf(device)) {
      if (c.state?.project !== project) continue;
      if (!best || (c.state?.updated ?? 0) > (best.state?.updated ?? 0)) best = c;
    }
    return best;
  }

  /** Tell the studios on allowed devices something (those `which` picks, or all). */
  toDevices(msg: Record<string, unknown>, which: (c: Client) => boolean = () => true): number {
    let n = 0;
    for (const c of this.clients) {
      if (c.role !== 'editor' || !c.device || !which(c)) continue;
      this.send(c, msg);
      n++;
    }
    return n;
  }

  /** A device was removed: its studios lose the agent at once, and hear so. */
  downgrade(device: string): void {
    for (const c of this.studiosOf(device)) {
      c.device = null;
      this.send(c, { type: 'agent-removed' });
    }
  }

  /** The open studios (every device's, allowed to use the agent or not). */
  studios(): Client[] {
    return [...this.clients].filter((c) => c.role === 'editor');
  }

  /**
   * Whether a runner is connected, whether one said the key, how they stand, and the computer of the
   * one that counts (a keyed one, else the first).
   */
  runners(): { connected: boolean; keyed: boolean; state: RunnerState; host: string | null } {
    const all = [...this.clients].filter((c) => c.role === 'runner');
    const one = all.find((c) => c.keyed) ?? all[0];
    const state: RunnerState = !one
      ? 'none'
      : one.keyed
        ? 'ready'
        : one.key === 'wrong'
          ? 'wrong-key'
          : one.caps?.agent
            ? 'no-key'
            : 'old';
    return { connected: !!one, keyed: !!one?.keyed, state, host: one ? runnerHost(one.name) : null };
  }

  /** Whether this is the runner key (what proves a program runs on this computer, as its owner). */
  isRunnerKey(given: unknown): boolean {
    return this.key !== null && typeof given === 'string' && given.length <= 256 && sameKey(given, this.key);
  }

  /** The runners the agent's jobs may go to: keyed ones that run them. */
  agentRunners(): Client[] {
    return this.keyedRunners().filter((c) => c.caps?.agent);
  }

  private broadcastPeers(): void {
    const peers = [...this.clients].map((c) => ({ role: c.role, name: c.name }));
    // (a link hears only what's for its own jobs)
    for (const c of this.clients) if (c.role !== 'agent' && c.role !== 'link') this.send(c, { type: 'peers', peers });
  }

  private toRemotes(msg: Record<string, unknown>): void {
    for (const c of this.clients) if (c.role === 'remote') this.send(c, msg);
  }

  /** The open studio's latest report (the most recently active one if several are open). */
  editor(project?: string): Client | null {
    let best: Client | null = null;
    for (const c of this.clients) {
      if (c.role !== 'editor') continue;
      if (project && c.state?.project !== project) continue;
      if (!best || (c.state?.updated ?? 0) > (best.state?.updated ?? 0)) best = c;
    }
    return best;
  }

  /** Every open studio with a song open (any, without one), the most recently active first. */
  editors(project?: string): Client[] {
    return [...this.clients]
      .filter((c) => c.role === 'editor' && (!project || c.state?.project === project))
      .sort((a, b) => (b.state?.updated ?? 0) - (a.state?.updated ?? 0));
  }

  /** The computers with installed plugins that open studios reach (their HO[LO] Engines), each once. */
  pluginHosts(): (StudioPlugins & { studio: string })[] {
    const seen = new Map<string, StudioPlugins & { studio: string; updated: number }>();
    for (const c of this.clients) {
      // (a studio's HO[LO] Engine, or a plugin host linked here: one that's both is listed once)
      if ((c.role !== 'editor' && c.role !== 'link') || !c.plugins) continue;
      const updated = c.role === 'link' ? Number.MAX_SAFE_INTEGER : (c.state?.updated ?? 0);
      const had = seen.get(c.plugins.host.id);
      if (!had || updated > had.updated) seen.set(c.plugins.host.id, { ...c.plugins, studio: c.name, updated });
    }
    return [...seen.values()].map(({ updated: _u, ...h }) => h);
  }

  /** The studio that last told each plugin host what to play: what its plugins say goes there. */
  private readonly syncedBy = new Map<string, Client>();
  /** What each studio asks each plugin host to play now (by host id), and when it asked. */
  private readonly asks = new Map<string, Map<Client, PluginAsk>>();
  /** What each plugin host was last told to play. */
  private readonly playing = new Map<string, PluginAsk>();
  /** Plugin hosts that no studio asks anything of: when they're told to let go of their plugins. */
  private readonly letGo = new Map<string, NodeJS.Timeout>();

  /**
   * A plugin host plays what the studio that asked most recently, and still asks, wants (one studio at
   * a time). With none asking any more, it lets go of its plugins a while later (a page reloaded asks
   * again in time): they don't stay loaded, and it counts as quiet for its updates.
   */
  private playFor(host: string): void {
    let best: [Client, PluginAsk] | null = null;
    for (const [c, a] of this.asks.get(host) ?? [])
      if (this.clients.has(c) && (!best || a.at > best[1].at)) best = [c, a];
    if (best) {
      const timer = this.letGo.get(host);
      if (timer) clearTimeout(timer);
      this.letGo.delete(host);
      this.syncedBy.set(host, best[0]);
      if (this.playing.get(host) === best[1]) return;
      this.playing.set(host, best[1]);
      const link = this.pluginHostLink(host);
      if (link) this.send(link, { type: 'plugin-sync', project: best[1].project, instances: best[1].instances });
      return;
    }
    if (!this.playing.has(host) || this.letGo.has(host)) return;
    const timer = setTimeout(() => {
      this.letGo.delete(host);
      this.playing.delete(host);
      this.syncedBy.delete(host);
      const link = this.pluginHostLink(host);
      if (link) this.send(link, { type: 'plugin-sync', project: null, instances: [] });
    }, this.keepPluginsMs);
    timer.unref?.();
    this.letGo.set(host, timer);
  }

  /** A plugin host linked here (HO[LO] Engine --serve), connected now, by its host id. */
  pluginHostLink(host: string): Client | null {
    for (const c of this.clients) if (c.role === 'link' && c.plugins?.host.id === host) return c;
    return null;
  }

  /** The plugin hosts linked here and connected: every studio can reach their plugins. */
  linkedHosts(): {
    id: string;
    name: string;
    platform: string;
    windows: boolean;
    net: boolean;
    plugins: InstalledPlugin[];
  }[] {
    // (with what each has installed: a studio's pickers offer them, wherever it is)
    return [...this.clients]
      .filter((c) => c.role === 'link' && c.plugins)
      .map((c) => ({
        ...(c.plugins as StudioPlugins).host,
        windows: (c.plugins as StudioPlugins).windows,
        net: !!(c.plugins as StudioPlugins).net,
        plugins: (c.plugins as StudioPlugins).plugins,
      }));
  }

  /**
   * A ticket for a studio's Engine to play a plugin host's plugins live: good once, for a minute, the
   * host told of it; where to reach it with it. Null: no such host here, or it doesn't play live.
   */
  netTicket(host: string, ticket: string): { urls: string[] } | null {
    const link = this.pluginHostLink(host);
    const net = link?.plugins?.net;
    if (!link || !net) return null;
    this.send(link, { type: 'net-ticket', ticket, expires: Date.now() + 60_000 });
    return { urls: net.addresses.map((a) => `ws://${a.includes(':') ? `[${a}]` : a}:${net.port}`) };
  }

  /** Every open studio (no answer expected). */
  toEditors(msg: Record<string, unknown>): void {
    for (const c of this.clients) if (c.role === 'editor') this.send(c, msg);
  }

  /** The open studio whose HO[LO] Engine is this host (the most recently active, if several), or the plugin host itself. */
  pluginStudio(host: string): Client | null {
    const linked = this.pluginHostLink(host);
    if (linked) return linked;
    let best: Client | null = null;
    for (const c of this.clients)
      if (
        c.role === 'editor' &&
        c.plugins?.host.id === host &&
        (!best || (c.state?.updated ?? 0) > (best.state?.updated ?? 0))
      )
        best = c;
    return best;
  }

  state(): { editor: boolean; state: EditorState | null; peers: { role: string; name: string }[] } {
    const e = this.editor();
    return {
      editor: e !== null,
      state: e?.state ?? null,
      peers: [...this.clients].map((c) => ({ role: c.role, name: c.name })),
    };
  }

  /**
   * Ask an open studio to do something and wait for its answer. With `early`, a studio whose
   * connection closes first (or has closed) answers GONE at once, not NO_ANSWER at the timeout.
   */
  request(editor: Client, msg: Record<string, unknown>, timeoutMs = 8000, early = false) {
    const id = `r${++this.counter}`;
    return new Promise<Answer>((resolve) => {
      if (early && editor.ws.readyState !== editor.ws.OPEN) {
        resolve({ ok: false, error: GONE });
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: NO_ANSWER });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer, client: editor, early });
      this.send(editor, { ...msg, id });
    });
  }

  /** Tell every open studio something (no answer expected). */
  tell(msg: Record<string, unknown>, project?: string): number {
    let n = 0;
    for (const c of this.clients) {
      if (c.role !== 'editor' || (project && c.state?.project !== project)) continue;
      this.send(c, msg);
      n++;
    }
    return n;
  }

  /** Notes from a network MIDI device (an iPhone's keyboard, a Mac): every open studio hears them. */
  networkMidi(from: string, data: number[]): void {
    const playing = this.editor()?.state;
    const port = `${from} (network)`;
    this.recordPlayed([
      { status: data[0] ?? 0, d1: data[1] ?? 0, d2: data[2] ?? 0, tick: playing?.playing ? playing.tick : null, port },
    ]);
    for (const c of this.clients) if (c.role === 'editor') this.send(c, { type: 'midi', port, data, sent: Date.now() });
  }

  /**
   * Whether a runner's hello carries the runner key. One without it still renders; the server says
   * once why it gets no agent jobs.
   */
  private keyed(given: unknown): 'ok' | 'missing' | 'wrong' {
    if (this.isRunnerKey(given)) return 'ok';
    const missing = given === undefined || given === null || given === '';
    this.tellOnce(
      missing
        ? 'A runner without the key connected: restart it with the current HO[LO] to use the agent'
        : 'A runner with the wrong key connected: it reads runner.key in HO[LO]’s data folder (or HOLO_RUNNER_KEY), so check its HOLO_DATA_DIR',
    );
    return missing ? 'missing' : 'wrong';
  }

  private tellOnce(line: string): void {
    if (this.told.has(line)) return;
    this.told.add(line);
    this.log(line);
  }

  /** The runners that may be handed the agent's jobs. */
  keyedRunners(): Client[] {
    return [...this.clients].filter((c) => c.role === 'runner' && c.keyed);
  }

  /** The runner that reads and drives Tailscale on this computer (keyed, and able to), if one is connected. */
  tailnetRunner(): Client | null {
    return this.keyedRunners().find((c) => c.caps?.tailnet) ?? null;
  }

  /** The runner that sets up speech to text and runs it on this computer (keyed, and able to), if one is connected. */
  speechRunner(): Client | null {
    return this.keyedRunners().find((c) => c.caps?.speech) ?? null;
  }

  /** Whether a creation runner is connected (only it can run a creation's renderer). */
  runner(): boolean {
    return [...this.clients].some((c) => c.role === 'runner');
  }

  /** The connections of a link, the newest first. */
  private linkClients(id: string): Client[] {
    return [...this.clients]
      .filter((c) => c.role === 'link' && c.link === id)
      .reverse()
      .sort((a, b) => (b.since ?? 0) - (a.since ?? 0));
  }

  /** The newest connection of a link, if it's connected (`creation`: of those that share it). */
  linkClient(id: string, creation?: string | null): Client | null {
    const all = this.linkClients(id);
    return (creation ? all.find((c) => c.offers?.some((o) => o.id === creation)) : all[0]) ?? null;
  }

  /**
   * What a link shares now, by all its connections together: a computer that has it running twice (one in
   * the background, one in a terminal) shares what either does, neither taking the other's away.
   */
  private linkOffer(id: string): { creations: unknown[]; missing: unknown[] } {
    const all = this.linkClients(id).map((c) => c.offer);
    // (each once, as the newest says it)
    const creations = new Map<unknown, unknown>();
    for (const c of all.flatMap((o) => o?.creations ?? [])) {
      const key = (c as { id?: unknown } | null)?.id;
      if (!creations.has(key)) creations.set(key, c);
    }
    return { creations: [...creations.values()], missing: all.flatMap((o) => o?.missing ?? []) };
  }

  /** A link's offer changed: kept as it is now, and each of its connections known by what it shares itself. */
  private reoffer(id: string): void {
    const { creations, missing } = this.linkOffer(id);
    const shared = this.links?.offer(id, creations, missing) ?? [];
    for (const c of this.linkClients(id)) c.offers = offersOf(c, shared);
  }

  private quietLinks: NodeJS.Timeout | null = null;
  /** Links that say they're still there, and stopped: let go, so their experiences aren't said to be connected. */
  private watchLinks(): void {
    this.quietLinks ??= setInterval(() => this.dropQuiet(), LINK_QUIET_MS / 3);
    this.quietLinks.unref();
  }

  /** (`now`: a test's clock) */
  dropQuiet(now = Date.now()): void {
    const all = [...this.clients].filter((c) => c.heard !== undefined);
    for (const c of all) if (now - (c.heard ?? now) > LINK_QUIET_MS) c.ws.terminate();
    if (all.length || !this.quietLinks) return;
    clearInterval(this.quietLinks);
    this.quietLinks = null;
  }

  /** Whether a link is connected in a way that comes back by itself. */
  linkStays(id: string): boolean {
    return this.linkClients(id).some((c) => c.stays);
  }

  /** Whether a link is connected. */
  linkConnected(id: string): boolean {
    return this.linkClient(id) !== null;
  }

  /**
   * The runner on this computer for a creation on its disk (of those `ok` allows): one that says it has
   * the creation (by id, else by name), else the first (a runner from before runners said which they have).
   */
  private runnerFor(creation: { id: string | null; name: string }, ok: (c: Client) => boolean): Client | null {
    const all = [...this.clients].filter((c) => c.role === 'runner' && ok(c));
    const has = (c: Client) =>
      c.offers?.some((o) => (creation.id && o.id ? o.id === creation.id : o.name === creation.name)) ?? false;
    return all.find(has) ?? all.find((c) => !c.offers?.length) ?? all[0] ?? null;
  }

  /** Whether a link shares a creation now: one whose sharing stopped is handed nothing. */
  private sharing(link: string, creation: string | null): boolean {
    return !!creation && (this.links?.shares(link, creation) ?? false);
  }

  /** Where a send goes: the link it names, else a keyed runner here that writes creations. */
  private musicTarget(job: MusicJob): Client | null {
    if (job.link) return this.sharing(job.link, job.creationId) ? this.linkClient(job.link, job.creationId) : null;
    return this.runnerFor({ id: job.creationId, name: job.creation }, (c) => !!c.keyed && !!c.caps?.music);
  }

  /**
   * Hands a send to the link that offers its creation, or (on this computer's disk) to the runner here.
   * `done` is told the result whenever it comes; the answer is 'sent' (it has it) or 'waiting' (it isn't
   * connected: the send goes to it as soon as it is). `waits` is told when one handed over waits after
   * all: its creation's folder went away before it was written.
   */
  musicSend(job: MusicJob, done: (r: MusicResult) => void, waits?: () => void): 'sent' | 'waiting' {
    // a newer send of the same piece takes the place of one still waiting
    const replaced = this.musicWaiting.filter((w) => w.project === job.project && w.piece === job.piece);
    this.musicWaiting = this.musicWaiting.filter((w) => !replaced.includes(w));
    for (const w of replaced) this.music.delete(w.id);
    const to = this.musicTarget(job);
    this.music.set(job.id, { job, done, waits, to });
    if (!to) {
      this.musicWaiting.push(job);
      this.waitingChanged?.();
      return 'waiting';
    }
    this.handMusic(to, job);
    return 'sent';
  }

  /**
   * A send (or a piece taken out) handed to the runner or link that does it; a piece to take out, to one
   * from before that could, fails at once with why (it would never answer).
   */
  private handMusic(to: Client, job: MusicJob): void {
    if (job.remove && !(to.role === 'link' ? to.removes : to.caps?.musicRemove)) {
      const m = this.music.get(job.id);
      this.music.delete(job.id);
      m?.done({
        ok: false,
        reason: 'failed',
        error: `The ${to.role === 'link' ? 'holo link' : 'holo runner'} on ${to.name} is from an older HO[LO], which can't take ${job.piece} out: update HO[LO] there, or take it out there with holo experience remove ${job.piece} --confirm`,
      });
      return;
    }
    this.send(to, { type: job.remove ? 'music-remove' : 'music-send', ...job });
  }

  /** How many sends wait for a runner or a link (`link`: for that link only). */
  musicWaitingCount(link?: string): number {
    return link === undefined ? this.musicWaiting.length : this.musicWaiting.filter((j) => j.link === link).length;
  }

  /** The sends waiting now (not the pieces to take out): the song, and the link it waits for (null: a runner). */
  musicWaitingFor(): { project: string; creation: string | null; link: string | null }[] {
    return this.musicWaiting
      .filter((j) => !j.remove)
      .map((j) => ({ project: j.project, creation: j.creationId, link: j.link }));
  }

  /**
   * What waited for this runner or link goes to it now, oldest first. A link takes what waited for the
   * creations it shares, those another computer had shared before too (moved to this one since).
   */
  private flushMusic(to: Client): void {
    const link = to.role === 'link' ? to.link : undefined;
    const mine = (job: MusicJob) =>
      to.role === 'link'
        ? !!link &&
          job.link !== null &&
          this.sharing(link, job.creationId) &&
          !!to.offers?.some((o) => o.id === job.creationId) &&
          (job.link === link || !this.sharing(job.link, job.creationId))
        : job.link === null;
    const waiting = this.musicWaiting.filter(mine);
    if (!waiting.length) return;
    this.musicWaiting = this.musicWaiting.filter((j) => !mine(j));
    for (const job of waiting) {
      const m = this.music.get(job.id);
      if (!m) continue;
      if (link) job.link = link;
      m.to = to;
      this.handMusic(to, job);
    }
    this.waitingChanged?.();
  }

  /**
   * A link's creations changed in the studio (one's sharing stopped, or shared again): it's told which
   * are stopped, so it leaves them alone, and what waited for one shared again goes to it.
   */
  linkSharing(id: string, stopped: string[]): void {
    for (const to of this.linkClients(id)) {
      this.send(to, { type: 'sharing', stopped });
      to.offers = offersOf(to, this.links?.shared(id) ?? []);
      this.flushMusic(to);
    }
  }

  /**
   * Hand a render to the link that offers its creation (`link`), or to a runner here; the studio hears
   * how it goes. False when neither is connected.
   */
  render(job: RenderJob, link: string | null = null): boolean {
    const to = link
      ? this.linkClient(link, job.creationId)
      : this.runnerFor({ id: job.creationId ?? null, name: job.creation }, () => true);
    if (!to) return false;
    this.renders.set(job.id, job);
    this.renderTo.set(job.id, to);
    // keep the last few
    for (const id of [...this.renders.keys()].slice(0, -20)) {
      this.renders.delete(id);
      this.renderTo.delete(id);
    }
    this.send(to, {
      type: 'render',
      id: job.id,
      creation: job.creation,
      ...(job.creationId ? { creationId: job.creationId } : {}),
      piece: job.piece,
      project: job.project,
    });
    this.tell({ type: 'render-status', job }, job.project);
    return true;
  }

  /**
   * Ask the link that offers a creation for one of its pieces: its file, once its recordings are
   * uploaded into the song it becomes. Answered when they come, or with why not (the link isn't
   * connected, went away, or took too long).
   */
  pieceGet(job: PieceJob, link: string): Promise<PieceResult> {
    const to = this.linkClient(link, job.creationId);
    if (!to) return Promise.resolve({ ok: false, error: 'not connected' });
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.pieces.delete(job.id);
        done({ ok: false, error: 'It took too long to come' });
      }, PIECE_MS);
      this.pieces.set(job.id, { job, to, done, timer });
      this.send(to, { type: 'piece-get', ...job });
    });
  }

  /** Whether a link is bringing a piece into this song now (its recordings may be uploaded before the song is). */
  receiving(project: string): boolean {
    for (const p of this.pieces.values()) if (p.job.project === project) return true;
    return false;
  }

  /** A link was unlinked: its connections are told and closed, and what waited for it fails. */
  dropLink(id: string): void {
    // what waited for it, or was handed to it, fails (and isn't waited for again when it closes)
    this.musicWaiting = this.musicWaiting.filter((j) => j.link !== id);
    for (const [jobId, m] of this.music) {
      if (m.job.link !== id) continue;
      this.music.delete(jobId);
      m.done({
        ok: false,
        reason: 'missing',
        error: m.job.remove
          ? `Its link was removed, so ${m.job.piece} wasn’t taken out`
          : 'Its link was removed, so the song wasn’t sent',
      });
    }
    for (const c of [...this.clients]) {
      if (c.role !== 'link' || c.link !== id) continue;
      this.send(c, { type: 'link-removed' });
      c.ws.close(4403, 'Unlinked');
    }
  }

  /** A link's hello: refused (and closed) unless its token is one this HO[LO] gave. */
  private linkHello(client: Client, msg: Record<string, unknown>): void {
    const r = this.links?.hello(msg.token, msg.creations, msg.missing) ?? {
      ok: false as const,
      error: 'Links aren’t set up here',
    };
    if (!r.ok) {
      this.send(client, { type: 'link-refused', error: r.error });
      client.ws.close(4401, 'Not linked');
      return;
    }
    client.role = 'link';
    client.link = r.id;
    client.name = r.name;
    client.keyed = false;
    client.removes =
      typeof msg.caps === 'object' && msg.caps !== null && (msg.caps as Record<string, unknown>).musicRemove === true;
    client.since = Date.now();
    client.offer = { creations: list(msg.creations), missing: list(msg.missing) };
    const caps = (typeof msg.caps === 'object' && msg.caps !== null ? msg.caps : {}) as Record<string, unknown>;
    client.stays = caps.stays === true;
    if (caps.ping === true) {
      client.heard = Date.now();
      this.watchLinks();
    }
    // (with what its other connection shares, when it has one)
    if (this.linkClients(r.id).length > 1) this.reoffer(r.id);
    else client.offers = r.offer.map((c) => ({ id: c.id, name: c.name }));
    this.send(client, {
      type: 'link-ok',
      link: r.id,
      name: r.name,
      warnings: r.warnings,
      stopped: r.stopped,
      // (it may say it's still there, and count on an answer)
      pings: true,
    });
    this.links?.presence(r.id, true, r.name, r.warnings);
    this.broadcastPeers();
    // what waited for it goes to it now
    this.flushMusic(client);
  }

  /** A runner or link went: what it was writing waits for it again; a piece or render it had fails. */
  private lost(client: Client): void {
    if (client.role !== 'runner' && client.role !== 'link') return;
    for (const m of this.music.values()) {
      if (m.to !== client) continue;
      m.to = null;
      this.musicWaiting.push(m.job);
      this.waitingChanged?.();
    }
    // (another connection of it, or another runner here, may be there already: it has them now)
    const other =
      client.role === 'link' && client.link
        ? this.linkClient(client.link)
        : (this.keyedRunners().find((c) => c.caps?.music) ?? null);
    if (other) this.flushMusic(other);
    for (const [id, p] of this.pieces) {
      if (p.to !== client) continue;
      this.pieces.delete(id);
      clearTimeout(p.timer);
      p.done({ ok: false, error: 'It went away before the piece came' });
    }
    for (const [id, to] of this.renderTo) {
      const job = this.renders.get(id);
      if (to !== client || !job || job.finished !== null) continue;
      job.state = 'failed';
      job.finished = Date.now();
      job.error = 'The computer rendering it went away';
      this.tell({ type: 'render-status', job }, job.project);
    }
    if (client.role !== 'link' || !client.link) return;
    if (!this.linkConnected(client.link)) this.links?.presence(client.link, false, client.name, []);
    // (still connected some other way: what that one shares)
    else this.reoffer(client.link);
  }

  /**
   * Collect what some studios report they play (those `from` picks), until the returned function is
   * called: it gives the notes. `heard` is told after each note on or off (the agent's listening ends
   * on a quiet spell). Nothing is told to the studios: the agent says so itself.
   */
  collect(from: (c: Client) => boolean, heard: (held: number, notes: number) => void): () => PlayedNote[] {
    const l: Listener = { notes: [], start: Date.now(), held: new Map(), from, heard };
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
      return l.notes;
    };
  }

  /** Collect what is played in the studio for a while. */
  async listen(ms: number): Promise<PlayedNote[]> {
    const l: Listener = { notes: [], start: Date.now(), held: new Map(), from: null, heard: null };
    this.listeners.add(l);
    this.tell({ type: 'listening', ms });
    await new Promise((r) => setTimeout(r, ms));
    this.listeners.delete(l);
    return l.notes;
  }
}

/** The creations a runner says it has: their ids and names (at most 200). */
function offers(v: unknown): { id: string | null; name: string }[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: { id: string | null; name: string }[] = [];
  for (const c of v.slice(0, 200)) {
    if (typeof c !== 'object' || c === null) continue;
    const { id, name } = c as Record<string, unknown>;
    if (typeof name !== 'string' || name.length > 64) continue;
    out.push({ id: typeof id === 'string' && id.length <= 64 ? id : null, name });
  }
  return out;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Of what a link shares (stopped ones left out), what this connection of it does. */
const offersOf = (c: Client, shared: readonly OfferedCreation[]) =>
  shared
    .filter((s) => c.offer?.creations.some((o) => (o as { id?: unknown } | null)?.id === s.id))
    .map((s) => ({ id: s.id, name: s.name }));

/** The recordings a link had to give new ids (theirs were taken here by others): old id to new. */
function renames(v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null) return {};
  const out: Record<string, string> = {};
  for (const [from, to] of Object.entries(v as Record<string, unknown>))
    if (/^aud_[a-z0-9]+$/.test(from) && typeof to === 'string' && /^aud_[a-z0-9]+$/.test(to)) out[from] = to;
  return out;
}

/** A runner's word on what it can do, checked (anything else it says, an old runner's `ai`, is left out). */
function runnerCaps(v: unknown): RunnerCaps {
  const caps = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  return {
    render: caps.render !== false,
    agent: caps.agent === true,
    tailnet: caps.tailnet === true,
    tailnetLogin: caps.tailnet === true && caps.tailnetLogin === true,
    keys: caps.agent === true && caps.keys === true,
    keyRuns: caps.agent === true && caps.keys === true && caps.keyRuns === true,
    speech: caps.speech === true,
    speechKeys: caps.speech === true && caps.speechKeys === true,
    music: caps.music === true,
    musicRemove: caps.music === true && caps.musicRemove === true,
  };
}
