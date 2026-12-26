/**
 * HO[LO] Engine as a plugin host for a HO[LO] elsewhere (`--serve URL`): a computer with plugins
 * installed (a studio PC, a virtual machine) offers them to the studios of that HO[LO], which may be
 * on other computers that don't have them.
 *
 * - **Pairing.** The first time, it asks to be linked, as `holo link` does: a 4-character code shows
 *   here and in the studio, and a device allowed there approves it (Settings › Other devices). Its
 *   token is kept in this Engine's settings folder (plugin-hosts.json, readable by its owner only);
 *   the server keeps only its hash. It connects out to the live channel, so nothing reaches in.
 * - **What it does.** It says what's installed here; loads the plugins a studio's open song plays here
 *   (with their states, fetched from the server) so their parameters, their windows and their state
 *   can be reached (the agent, holo, HO[LO]'s window for a plugin); and renders a track's freeze
 *   through them, offline, uploading the WAV with the ticket it was given.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { encodeWav, type RenderSource } from '@holo/engine';
import type { FromCompanion, HostedInstanceSpec, PluginHostInfo } from '@holo/engine/companion';
import { httpSource } from '@holo/engine/node';
import { decodeState, hostedPlugins, type Project } from '@holo/session';
import { loadNative } from '../native.ts';
import { PluginBridge } from './bridge.ts';
import type { PluginCatalog } from './catalog.ts';
import { PluginHub, publicEntry } from './hub.ts';
import { NET_PORT, NetServer, netAddresses } from './net.ts';
import { RenderJobs } from './render-job.ts';
import type { RenderJobData } from './render-job-thread.ts';

export interface ServeOptions {
  /** The HO[LO] to serve (its address, as a browser opens it). */
  base: string;
  host: PluginHostInfo;
  catalog: PluginCatalog;
  exe: string;
  addon: string;
  thread(data: RenderJobData): Worker;
  /** Where its token is kept (null: this run only). */
  settingsDir: string | null;
  windows: boolean;
  log: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  /** The port studios' Engines play its plugins live on (47831; 0: any free one). */
  netPort?: number;
  /** How long to wait before asking again when the HO[LO] can't be reached or won't take it (30 s). */
  askAgainMs?: number;
}

interface Held {
  token: string;
  link: string;
}

const file = (dir: string) => join(dir, 'plugin-hosts.json');
const keyOf = (base: string) => base.replace(/\/+$/, '');

function readHeld(dir: string | null): Record<string, Held> {
  if (!dir || !existsSync(file(dir))) return {};
  try {
    return JSON.parse(readFileSync(file(dir), 'utf8')) as Record<string, Held>;
  } catch {
    return {};
  }
}

function saveHeld(dir: string | null, all: Record<string, Held>): void {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const tmp = `${file(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file(dir));
}

/**
 * A render's channels with the silence at their end taken off: what's under the smallest step of a
 * 24-bit recording (as the agent's trimSilence, PLUGIN_SILENCE; some plugins keep a noise floor of
 * their own under it for good, which would run the render on to its whole tail).
 */
function trimmed(channels: Float32Array[]): Float32Array[] {
  let end = 0;
  for (const c of channels)
    for (let i = c.length - 1; i >= end; i--)
      if (Math.abs(c[i] as number) > 2 ** -24) {
        end = i + 1;
        break;
      }
  return channels.map((c) => c.slice(0, Math.max(1, end)));
}

/** A spec as a studio sends it to a plugin host: its state by file, not its bytes. */
type RemoteSpec = Omit<HostedInstanceSpec, 'state'> & { stateFile?: string };

export function serve(o: ServeOptions): { close(): Promise<void>; busy(): string | null } {
  const base = keyOf(o.base);
  let ws: WebSocket | null = null;
  let stopped = false;
  let held: Held | null = readHeld(o.settingsDir)[base] ?? null;
  let wait = 1000;
  const states = new Map<string, Promise<{ state: Uint8Array; params: number[] } | null>>();

  const send = (msg: Record<string, unknown>) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  // live playing (net.ts): its plugins played block by block for a studio's Engine elsewhere
  const native = loadNative(o.addon);
  let hubRef: PluginHub | null = null;
  const bridge = new PluginBridge(native, (m) => hubRef?.fromBridge(m));
  // (the network's lead covers a slow block: never a device's period here)
  bridge.budgetUs = 50_000;
  let netPort = 0;
  const netServer = new NetServer({
    bridge,
    setRate: (rate) => void hubRef?.setRate(rate),
    port: o.netPort ?? NET_PORT,
    log: o.log,
  });
  const listening = netServer.listen().then(
    (p) => {
      netPort = p;
    },
    (err: unknown) =>
      o.log(`Plugins can't be played live from here: ${err instanceof Error ? err.message : String(err)}`),
  );

  // (live requests by their id; the hub answers by a number of its own)
  let nextAsk = 1;
  const asks = new Map<number, string>();
  const hub = new PluginHub({
    exe: o.exe,
    catalog: o.catalog,
    host: o.host,
    post: (m: FromCompanion) => {
      if (m.type === 'hostedReply') {
        const id = asks.get(m.id);
        asks.delete(m.id);
        if (id)
          send({
            type: 'ack',
            id,
            ok: m.ok,
            ...(m.result ? { result: m.result } : {}),
            ...(m.error ? { error: m.error } : {}),
          });
        return;
      }
      if (m.type === 'hostedState')
        return send({ type: 'plugin-event', event: { ...m, state: Buffer.from(m.state).toString('base64') } });
      send({ type: 'plugin-event', event: m });
    },
    // (a studio's Engine elsewhere plays them live, through the bridge here)
    toBridge: (m) => {
      if (m.type === 'hostedAttach') bridge.attach(m);
      else if (m.type === 'hostedDetach') bridge.detach(m.key);
      else if (m.type === 'hostedHelperGone') bridge.helperGone(m.shm);
      else bridge.setLatency(m.key, m.latency);
    },
    log: o.log,
    settingsDir: o.settingsDir,
    windows: o.windows,
    ...(o.env ? { env: o.env } : {}),
  });

  hubRef = hub;

  const stateOf = (project: string, file: string) => {
    const key = `${project}/${file}`;
    let p = states.get(key);
    if (!p) {
      p = fetch(`${base}/api/projects/${encodeURIComponent(project)}/plugin-states/${encodeURIComponent(file)}`)
        .then(async (r) => {
          if (!r.ok) return null;
          const got = decodeState(new Uint8Array(await r.arrayBuffer()));
          return got ? { state: got.state.slice(), params: got.header.params ?? [] } : null;
        })
        .catch(() => null);
      states.set(key, p);
    }
    return p;
  };

  /** Specs with their states' bytes, fetched (a plugin whose state can't be fetched starts on its own). */
  const withStates = async (project: string, specs: RemoteSpec[]): Promise<HostedInstanceSpec[]> =>
    Promise.all(
      specs.map(async ({ stateFile, ...spec }) => {
        if (!stateFile) return spec;
        const got = await stateOf(project, stateFile);
        return got ? { ...spec, state: got.state, ...(got.params.length ? { params: got.params } : {}) } : spec;
      }),
    );

  const sayPlugins = () =>
    send({
      type: 'plugins',
      plugins: {
        host: o.host,
        windows: o.windows,
        plugins: o.catalog.plugins().map(publicEntry),
        // (where a studio's Engine can play them live)
        ...(netPort ? { net: { port: netPort, addresses: netAddresses() } } : {}),
      },
    });

  // renders: fresh instances, offline, what they need fetched from the server
  const sources = new Map<string, RenderSource>();
  const finished = new Map<string, (m: Extract<FromCompanion, { type: 'renderDone' }>) => void>();
  const jobs = new RenderJobs({
    addon: o.addon,
    exe: o.exe,
    catalog: o.catalog,
    host: o.host,
    thread: (d) => o.thread(d),
    log: o.log,
    post: (m) => {
      if (m.type === 'renderAsk') {
        const source = sources.get(m.id);
        if (!source) return;
        const got =
          m.kind === 'instrument'
            ? source.instrument(m.pack ?? '', m.name).then((json) => ({ json }))
            : m.kind === 'sample'
              ? source.sample(m.pack ?? '', m.name).then((bytes) => ({ bytes }))
              : m.kind === 'impulse'
                ? source.impulse(m.pack ?? '', m.name).then((bytes) => ({ bytes }))
                : source.audio(m.name).then((bytes) => ({ bytes }));
        void got.then(
          (a) => jobs.answer({ type: 'renderAnswer', id: m.id, ask: m.ask, ...a }),
          (err: unknown) =>
            jobs.answer({
              type: 'renderAnswer',
              id: m.id,
              ask: m.ask,
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      } else if (m.type === 'renderDone') finished.get(m.id)?.(m);
    },
    ...(o.env ? { env: o.env } : {}),
  });
  let renders = 0;

  const render = async (msg: Record<string, unknown>) => {
    const id = String(msg.id ?? '');
    const project = String(msg.project ?? '');
    const song = msg.song as Project;
    const ticket = String(msg.ticket ?? '');
    try {
      const specs: RemoteSpec[] = hostedPlugins(song)
        .filter((h) => h.hosted.host === o.host.id && !song.tracks.find((t) => t.id === h.owner)?.inactive)
        .map((h) => ({
          key: h.key,
          format: h.hosted.plugin.format,
          uid: h.hosted.plugin.uid,
          name: h.hosted.plugin.name,
          vendor: h.hosted.plugin.vendor,
          version: h.hosted.plugin.version,
          kind: h.hosted.plugin.kind,
          ...(h.hosted.outputs?.length ? { outs: 1 + Math.max(...h.hosted.outputs.map((x) => x.pair)) } : {}),
          ...(h.hosted.state ? { stateFile: h.hosted.state.file, sha256: h.hosted.state.sha256 } : {}),
        }));
      const instances = await withStates(project, specs);
      // (a plugin whose profile says it renders in real time only)
      for (const spec of instances) {
        const r = await fetch(
          `${base}/api/plugin-profiles?${new URLSearchParams({ format: spec.format, uid: spec.uid })}`,
        ).catch(() => null);
        const p = (await r?.json().catch(() => null)) as { profile?: { realtime?: boolean } | null } | null;
        if (p?.profile?.realtime) spec.realtime = true;
      }
      const rid = `p${++renders}`;
      sources.set(rid, httpSource(base, project));
      const done = new Promise<Extract<FromCompanion, { type: 'renderDone' }>>((r) => finished.set(rid, r));
      // (its plugin's other outputs, each into a bus of its own: rendered in the same pass, each uploaded
      // with a ticket of its own)
      const outputs = Array.isArray(msg.outputs)
        ? (msg.outputs as { pair?: unknown; bus?: unknown; ticket?: unknown }[]).flatMap((x) =>
            typeof x.bus === 'string' && typeof x.ticket === 'string' && Number.isInteger(x.pair)
              ? [{ pair: x.pair as number, bus: x.bus, ticket: x.ticket }]
              : [],
          )
        : [];
      o.log(`Rendering a freeze for ${base}`);
      jobs.start({
        type: 'render',
        id: rid,
        project: song,
        instances,
        from: 0,
        to: Number(msg.to) || 0,
        whole: true,
        tail: Number(msg.tail) || 0,
        finish: false,
        loop: false,
        ...(outputs.length ? { taps: outputs.map((x) => x.bus) } : {}),
      });
      const out = await done;
      sources.delete(rid);
      finished.delete(rid);
      if (out.error || !out.channels) throw new Error(out.error ?? 'The render came back empty');
      const rate = out.sampleRate ?? 48000;
      const upload = async (to: string, given: Float32Array[]) => {
        const channels = trimmed(given.map((c) => c.slice()));
        const wav = encodeWav(channels, rate, 'float32');
        const up = await fetch(`${base}/api/plugin-renders/${encodeURIComponent(to)}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/x-holo-render' },
          body: Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength),
        });
        if (!up.ok) throw new Error(`The server didn't take the render (${up.status})`);
        return { seconds: (channels[0]?.length ?? 0) / rate, channels: channels.length };
      };
      const main = await upload(ticket, out.channels);
      const said: { pair: number; seconds: number; channels: number }[] = [];
      for (const x of outputs) {
        const got = out.taps?.[x.bus];
        if (!got) throw new Error(`Its output ${x.pair + 1} didn't come back from the render`);
        said.push({ pair: x.pair, ...(await upload(x.ticket, got)) });
      }
      send({
        type: 'ack',
        id,
        ok: true,
        seconds: main.seconds,
        rate,
        channels: main.channels,
        ...(said.length ? { outputs: said } : {}),
      });
    } catch (err) {
      send({ type: 'ack', id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const heard = (msg: Record<string, unknown>) => {
    switch (msg.type) {
      case 'link-ok':
        wait = 1000;
        o.log(`Serving this computer's plugins to ${base} as "${o.host.name}"`);
        void listening.then(sayPlugins);
        break;
      case 'link-refused':
      case 'link-removed': {
        o.log(
          msg.type === 'link-removed'
            ? `${base} removed this plugin host: start it with --serve again to ask anew`
            : `${base} doesn't know this plugin host any more (${String(msg.error ?? '')}): asking anew`,
        );
        const all = readHeld(o.settingsDir);
        delete all[base];
        saveHeld(o.settingsDir, all);
        held = null;
        if (msg.type === 'link-removed') stopped = true;
        break;
      }
      case 'plugin-sync': {
        const project = String(msg.project ?? '');
        const specs = Array.isArray(msg.instances) ? (msg.instances as RemoteSpec[]) : [];
        void withStates(project, specs).then((list) => hub.sync(list));
        break;
      }
      case 'plugin-command': {
        const n = nextAsk++;
        asks.set(n, String(msg.id ?? ''));
        const args = msg.args && typeof msg.args === 'object' ? (msg.args as Record<string, unknown>) : {};
        void hub.command(n, String(msg.key ?? ''), String(msg.op ?? '') as never, args);
        break;
      }
      case 'plugin-render':
        void render(msg);
        break;
      case 'net-ticket':
        // (a studio's HO[LO] gave out a ticket to play here live)
        if (typeof msg.ticket === 'string') netServer.allow(msg.ticket, Number(msg.expires) || Date.now() + 60_000);
        break;
    }
  };

  /**
   * The first time: asks to be linked, and waits for a device there to approve it. It keeps asking until
   * it's answered (a plugin host started at sign-in may be asked of before anyone's there, or before the
   * network's up): a request that lapses unapproved is followed by a new one, with a new code, and one the
   * HO[LO] couldn't take is asked again a little later. Only a denial ends it.
   */
  const ask = async (): Promise<Held | null> => {
    const again = o.askAgainMs ?? 30_000;
    const pause = (ms: number) => new Promise((d) => setTimeout(d, ms).unref?.());
    while (!stopped) {
      const r = await fetch(`${base}/api/links/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: o.host.name, creations: [], plugins: true }),
      }).catch(() => null);
      const a = (await r?.json().catch(() => ({}))) as { id?: string; secret?: string; code?: string; error?: string };
      if (!r?.ok || !a.id || !a.secret) {
        o.log(
          `${base} didn't take the request to serve its plugins (${a.error ?? (r ? r.status : 'not reachable')}): asking again in ${Math.round(again / 1000)} s`,
        );
        await pause(again);
        continue;
      }
      o.log(
        `Asked ${base} to use this computer's plugins. Approve it there (Settings › Other devices), where it shows ${a.code}.`,
      );
      for (;;) {
        if (stopped) return null;
        await pause(2000);
        const res = await fetch(`${base}/api/links/requests/${a.id}?secret=${encodeURIComponent(a.secret)}`).catch(
          () => null,
        );
        if (!res) continue;
        if (res.status === 404) {
          o.log('The request lapsed before it was approved: asking again');
          break;
        }
        const s = (await res.json()) as { state?: string; token?: string; link?: { id: string } };
        if (s.state === 'denied') {
          o.log(`${base} denied this plugin host`);
          return null;
        }
        if (s.state === 'approved' && s.token && s.link) {
          const h = { token: s.token, link: s.link.id };
          saveHeld(o.settingsDir, { ...readHeld(o.settingsDir), [base]: h });
          return h;
        }
      }
    }
    return null;
  };

  const connect = async () => {
    if (stopped) return;
    if (!held) held = await ask();
    if (!held || stopped) return;
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`);
    ws = socket;
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          type: 'hello',
          role: 'link',
          name: o.host.name,
          token: held?.token,
          creations: [],
          caps: { plugins: true },
        }),
      );
    socket.onmessage = (e) => {
      try {
        heard(JSON.parse(String(e.data)) as Record<string, unknown>);
      } catch {
        // (something it doesn't read)
      }
    };
    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      if (stopped) return;
      // (away a while: again, less and less often)
      setTimeout(() => void connect(), wait);
      wait = Math.min(wait * 2, 30_000);
    };
  };
  void connect();

  // what's installed here, said again as it changes (a scan found more)
  let said = -1;
  const watch = setInterval(() => {
    const n = o.catalog.plugins().length;
    if (n !== said && ws?.readyState === WebSocket.OPEN) {
      said = n;
      sayPlugins();
    }
  }, 5000);
  watch.unref();

  return {
    close: async () => {
      stopped = true;
      clearInterval(watch);
      ws?.close();
      await jobs.close();
      await netServer.close();
      await hub.close();
    },
    /** What its studios have it doing now, if anything (HO[LO] Engine waits for it before updating). */
    busy: () =>
      netServer.live
        ? 'a studio is playing its plugins live'
        : jobs.busy
          ? 'it’s rendering for a studio'
          : hub.keys().length
            ? 'installed plugins are loaded for a studio'
            : null,
  };
}

/** Where a serve's token is kept (for a test, or to say where). */
export const servePath = (settingsDir: string) => file(settingsDir);
