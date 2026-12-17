/**
 * Installed plugins, as the studio keeps them: the ones on this computer (HO[LO] Engine's catalog),
 * which of the song's play here, how each is doing, and their saved states.
 *
 * - **What plays here**: a song's installed plugin plays where its host is this computer's Engine
 *   and the Engine has it (`plays`); elsewhere `performed()` plays its track's render.
 * - **Keeping the Engine in step**: every change to the song sends HO[LO] Engine the instances it
 *   plays (`sync`), each with its saved state when the Engine doesn't have it yet (an undo sends the
 *   state before). A state is fetched from the host once and kept here by its file.
 * - **Keeping its sound**: when a plugin's state changes (an edit in its window, a sound picked), the
 *   Engine sends it; it's kept with the song as a new file (plugin-states on the host) and the song
 *   points at it, one undo step.
 */
import type { CatalogEntry, HostedInstanceSpec, HostedOp, HostedParam, PluginHostInfo } from '@holo/engine/companion';
import {
  decodeState,
  encodeState,
  type HostedPlugin,
  hostedPlugins,
  instrumentKey,
  newId,
  type Op,
  type PlaysHosted,
  type Plugin,
  type PluginIdentity,
  type PluginInstrument,
  type Project,
} from '@holo/session';
import { companion, type HostedFromEngine } from './companion.ts';

export interface HostedStatus {
  status: 'loading' | 'ready' | 'crashed' | 'missing' | 'error';
  error?: string;
  latency?: number;
  editor?: boolean;
  params?: HostedParam[];
  /** Its own window is open. */
  window?: boolean;
}

/** A plugin as a computer offers it: who it is, and its outputs (a plugin host says no more than that). */
export type PluginEntry = Pick<CatalogEntry, 'format' | 'uid' | 'name' | 'vendor' | 'version' | 'kind'> & {
  category?: string;
  caps?: Pick<CatalogEntry['caps'], 'outs'>;
};

/**
 * The stereo pairs of a plugin's outputs this computer's HO[LO] Engine hears from a plugin host played
 * live (NetLink's channels a plugin: NET_CH in apps/companion/src/plugins/net.ts).
 */
export const NET_PAIRS = 8;

/** A computer whose installed plugins a song can use: this one (its Engine), or a plugin host. */
export interface PluginComputer {
  id: string;
  name: string;
  /** This computer's own HO[LO] Engine. */
  here: boolean;
}

/** The installed plugins of a kind on one computer, as the pickers offer them. */
export interface OfferedPlugins {
  computer: PluginComputer;
  plugins: PluginEntry[];
}

export interface HostedSnapshot {
  /** This computer as a plugin host (null: no Engine, or one from before installed plugins). */
  host: PluginHostInfo | null;
  catalog: CatalogEntry[];
  blocked: { format: string; file: string; reason: string; when: number }[];
  scanning: boolean;
  formats: string[];
  windows: boolean;
  folders: Record<string, string[]>;
  /** Whether the catalog has come (until it has, a plugin isn't taken for missing). */
  known: boolean;
  status: Record<string, HostedStatus>;
  /** Plugin hosts linked to this HO[LO] and connected (HO[LO] Engine --serve elsewhere): by id, with what they have installed. */
  remote: Record<string, { name: string; windows: boolean; net?: boolean; plugins: PluginEntry[] }>;
  /** Those this computer's HO[LO] Engine plays live (NetLink): how far behind what's played live is heard. */
  live: Record<string, { leadMs: number }>;
}

const EMPTY: HostedSnapshot = {
  host: null,
  catalog: [],
  blocked: [],
  scanning: false,
  formats: [],
  windows: false,
  folders: {},
  known: false,
  status: {},
  remote: {},
  live: {},
};

/** A state as kept: the plugin's own bytes and the parameters to set again after them. */
interface KeptState {
  state: Uint8Array;
  params: number[];
}

/** A plugin of the catalog, as a song names it. */
export function identityOf(e: PluginEntry): PluginIdentity {
  return { format: e.format, uid: e.uid, name: e.name, vendor: e.vendor, version: e.version, kind: e.kind };
}

/** A plugin host's list of what it has installed, as the server passes it on: what isn't one is left out. */
function pluginEntries(v: unknown): PluginEntry[] {
  if (!Array.isArray(v)) return [];
  const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '');
  return v.flatMap((x) => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Record<string, unknown>;
    const e = {
      format: str(o, 'format'),
      uid: str(o, 'uid'),
      name: str(o, 'name'),
      vendor: str(o, 'vendor'),
      version: str(o, 'version'),
      kind: str(o, 'kind') as PluginEntry['kind'],
      ...(typeof o.category === 'string' ? { category: o.category } : {}),
      ...(outsOf(o.caps) ? { caps: { outs: outsOf(o.caps) as CatalogEntry['caps']['outs'] } } : {}),
    };
    return e.format && e.uid && e.name && e.kind ? [e] : [];
  });
}

/** A plugin's outputs as a plugin host says them (null: it didn't say). */
function outsOf(v: unknown): CatalogEntry['caps']['outs'] | null {
  const outs = (v as { outs?: unknown } | null)?.outs;
  if (!Array.isArray(outs)) return null;
  return outs.flatMap((x) => {
    const b = x as { name?: unknown; channels?: unknown; main?: unknown } | null;
    const channels = Number(b?.channels);
    return Number.isInteger(channels) && channels > 0
      ? [{ name: typeof b?.name === 'string' ? b.name : '', channels, ...(b?.main === true ? { main: true } : {}) }]
      : [];
  });
}

/** A format's name as people know it. */
export function formatName(format: string): string {
  return (
    ({ vst3: 'VST3', clap: 'CLAP', au: 'Audio Unit', lv2: 'LV2', vst2: 'VST2' } as Record<string, string>)[format] ??
    format.toUpperCase()
  );
}

/** One thing asked of a plugin on a plugin host, through the server (installed-plugins.ts). */
async function askRemote(
  host: string,
  key: string,
  op: HostedOp,
  args?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetch('/api/plugins/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ host, key, op, args: args ?? {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: Record<string, unknown>; error?: string };
  if (!res.ok) throw new Error(body.error ?? `The plugin host didn’t answer (${res.status})`);
  return body.result ?? {};
}

/** An instance as HO[LO] Engine is told of it (its state added by the caller). */
function specOf(key: string, h: HostedPlugin): HostedInstanceSpec {
  return {
    key,
    format: h.plugin.format,
    uid: h.plugin.uid,
    name: h.plugin.name,
    vendor: h.plugin.vendor,
    version: h.plugin.version,
    kind: h.plugin.kind,
    ...(h.outputs?.length ? { outs: 1 + Math.max(...h.outputs.map((o) => o.pair)) } : {}),
  };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

class HostedStudio {
  private snap: HostedSnapshot = EMPTY;
  private listeners = new Set<() => void>();
  /** States fetched from the host, by file. */
  private kept = new Map<string, KeptState | Promise<KeptState | null>>();
  /** The state's sha256 the Engine has for each instance (what it sent, or what it was sent). */
  private engineSha = new Map<string, string>();
  private sent = new Set<string>();
  private song: Project | null = null;
  /** Says the song has changed itself (a state kept): the studio applies it as one step. */
  apply: ((ops: Op[], label: string) => void) | null = null;
  /** Tells the engine to play the song again (what plays here changed). */
  replay: (() => void) | null = null;
  /** Hands moved in a plugin's own window ([index, value]…), for a lane being written. */
  onEdits: ((key: string, edits: number[]) => void) | null = null;
  /** Says something on the live channel (live.ts): to a plugin host, through the server. */
  sendLive: ((msg: Record<string, unknown>) => void) | null = null;
  /** What each plugin host was last told the song plays there (sent again only when it changes). */
  private remoteSent = new Map<string, string>();

  constructor() {
    companion.onhosted = (msg) => this.heard(msg);
    companion.onnet = (msg) => this.netSaid(msg);
    companion.subscribe(() => {
      const host = companion.snapshot().host;
      if (host?.id !== this.snap.host?.id) {
        this.set({ host, ...(host ? {} : { catalog: [], known: false, status: {} }) });
        this.engineSha.clear();
        this.sent.clear();
        this.replan();
        this.replay?.();
      }
    });
  }

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  readonly snapshot = (): HostedSnapshot => this.snap;

  private set(patch: Partial<HostedSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  /**
   * Whether this device plays an installed plugin: HO[LO] Engine here has it, or plays it live on a
   * plugin host linked here (a new function whenever the answer may change).
   */
  plays: PlaysHosted = this.makePlays();
  private makePlays(): PlaysHosted {
    const local = this.makeLocal();
    const live = new Set(Object.keys(this.snap.live));
    const engine = !!this.snap.host;
    return (h: HostedPlugin) => local(h) || (engine && live.has(h.host));
  }
  /** Whether it plays on this computer itself (HO[LO] Engine here has it, and it's to play here). */
  isLocal: PlaysHosted = this.makeLocal();
  private makeLocal(): PlaysHosted {
    const host = this.snap.host;
    const known = this.snap.known;
    const have = new Set(this.snap.catalog.map((c) => `${c.format}|${c.uid}`));
    return (h: HostedPlugin) =>
      !!host && h.host === host.id && (!known || have.has(`${h.plugin.format}|${h.plugin.uid}`));
  }
  private replan(): void {
    this.isLocal = this.makeLocal();
    this.plays = this.makePlays();
  }

  /** Whether any of a song's installed plugins plays on this computer, on a track that plays (a render of it goes to the Engine). */
  renderable(project: Project): boolean {
    const off = new Set(project.tracks.filter((t) => t.inactive).map((t) => t.id));
    return hostedPlugins(project).some((h) => !off.has(h.owner) && this.isLocal(h.hosted));
  }

  /** Whether a plugin can be reached from here: on this computer, or on a plugin host linked to this HO[LO]. */
  reachable(h: HostedPlugin): boolean {
    return this.isLocal(h) || h.host in this.snap.remote;
  }

  /** The plugin host linked here it plays on (null: this computer, or none in reach). */
  remoteOf(h: HostedPlugin): { name: string; windows: boolean; net?: boolean } | null {
    return this.isLocal(h) ? null : (this.snap.remote[h.host] ?? null);
  }

  /** How far behind what's played live on it is heard, when this computer plays it live from a plugin host. */
  liveLead(h: HostedPlugin): number | null {
    return this.isLocal(h) ? null : (this.snap.live[h.host]?.leadMs ?? null);
  }

  /** The plugin hosts linked here, as the server says them (each with what it has installed). */
  setRemote(hosts: { id: string; name: string; windows: boolean; net?: boolean; plugins?: unknown }[]): void {
    const remote = Object.fromEntries(
      hosts.map((h) => [
        h.id,
        { name: h.name, windows: h.windows, ...(h.net ? { net: true } : {}), plugins: pluginEntries(h.plugins) },
      ]),
    );
    const before = Object.keys(this.snap.remote).sort().join();
    // (one gone: what played live from it plays its render)
    const live = Object.fromEntries(Object.entries(this.snap.live).filter(([id]) => id in remote));
    this.set({ remote, live });
    if (Object.keys(remote).sort().join() !== before) {
      this.remoteSent.clear();
      this.replan();
      this.replay?.();
      if (this.song) this.syncRemote(this.song);
    }
    this.connectLive();
  }

  /** Plugin hosts asked for a ticket, by id (a while, after one that failed, before asking again). */
  private asking = new Map<string, number>();

  /**
   * Plugin hosts that play live, connected through this computer's HO[LO] Engine (when the song plays
   * a plugin there): a ticket asked of HO[LO] for each, and handed to the Engine.
   */
  private connectLive(): void {
    if (!this.snap.host || !this.song) return;
    const wanted = new Set(
      hostedPlugins(this.song)
        .filter((h) => !this.isLocal(h.hosted))
        .map((h) => h.hosted.host),
    );
    for (const id of wanted) {
      const r = this.snap.remote[id];
      if (!r?.net || id in this.snap.live) continue;
      const since = this.asking.get(id);
      if (since && Date.now() - since < 15_000) continue;
      this.asking.set(id, Date.now());
      void fetch(`/api/plugin-hosts/${encodeURIComponent(id)}/ticket`, { method: 'POST' })
        .then((res) => (res.ok ? (res.json() as Promise<{ ticket: string; urls: string[] }>) : null))
        .then((t) => {
          if (t) companion.netHost(id, t.urls, t.ticket);
        })
        .catch(() => {});
    }
  }

  /** HO[LO] Engine says how a plugin host stands: connected (live, so far behind), or not. */
  private netSaid(msg: { host: string; connected: boolean; leadMs: number }): void {
    const live = { ...this.snap.live };
    if (msg.connected) live[msg.host] = { leadMs: Math.round(msg.leadMs) };
    else delete live[msg.host];
    const changed = msg.host in this.snap.live !== msg.connected;
    this.set({ live });
    if (msg.connected) this.asking.delete(msg.host);
    if (changed) {
      this.replan();
      this.replay?.();
    }
  }

  /** What a plugin host's plugin said, through the server (as HO[LO] Engine here says it). */
  heardRemote(event: Record<string, unknown>): void {
    if (event.type === 'hostedState' && typeof event.state === 'string') {
      const bytes = Uint8Array.from(atob(event.state), (c) => c.charCodeAt(0));
      this.heard({ ...(event as unknown as HostedFromEngine & { type: 'hostedState' }), state: bytes });
      return;
    }
    if (event.type === 'hostedStatus' || event.type === 'hostedEdits') this.heard(event as unknown as HostedFromEngine);
  }

  /** Each plugin host linked here is told the song's plugins that play there (their states by file). */
  private syncRemote(project: Project): void {
    const by = new Map<string, Record<string, unknown>[]>();
    for (const id of Object.keys(this.snap.remote)) by.set(id, []);
    for (const { key, hosted: h, owner } of hostedPlugins(project)) {
      if (this.isLocal(h) || !by.has(h.host)) continue;
      if (project.tracks.find((t) => t.id === owner)?.inactive) continue;
      by.get(h.host)?.push({
        ...specOf(key, h),
        ...(h.state ? { stateFile: h.state.file, sha256: h.state.sha256 } : {}),
      });
    }
    for (const [host, instances] of by) {
      const text = JSON.stringify([project.id, instances]);
      if (this.remoteSent.get(host) === text) continue;
      this.remoteSent.set(host, text);
      this.sendLive?.({ type: 'plugin-sync', host, project: project.id, instances });
    }
  }

  /** No song open: the plugin hosts it asked to play some are told it asks nothing of them now. */
  private releaseRemote(): void {
    for (const [host, text] of this.remoteSent)
      if (!text.endsWith(',[]]')) this.sendLive?.({ type: 'plugin-sync', host, project: null, instances: [] });
    this.remoteSent.clear();
  }

  /**
   * A song's plugin as the computer it plays on offers it (this one's catalog, or a plugin host's list):
   * by its identity, else its name and vendor. Null: that computer isn't here, or doesn't have it.
   */
  entryOf(h: HostedPlugin): PluginEntry | null {
    if (this.snap.host && h.host === this.snap.host.id) return this.installed(h.plugin);
    const list = this.snap.remote[h.host]?.plugins ?? [];
    const p = h.plugin;
    return (
      list.find((c) => c.format === p.format && c.uid === p.uid) ??
      list.find((c) => c.format === p.format && c.name === p.name && c.vendor === p.vendor) ??
      null
    );
  }

  /** Whether this computer has a plugin installed (by its identity, else its name and vendor). */
  installed(p: PluginIdentity): CatalogEntry | null {
    return (
      this.snap.catalog.find((c) => c.format === p.format && c.uid === p.uid) ??
      this.snap.catalog.find((c) => c.format === p.format && c.name === p.name && c.vendor === p.vendor) ??
      null
    );
  }

  heard(msg: HostedFromEngine): void {
    switch (msg.type) {
      case 'catalog': {
        const changed =
          !this.snap.known ||
          msg.plugins.length !== this.snap.catalog.length ||
          msg.plugins.some((p, i) => p.uid !== this.snap.catalog[i]?.uid);
        this.set({
          host: msg.host,
          catalog: msg.plugins,
          blocked: msg.blocked,
          scanning: msg.scanning,
          formats: msg.formats,
          windows: msg.windows,
          folders: msg.folders,
          known: true,
        });
        if (changed) {
          this.replan();
          this.replay?.();
        }
        return;
      }
      case 'hostedStatus': {
        const was = this.snap.status[msg.key];
        const next: HostedStatus = {
          status: msg.status,
          ...(msg.error ? { error: msg.error } : {}),
          ...(msg.latency !== undefined
            ? { latency: msg.latency }
            : was?.latency !== undefined
              ? { latency: was.latency }
              : {}),
          ...(msg.editor !== undefined
            ? { editor: msg.editor }
            : was?.editor !== undefined
              ? { editor: was.editor }
              : {}),
          ...(msg.params ? { params: msg.params } : was?.params ? { params: was.params } : {}),
          ...(msg.window !== undefined
            ? { window: msg.window }
            : was?.window !== undefined
              ? { window: was.window }
              : {}),
        };
        this.set({ status: { ...this.snap.status, [msg.key]: next } });
        return;
      }
      case 'hostedState':
        void this.keep(msg.key, msg.state, msg.sha256, msg.params);
        return;
      case 'hostedEdits':
        this.onEdits?.(msg.key, msg.edits);
        return;
    }
  }

  // ---- the song's instances, here ----

  /** HO[LO] Engine plays the song's installed plugins whose host is this computer. */
  sync(project: Project | null): void {
    this.song = project;
    if (project) {
      this.syncRemote(project);
      this.connectLive();
    } else this.releaseRemote();
    if (!this.snap.host || !project) {
      if (this.sent.size) companion.setHosted([]);
      this.sent.clear();
      return;
    }
    const specs: HostedInstanceSpec[] = [];
    const waiting: Promise<unknown>[] = [];
    for (const { key, hosted } of hostedPlugins(project)) {
      if (!this.plays(hosted)) continue;
      const spec = specOf(key, hosted);
      // (played live on a plugin host: its state is there, sent with the song's plugins for it)
      if (!this.isLocal(hosted)) {
        specs.push({ ...spec, remote: hosted.host });
        continue;
      }
      const s = hosted.state;
      if (s) {
        spec.sha256 = s.sha256;
        if (this.engineSha.get(key) !== s.sha256) {
          const got = this.kept.get(s.file);
          if (got && !(got instanceof Promise)) {
            spec.state = got.state.slice();
            if (got.params.length) spec.params = got.params;
            this.engineSha.set(key, s.sha256);
          } else {
            waiting.push(this.fetchState(project.id, s.file));
            // not loaded yet: it waits for its state (it would start on the wrong sound)
            if (!this.sent.has(key)) continue;
          }
        }
      }
      specs.push(spec);
    }
    this.sent = new Set(specs.map((s) => s.key));
    companion.setHosted(specs);
    if (waiting.length)
      void Promise.all(waiting).then(() => {
        if (this.song === project) this.sync(project);
      });
  }

  /**
   * The instances a render of a song plays (render-job.ts in HO[LO] Engine): its plugins that play
   * here, on its tracks that play, each with its saved state (fetched, when it isn't here yet).
   */
  async renderSpecs(project: Project): Promise<HostedInstanceSpec[]> {
    const out: HostedInstanceSpec[] = [];
    const off = new Set(project.tracks.filter((t) => t.inactive).map((t) => t.id));
    for (const { key, hosted: h, owner } of hostedPlugins(project)) {
      if (!this.isLocal(h) || off.has(owner)) continue;
      const spec = specOf(key, h);
      // (its profile may say it renders in real time only)
      const profile = await fetch(
        `/api/plugin-profiles?${new URLSearchParams({ format: h.plugin.format, uid: h.plugin.uid })}`,
      )
        .then((r) => (r.ok ? (r.json() as Promise<{ profile?: { realtime?: boolean } | null }>) : null))
        .catch(() => null);
      if (profile?.profile?.realtime) spec.realtime = true;
      if (h.state) {
        const got = await this.fetchState(project.id, h.state.file);
        if (!got) throw new Error(`${h.plugin.name}’s sound couldn’t be fetched from the host`);
        spec.state = got.state.slice();
        spec.sha256 = h.state.sha256;
        if (got.params.length) spec.params = got.params;
      }
      out.push(spec);
    }
    return out;
  }

  private fetchState(song: string, file: string): Promise<KeptState | null> {
    const had = this.kept.get(file);
    if (had) return had instanceof Promise ? had : Promise.resolve(had);
    const p = fetch(`/api/projects/${encodeURIComponent(song)}/plugin-states/${encodeURIComponent(file)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status}`);
        const got = decodeState(new Uint8Array(await r.arrayBuffer()));
        if (!got) throw new Error('not a state file');
        const kept = { state: got.state.slice(), params: got.header.params ?? [] };
        this.kept.set(file, kept);
        return kept;
      })
      .catch(() => {
        this.kept.delete(file);
        return null;
      });
    this.kept.set(file, p);
    return p;
  }

  /** A plugin's state changed in the Engine: kept with the song, the song pointing at it (one undo step). */
  private async keep(key: string, state: Uint8Array, sha: string, params: number[]): Promise<void> {
    const project = this.song;
    if (!project) return;
    this.engineSha.set(key, sha);
    const found = hostedPlugins(project).find((h) => h.key === key);
    if (!found || found.hosted.state?.sha256 === sha) return;
    const h = found.hosted;
    const file = encodeState(
      { format: h.plugin.format, uid: h.plugin.uid, name: h.plugin.name, saved: new Date().toISOString(), params },
      state,
    );
    let res: Response;
    try {
      res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/plugin-states`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-holo-plugin-state' },
        body: file as unknown as BodyInit,
      });
    } catch {
      return;
    }
    if (!res.ok) return;
    const { file: id } = (await res.json()) as { file: string; bytes: number };
    this.kept.set(id, { state: state.slice(), params });
    const ref = { file: id, sha256: sha || (await sha256(state)), bytes: state.length };
    const now = this.song ?? project;
    const at = hostedPlugins(now).find((x) => x.key === key);
    if (!at) return;
    const ops: Op[] =
      at.slot === 'instrument'
        ? [
            {
              op: 'updateTrack',
              track: at.owner,
              patch: { instrument: { ...(at.hosted as PluginInstrument), type: 'plugin', state: ref } },
            },
          ]
        : [{ op: 'updatePlugin', target: at.owner, plugin: key, patch: { hosted: { ...at.hosted, state: ref } } }];
    this.apply?.(ops, `${h.plugin.name}’s sound`);
  }

  // ---- making them ----

  /**
   * The installed plugins of a kind the pickers offer, by computer: this computer's first (its HO[LO]
   * Engine's), then each plugin host linked here, by name. A plugin host that's this computer too
   * isn't offered twice.
   */
  offered(kind: 'instrument' | 'effect' | 'midi'): OfferedPlugins[] {
    const of = (list: readonly PluginEntry[]) => list.filter((c) => c.kind === kind);
    const out: OfferedPlugins[] = [];
    const here = this.snap.host;
    if (here) out.push({ computer: { id: here.id, name: here.name, here: true }, plugins: of(this.snap.catalog) });
    const hosts = Object.entries(this.snap.remote)
      .filter(([id]) => id !== here?.id)
      .sort(([, a], [, b]) => a.name.localeCompare(b.name));
    for (const [id, h] of hosts) {
      const plugins = of(h.plugins);
      if (plugins.length) out.push({ computer: { id, name: h.name, here: false }, plugins });
    }
    return out;
  }

  /** An installed plugin as a track's instrument, on the computer it's on (this one, unless said). */
  instrument(e: PluginEntry, on?: PluginComputer): PluginInstrument {
    const host = on ?? this.snap.host;
    return { type: 'plugin', plugin: identityOf(e), host: host?.id ?? '', hostName: host?.name ?? '' };
  }

  /** An installed plugin as an insert or MIDI effect, on the computer it's on (this one, unless said). */
  insert(e: PluginEntry, on?: PluginComputer): Plugin {
    const host = on ?? this.snap.host;
    return {
      id: newId('fx'),
      type: 'hosted',
      bypass: false,
      params: {},
      hosted: { plugin: identityOf(e), host: host?.id ?? '', hostName: host?.name ?? '' },
    };
  }

  // ---- asking one ----

  ask(key: string, op: HostedOp, args?: Record<string, unknown>): Promise<Record<string, unknown>> {
    // (a plugin on a plugin host linked here: asked through the server)
    const found = this.song ? hostedPlugins(this.song).find((h) => h.key === key) : undefined;
    if (found && this.remoteOf(found.hosted)) return askRemote(found.hosted.host, key, op, args);
    return companion.hosted(key, op, args);
  }

  /** Its own window, brought to the front. */
  openWindow(key: string, title: string): Promise<Record<string, unknown>> {
    return this.ask(key, 'open', { title });
  }

  status(key: string): HostedStatus | undefined {
    return this.snap.status[key];
  }
}

export const hosted = new HostedStudio();

/** The key HO[LO] Engine knows a track's plugin instrument by (re-exported for the UI). */
export { instrumentKey };
