/**
 * The live channel: the open studio (the "editor"), remotes (a phone by the instruments, running
 * HO[LO] Remote) and the AI's command line all meet here. The editor reports what it's doing
 * (playhead, tracks, selection), and remotes see it as it changes, with the studio's levels; the AI's
 * changes are sent to the editor, which applies them as undoable steps and saves; a remote's commands
 * (play, record, faders…) and the notes it plays go straight to the studio it controls.
 */
import type { WebSocket } from 'ws';
import { sameKey } from './agent/keys.ts';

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
 * A song sent into a private creation: written by a runner on the creation's own computer (the
 * server writes nothing into a private project), checked there against the piece's file as the song
 * last had it (`base`; null: write regardless), and committed in its .holo/.
 */
export interface MusicJob {
  id: string;
  project: string;
  creation: string;
  creationId: string | null;
  piece: string;
  base: string | null;
  /** The packs the studio pins, and where its packs' maps are, for the runner to pin the ones the song plays. */
  studioPacks?: Record<string, string>;
  mapsDir?: string | null;
}

export type MusicResult =
  | { ok: true; path: string; sha: string; commit: string | null; note?: string; packs?: unknown }
  | { ok: false; reason: 'changed' | 'leak' | 'missing' | 'failed'; error: string; current?: string | null };

/**
 * A creation rendering a piece itself, on the host, through the creation runner (`pnpm runner`): the
 * game's own sound of the song as it is in the studio, brought back as an audio track.
 */
export interface RenderJob {
  id: string;
  project: string;
  creation: string;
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
}

export interface LiveClient {
  ws: WebSocket;
  role: 'editor' | 'remote' | 'agent' | 'runner';
  caps?: RunnerCaps;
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
}
type Client = LiveClient;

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

export interface LiveOptions {
  /** The runner key (agent/keys.ts); with none, no runner is handed the agent's jobs. */
  key?: string | null;
  /** Where the server's own notices go (a runner without the key, say). */
  log?: (line: string) => void;
}

export class Live {
  private clients = new Set<Client>();
  private pending = new Map<string, Pending>();
  private listeners = new Set<Listener>();
  private counter = 0;
  private readonly key: string | null;
  private readonly log: (line: string) => void;
  /** Notices already given (each once). */
  private told = new Set<string>();
  readonly renders = new Map<string, RenderJob>();
  /** Sends into private creations a runner is writing, and those waiting for one to connect. */
  private music = new Map<string, { job: MusicJob; done: (r: MusicResult) => void }>();
  private musicWaiting: MusicJob[] = [];
  /**
   * What a studio missed while it wasn't connected (a newer save of its song): asked when it joins or
   * opens another song, so a dropped connection never leaves it showing an old version.
   */
  latestRevision: (project: string) => number | null = () => null;
  /** The in-app agent (agent/jobs.ts), once it's set up. */
  agent: AgentHooks | null = null;
  /** What a keyed runner said of Tailscale on its computer (host-devices.ts), once that's set up. */
  hostTailnet: ((client: LiveClient, msg: Record<string, unknown>) => void) | null = null;
  /** What a runner says of speech to text (speech.ts), and that one went. */
  speech: {
    message(client: LiveClient, msg: Record<string, unknown>): void;
    gone(client: LiveClient): void;
  } | null = null;

  constructor(options: LiveOptions = {}) {
    this.key = options.key ?? null;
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
      this.broadcastPeers();
    });
  }

  private onMessage(client: Client, msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'hello':
        client.role =
          msg.role === 'editor' || msg.role === 'agent' || msg.role === 'runner'
            ? (msg.role as Client['role'])
            : 'remote';
        client.name = typeof msg.name === 'string' ? msg.name.slice(0, 80) : client.role;
        if (client.role === 'runner') {
          client.caps = runnerCaps(msg.caps);
          client.key = this.keyed(msg.key);
          client.keyed = client.key === 'ok';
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
      case 'music-done':
      case 'music-failed': {
        if (client.role !== 'runner' || !client.keyed) break;
        const id = String(msg.id);
        const m = this.music.get(id);
        if (!m) break;
        this.music.delete(id);
        if (msg.type === 'music-done')
          m.done({
            ok: true,
            path: String(msg.path ?? ''),
            sha: String(msg.sha ?? ''),
            commit: typeof msg.commit === 'string' ? msg.commit : null,
            ...(typeof msg.note === 'string' ? { note: msg.note } : {}),
            ...(msg.packs ? { packs: msg.packs } : {}),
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
        if (client.role !== 'runner') break;
        const job = this.renders.get(String(msg.id));
        if (!job) break;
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
    for (const c of this.clients) if (c.role !== 'agent') this.send(c, { type: 'peers', peers });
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

  /** A keyed runner that writes private creations, if one is connected. */
  private musicRunner(): Client | null {
    return this.keyedRunners().find((c) => c.caps?.music) ?? null;
  }

  /**
   * Hands a send into a private creation to the runner on its computer. `done` is told the result
   * whenever it comes; the answer is 'sent' (the runner has it) or 'waiting' (none is connected: it
   * goes to the next one that connects).
   */
  musicSend(job: MusicJob, done: (r: MusicResult) => void): 'sent' | 'waiting' {
    // a newer send of the same piece takes the place of one still waiting
    this.musicWaiting = this.musicWaiting.filter((w) => !(w.project === job.project && w.piece === job.piece));
    this.music.set(job.id, { job, done });
    const runner = this.musicRunner();
    if (!runner) {
      this.musicWaiting.push(job);
      return 'waiting';
    }
    this.send(runner, { type: 'music-send', ...job });
    return 'sent';
  }

  /** How many sends wait for a runner. */
  musicWaitingCount(): number {
    return this.musicWaiting.length;
  }

  private flushMusic(runner: Client): void {
    const waiting = this.musicWaiting;
    this.musicWaiting = [];
    for (const job of waiting) if (this.music.has(job.id)) this.send(runner, { type: 'music-send', ...job });
  }

  /** Hand a render to the runner; the studio hears how it goes. */
  render(job: RenderJob): boolean {
    const runner = [...this.clients].find((c) => c.role === 'runner');
    if (!runner) return false;
    this.renders.set(job.id, job);
    // keep the last few
    for (const id of [...this.renders.keys()].slice(0, -20)) this.renders.delete(id);
    this.send(runner, { type: 'render', id: job.id, creation: job.creation, piece: job.piece, project: job.project });
    this.tell({ type: 'render-status', job }, job.project);
    return true;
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
  };
}
