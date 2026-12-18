/**
 * HO[LO] Engine's main thread: a WebSocket on 127.0.0.1 the studio finds by itself, relaying the
 * studio's messages to the render thread (and the threads that render ahead, ahead.ts) and its
 * answers back. One studio at a time: the newest one to connect has the sound.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { dirname } from 'node:path';
import { MessageChannel, type Worker } from 'node:worker_threads';
import {
  COMPANION_PORT,
  decodeMessage,
  type EngineUpdate,
  encodeMessage,
  type FromCompanion,
  privateHost,
  type ToCompanion,
} from '@holo/engine/companion';
import { type WebSocket, WebSocketServer } from 'ws';
import { AheadRelay, aheadThreads } from './ahead.ts';
import { memoryPath } from './memory.ts';
import type { BridgeReport } from './plugins/bridge.ts';
import { catalogPath, PluginCatalog, standardFolders } from './plugins/catalog.ts';
import { hostInfo, type Isolation, PluginHub, type ToBridge } from './plugins/hub.ts';
import { addonFolders, type FormatModule, findModules } from './plugins/modules.ts';
import { NetClient } from './plugins/net.ts';
import { RenderJobs } from './plugins/render-job.ts';
import type { RenderJobData } from './plugins/render-job-thread.ts';
import { serve } from './plugins/serve.ts';
import type { RenderData } from './render.ts';
import type { ToRenderer } from './renderer.ts';
import type { UpdateHooks } from './update.ts';

export const VERSION = '0.26.0';

export interface Options {
  port: number;
  /** Shared mode always (exclusive mode stops other apps playing sound). */
  shared: boolean;
  /** No sound device: the null backend (tests, or a computer without one). */
  nullAudio: boolean;
  /** Origins allowed besides HO[LO]'s usual kinds (localhost, private addresses, *.ts.net, *.local). */
  origins: string[];
  /** Threads to render the song ahead on (0: the render thread plays it all); null: by the cores there are. */
  threads: number | null;
  /** The fingerprint of the engine it carries (liveSource), told to every studio that connects. */
  engine: string;
  /** Installed plugins: hosted unless turned off (--no-plugins). */
  plugins: boolean;
  /** How plugins are kept apart: each in a process of its own (the default), a vendor's together, or all together. */
  isolation: Isolation;
  /** This computer's name as a plugin host (its own name unless given). */
  name: string;
  /** A HO[LO] whose studios this computer's plugins are offered to (--serve URL), else ''. */
  serve: string;
  /** The port studios' Engines play them live on (--serve-port; 47831). */
  servePort?: number;
  /** Keep itself and its add-ons up to date (update.ts), unless turned off (--no-update). */
  update: boolean;
  /** Start when you sign in, with the other arguments, then start so now (sign-in.ts); or no longer. */
  signIn: 'start' | 'stop' | null;
}

/** HO[LO] Engine's updater, as the server uses it (update.ts's Updater). */
export interface EngineUpdates {
  status(): EngineUpdate;
  /** Move to what's ready now (a studio's Restart). */
  restartNow(): Promise<void>;
  /** A studio connected. */
  studioCame(): void;
  stop(): void;
}

/** The plugin helper: where it is, and the formats it hosts. */
export interface PluginHelper {
  exe: string;
  formats: string[];
}

/** The threads HO[LO] Engine starts: the one that renders for the device, and those that render ahead. */
export interface Threads {
  render(data: RenderData, transfer: MessageChannel['port2'][]): Worker;
  ahead(): Worker;
  /** A render of its own, through installed plugins (none: it renders nothing itself). */
  job?(data: RenderJobData): Worker;
}

export function parseArgs(argv: string[]): Options | 'help' | 'version' {
  const o: Options = {
    port: Number(process.env.HOLO_ENGINE_PORT ?? COMPANION_PORT),
    shared: process.env.HOLO_ENGINE_SHARED === '1',
    nullAudio: false,
    origins: (process.env.HOLO_ENGINE_ORIGINS ?? '').split(',').filter(Boolean),
    threads: process.env.HOLO_ENGINE_THREADS ? Number(process.env.HOLO_ENGINE_THREADS) : null,
    engine: '',
    plugins: process.env.HOLO_ENGINE_PLUGINS !== '0',
    isolation: isolationOf(process.env.HOLO_ENGINE_ISOLATION),
    name: process.env.HOLO_ENGINE_NAME ?? '',
    serve: process.env.HOLO_ENGINE_SERVE ?? '',
    update: process.env.HOLO_ENGINE_UPDATE !== '0',
    signIn: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--help' || a === '-h') return 'help';
    if (a === '--version' || a === '-v') return 'version';
    if (a === '--shared') o.shared = true;
    else if (a === '--null-audio') o.nullAudio = true;
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--origin') o.origins.push(String(argv[++i]));
    else if (a === '--threads') o.threads = Number(argv[++i]);
    else if (a === '--no-plugins') o.plugins = false;
    else if (a === '--isolation') o.isolation = isolationOf(argv[++i]);
    else if (a === '--name') o.name = String(argv[++i] ?? '');
    else if (a === '--serve') o.serve = String(argv[++i] ?? '');
    else if (a === '--serve-port') o.servePort = Number(argv[++i]);
    else if (a === '--no-update') o.update = false;
    else if (a === '--start-at-sign-in') o.signIn = 'start';
    else if (a === '--no-start-at-sign-in') o.signIn = 'stop';
  }
  if (o.threads !== null && !(o.threads >= 0)) o.threads = null;
  return o;
}

function isolationOf(v: string | undefined): Isolation {
  return v === 'vendor' || v === 'together' ? v : 'each';
}

export const HELP = `HO[LO] Engine ${VERSION}: HO[LO] Desk's sound and MIDI, native, on the device you play on.

Start it, then open HO[LO] Desk in the browser: the studio finds it by itself and plays through it.

  --shared        share the sound device with other apps (otherwise WASAPI exclusive mode on Windows)
  --port <n>      listen on 127.0.0.1:<n> (${COMPANION_PORT})
  --origin <url>  also allow a studio served from this origin (a public address, say)
  --threads <n>   render the song ahead on n more threads (0: one thread plays it all; the cores but
                  two, at most six, unless said)
  --null-audio    no sound device (testing)
  --name <name>   this computer's name as a plugin host (its own name unless given)
  --isolation <how>  installed plugins: each in a process of its own (each, the default), a vendor's
                  together (vendor), or all in one (together)
  --no-plugins    don't host installed plugins
  --serve <url>   offer this computer's installed plugins to the studios of the HO[LO] at <url> (approved
                  there the first time: Settings › Other devices); they freeze tracks through them here,
                  and a studio's HO[LO] Engine on this network or tailnet can play them live
  --serve-port <n>  the port they're played live on (47831)
  --no-update     don't keep itself and its add-ons up to date (otherwise it downloads and checks new
                  releases, and moves to them when nothing plays through it)
  --start-at-sign-in  start when you sign in, with the other arguments given (--serve <url>, say), and
                  start so now; its output goes to holo-engine.log in its settings folder
  --no-start-at-sign-in  no longer start when you sign in
`;

/** A studio served from this computer, the local network or a tailnet comes in as it is; others must be named. */
export function originAllowed(origin: string | undefined, extra: readonly string[] = []): boolean {
  if (!origin) return true; // not a browser: something on this computer, which could do anything anyway
  if (extra.includes(origin)) return true;
  try {
    return privateHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

type FromRenderer = FromCompanion | { type: 'log'; line: string } | BridgeReport;

export function run(
  o: Options,
  addon: string,
  threads: Threads,
  log: (line: string) => void = (line) => console.log(line),
  helper: PluginHelper | null = null,
  /** Keeping itself up to date: given what it needs, the updater (none: from the repository, or tests). */
  updates: ((hooks: UpdateHooks) => EngineUpdates) | null = null,
): Promise<{ close(): Promise<void>; port: number; hub: PluginHub | null }> {
  const doorbell = new SharedArrayBuffer(4);
  const bell = new Int32Array(doorbell);
  const channel = new MessageChannel();
  const worker = threads.render(
    {
      addon,
      port: channel.port2,
      doorbell,
      nullAudio: o.nullAudio,
      shared: o.shared,
      memoryPath: o.nullAudio ? null : memoryPath(),
    },
    [channel.port2],
  );
  worker.on('error', (err) => {
    log(`The render thread stopped: ${err.stack ?? err.message}`);
    process.exitCode = 1;
  });
  let client: WebSocket | null = null;

  const toRenderer = (msg: ToRenderer, transfer: ArrayBuffer[] = []) => {
    try {
      channel.port1.postMessage(msg, transfer);
    } catch {
      channel.port1.postMessage(msg); // a buffer that can't be moved is copied
    }
    Atomics.add(bell, 0, 1);
    Atomics.notify(bell, 0);
  };

  const toStudio = (msg: FromCompanion, transfer?: ArrayBuffer[]) => {
    void transfer;
    if (client && client.readyState === client.OPEN) client.send(encodeMessage(msg));
  };
  let jobs: RenderJobs | null = null;
  // plugins on networked hosts, played live (net.ts)
  const net = new NetClient({
    rate: () => relay.rate || 48000,
    toRender: (m) => toRenderer(m),
    said: (host, connected, leadMs, error) =>
      toStudio({ type: 'netStatus', host, connected, leadMs, ...(error ? { error } : {}) }),
    log,
  });
  let served: { close(): Promise<void>; busy(): string | null } | null = null;
  let updater: EngineUpdates | null = null;
  const ahead = aheadThreads(o.threads);
  const relay = new AheadRelay(ahead, threads.ahead, toRenderer, (message) => {
    log(message);
    toStudio({ type: 'error', message });
  });
  log(
    ahead
      ? `Songs render ahead on ${ahead} more thread${ahead === 1 ? '' : 's'}`
      : 'Songs play on the render thread alone',
  );

  // installed plugins: the hub on this thread, the bridge on the render thread
  const settingsDir = o.nullAudio ? null : dirname(memoryPath());
  let hub: PluginHub | null = null;
  let modules: FormatModule[] = [];
  let catalog: PluginCatalog | null = null;
  if (o.plugins && helper) {
    // the helper's own formats, and those format modules add (modules.ts)
    modules = findModules(addonFolders(settingsDir), helper.formats, log);
    const found = modules;
    catalog = new PluginCatalog({
      exe: helper.exe,
      file: settingsDir ? catalogPath(settingsDir) : null,
      log,
      formats: () => [...standardFolders(), ...found],
    });
    const host = hostInfo(settingsDir, o.name);
    hub = new PluginHub({
      exe: helper.exe,
      catalog,
      host,
      post: (msg, transfer) => toStudio(msg, transfer),
      toBridge: (msg: ToBridge) => toRenderer(msg),
      log,
      isolation: o.isolation,
      settingsDir,
      windows: true,
      formats: [...helper.formats, ...modules.map((m) => m.format)],
    });
    const thread = threads.job;
    if (thread)
      jobs = new RenderJobs({
        addon,
        exe: helper.exe,
        catalog,
        host,
        thread: (data) => thread(data),
        post: (msg, transfer) => toStudio(msg, transfer),
        log,
      });
    // a plugin host for a HO[LO] elsewhere
    if (o.serve && thread)
      served = serve({
        base: o.serve,
        host,
        catalog,
        exe: helper.exe,
        addon,
        thread: (data) => thread(data),
        settingsDir,
        windows: true,
        log,
        ...(o.servePort !== undefined && Number.isFinite(o.servePort) ? { netPort: o.servePort } : {}),
      });
    const listed = catalog;
    void hub.scan().then(() => {
      const n = listed.plugins().length;
      log(`Installed plugins: ${n} found${listed.blocked().length ? `, ${listed.blocked().length} set aside` : ''}`);
    });
  }

  channel.port1.on('message', (msg: FromRenderer) => {
    if (msg.type === 'log') return log(msg.line);
    if (msg.type === 'hostedLate' || msg.type === 'hostedEdits') return hub?.fromBridge(msg);
    if (msg.type === 'device') {
      relay.rate = msg.device.rate;
      void hub?.setRate(msg.device.rate);
    }
    toStudio(msg);
  });

  const http = createServer((req, res) => {
    // a plain answer for anyone checking it's here (browsers asking first included)
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'HO[LO] Engine', version: VERSION, engine: o.engine, studio: client !== null }));
    void req;
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 ** 31 - 1 });
  http.on('upgrade', (req: IncomingMessage, socket, head) => {
    const origin = req.headers.origin;
    if (!originAllowed(origin, o.origins)) {
      log(`Refused a studio from ${origin}: start HO[LO] Engine with --origin ${origin} to allow it`);
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.binaryType = 'arraybuffer';
      ws.send(
        encodeMessage({
          type: 'hello',
          version: VERSION,
          platform: process.platform,
          arch: process.arch,
          engine: o.engine,
          ...(hub ? { host: hostOf(hub), caps: { plugins: true } } : {}),
        } satisfies FromCompanion),
      );
      if (updater) ws.send(encodeMessage({ type: 'engineUpdate', update: updater.status() } satisfies FromCompanion));
      ws.on('message', (data: ArrayBuffer, binary: boolean) => {
        if (!binary) return; // a studio only sends binary frames
        let msg: ToCompanion;
        try {
          msg = decodeMessage(data) as ToCompanion;
        } catch (err) {
          log(`A message from the studio couldn’t be read: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        if (client !== ws) {
          // a studio takes the companion over by asking for the sound; anything else connecting waits
          if (msg.type !== 'open') return;
          if (client) {
            client.send(encodeMessage({ type: 'replaced' } satisfies FromCompanion));
            client.close(4000, 'Another studio took HO[LO] Engine');
            relay.receive({ type: 'close' });
          }
          client = ws;
          log(`Studio connected${origin ? ` (${origin})` : ''}`);
          hub?.studioBack();
          if (hub) toStudio(hub.catalogMessage());
          updater?.studioCame();
        }
        if (msg.type === 'engineRestart') return void updater?.restartNow();
        // installed plugins: this thread's business, not the engine's
        if (msg.type === 'hosted') {
          // (those on networked hosts play through their connections, the rest here)
          net.sync(
            msg.instances.filter((i) => i.remote).map((i) => ({ key: i.key, host: i.remote as string, outs: i.outs })),
          );
          return hub?.sync(msg.instances.filter((i) => !i.remote));
        }
        if (msg.type === 'netHost') return void net.connect(msg);
        if (msg.type === 'hostedCmd') return void hub?.command(msg.id, msg.key, msg.op, msg.args);
        if (msg.type === 'pluginScan') return void hub?.scan({ all: msg.all, retry: msg.retry });
        if (msg.type === 'pluginFolders') return hub?.setFolders(msg.format, msg.dirs);
        if (msg.type === 'render') {
          if (jobs) return jobs.start(msg);
          return toStudio({
            type: 'renderDone',
            id: msg.id,
            error: 'This HO[LO] Engine doesn’t render installed plugins',
          });
        }
        if (msg.type === 'renderAnswer') return jobs?.answer(msg);
        if (msg.type === 'renderStop') return jobs?.stop(msg.id);
        relay.receive(msg, [data]);
      });
      ws.on('close', () => {
        if (client !== ws) return;
        client = null;
        log('Studio gone: the sound device and MIDI are free again');
        relay.receive({ type: 'close' });
        hub?.studioGone();
        jobs?.stopAll();
      });
    });
  });

  const close = async () => {
    updater?.stop();
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>((r) => http.close(() => r()));
    net.close();
    await served?.close();
    await jobs?.close();
    await hub?.close();
    await relay.close();
    await worker.terminate();
  };
  /** What plays through it now, if anything: it moves to an update only when nothing does. */
  const busy = (): string | null =>
    client
      ? 'a studio is playing through it'
      : jobs?.busy
        ? 'it’s rendering'
        : hub?.keys().length
          ? 'installed plugins are loaded'
          : (served?.busy() ?? null);

  // (started again after an update: the one before may still be letting go of the port)
  let tries = process.env.HOLO_ENGINE_RESTARTED ? 40 : 0;
  delete process.env.HOLO_ENGINE_RESTARTED;
  return new Promise((resolve, reject) => {
    http.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && tries-- > 0) setTimeout(() => http.listen(o.port, '127.0.0.1'), 500);
      else reject(err);
    });
    http.once('listening', () => {
      const address = http.address();
      const port = typeof address === 'object' && address ? address.port : o.port;
      log(`HO[LO] Engine ${VERSION} is waiting for the studio on 127.0.0.1:${port}: open HO[LO] Desk in the browser.`);
      if (o.update && updates)
        updater = updates({
          busy,
          close,
          said: (update) => toStudio({ type: 'engineUpdate', update }),
          modules,
          forget: (format) => catalog?.forget(format),
          log,
        });
      resolve({ port, hub, close });
    });
    http.listen(o.port, '127.0.0.1');
  });
}

function hostOf(hub: PluginHub) {
  const m = hub.catalogMessage();
  return m.type === 'catalog' ? m.host : undefined;
}
