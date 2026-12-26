/**
 * HO[LO]'s server: the studio's files, its projects, its sample packs, the live channel, and the
 * bridge to your creations. It has no accounts and no passwords: it listens on this machine only,
 * and your own devices reach it through Tailscale.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { constants as zlib } from 'node:zlib';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { AvailablePack, PackSummary } from '@holo/agent';
import {
  describeSong,
  fitProject,
  isNewPreset,
  isStemsBy,
  type Library,
  PRESET_KINDS,
  stemSongs,
  tempoUpToDate,
  withTempoUpToDate,
} from '@holo/agent/edits';
import { noCreationRunner } from '@holo/host/words';
import {
  describePackChange,
  engineLabel,
  engineRelation,
  NAME,
  type PackChange,
  type PinnedEngine,
  songPacks,
  studioEngine,
  syncPinnedPacks,
} from '@holo/music';
import { notate, readMusicXml, scoreFileText, toMusicXml } from '@holo/score';
import {
  applyOps,
  describeNotes,
  findTrack,
  freezeKey,
  freezeRefusal,
  midiParts,
  newId,
  newProject,
  type Op,
  OpError,
  type PartHint,
  type Project,
  parsePosition,
  parseProject,
  projectFromMidi,
  readMidi,
  SessionError,
  type Track,
  writeMidi,
} from '@holo/session';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { type Jobs, parseCaptured, parsePlayed } from './agent/jobs.ts';
import { runnerKey } from './agent/keys.ts';
import type { Notify } from './agent/push.ts';
import { agentRoutes } from './agent/routes.ts';
import { voiceRoutes } from './agent/voice.ts';
import { convertToWav, sweepAudio, TO_WAV } from './audio-files.ts';
import { type Backup, backupDatabase } from './backup.ts';
import type { Config } from './config.ts';
import { CreationMatch } from './creation-match.ts';
import { Creations, freePiece, sessionText } from './creations.ts';
import { cleanDetail, DETAIL_MAX, type SongDetails, Store } from './db.ts';
import { addDemoSong } from './demo-song.ts';
import { guard } from './guard.ts';
import {
  type BounceJob,
  bounceFileName,
  bounceDir as bounceFolder,
  bounceTags,
  HostBounces,
  type HostBouncesOptions,
  isBounceFormat,
} from './host-bounce.ts';
import { hostDevicesRoutes } from './host-devices.ts';
import { noteRender, sweepRenders } from './host-renders.ts';
import { installedPluginRoutes } from './installed-plugins.ts';
import {
  engineWarnings,
  idList,
  Links,
  linkRoutes,
  type OfferedCreation,
  type OfferedPiece,
  PendingSends,
  parseOffer,
  type ShareState,
} from './links.ts';
import { GONE, Live, type MusicJob, type MusicResult, NO_ANSWER, type PieceJob, type RenderJob } from './live.ts';
import { liveVoiceRoutes } from './live-voice.ts';
import { NetworkMidi } from './network-midi.ts';
import { omrRoutes } from './omr.ts';
import { PackHashes } from './pack-hashes.ts';
import { audioInfo, extractZip, importFolder, isUpload, saveStream } from './pack-import.ts';
import {
  availablePacks,
  Installer,
  installedPack,
  installedPinnedFiles,
  packFiles,
  refreshMaps,
  removePack,
  shippedMaps,
  tidyRenamed,
  useDataDir,
} from './pack-install.ts';
import { type Pack, Packs } from './packs.ts';
import { peaksOf } from './peaks.ts';
import { PluginLibrary, pluginLibraryRoutes } from './plugin-library.ts';
import { PluginRenders, pluginRenderRoutes } from './plugin-renders.ts';
import { pluginStateRoutes } from './plugin-states.ts';
import { scanRoutes } from './scans.ts';
import { songFileRoutes } from './song-file.ts';
import { packsTurn } from './song-file-shared.ts';
import { SongSizes } from './song-stats.ts';
import { speechRoutes } from './speech.ts';
import { stagesText } from './stages-text.ts';
import { studioName } from './studio-name.ts';

const ISOLATION = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
};

/** sha256 of a file as hex, read a piece at a time (recordings are big). */
function fileSha256(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', fail)
      .on('end', () => done(hash.digest('hex')));
  });
}

/**
 * How long a closing server waits for the live channel's connections to answer its goodbye, and for
 * requests under way to end, before it drops them.
 */
const CLOSE_GRACE = 1000;

export interface Services {
  store: Store;
  packs: Packs;
  live: Live;
  creations: Creations;
  /** The songs' FLAC and AIFF files made WAV, once, as the server starts: how many. */
  audioSwept: Promise<number>;
  /** The in-app agent's jobs. */
  jobs: Jobs;
  /** The agent's notices outside HO[LO], for devices that turned them on. */
  notify: Notify;
  /** The bounces the host makes for devices that ask it to. */
  bounces: HostBounces;
}

/** What a test puts in place of the server's own. */
export interface AppOptions {
  /** The process a bounce on the host is rendered in (host-bounce.ts). */
  bounceSpawn?: HostBouncesOptions['spawn'];
  /** How long after start the packs' files start being read in the background (default 5 s). */
  hashAfterMs?: number;
  /** The clock the packs' files are read by (a test's). */
  hashClock?: () => number;
  /** This computer's name (a test's: os.hostname() otherwise), as a creation's music history names the studio. */
  computerName?: string;
}

export async function buildApp(
  config: Config,
  options: AppOptions = {},
): Promise<{ app: FastifyInstance; services: Services }> {
  const app = Fastify({ logger: { level: process.env.HOLO_LOG ?? 'warn' }, bodyLimit: 64 * 1024 * 1024 });
  const store = new Store(config.dataDir);
  // an installed copy's first start: the demo song, so there's something to hear
  if (config.install === 'installer') addDemoSong(store);
  // audio kept as FLAC or AIFF (before uploads were made WAV) made WAV, so every renderer reads it
  const audioSwept = sweepAudio(config.dataDir)
    .then((n) => {
      if (n) console.log(`${n} audio file${n === 1 ? '' : 's'} made WAV`);
      return n;
    })
    .catch((err: unknown) => {
      console.warn(`The audio files couldn't be checked (${err instanceof Error ? err.message : String(err)})`);
      return 0;
    });
  // the packs' maps (from the packs repository, at the commit packs.lock.json pins) kept in the data folder
  useDataDir(config.dataDir);
  // (a pack HO[LO] pins: its files known by their pinned sha256, as the map it was installed from has them;
  // any other's worked out as they're first asked for, and kept beside the packs)
  const packs = new Packs(join(config.dataDir, 'packs'), {
    pinned: (id) => Boolean(shippedMaps()?.lock.packs[id.toLowerCase()]),
    pinnedFiles: installedPinnedFiles,
    hashes: new PackHashes(join(config.dataDir, 'pack-hashes')),
    // (the server up first: the background starts reading files a little after)
    hashAfterMs: options.hashAfterMs ?? 5000,
    ...(options.hashClock ? { hashClock: options.hashClock } : {}),
  });
  // the installed packs whose pinned map changed (their samples didn't, or were only renamed) play by
  // the new one, read here as each is switched; a renamed file's old name goes after (pack-renames.ts)
  void refreshMaps(join(config.dataDir, 'packs'), { log: (line) => console.warn(line), switched: () => packs.scan() })
    .then((names) => {
      for (const name of names) console.log(`${name}: its map is brought up to date`);
      // (read again if a pinned pack was read before its map was here: its files are known by it now)
      if (packs.mappedSince()) packs.scan();
      return tidyRenamed(join(config.dataDir, 'packs'));
    })
    .catch((err: unknown) =>
      console.warn(`The packs' maps couldn't be checked (${err instanceof Error ? err.message : String(err)})`),
    );
  // the key a runner on this computer says, so only it is handed the agent's jobs
  let key: string | null = null;
  try {
    key = runnerKey(config.dataDir);
  } catch (err) {
    console.warn(
      `The runner key couldn't be made in ${config.dataDir} (${err instanceof Error ? err.message : String(err)}): renders work, the agent's jobs wait for it`,
    );
  }
  const live = new Live({ key });
  // every open studio told when the packs may have changed (installed, removed, a song file's brought):
  // it asks for the list again, and lets go of what it holds of any that's another now
  packs.onScan(() => live.tell({ type: 'packs' }));
  // (nothing is started for these until a device asks for a bounce)
  const bounces = new HostBounces({
    dataDir: config.dataDir,
    ...(options.bounceSpawn ? { spawn: options.bounceSpawn } : {}),
  });
  live.latestRevision = (id) => store.row(id)?.revision ?? null;
  const creations = new Creations(config.creationsDir);
  /** The engine this studio plays: what an experience's pinned engine is measured against. */
  const studio = studioEngine(config.repoDir);

  // every response may be part of a cross-origin isolated page
  app.addHook('onSend', async (_req, reply) => {
    for (const [k, v] of Object.entries(ISOLATION)) reply.header(k, v);
  });

  // JSON and text go out compressed (a song is a fifth of its size as brotli); other devices reach
  // the server through a proxy that compresses nothing. Audio is left alone, and the studio's own
  // files come compressed from the build, so a light setting is enough here
  await app.register(fastifyCompress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } },
  });

  app.setErrorHandler((err, _req, reply) => {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof SessionError || err instanceof OpError) return reply.code(400).send({ error: message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: message });
  });

  /** Set while the server stops: drops what's left once CLOSE_GRACE is up. */
  let dropping: NodeJS.Timeout | null = null;
  await app.register(fastifyWebsocket, {
    // Stopping. The plugin's own goodbye waits for every peer to answer (ws gives one that doesn't
    // 30 s), and the server waits for it and for any request under way (a listen, for minutes). So
    // each live connection is told so (1001), and after CLOSE_GRACE whatever's left is dropped.
    preClose(done) {
      const wss = app.websocketServer;
      for (const ws of wss.clients) ws.close(1001, 'HO[LO] is stopping');
      dropping = setTimeout(() => {
        for (const ws of wss.clients) ws.terminate();
        app.server.closeAllConnections();
      }, CLOSE_GRACE);
      dropping.unref();
      // no new connections (an upgrade now is answered 503)
      wss.close();
      done();
    },
  });
  // pages from other sites can't open the live channel or use the agent (before the routes, so it
  // covers them all)
  guard(app, config.allowedHosts ?? []);
  app.register(async (scope) => {
    scope.get('/api/live', { websocket: true }, (socket) => live.attach(socket));
  });

  // ---- health and settings ----

  /** Which studio this server hands out: a hash of its page (whose scripts are named by their contents). */
  const build = (() => {
    try {
      return createHash('sha256')
        .update(readFileSync(join(config.webDir, 'index.html')))
        .digest('hex')
        .slice(0, 16);
    } catch {
      return null;
    }
  })();
  const version = '0.37.1';
  app.get('/api/health', async () => {
    const editor = live.state().state;
    return {
      ok: true,
      version,
      build,
      // how HO[LO] was installed here (installer, docker, checkout): what the studio tells people to run
      install: config.install,
      // the supervisor that started it (an installed copy's): how it knows its own server from another
      ...(config.hostId ? { host: config.hostId } : {}),
      // a studio playing or recording, a bounce the host is making, or a request the agent is working
      // on: an update waits for it (tools/update.mjs)
      busy: editor?.playing === true || editor?.recording === true || bounces.busy() || agent.jobs.working(),
      engine: { ...studio, label: engineLabel(studio) },
    };
  });

  // A copy of the songs' database, before a new version starts (tools/update.mjs asks, as this
  // computer's owner: with the runner key, as `holo pair` does). One is made at a time: asked again
  // meanwhile, the answer is that copy's.
  let copying: Promise<Backup> | null = null;
  app.post('/api/backup', async (req, reply) => {
    if (!live.isRunnerKey(req.headers['x-holo-runner-key']))
      return reply.code(403).send({ error: 'That isn’t this HO[LO]’s runner key' });
    copying ??= backupDatabase(store, config.dataDir, version).finally(() => {
      copying = null;
    });
    try {
      const made = await copying;
      if (made.ok) return { file: made.file, size: made.size };
      return reply.code(507).send({
        error: 'The data folder’s disk hasn’t room for a copy of the songs’ database',
        need: made.need,
        free: made.free,
      });
    } catch (err) {
      req.log.error(err, 'the songs’ database couldn’t be copied');
      return reply.code(500).send({ error: 'The songs’ database couldn’t be copied' });
    }
  });

  app.get('/api/settings', async () => ({ middleC: store.setting('middleC') ?? 'C3' }));
  app.put<{ Body: { middleC?: string } }>('/api/settings', async (req) => {
    if (req.body.middleC === 'C3' || req.body.middleC === 'C4') store.setSetting('middleC', req.body.middleC);
    return { middleC: store.setting('middleC') ?? 'C3' };
  });

  // ---- your presets: effects', instruments' sounds, chains and tracks as sounds (edits/presets.ts) ----

  app.get<{ Querystring: { kind?: string; type?: string } }>('/api/presets', async (req) =>
    store.presets(req.query.kind || undefined, req.query.type || undefined),
  );
  // one kept (the same kind, type and name: replaced), or several brought in (an array: names kept, " 2" on a clash)
  app.post<{ Body: unknown }>('/api/presets', async (req, reply) => {
    const body = req.body;
    if (Array.isArray(body)) {
      if (!body.every(isNewPreset))
        return reply
          .code(400)
          .send({ error: 'Each preset is {kind, type, name, data} (holo presets export makes them)' });
      return reply.code(201).send(body.map((x) => store.savePreset(x, true)));
    }
    if (!isNewPreset(body))
      return reply.code(400).send({ error: `A preset is {kind: ${PRESET_KINDS.join('|')}, type, name, data}` });
    return reply.code(201).send(store.savePreset(body));
  });
  app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/presets/:id', async (req, reply) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 80) return reply.code(400).send({ error: 'A preset’s name, 1 to 80 characters' });
    try {
      const row = store.renamePreset(req.params.id, name);
      return row ?? reply.code(404).send({ error: 'No such preset' });
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.delete<{ Params: { id: string } }>('/api/presets/:id', async (req, reply) =>
    store.deletePreset(req.params.id) ? { ok: true } : reply.code(404).send({ error: 'No such preset' }),
  );

  // ---- projects ----

  // (with each song's length, tracks and the size of its own files: song-stats.ts)
  const sizes = new SongSizes((id) => audioDir(id));
  app.get('/api/projects', async () => {
    // (a song whose Send waits: the computer it waits for, or '' for the runner here)
    const waits = new Map(
      live.musicWaitingFor().map((w) => [w.project, w.link ? (links.view(w.link)?.name ?? '') : '']),
    );
    return Promise.all(
      store.list().map(async (row) => ({
        ...row,
        bytes: await sizes.of(row.id),
        ...(waits.has(row.id) ? { waitingFor: waits.get(row.id) } : {}),
      })),
    );
  });

  app.post<{ Body: { title?: string; doc?: unknown } }>('/api/projects', async (req, reply) => {
    const project = req.body.doc ? parseProject(req.body.doc) : newProject(req.body.title?.trim() || 'Untitled');
    if (store.get(project.id)) project.id = newId('prj');
    const saved = store.save({ ...project, revision: 0 }, null, 'studio');
    return reply.code(201).send(saved);
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    const project = store.get(req.params.id);
    return project ?? reply.code(404).send({ error: 'No such project' });
  });

  app.put<{
    Params: { id: string };
    Body: { doc: unknown; baseRevision: number | null; author?: string; copy?: boolean };
  }>('/api/projects/:id', async (req, reply) => {
    const project = parseProject(req.body.doc);
    if (project.id !== req.params.id) return reply.code(400).send({ error: 'The id does not match' });
    // (a song in the bin stays there: a studio still on it would bring it back without its recordings)
    if (store.binned(project.id))
      return reply.code(410).send({ error: 'This song was moved to the bin', reason: 'binned' });
    const saved = store.save(project, req.body.baseRevision ?? null, req.body.author ?? 'studio');
    if (!saved) return reply.code(409).send({ error: 'Changed elsewhere', current: store.get(project.id) });
    // other open studios with this song learn it changed (`copy`: to the creation's copy of its piece, which
    // one with it open takes as one undo step: holo mcp's piece_pull)
    live.tell({ type: 'saved', project: saved.id, revision: saved.revision, ...(req.body.copy ? { copy: true } : {}) });
    return { revision: saved.revision, modified: saved.modified };
  });

  // sheet music on its way into songs: photographed or scanned pages, and their systems
  const scans = scanRoutes(app, {
    dataDir: config.dataDir,
    projectExists: (id) => !!store.get(id),
    changed: (scan) => live.tell({ type: 'scan', id: scan.id, project: scan.project }),
  });

  // the recognition engines, which read scanned pages into songs: their container in Docker, or one the
  // server runs itself (stopped with it)
  const engines = omrRoutes(app, {
    url: config.omrUrl ?? null,
    image: config.omrImage ?? null,
    unset: config.omrUnset ?? false,
    dataDir: config.dataDir,
    scan: scans.get,
    save: scans.save,
    project: (id) => store.get(id),
  });

  // Settings › Other devices: HO[LO] on the tailnet, through the runner on this computer
  hostDevicesRoutes(app, { live, install: config.install });

  // the in-app agent: devices, settings, requests and their jobs, and the routes its tools call
  const agent = agentRoutes(app, {
    store,
    live,
    repoDir: config.repoDir,
    version,
    dataDir: config.dataDir,
    scans,
    // the tools run on this computer, beside the runner: they reach the server here
    base: () => {
      const address = app.server.address();
      return `http://127.0.0.1:${address && typeof address === 'object' ? address.port : config.port}`;
    },
  });
  // every open studio hears when a linked computer, what it shares or what waits for it changes: its Songs
  // say how each experience stands
  const linksMoved = () => void live.tell({ type: 'links' });
  live.waitingChanged = linksMoved;
  // an experience's music on another computer, linked here by `holo link` there (links.ts)
  const links = new Links({
    db: store.database,
    changed: () => linksMoved(),
    removed: (id) => live.dropLink(id),
    connected: (id) => live.linkConnected(id),
    stays: (id) => live.linkStays(id),
    waiting: (id, creation) => live.musicWaitingFor().filter((w) => w.link === id && w.creation === creation).length,
    plugins: (id) => live.linkClient(id)?.plugins?.plugins.length ?? null,
  });
  /** Pieces a link offers whose songs may be what their files say already: looked at as they come. */
  const lookOver = (shared: readonly OfferedCreation[]) => {
    for (const c of shared)
      for (const { sha, plain, ...p } of c.pieces) if (sha) listedPiece(c, p, () => ({ sha, plain: plain ?? sha }));
  };
  live.links = {
    hello: (token, offer, missing) => {
      const link = links.linkFor(token);
      if (!link)
        return {
          ok: false,
          error: 'This link isn’t known here: it was unlinked, or never approved. Run holo link again to ask.',
        };
      const shared = links.offered(link.id, parseOffer(offer), idList(missing));
      lookOver(shared);
      return {
        ok: true,
        id: link.id,
        name: link.name,
        offer: shared,
        stopped: links.stopped(link.id),
        warnings: engineWarnings(shared, studio),
      };
    },
    offer: (id, offer, missing) => {
      const shared = links.offered(id, parseOffer(offer), idList(missing));
      lookOver(shared);
      linksMoved();
      return shared;
    },
    shares: (id, creation) => links.shares(id, creation),
    shared: (id) => links.shared(id),
    presence: (id, connected, name, warnings) => {
      // (when it was last here, said while it's away)
      if (!connected) links.seen(id);
      linksMoved();
      // a creation pinned to a newer engine than this studio's: every Send from here would be refused, so said at once
      if (warnings.length) live.tell({ type: 'link-engine', name, warnings });
    },
  };
  // installed plugins, through the studios whose HO[LO] Engines host them (the agent's, holo's), and
  // freezes rendered by plugin hosts linked here
  installedPluginRoutes(app, { live });
  const pluginRenders = new PluginRenders(live);
  bounces.delegate = (ask) => pluginRenders.delegate(ask);
  bounces.reachable = pluginRenders.reachable;
  pluginRenderRoutes(app, pluginRenders);
  linkRoutes(app, {
    links,
    device: (header) => agent.auth.device(header)?.id ?? null,
    sharing: (id) => {
      live.linkSharing(id, links.stopped(id));
      linksMoved();
    },
    asked: (name, titles) => live.toDevices({ type: 'link-asks', name, creations: titles }),
  });

  // speech to text for voice requests: set up and run by the runner on this computer
  const speech = speechRoutes(app, {
    live,
    dataDir: config.dataDir,
    device: (header) => agent.auth.device(header)?.id ?? null,
  });
  // a voice request's take split into its words and its melodies, for the bar to show before it's sent
  const voice = voiceRoutes(app, {
    attachments: agent.attachments,
    device: (header) => agent.auth.device(header)?.id ?? null,
    enabled: agent.enabled,
    speech,
    dataDir: config.dataDir,
  });
  // a bounce the host made for a device the agent knows: its notice outside HO[LO], as the agent's are sent;
  // a freeze, once rendered: the track frozen to it (or, changed meanwhile, not: its render goes)
  bounces.onEnd = (job, device) => {
    if (job.freeze) {
      // (a render for a bounce: the track isn't frozen to it)
      if (job.state === 'done' && !job.freeze.only) void frozeTo(job);
      return;
    }
    if (device) agent.notify.bounced(job, device);
  };
  const frozeTo = async (job: BounceJob): Promise<void> => {
    const freeze = job.freeze;
    const file = freeze?.file;
    if (!freeze || !file) return;
    // (and its plugin's other outputs' renders, each a file of the song's)
    const outputs = freeze.outputs ?? [];
    const op: Op = {
      op: 'setFrozen',
      track: freeze.track,
      frozen: {
        file: file.id,
        key: freeze.key,
        rate: file.rate,
        ...(outputs.length ? { outputs: outputs.map((o) => ({ pair: o.pair, file: o.file.id })) } : {}),
      },
      file,
      ...(outputs.length ? { files: outputs.map((o) => o.file) } : {}),
    };
    // (a studio that doesn't answer, a page the browser keeps but has stopped, or one whose connection
    // went: the next that has the song open does it, or it's done here)
    const done = await applyChanges(job.project, [op], 'HO[LO]', `Freeze ${job.name.replace(/ \(frozen\)$/, '')}`, {
      answered: true,
    }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err), code: 500 }));
    if (!('error' in done)) {
      freeze.landed = true;
      return;
    }
    // (changed while it rendered, or the song gone: the render is nobody's)
    for (const id of [file.id, ...outputs.map((o) => o.file.id)])
      rmSync(join(config.dataDir, 'audio', job.project.replace(/[^\w-]/g, ''), `${id}.wav`), { force: true });
    job.state = 'failed';
    job.error = /changed since/.test(done.error)
      ? `${job.name.replace(/ \(frozen\)$/, '')} changed while it was being frozen: freeze it again`
      : done.error;
    freeze.file = null;
    job.file = null;
    job.path = null;
  };

  // Scan's old AI buttons: reading a scan with AI is the agent's now, from the bar
  const moved = async (_req: unknown, reply: FastifyReply) =>
    reply.code(410).send({ error: 'Reading scans with AI moved to the bar (Ctrl /)' });
  app.get('/api/ai', moved);
  app.get('/api/ai/jobs', moved);
  app.post('/api/scans/:id/ai', moved);
  app.post('/api/ai/jobs/:id/cancel', moved);

  // a song to the bin; `piece=remove`: a creation's song takes its piece out of the creation too (first,
  // through the route that writes it, removePieceOf below: refused, the song stays and says why; waiting
  // for its runner or link, it goes and is said so)
  app.delete<{ Params: { id: string }; Querystring: { piece?: string } }>('/api/projects/:id', async (req, reply) => {
    let removed: Record<string, unknown> | null = null;
    if (req.query?.piece === 'remove') {
      const project = store.get(req.params.id);
      if (!project) return reply.code(404).send({ error: 'No such project' });
      const r = await removePieceOf(project);
      if (r.status >= 300) return reply.code(r.status).send(r.body);
      removed = r.body;
    }
    const title = store.row(req.params.id)?.title ?? null;
    if (!store.remove(req.params.id)) return reply.code(404).send({ error: 'No such project' });
    // its recordings and its scans go with it
    rmSync(audioDir(req.params.id), { recursive: true, force: true });
    scans.removeFor(req.params.id);
    // a reply waiting on it has nowhere to be read: no device's dot for it stays
    agent.jobs.seen(req.params.id);
    // the studios with it open open another (an empty one)
    live.tell({ type: 'binned', project: req.params.id, title }, req.params.id);
    return { ok: true, ...(removed ? { removed } : {}) };
  });

  // who a song of yours is by and the album it's on (a creation's song is its creation's); each one
  // given is set, null or empty clears it, one left out stays as it is
  app.put<{ Params: { id: string }; Body: { artist?: unknown; album?: unknown } }>(
    '/api/projects/:id/details',
    async (req, reply) => {
      const details: SongDetails = {};
      for (const field of ['artist', 'album'] as const) {
        const raw = req.body?.[field];
        if (raw === undefined) continue;
        if (raw !== null && typeof raw !== 'string')
          return reply.code(400).send({ error: `${field} is a name, or null for none` });
        const name = cleanDetail(raw);
        if (name && name.length > DETAIL_MAX)
          return reply.code(400).send({ error: `An ${field}'s name is ${DETAIL_MAX} characters at most` });
        details[field] = name;
      }
      const project = store.get(req.params.id);
      if (!project) return reply.code(404).send({ error: 'No such project' });
      if (project.origin)
        return reply.code(400).send({ error: `This song is ${project.origin.creation}'s; it stays with its creation` });
      store.setDetails(project.id, details);
      const row = store.row(project.id);
      return { ok: true, artist: row?.artist ?? null, album: row?.album ?? null };
    },
  );

  app.get<{ Params: { id: string } }>('/api/projects/:id/history', async (req) => store.history(req.params.id));
  app.get<{ Params: { id: string; rev: string } }>('/api/projects/:id/history/:rev', async (req, reply) => {
    return store.revision(req.params.id, Number(req.params.rev)) ?? reply.code(404).send({ error: 'No such revision' });
  });

  /** Readable text for the AI and the command line. */
  app.get<{ Params: { id: string }; Querystring: { track?: string; from?: string; to?: string; middleC?: string } }>(
    '/api/projects/:id/describe',
    async (req, reply) => {
      const project = store.get(req.params.id);
      if (!project) return reply.code(404).send({ error: 'No such project' });
      reply.type('text/plain; charset=utf-8');
      const middleC = (req.query.middleC ?? store.setting('middleC') ?? 'C3') === 'C4' ? 'C4' : 'C3';
      if (!req.query.track) return describeSong(project) + stagesText(project);
      const track = findTrack(project, req.query.track);
      if (!track) return reply.code(404).send(`No track "${req.query.track}"`);
      const from = req.query.from ? parsePosition(project.meter, req.query.from) : 0;
      const to = req.query.to ? parsePosition(project.meter, req.query.to) : Number.POSITIVE_INFINITY;
      return describeNotes(project, track, { from, to, middleC });
    },
  );

  /**
   * Changes to a song from outside the studio (the AI, the command line, a freeze the host rendered):
   * the studio that has it open applies them, as one step you can undo, and saves; with none open
   * they're applied and saved here.
   */
  async function applyChanges(
    projectId: string,
    ops: Op[],
    author: string,
    label: string,
    /**
     * `answered`: made whether or not a studio answers (a freeze the host rendered): a studio that has
     * the song open and doesn't answer (stopped, or gone) is passed over for the next, most recently
     * active first, and with none that answers it's made here (a studio that had it open catches up).
     */
    o: { answered?: boolean } = {},
  ): Promise<{ via: 'studio' | 'server'; revision: number | undefined } | { error: string; code: number }> {
    const editors = o.answered ? live.editors(projectId) : [live.editor(projectId)].filter((e) => e !== null);
    for (const editor of editors) {
      const answer = await live.request(
        editor,
        { type: 'ops', project: projectId, ops, author, label },
        8000,
        o.answered === true,
      );
      if (answer.ok) return { via: 'studio', revision: answer.revision };
      if (o.answered && (answer.error === NO_ANSWER || answer.error === GONE)) continue;
      return { error: answer.error ?? 'The studio refused the change', code: 400 };
    }
    const project = store.get(projectId);
    if (!project) return { error: 'No such project', code: 404 };
    let next: Project;
    try {
      next = applyOps(project, ops);
      // (the steps of a ramp or a fermata they leave out of date made afresh, as the studio does)
      const tempo = tempoUpToDate(next);
      if (tempo) next = applyOps(next, [tempo]);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err), code: 400 };
    }
    const saved = store.save(next, project.revision, author);
    if (!saved) return { error: 'Changed while applying; try again', code: 409 };
    // a studio with this song open (but not answering just now) catches up
    live.tell({ type: 'saved', project: saved.id, revision: saved.revision });
    return { via: 'server', revision: saved.revision };
  }

  /**
   * Changes from the AI or the command line. If a studio has the song open, it applies them (as a
   * step you can undo) and saves; otherwise they're applied here.
   */
  app.post<{ Params: { id: string }; Body: { ops: Op[]; author?: string; label?: string } }>(
    '/api/projects/:id/ops',
    async (req, reply) => {
      const { ops, author = 'AI', label = 'Changes' } = req.body;
      if (!Array.isArray(ops) || ops.length === 0) return reply.code(400).send({ error: 'No operations' });
      const done = await applyChanges(req.params.id, ops, author, label);
      if ('error' in done) return reply.code(done.code).send({ error: done.error });
      return done;
    },
  );

  // ---- MIDI files ----

  app.addContentTypeParser(
    ['audio/midi', 'audio/x-midi', 'application/octet-stream'],
    { parseAs: 'buffer' },
    (_r, body, done) => done(null, body),
  );

  /**
   * What an imported file's parts may play: the installed packs, and (for a word on one that would sound
   * better) those that could be installed, as far as they're known here without waiting on the network.
   */
  const importLibrary = async (): Promise<Library> => {
    let available: Library['available'] = [];
    try {
      available = (await availablePacks()).map((m) => ({
        id: m.id,
        name: m.name,
        bytes: (m as { bytes?: number }).bytes ?? null,
        instruments: m.instruments.map((i) => ({ name: i.name, title: i.title, category: i.category })),
        sounds: (m.sounds ?? []) as unknown as AvailablePack['sounds'],
        installed: installedPack(join(config.dataDir, 'packs'), m.id) !== null,
      }));
    } catch {
      // (offline: the choice is from what's installed all the same)
    }
    return { packs: packs.summaries() as unknown as PackSummary[], available };
  };

  /** A song read from a file, its parts on instruments that fit them (or stand-ins, when asked). */
  const fitted = async (project: Project, parts: PartHint[], mode: string | undefined) => {
    const lib = await importLibrary();
    return fitProject(project, parts, lib, mode === 'stand-in' ? 'stand-in' : 'fit');
  };

  // `said=1`: the song and what each part was given ({project, instruments, fuller}); else the song alone
  app.post<{ Querystring: { title?: string; instruments?: string; said?: string; keep?: string } }>(
    '/api/import/midi',
    async (req, reply) => {
      const body = req.body as Buffer;
      const file = readMidi(new Uint8Array(body));
      const read = projectFromMidi(file, req.query.title ?? 'Imported');
      const fit = await fitted(read, midiParts(file), req.query.instruments);
      // (keep=0: read to be merged into an open song, not a song of its own)
      const saved = req.query.keep === '0' ? parseProject(fit.project) : store.save(fit.project, null, 'import');
      return reply
        .code(201)
        .send(req.query.said ? { project: saved, instruments: fit.lines, fuller: fit.fuller } : saved);
    },
  );

  app.get<{ Params: { id: string } }>('/api/projects/:id/midi', async (req, reply) => {
    const project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const name = project.title.replace(/[^\w\- ]+/g, '').trim() || 'song';
    return reply
      .type('audio/midi')
      .header('content-disposition', `attachment; filename="${name}.mid"`)
      .send(Buffer.from(writeMidi(project)));
  });

  // ---- scores: MusicXML (and compressed .mxl) in, MusicXML out ----

  app.addContentTypeParser(
    ['application/vnd.recordare.musicxml+xml', 'application/vnd.recordare.musicxml', 'application/xml', 'text/xml'],
    { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 },
    (_r, body, done) => done(null, body),
  );

  app.post<{ Querystring: { title?: string; instruments?: string; said?: string; keep?: string } }>(
    '/api/import/score',
    async (req, reply) => {
      const body = req.body as Buffer;
      try {
        const text = await scoreFileText(new Uint8Array(body));
        const read = readMusicXml(text, (req.query.title ?? 'Imported').slice(0, 120));
        const fit = await fitted(read.project, read.parts, req.query.instruments);
        const saved =
          req.query.keep === '0' ? parseProject(fit.project) : store.save(parseProject(fit.project), null, 'import');
        return reply
          .code(201)
          .send(req.query.said ? { project: saved, instruments: fit.lines, fuller: fit.fuller } : saved);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : 'Not a score HO[LO] can read' });
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/projects/:id/musicxml', async (req, reply) => {
    const project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const name = project.title.replace(/[^\w\- ]+/g, '').trim() || 'score';
    return reply
      .type('application/vnd.recordare.musicxml+xml')
      .header('content-disposition', `attachment; filename="${name}.musicxml"`)
      .send(toMusicXml(notate(project)));
  });

  // ---- sample packs ----

  // (nothing waits for a file's sha256: one not known yet isn't said)
  app.get('/api/packs', async () => packs.summaries());
  app.post('/api/packs/rescan', async () => {
    packs.scan();
    return packs.summaries();
  });
  // the libraries HO[LO] ships maps for, installed from the Library (one at a time) as from `pnpm packs install`
  const packsDir = join(config.dataDir, 'packs');
  const installer = new Installer(packsDir, () => packs.scan());
  app.get('/api/packs/available', async () => {
    let shipped: Awaited<ReturnType<typeof availablePacks>>;
    try {
      shipped = await availablePacks();
    } catch (err) {
      // no network, and the maps not fetched yet: the installed packs still play
      return { packs: [], job: installer.job, offline: true, error: err instanceof Error ? err.message : String(err) };
    }
    return {
      packs: shipped.map((m) => {
        const have = installedPack(packsDir, m.id);
        return {
          id: m.id,
          name: m.name,
          license: m.license,
          credit: m.credit,
          // its samples' size on disk: what installing it takes
          bytes: (m as { bytes?: number }).bytes ?? null,
          files: packFiles(m).length,
          instruments: m.instruments.map((i) => ({ name: i.name, title: i.title, category: i.category })),
          // a palette's: what it is, the packs its sounds play, and the sounds
          ...(m.description ? { description: m.description } : {}),
          requires: m.requires ?? [],
          sounds: m.sounds ?? [],
          // installed, and its map is the one pinned (else `refresh` or a reinstall brings it up to date)
          installed: have !== null,
          current: have !== null && JSON.stringify(have) === JSON.stringify(m),
        };
      }),
      job: installer.job,
    };
  });
  app.get('/api/packs/install', async () => installer.job);
  app.post<{ Params: { id: string } }>('/api/packs/:id/install', async (req, reply) => {
    try {
      return reply.code(202).send(await installer.start(req.params.id));
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  /** The songs that play a pack (what removing it would silence), by title. */
  app.get<{ Params: { id: string } }>('/api/packs/:id/songs', async (req) => {
    const songs: { id: string; title: string }[] = [];
    for (const row of store.list()) {
      const project = store.get(row.id);
      if (project && songPacks(project).includes(req.params.id)) songs.push({ id: row.id, title: project.title });
    }
    return { songs };
  });
  /** Uninstall a pack, to make room: its samples go; songs that play it are silent there until it's back. */
  app.delete<{ Params: { id: string } }>('/api/packs/:id', async (req, reply) => {
    const id = req.params.id;
    if (installer.installing() === id)
      return reply.code(409).send({ error: `${installer.job?.name ?? id} is installing: remove it once it's done` });
    // (not while a song file's import is deciding where its packs go)
    const endTurn = await packsTurn(config.dataDir);
    try {
      const freed = removePack(packsDir, id);
      packs.scan();
      return { ok: true, id, freed };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      endTurn();
    }
  });
  // your own pack, uploaded as a ZIP (SFZ instruments, or folders of samples named by note)
  app.addContentTypeParser(['application/zip', 'application/x-zip-compressed'], (_req, payload, done) =>
    done(null, payload),
  );
  /**
   * A pack's ZIP: the name it's given, its license, and the upload's own file name (what it came from).
   * Each is taken only as one value (a query naming one twice is a list): anything else is let go.
   */
  type PackUpload = { Querystring: { name?: unknown; license?: unknown; file?: unknown } };
  const said = (v: unknown) =>
    typeof v === 'string'
      ? [...v]
          .map((c) => (c.charCodeAt(0) < 32 ? ' ' : c))
          .join('')
          .trim()
      : '';
  app.post<PackUpload>('/api/packs/import', async (req, reply) => {
    // (a body of another kind isn't streamed here: refused before anything is made)
    if (!isUpload(req.body)) return reply.code(415).send({ error: 'A pack is sent as a ZIP (application/zip)' });
    // unpacked beside the packs (on the same disk), so its samples are hard-linked into the pack, not copied
    const packsDir = join(config.dataDir, 'packs');
    mkdirSync(packsDir, { recursive: true });
    const work = mkdtempSync(join(packsDir, '.upload-'));
    try {
      const zip = join(work, 'pack.zip');
      await saveStream(req.body as NodeJS.ReadableStream, zip);
      const unpacked = join(work, 'unpacked');
      // (each file's sha256 worked out as it's unpacked: the pack's files are known when the import answers)
      const sums = new Map<string, string>();
      extractZip(zip, unpacked, (path, sha) => sums.set(path, sha));
      // (its id chosen, and the pack put there, one change to the packs at a time: song files' imports too)
      const endTurn = await packsTurn(config.dataDir);
      let pack: Pack;
      try {
        const name = said(req.query.name) || 'Imported pack';
        const license = typeof req.query.license === 'string' ? req.query.license : '';
        const placed: [string, string][] = [];
        pack = importFolder(unpacked, packsDir, {
          name,
          // (not the folder it was unpacked in here: two packs from that would look alike)
          from: basename(said(req.query.file)).slice(0, 200).trim() || `${name}.zip`,
          ...(license ? { license } : {}),
          placed: (source, rel) => {
            const sha = sums.get(source);
            if (sha) placed.push([rel, sha]);
          },
        });
        packs.record(pack.id, placed);
        packs.scan();
        // (any file not known yet worked out now, ahead of the rest of the background)
        packs.hashSoon(pack.id);
      } finally {
        endTurn();
      }
      return reply.code(201).send({ id: pack.id, name: pack.name, instruments: pack.instruments.map((i) => i.title) });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  /**
   * A file sent from disk, with its length, a tag and a date for the browser to check it by, and
   * ranges (what the static plugin does for the studio's own files: see below).
   */
  const sendFile = (reply: FastifyReply, path: string, type: string, cacheControl: string) =>
    reply
      .type(type)
      .header('cache-control', cacheControl)
      .sendFile(basename(path), dirname(path), { contentType: false });
  // a pack's file at the address of its sha256 never changes
  const PACK_FILE_KEPT = 'public, max-age=31536000, immutable';

  app.get<{ Params: { pack: string; name: string } }>('/api/packs/:pack/instruments/:name', async (req, reply) => {
    // tagged by its content, so a studio that has it already gets a short answer and no body; with
    // what its files are asked for by (their sha256, where known: nothing waits for one) and its stamp
    // (made once, and again as more of its pack's files come to be known)
    await packs.prepareHeld(req.params.pack, req.params.name);
    const answer = packs.instrumentAnswer(req.params.pack, req.params.name);
    if (!answer) return reply.code(404).send({ error: 'No such instrument' });
    const { body, etag } = answer;
    reply.header('etag', etag).header('cache-control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type('application/json; charset=utf-8').send(body);
  });
  /**
   * A pack's file as a device asks for it: by its sha256 (`?h=`). An address that isn't the file's now (a
   * page still on the map of a pack since installed again, or a file written since) is refused (409), for
   * the page to ask for the pack's map again rather than keep these bytes under it. Said with its bytes'
   * sha256 where it's known (`holo-pack-stamp`), and kept for good only when that's the address's and
   * nothing has written to the file since: a pinned pack's isn't read through for it (the device checks
   * the bytes it gets), and one installed from a folder of other files has other bytes under the pinned
   * name. An address without one (an older studio's, or a file whose sha256 isn't known yet) is answered as
   * the file is now, asked again each time.
   */
  const packFile = async (reply: FastifyReply, pack: string, rel: string, query: unknown, type: string) => {
    const q = query as { h?: unknown };
    const a = await packs.ask(pack, rel, typeof q.h === 'string' ? q.h : null);
    if (!a) return reply.code(404).send({ error: 'No such file' });
    if (a.refuse) return reply.code(409).send({ error: `${pack}'s ${rel} isn't that file now: ask for its map again` });
    if (a.said) reply.header('holo-pack-stamp', a.said);
    return sendFile(reply, a.path, type, a.forGood ? PACK_FILE_KEPT : 'no-cache');
  };
  app.get<{ Params: { pack: string; name: string } }>('/api/packs/:pack/impulses/:name', async (req, reply) => {
    const found = packs.impulse(req.params.pack, req.params.name);
    if (!found) return reply.code(404).send({ error: 'No such impulse response' });
    return packFile(reply, req.params.pack, found.rel, req.query, 'audio/wav');
  });
  app.get<{ Params: { pack: string; '*': string } }>('/packs/:pack/files/*', async (req, reply) => {
    const rel = req.params['*'];
    const type = rel.endsWith('.flac') ? 'audio/flac' : rel.endsWith('.ogg') ? 'audio/ogg' : 'audio/wav';
    return packFile(reply, req.params.pack, rel, req.query, type);
  });

  // ---- HO[LO] Engine: where to get the one that carries a studio's engine ----

  /**
   * CI builds HO[LO] Engine whenever main's engine changes, and publishes it as a pre-release named for
   * the engine's fingerprint (.github/workflows/engine.yml); a build of this checkout
   * (`pnpm engine:build --release`) stands before it. HOLO_ENGINE_REPO names a fork's repository.
   */
  const engineRepo = process.env.HOLO_ENGINE_REPO ?? 'shooter-git/holo-desk';
  const engineDir = process.env.HOLO_ENGINE_DIR ?? join(config.repoDir, 'apps/companion/dist');
  /** Each computer's download, by the platform and architecture its Engine reports. */
  const ENGINE_FILES: Record<string, string> = {
    'win32-x64': 'holo-engine-windows-x64.exe',
    'win32-arm64': 'holo-engine-windows-arm64.exe',
    'linux-x64': 'holo-engine-linux-x64.zip',
    'darwin-arm64': 'holo-engine-macos-arm64.zip',
    'darwin-x64': 'holo-engine-macos-x64.zip',
  };
  type EngineDownload = { target: string; file: string; size: number; url: string };
  /** What GitHub said of each engine's pre-release, for a while (an hour of asking stays well inside its limits). */
  const releases = new Map<string, { at: number; downloads: EngineDownload[]; page: string | null }>();
  const releaseFor = async (engine: string) => {
    const cached = releases.get(engine);
    if (cached && Date.now() - cached.at < (cached.downloads.length ? 30 : 5) * 60_000) return cached;
    let found: { at: number; downloads: EngineDownload[]; page: string | null } = {
      at: Date.now(),
      downloads: [],
      page: null,
    };
    try {
      const res = await fetch(
        `https://api.github.com/repos/${engineRepo}/releases/tags/engine-${engine.slice(0, 12)}`,
        {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'holo-desk' },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (res.ok) {
        const rel = (await res.json()) as {
          body?: string;
          html_url?: string;
          assets?: { name: string; size: number; browser_download_url: string }[];
        };
        // the twelve characters name it; its notes carry the whole fingerprint
        if (rel.body?.includes(engine)) {
          const assets = rel.assets ?? [];
          found = {
            at: Date.now(),
            page: rel.html_url ?? null,
            downloads: Object.entries(ENGINE_FILES).flatMap(([target, file]) => {
              const a = assets.find((x) => x.name === file);
              return a ? [{ target, file, size: a.size, url: a.browser_download_url }] : [];
            }),
          };
        }
      }
    } catch {
      // GitHub out of reach: nothing to offer this time
    }
    releases.set(engine, found);
    return found;
  };
  app.get<{ Querystring: { engine?: string } }>('/api/engine', async (req, reply) => {
    const engine = req.query.engine ?? '';
    if (!/^[0-9a-f]{64}$/.test(engine)) return reply.code(400).send({ error: 'Ask with ?engine=<the fingerprint>' });
    // a build of this checkout, when it carries that engine
    try {
      const local = (JSON.parse(readFileSync(join(engineDir, 'engine.json'), 'utf8')) as { engine?: string }).engine;
      if (local === engine) {
        const downloads = Object.entries(ENGINE_FILES).flatMap(([target, file]) => {
          const path = join(engineDir, file);
          return existsSync(path)
            ? [{ target, file, size: statSync(path).size, url: `/api/engine/files/${encodeURIComponent(file)}` }]
            : [];
        });
        if (downloads.length) return { engine, from: 'this checkout', page: null, downloads };
      }
    } catch {
      // none built here
    }
    const rel = await releaseFor(engine);
    return { engine, from: rel.downloads.length ? 'github' : null, page: rel.page, downloads: rel.downloads };
  });
  // a build of this checkout's (pnpm engine:build --release), when there is one
  app.get<{ Params: { file: string } }>('/api/engine/files/:file', async (req, reply) => {
    const file = req.params.file;
    const path = join(engineDir, file);
    if (!Object.values(ENGINE_FILES).includes(file) || !existsSync(path))
      return reply.code(404).send({ error: 'No such download here' });
    reply.header('content-disposition', `attachment; filename="${file}"`);
    return sendFile(
      reply,
      path,
      file.endsWith('.exe') ? 'application/vnd.microsoft.portable-executable' : 'application/zip',
      'no-cache',
    );
  });

  // ---- creations ----

  /**
   * Where a creation is: on this computer's disk (the creations folder), or on another computer whose
   * link offers it. By its id when one is given (a creation of the same name elsewhere is another),
   * else by its name: the disk's first (a song from before ids), else the one link that offers that
   * name. A creation on the disk and offered by a link under one id is the disk's.
   */
  type Place = {
    id: string | null;
    name: string;
    title: string;
    layout: 'public' | 'private';
    engine: PinnedEngine | null;
    canRender: boolean;
  } & (
    | { kind: 'disk' }
    | { kind: 'link'; id: string; link: { id: string; name: string }; state: ShareState; pieces: OfferedPiece[] }
  );
  const linked = () => links.known();
  /** The linked creations of a name: those shared now, when any is (one that isn't doesn't stand in its way). */
  const ofName = (name: string) => {
    const all = linked().filter((x) => x.c.name === name);
    const now = all.filter((x) => !x.c.away);
    return now.length ? now : all;
  };
  const place = (name: string, id?: string | null): Place | null => {
    const disk = creations.info(name, id);
    if (disk) {
      const m = disk.manifest;
      return {
        kind: 'disk',
        id: m.id ?? null,
        name: m.name,
        title: m.title,
        layout: m.layout ?? 'public',
        engine: m.engine ?? null,
        canRender: Array.isArray(m.render?.command) && typeof m.render?.output === 'string',
      };
    }
    const all = linked();
    const named = ofName(name);
    const hit = id ? all.find((x) => x.c.id === id) : named.length === 1 ? named[0] : undefined;
    if (!hit) return null;
    const { c, link, state } = hit;
    return {
      kind: 'link',
      id: c.id,
      name: c.name,
      title: c.title,
      layout: c.layout,
      engine: c.engine,
      canRender: c.canRender,
      link: { id: link.id, name: link.name },
      state,
      pieces: c.pieces,
    };
  };
  /** Where a song's creation is (by the id it knows it by), or null. */
  const placeOfSong = (project: Project): Place | null =>
    project.origin ? place(project.origin.creation, store.creationLink(project.id).creationId) : null;
  /** Why a linked creation can't be reached now, in words (null: it can), and when that ends. */
  const unreached = (where: Place): { why: string; until: string } | null => {
    if (where.kind !== 'link' || where.state === 'connected') return null;
    const { name } = where.link;
    if (where.state === 'offline') return { why: `${name} is offline`, until: 'as soon as it’s back' };
    if (where.state === 'missing')
      return { why: `${name} can’t find ${where.title}’s folder`, until: 'once the folder is back' };
    return { why: `${where.title} isn’t being shared from ${name} right now`, until: 'once it’s shared again' };
  };
  /** A creation that isn't here: on no link either, or (two links offering one name) not said which. */
  const nowhere = (reply: FastifyReply, name: string) =>
    reply.code(404).send({
      error:
        ofName(name).length > 1
          ? `Several linked computers offer a creation named "${name}": say which by its id`
          : `No creation "${name}" here, nor on a linked computer`,
    });
  /** A song's creation that isn't here now: its computer was unlinked, or its folder moved away. */
  const notHere = (reply: FastifyReply, project: Project) => {
    const { creationId } = store.creationLink(project.id);
    const name = (creationId && links.pastTitle(creationId)) || project.origin?.creation;
    return reply.code(404).send({
      error: `${name} isn’t connected to this HO[LO] right now. Its songs are safe here: connect the computer it’s on again to reach it (Settings › Other devices)`,
    });
  };
  /** A name for a new piece of a creation, wherever it is. */
  const freePieceIn = (where: Place, title: string, asked?: string): string =>
    where.kind === 'disk'
      ? creations.freePiece(where.name, title, asked, where.id)
      : freePiece(
          where.title,
          (p) => where.pieces.some((x) => x.piece === p) || !!store.findByOrigin(where.name, p, where.id),
          title,
          asked,
        );

  /** An experience's pinned engine, and how it stands to the studio's. */
  const engineView = (e: PinnedEngine | null) =>
    e
      ? {
          label: engineLabel(e),
          commit: e.commit,
          date: e.date,
          node: e.node,
          relation: engineRelation(e, studio),
          studio: engineLabel(studio),
          studioDate: studio.date,
        }
      : null;

  const match = new CreationMatch({
    song: (id) => store.get(id),
    base: (id) => store.creationLink(id).base,
    settle: (id, base) => store.linkCreation(id, { base }),
    settled: linksMoved,
  });
  /**
   * A piece as Songs lists it: the song it's open as (or null), and whether its file in the creation
   * changed since that song last had it (sent, or opened): Get its copy brings that in.
   */
  const listedPiece = <P extends { piece: string }>(
    c: { name: string; id?: string | null },
    p: P,
    file: () => { sha: string; plain: string } | null,
  ) => {
    const song = store.findByOrigin(c.name, p.piece, c.id);
    const base = song ? store.creationLink(song.id).base : null;
    const at = base ? file() : null;
    const now = at?.sha ?? null;
    // (the song may be what the file says all the same: looked at, and said to every studio when it is)
    if (song && base && at && at.sha !== base)
      match.look({ song: song.id, revision: song.revision, base, file: at.sha, plain: at.plain });
    return { ...p, project: song?.id ?? null, ...(base && now && now !== base ? { changed: true } : {}) };
  };

  app.get('/api/creations', async () => {
    const list = creations.list();
    const here = new Set(list.flatMap((c) => (c.id ? [c.id] : [])));
    return [
      ...list.map((c) => ({
        ...c,
        // an experience's songs build with its pinned engine: how that stands to the studio's
        engine: engineView(c.engine),
        pieces: c.pieces.map((p) => listedPiece(c, p, () => creations.pieceShas(c.name, p.piece, c.id))),
      })),
      // and those linked computers offer (connected now or not), listed under their computer
      ...linked()
        .filter(({ c }) => !here.has(c.id))
        .map(({ link, c, state }) => ({
          id: c.id,
          layout: c.layout,
          name: c.name,
          title: c.title,
          exportHelp: c.exportHelp,
          renderHelp: c.renderHelp,
          canRender: c.canRender,
          on: link.name,
          link: link.id,
          connected: state === 'connected',
          state,
          // (when its computer was last here)
          seen: link.seen,
          engine: engineView(c.engine),
          pieces: c.pieces.map(({ sha, plain, ...p }) =>
            listedPiece(c, p, () => (sha ? { sha, plain: plain ?? sha } : null)),
          ),
        })),
    ];
  });

  /**
   * An experience's pinned packs kept to the ones its songs play: after a song is written into it, or
   * (adding only) before it renders one the studio has that isn't sent yet. What changed, and a line
   * saying so (a pack its engine can't play, say).
   */
  const repin = async (
    where: Place,
    opts: { extra?: Project[]; addOnly?: boolean } = {},
  ): Promise<{ packs: PackChange; note: string } | null> => {
    // a private project's packs are pinned by the runner that writes into it (the server writes nothing
    // there), and a linked one's by its link
    if (where.kind !== 'disk' || where.layout === 'private') return null;
    const root = creations.experienceRoot(where.name, where.id);
    if (!root) return null;
    const name = (id: string) => shippedMaps()?.cached(id)?.name ?? installedPack(packsDir, id)?.name ?? id;
    try {
      const packs = await syncPinnedPacks(root, {
        mapsDir: join(config.dataDir, 'pack-maps'),
        studioPacks: studio.packs,
        ...opts,
      });
      return { packs, note: describePackChange(where.title, packs, name) };
    } catch (err) {
      const packs: PackChange = { added: [], dropped: [], missing: [] };
      return {
        packs,
        note: `${where.title}'s packs couldn't be brought up to date: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };

  type Answer = { status: number; body: Record<string, unknown> };
  const pendingSends = new PendingSends(store.database);
  /**
   * A job handed to the runner here or to the link that offers its creation: answered with what happened
   * when that's done within 30 s, else (none connected, or slow) that it waits (`waiting`, `slow`), and
   * `late` tells the studios once it's done. `done` hears the result whenever it comes.
   */
  const handOver = (
    job: MusicJob,
    title: string,
    o: {
      answer: (r: MusicResult) => Answer;
      done: (r: MusicResult) => void;
      late: (body: Record<string, unknown>) => void;
      waiting: string;
      slow: string;
    },
  ): Promise<Answer> =>
    new Promise((resolve) => {
      let answered = false;
      const timer = setTimeout(() => {
        if (answered) return;
        answered = true;
        resolve({ status: 202, body: { ok: false, waiting: true, note: o.slow } });
      }, 30_000);
      // (kept until it's done, so HO[LO] started again meanwhile still has it)
      pendingSends.keep(job, title);
      const kept = () => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        resolve({ status: 202, body: { ok: false, waiting: true, note: o.waiting } });
      };
      const heard = (r: MusicResult) => {
        pendingSends.done(job);
        o.done(r);
        if (answered) {
          o.late(o.answer(r).body);
          return;
        }
        answered = true;
        clearTimeout(timer);
        resolve(o.answer(r));
      };
      if (live.musicSend(job, heard, kept) === 'waiting') kept();
    });

  /** How a send went, as the studio is answered (`title`: its creation's; `on`: the linked computer it's on). */
  const sendAnswer = (
    job: MusicJob,
    title: string,
    on: string | null,
    r: MusicResult,
    edited: string[] = [],
  ): Answer =>
    r.ok
      ? {
          status: 200,
          body: {
            ok: true,
            path: r.path,
            edited,
            ...(r.note ? { note: r.note } : {}),
            ...(r.packs ? { packs: r.packs } : {}),
            ...(r.commit ? { commit: r.commit } : {}),
            ...(on ? { on } : {}),
          },
        }
      : {
          status: r.reason === 'changed' ? 409 : r.reason === 'missing' ? 404 : 500,
          body: {
            error: r.error,
            // (which creation's copy to open, for "keep Lantern Run's" or "both", and its title to say)
            ...(r.reason === 'changed'
              ? { changed: true, title, ...(job.creationId ? { creationId: job.creationId } : {}) }
              : {}),
            reason: r.reason,
          },
        };
  /** A send that's in: the song knows its piece's file as it is there now, and the link its last Send. */
  const sendDone = (job: MusicJob, title: string, r: MusicResult) => {
    if (!r.ok) return;
    store.linkCreation(job.project, { creationId: job.creationId, base: r.sha });
    if (job.link) links.sent(job.link, { piece: job.piece, creation: title, commit: r.commit });
  };

  /**
   * A song sent into a creation the server doesn't write itself: a private one on this computer, handed
   * to the runner here, or one on another computer, handed to the link that offers it. Either checks it
   * against the piece's file as the song last had it (`base`; null when it's new, or told to write
   * anyway), writes it, and commits it when its music is private. Answers with what happened, or (the
   * runner or link isn't connected, or is slow to answer) that it's waiting: the studio is told when
   * it's done.
   */
  const sendVia = (project: Project, base: string | null, where: Place, host?: string): Promise<Answer> => {
    const origin = project.origin;
    if (!origin) return Promise.resolve({ status: 400, body: { error: 'This song did not come from a creation' } });
    // a studio older than the creation's engine would drop what it doesn't know of a newer song
    if (where.engine && engineRelation(where.engine, studio) === 'newer')
      return Promise.resolve({
        status: 409,
        body: {
          error: `${where.title}'s engine is newer than this HO[LO]: update HO[LO] here before sending into it (an older one would leave out what it doesn't know)${
            where.kind === 'link' && studio.commit
              ? `, or pin it to this HO[LO]'s release on ${where.link.name} (holo update-engine --ref ${studio.commit.slice(0, 12)} --older)`
              : ''
          }`,
          older: true,
        },
      });
    const job: MusicJob = {
      id: newId('snd'),
      project: project.id,
      creation: where.name,
      creationId: where.id,
      piece: origin.piece,
      base,
      link: where.kind === 'link' ? where.link.id : null,
      // (the studio's name in the creation's history: this computer's, or in a container the name it was reached by)
      from: studioName(options.computerName ?? hostname(), host),
      studioPacks: studio.packs,
      mapsDir: join(config.dataDir, 'pack-maps'),
    };
    const edited = project.tracks.filter((t) => t.origin?.edited).map((t) => t.name);
    const on = where.kind === 'link' ? where.link.name : null;
    const answer = (r: MusicResult) => sendAnswer(job, where.title, on, r, edited);
    const away = unreached(where);
    return handOver(job, where.title, {
      answer,
      done: (r) => sendDone(job, where.title, r),
      // done after the answer: the studio hears it
      late: (body) =>
        live.tell({ type: 'creation-sent', project: project.id, creation: where.title, ...body }, project.id),
      waiting: away
        ? `Kept to send: ${away.why}. The song goes in ${away.until}.`
        : where.kind === 'link'
          ? `Kept to send: ${where.title} can’t be reached on ${where.link.name} right now. The song goes in as soon as it can.`
          : `${where.title}'s music is private: it's written by a runner on its computer, and none is connected. It goes in as soon as one is (start it with holo runner).`,
      slow: `${on ?? 'The runner'} is still writing it: you'll be told when it's in.`,
    });
  };

  /** How taking a piece out went, as the studio is answered (`on`: the linked computer it was on). */
  const removeAnswer = (on: string | null, r: MusicResult): Answer =>
    r.ok
      ? {
          status: 200,
          body: {
            ok: true,
            path: r.path,
            removed: r.removed !== false,
            ...(r.commit ? { commit: r.commit } : {}),
            ...(on ? { on } : {}),
          },
        }
      : {
          status: r.reason === 'changed' ? 409 : r.reason === 'missing' ? 404 : 500,
          body: { error: r.error, reason: r.reason, ...(r.reason === 'changed' ? { changed: true } : {}) },
        };
  /** (gone from the creation: a Send of the song writes it anew) */
  const removeDone = (job: MusicJob, r: MusicResult) => {
    if (r.ok) store.linkCreation(job.project, { base: null });
  };
  // the sends HO[LO] had when it stopped wait again, for the same computers; the studios hear how each goes
  for (const { job, title } of pendingSends.all())
    live.musicSend(job, (r) => {
      pendingSends.done(job);
      const on = job.link ? (links.view(job.link)?.name ?? null) : null;
      if (job.remove) {
        removeDone(job, r);
        live.tell({
          type: 'piece-removed',
          project: job.project,
          piece: job.piece,
          creation: title,
          ...removeAnswer(on, r).body,
        });
      } else {
        sendDone(job, title, r);
        live.tell(
          { type: 'creation-sent', project: job.project, creation: title, ...sendAnswer(job, title, on, r).body },
          job.project,
        );
      }
    });

  /**
   * A song's piece taken out of a creation the server doesn't write itself: a private one on this
   * computer, by the runner here, or one on another computer, by the link that offers it. Either checks
   * first, as for a Send, that the creation's sources would stay out of its own repository and that the
   * piece's file is as the song last had it (`base`), so a piece changed since is never taken out unseen;
   * then commits it when its music is private. Answers as a Send does; the studios are told when it's
   * done after that.
   */
  const removeVia = (project: Project, base: string | null, where: Place): Promise<Answer> => {
    const piece = project.origin?.piece ?? '';
    const job: MusicJob = {
      id: newId('rmv'),
      project: project.id,
      creation: where.name,
      creationId: where.id,
      piece,
      base,
      link: where.kind === 'link' ? where.link.id : null,
      remove: true,
    };
    const away = unreached(where);
    return handOver(job, where.title, {
      answer: (r) => removeAnswer(where.kind === 'link' ? where.link.name : null, r),
      done: (r) => removeDone(job, r),
      // (to every studio: the song itself may be in the bin by then)
      late: (body) => live.tell({ type: 'piece-removed', project: project.id, piece, creation: where.title, ...body }),
      waiting: away
        ? `${away.why}: ${piece} is taken out of ${where.title} ${away.until}.`
        : where.kind === 'link'
          ? `${piece} is taken out of ${where.title} as soon as ${where.link.name} is back.`
          : `${where.title}'s music is private: a runner on its computer takes ${piece} out, and none is connected. It's taken out as soon as one is (start it with holo runner).`,
      slow: `${where.kind === 'link' ? where.link.name : 'The runner'} is still taking ${piece} out: you'll be told when it's done.`,
    });
  };

  /**
   * A song's piece taken out of its creation (its song moved to the bin, with "remove it from Lantern Run
   * too"; or the agent's user allowing it): its song file, recordings and built music. The server takes it
   * out of a public creation on its own disk itself, as it writes those; a private one's is the runner's
   * here, and a linked one's its link's. Never one changed since the song last had it.
   */
  const removePieceOf = async (project: Project): Promise<Answer> => {
    const origin = project.origin;
    if (!origin) return { status: 400, body: { error: 'This song did not come from a creation' } };
    const where = placeOfSong(project);
    if (!where)
      return {
        status: 404,
        body: {
          error: `${origin.creation} isn't on this computer, nor on a linked one: take ${origin.piece} out on its own computer (holo experience remove ${origin.piece} --confirm)`,
        },
      };
    const base = store.creationLink(project.id).base;
    if (where.kind === 'link' || where.layout === 'private') return removeVia(project, base, where);
    const current = creations.pieceSha(where.name, origin.piece, where.id);
    if (current !== null && base !== null && current !== base)
      return {
        status: 409,
        body: {
          error: `${origin.piece} changed in ${where.title} since this song had it (by another studio, the terminal or a pull): it wasn't removed`,
          reason: 'changed',
          changed: true,
        },
      };
    const { path, removed } = creations.remove(where.name, origin.piece, where.id);
    store.linkCreation(project.id, { base: null });
    return { status: 200, body: { ok: true, path, removed } };
  };

  /** A song's piece taken out of its creation, the song staying as it is (the agent's user allowed it). */
  app.post<{ Params: { id: string } }>('/api/projects/:id/creation/remove', async (req, reply) => {
    const project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const r = await removePieceOf(project);
    return reply.code(r.status).send(r.body);
  });

  /** A new song for an experience: in the studio, and its file in the experience at once. */
  app.post<{ Params: { name: string }; Body: { title?: string; piece?: string; id?: string } }>(
    '/api/creations/:name/songs',
    async (req, reply) => {
      const where = place(req.params.name, req.body?.id);
      if (!where) return nowhere(reply, req.params.name);
      const title = req.body?.title?.trim() || 'Untitled';
      const piece = freePieceIn(where, title, req.body?.piece);
      const project = newProject(title);
      project.origin = { creation: where.name, piece, exportedAt: new Date().toISOString() };
      const saved = store.save({ ...project, revision: 0 }, null, 'studio');
      if (!saved) return reply.code(500).send({ error: 'The song could not be saved' });
      store.linkCreation(saved.id, { creationId: where.id });
      if (where.kind === 'link' || where.layout === 'private') {
        const r = await sendVia(saved, null, where, req.headers.host);
        return reply.code(r.status === 200 ? 201 : r.status).send({ project: saved, ...r.body });
      }
      const { path, sha } = creations.write(saved, undefined, where.id);
      store.linkCreation(saved.id, { base: sha });
      const pinned = await repin(where);
      return reply.code(201).send({ project: saved, path, ...(pinned ?? {}) });
    },
  );

  /** sha256 of each recording a song has here, by id (what a link needn't upload again). */
  const recordingShas = async (id: string): Promise<Record<string, string>> => {
    const dir = audioDir(id);
    if (!existsSync(dir)) return {};
    const out: Record<string, string> = {};
    for (const f of readdirSync(dir)) {
      const m = /^(aud_[a-z0-9]+)\.[a-z0-9]{2,5}$/.exec(f);
      if (m?.[1]) out[m[1]] = await fileSha256(join(dir, f));
    }
    return out;
  };

  /**
   * The piece as it came from its creation, saved as a new song (`into` null) or in place of the song
   * `into`, which from then on knows the piece's file as it came (`link`: what a Send checks the
   * creation's against). A song replaced so is told to the studios as the creation's copy: one that has
   * it open, with nothing of its own unsaved, takes it as one undo step, its history kept.
   */
  const keepPiece = (
    incoming: Project,
    into: string | null,
    id: string,
    author: string,
    link: { creationId: string | null; base: string | null },
  ): Project | null => {
    if (into) {
      const current = store.get(into) as Project;
      const saved = store.save({ ...incoming, id: into, created: current.created }, null, author);
      if (saved) store.linkCreation(saved.id, link);
      live.tell({ type: 'saved', project: into, revision: saved?.revision ?? 0, copy: true });
      return saved;
    }
    const saved = store.save({ ...incoming, id, revision: 0 }, null, author);
    if (saved) store.linkCreation(saved.id, link);
    return saved;
  };

  /**
   * A piece brought in from a linked computer: its link reads the file there and uploads the recordings
   * this song doesn't have (keeping their ids), and the song becomes the piece as it is in the creation.
   */
  const bringLinked = async (
    where: Place & { kind: 'link' },
    piece: string,
    into: string | null,
  ): Promise<{ status: number; body: unknown }> => {
    if (!NAME.test(piece)) return { status: 400, body: { error: `"${piece}" isn't a piece's name` } };
    const away = unreached(where);
    if (away)
      return {
        status: 409,
        body: { error: `${away.why}: its own copy of a song opens ${away.until}. The songs you have here still open.` },
      };
    const id = into ?? newId('prj');
    const job: PieceJob = {
      id: newId('get'),
      creation: where.name,
      creationId: where.id,
      piece,
      project: id,
      have: into ? await recordingShas(id) : {},
    };
    const r = await live.pieceGet(job, where.link.id);
    // (a new song's recordings that came, with nothing to keep them)
    const dropNew = () => {
      if (!into && !store.get(id)) rmSync(audioDir(id), { recursive: true, force: true });
    };
    if (!r.ok) {
      dropNew();
      return { status: 502, body: { error: `${piece} couldn't be brought from ${where.link.name}: ${r.error}` } };
    }
    let text = r.text;
    for (const [from, to] of Object.entries(r.renamed)) text = text.replaceAll(`"${from}"`, `"${to}"`);
    let incoming: Project;
    try {
      incoming = parseProject(JSON.parse(text));
    } catch (err) {
      dropNew();
      return {
        status: 502,
        body: {
          error: `${piece} in ${where.title} isn't a song HO[LO] reads (${err instanceof Error ? err.message : String(err)})`,
        },
      };
    }
    // marked with the creation and the piece (the file says so, or it's said here)
    incoming.origin = {
      ...(incoming.origin ?? { exportedAt: new Date().toISOString() }),
      creation: where.name,
      piece,
    };
    return { status: 200, body: keepPiece(incoming, into, id, where.name, { creationId: where.id, base: r.sha }) };
  };

  /**
   * A piece of a creation brought into the studio as it is there, its recordings with it: as a new song,
   * or in place of the song `into` (a song of that piece's), wherever the creation is.
   */
  const bringPiece = async (
    where: Place,
    piece: string,
    into: string | null,
  ): Promise<{ status: number; body: unknown }> => {
    if (where.kind === 'link') return bringLinked(where, piece, into);
    const incoming = creations.read(where.name, piece, where.id);
    const id = into ?? newId('prj');
    // the piece's own audio files come in with it
    for (const file of creations.audioFiles(where.name, piece, where.id)) {
      const to = join(audioDir(id), basename(file));
      if (existsSync(to)) continue;
      mkdirSync(audioDir(id), { recursive: true });
      copyFileSync(file, to);
    }
    // the song from now on knows its creation by id, and the piece's file as it opened it
    const link = { creationId: where.id, base: creations.pieceSha(where.name, piece, where.id) };
    return { status: 200, body: keepPiece(incoming, into, id, where.name, link) };
  };

  /** Bring a piece in from its creation: a new project, or the linked one brought up to date. */
  app.post<{ Params: { name: string; piece: string }; Body: { mode?: 'new' | 'replace'; id?: string } }>(
    '/api/creations/:name/pieces/:piece/open',
    async (req, reply) => {
      const where = place(req.params.name, req.body?.id);
      if (!where) return nowhere(reply, req.params.name);
      const existing = store.findByOrigin(where.name, req.params.piece, where.id);
      const into = existing && req.body?.mode !== 'new' ? existing.id : null;
      const r = await bringPiece(where, req.params.piece, into);
      return reply.code(r.status).send(r.body);
    },
  );

  /**
   * The creation's copy of a song's piece, in place of the song: the piece as it is in its creation now
   * (on this computer's disk, or through its link), its recordings brought in (Get its copy, and Keep
   * Lantern Run's). A studio with the song open takes it as one undo step.
   */
  app.post<{ Params: { id: string } }>('/api/projects/:id/creation/copy', async (req, reply) => {
    const project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    if (!project.origin) return reply.code(400).send({ error: 'This song did not come from a creation' });
    const where = placeOfSong(project);
    if (!where) return notHere(reply, project);
    const r = await bringPiece(where, project.origin.piece, project.id);
    return reply.code(r.status).send(r.body);
  });

  /**
   * Send a song back to the creation it came from; or, given an experience (`creation`, and its `id`
   * when it has one), make one of your songs its own and send it there.
   */
  app.post<{
    Params: { id: string };
    Body: { creation?: string; creationId?: string; piece?: string; force?: boolean } | null;
  }>('/api/projects/:id/send', async (req, reply) => {
    let project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const to = req.body?.creation;
    if (to && project.origin && project.origin.creation !== to)
      return reply.code(409).send({ error: `This song belongs to ${project.origin.creation} already` });
    if (to && !project.origin) {
      const into = place(to, req.body?.creationId);
      if (!into) return nowhere(reply, to);
      const piece = freePieceIn(into, project.title, req.body?.piece);
      const adopted = store.save(
        { ...project, origin: { creation: into.name, piece, exportedAt: new Date().toISOString() } },
        project.revision,
        'studio',
      );
      if (!adopted) return reply.code(409).send({ error: 'Changed elsewhere: try again' });
      live.tell({ type: 'saved', project: adopted.id, revision: adopted.revision });
      project = adopted;
      store.linkCreation(project.id, { creationId: into.id, base: null });
    }
    // (a gradual change or a fermata without its steps, from a song file edited by hand: made now, so
    // the creation's pinned engine, which only plays steps, plays it as written)
    project = withTempoUpToDate(project);
    if (!project.origin) return reply.code(400).send({ error: 'This song did not come from a creation' });
    const where = placeOfSong(project);
    if (!where) return notHere(reply, project);
    if (where.kind === 'link' || where.layout === 'private') {
      // `force`: the person chose this song over the creation's newer copy
      const base = req.body?.force ? null : store.creationLink(project.id).base;
      const r = await sendVia(project, base, where, req.headers.host);
      return reply.code(r.status).send(r.body);
    }
    const { path, sha } = creations.write(project, audioDir(project.id), where.id);
    store.linkCreation(project.id, { base: sha });
    // the packs it plays, pinned in the experience (and those no song plays any more, let go)
    const pinned = await repin(where);
    return {
      ok: true,
      path,
      edited: project.tracks.filter((t) => t.origin?.edited).map((t) => t.name),
      ...(pinned ?? {}),
    };
  });

  /**
   * The creation a song belongs to (by its id) and the sha256 of its piece's file as the song last had it,
   * opened or sent: what a Send checks the creation's file against. `holo mcp`, on its own computer,
   * writes and reads its pieces there itself, and keeps these in step, so a Send from a studio (or through
   * a link) afterwards finds the file as the song last had it. With the recordings the song has here, by
   * hash (what needn't be uploaded again).
   */
  app.get<{ Params: { id: string } }>('/api/projects/:id/creation', async (req, reply) => {
    if (!store.get(req.params.id)) return reply.code(404).send({ error: 'No such project' });
    return { ...store.creationLink(req.params.id), recordings: await recordingShas(req.params.id) };
  });

  app.put<{ Params: { id: string }; Body: { creationId?: unknown; base?: unknown } | null }>(
    '/api/projects/:id/creation',
    async (req, reply) => {
      if (!store.get(req.params.id)) return reply.code(404).send({ error: 'No such project' });
      const { creationId, base } = req.body ?? {};
      const fits = (v: unknown, re: RegExp) => v === undefined || v === null || (typeof v === 'string' && re.test(v));
      if (!fits(creationId, /^[A-Za-z0-9_-]{1,80}$/) || !fits(base, /^[0-9a-f]{64}$/))
        return reply.code(400).send({ error: 'creationId is a creation’s id, base a sha256 (or null)' });
      store.linkCreation(req.params.id, {
        ...(creationId !== undefined ? { creationId: creationId as string | null } : {}),
        ...(base !== undefined ? { base: base as string | null } : {}),
      });
      return store.creationLink(req.params.id);
    },
  );

  /**
   * The creation renders the song itself (its own sound of it, edits and all), on the computer
   * that has it: through the creation runner here, or the link that offers it; the result comes back as
   * an audio track.
   */
  app.post<{ Params: { id: string } }>('/api/projects/:id/render', async (req, reply) => {
    const project = store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const origin = project.origin;
    if (!origin) return reply.code(400).send({ error: 'This song did not come from a creation' });
    const where = placeOfSong(project);
    if (!where) return notHere(reply, project);
    if (!where.canRender) {
      return reply
        .code(400)
        .send({ error: `${origin.creation} doesn't say how to render (no "render" in its holo.creation.json)` });
    }
    const away = unreached(where);
    if (away || (where.kind === 'disk' && !live.runner())) {
      return reply.code(409).send({
        error: away
          ? `${away.why}: you can hear the song as ${where.title} plays it ${away.until}`
          : noCreationRunner(config.install),
      });
    }
    const running = [...live.renders.values()].find(
      (j) => j.project === project.id && (j.state === 'waiting' || j.state === 'running'),
    );
    if (running) return { ok: true, id: running.id, already: true };
    // the packs this song plays, as the studio has it now, pinned for the experience's own engine
    const pinned = await repin(where, { extra: [project], addOnly: true });
    const job: RenderJob = {
      id: newId('rnd'),
      project: project.id,
      creation: where.name,
      creationId: where.id,
      piece: origin.piece,
      title: where.title,
      state: 'waiting',
      started: Date.now(),
      finished: null,
      lines: [],
      error: null,
    };
    if (!live.render(job, where.kind === 'link' ? where.link.id : null))
      return reply.code(409).send({ error: noCreationRunner(config.install) });
    return { ok: true, id: job.id, ...(pinned?.note ? { note: pinned.note } : {}) };
  });

  app.get<{ Params: { id: string } }>('/api/renders/:id', async (req, reply) => {
    const job = live.renders.get(req.params.id);
    return job ?? reply.code(404).send({ error: 'No such render' });
  });

  /** What the renderer reads: the song as its session file, as saved now. */
  app.get<{ Params: { id: string } }>('/api/renders/:id/session', async (req, reply) => {
    const job = live.renders.get(req.params.id);
    const project = job ? store.get(job.project) : null;
    if (!job || !project) return reply.code(404).send({ error: 'No such render' });
    // (its ramps' and fermatas' steps made, as a send makes them)
    return reply.type('application/json').send(sessionText(withTempoUpToDate(project)));
  });

  // ---- audio files: recordings and imported audio, kept with their song ----

  app.addContentTypeParser('application/x-holo-audio', (_req, payload, done) => done(null, payload));
  const audioDir = (id: string) => join(config.dataDir, 'audio', id.replace(/[^\w-]/g, ''));
  const AUDIO_EXT: Record<string, string> = {
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.aif': 'audio/aiff',
    '.aiff': 'audio/aiff',
  };

  /**
   * An audio file into a song. Given its `id` (a recording another HO[LO] or a creation's folder has) and
   * its `sha256`, it keeps that id when the song has no file of that id and the bytes are those; a file
   * of that id with those bytes is there already (nothing is written again); one with other bytes gets
   * a new id, which the answer says. A link bringing a piece in uploads into the song it is becoming,
   * before that song is saved.
   */
  app.post<{
    Params: { id: string };
    Querystring: { name?: string; id?: string; sha256?: string; render?: string };
  }>(
    '/api/projects/:id/files',
    // long recordings and a creation's renders are big (lossless, 32-bit float)
    { bodyLimit: 4 * 1024 ** 3 },
    async (req, reply) => {
      if (!store.get(req.params.id) && !live.receiving(req.params.id))
        return reply.code(404).send({ error: 'No such project' });
      // (a body of another kind isn't streamed here: refused before any file is made)
      if (!isUpload(req.body))
        return reply.code(415).send({ error: 'An audio file is sent as application/x-holo-audio' });
      const name = (req.query.name ?? 'audio.wav').slice(0, 120);
      const ext = (/\.[a-z0-9]{2,5}$/i.exec(name)?.[0] ?? '.wav').toLowerCase();
      if (!AUDIO_EXT[ext])
        return reply.code(415).send({ error: `HO[LO] doesn't read ${ext} files: WAV, FLAC, MP3, OGG, M4A or AIFF` });
      const asked = req.query.id;
      const sha = req.query.sha256?.toLowerCase();
      if (asked !== undefined || sha !== undefined) {
        if (!asked || !/^aud_[a-z0-9]{1,40}$/.test(asked) || !sha || !/^[0-9a-f]{64}$/.test(sha))
          return reply
            .code(400)
            .send({ error: 'id is a recording’s id (aud_…) and sha256 its bytes’ sha256, together' });
        return keepRecording(req.params.id, asked, sha, name, ext, req.body as NodeJS.ReadableStream, reply);
      }
      const id = newId('aud');
      if (TO_WAV.has(ext)) {
        // FLAC and AIFF are kept as WAV, under the same id: the renderers (a bounce, a headless render)
        // read WAV alone. (Received under a hidden name, which no id finds, then made WAV.)
        const upload = join(audioDir(req.params.id), `.${id}.upload${ext}`);
        try {
          await saveStream(req.body as NodeJS.ReadableStream, upload);
          const wav = convertToWav(upload, join(audioDir(req.params.id), `${id}.wav`));
          return reply.code(201).send({ id, name, seconds: wav.seconds, rate: wav.rate, channels: wav.channels });
        } catch (err) {
          return reply
            .code(415)
            .send({ error: `${name} couldn't be read (${err instanceof Error ? err.message : String(err)})` });
        } finally {
          rmSync(upload, { force: true });
        }
      }
      const path = join(audioDir(req.params.id), `${id}${ext}`);
      await saveStream(req.body as NodeJS.ReadableStream, path);
      // (`render=1`: a render a studio's HO[LO] Engine made, a freeze's or a bounce's: deleted a while
      // after the song stops naming it, as the host's own renders are, host-renders.ts)
      if (req.query.render === '1' && ext === '.wav') noteRender(config.dataDir, req.params.id, id);
      // a WAV says how long it is (enough for the command line to place it)
      const info = ext === '.wav' ? audioInfo(path) : null;
      return reply.code(201).send({
        id,
        name,
        ...(info?.frames ? { seconds: info.frames / info.rate, rate: info.rate, channels: info.channels } : {}),
      });
    },
  );

  /** An upload that keeps the recording's id (see the route above). */
  async function keepRecording(
    project: string,
    asked: string,
    sha: string,
    name: string,
    ext: string,
    body: NodeJS.ReadableStream,
    reply: FastifyReply,
  ) {
    const dir = audioDir(project);
    mkdirSync(dir, { recursive: true });
    const upload = join(dir, `.${newId('up')}.upload${ext}`);
    try {
      await saveStream(body, upload);
      if ((await fileSha256(upload)) !== sha)
        return reply.code(400).send({ error: `${name} isn't the file its sha256 says: it changed on the way` });
      // the song has that file already, those bytes: nothing to write
      const there = audioPath(project, asked);
      if (there && (await fileSha256(there)) === sha) return reply.code(200).send({ id: asked, name, kept: true });
      const id = there ? newId('aud') : asked;
      // (FLAC and AIFF kept as WAV, under that id, as any upload)
      const wav = TO_WAV.has(ext) ? convertToWav(upload, join(dir, `${id}.wav`)) : null;
      if (!wav) renameSync(upload, join(dir, `${id}${ext}`));
      const head = !wav && ext === '.wav' ? audioInfo(join(dir, `${id}${ext}`)) : null;
      const about = wav
        ? { seconds: wav.seconds, rate: wav.rate, channels: wav.channels }
        : head?.frames
          ? { seconds: head.frames / head.rate, rate: head.rate, channels: head.channels }
          : {};
      return reply.code(201).send({ id, name, ...(id !== asked ? { renamed: true } : {}), ...about });
    } catch (err) {
      return reply
        .code(415)
        .send({ error: `${name} couldn't be read (${err instanceof Error ? err.message : String(err)})` });
    } finally {
      rmSync(upload, { force: true });
    }
  }

  // a song as one file, its audio files and its packs of your own with it (song-file.ts): to take it to another computer
  songFileRoutes(app, { store, dataDir: config.dataDir, audioDir, version, packs });
  // installed plugins' saved states, kept with the song as its audio files are (plugin-states.ts)
  pluginStateRoutes(app, {
    dataDir: config.dataDir,
    audioDir,
    exists: (id) => !!store.get(id) || live.receiving(id),
    sendFile,
  });
  // installed plugins' named sounds and their profiles
  pluginLibraryRoutes(
    app,
    new PluginLibrary({ dataDir: config.dataDir, audioDir, exists: (id) => !!store.get(id), sendFile }),
  );

  /** Where a song's audio file is kept, whatever its ending (null: no such file). */
  const audioPath = (id: string, file: string): string | null => {
    const dir = audioDir(id);
    if (!/^aud_[a-z0-9]+$/.test(file) || !existsSync(dir)) return null;
    const found = readdirSync(dir).find((f) => f.startsWith(`${file}.`));
    return found ? join(dir, found) : null;
  };
  // (a file never changes under its id, but the studio keeps its own copy of each on the device: the
  // browser's cache would hold another, as big, that nothing clears)
  const AUDIO_CACHE = 'no-store';

  app.get<{ Params: { id: string; file: string } }>('/api/projects/:id/files/:file', async (req, reply) => {
    const path = audioPath(req.params.id, req.params.file);
    if (!path) return reply.code(404).send({ error: 'No such file' });
    const ext = path.slice(path.lastIndexOf('.'));
    return sendFile(reply, path, AUDIO_EXT[ext] ?? 'application/octet-stream', AUDIO_CACHE);
  });

  /**
   * A file's waveform peaks, made here from the WAV and kept beside it (peaks.ts), so a studio draws
   * a recording without decoding it. A file the host doesn't read (an MP3, say) has none: the studio
   * takes them from its own decoding of it, as it did before the host made any.
   */
  app.get<{ Params: { id: string; file: string } }>('/api/projects/:id/files/:file/peaks', async (req, reply) => {
    const path = audioPath(req.params.id, req.params.file);
    if (!path) return reply.code(404).send({ error: 'No such file' });
    const peaks = path.endsWith('.wav') ? await peaksOf(path).catch(() => null) : null;
    if (!peaks) return reply.code(404).send({ error: 'No peaks for this file' });
    return reply.type('application/octet-stream').header('cache-control', AUDIO_CACHE).send(Buffer.from(peaks));
  });

  /**
   * Where a recording's hits begin (seconds), for cutting it into slices: read here from the WAV, so
   * whoever asks (the agent, `holo sampler`) needn't have the audio. `sensitivity` 0-100; `from` and
   * `to` (seconds) keep to a stretch of it.
   */
  app.get<{ Params: { id: string; file: string }; Querystring: { sensitivity?: string; from?: string; to?: string } }>(
    '/api/projects/:id/files/:file/hits',
    async (req, reply) => {
      const path = audioPath(req.params.id, req.params.file);
      if (!path) return reply.code(404).send({ error: 'No such file' });
      if (!path.endsWith('.wav')) return reply.code(400).send({ error: 'The host reads WAV files only' });
      const number = (v: string | undefined, fallback: number) => {
        const n = Number(v);
        return v !== undefined && Number.isFinite(n) ? n : fallback;
      };
      // (the engine is loaded when it's first asked for, not with the server)
      const { decodeWav, sliceAtHits } = await import('@holo/engine');
      const wav = decodeWav(readFileSync(path));
      const seconds = (wav.channels[0]?.length ?? 0) / wav.rate;
      const hits = sliceAtHits(
        wav.channels,
        wav.rate,
        Math.min(100, Math.max(0, number(req.query.sensitivity, 50))),
        Math.max(0, number(req.query.from, 0)),
        Math.min(seconds, number(req.query.to, seconds)),
      );
      return { seconds, hits: hits.map((t) => Math.round(t * 1e4) / 1e4) };
    },
  );

  /**
   * A Drum Replacer's hits in its audio track's recordings, as the track plays them (each region at its
   * gain, the later of overlapping regions on top, a stretched one as stretched), found here from the
   * WAVs as the studio's Hits to MIDI finds them (one recording read at a time), so the agent and `holo`
   * needn't have the audio: each [tick of the song as played, velocity 1–127], in the song's order,
   * and the kit the replacer plays.
   */
  app.get<{ Params: { id: string }; Querystring: { track?: string; plugin?: string } }>(
    '/api/projects/:id/drum-hits',
    async (req, reply) => {
      const project = store.get(req.params.id);
      if (!project) return reply.code(404).send({ error: 'No such project' });
      const track = project.tracks.find((t) => t.id === req.query.track);
      if (track?.kind !== 'audio') return reply.code(404).send({ error: 'No such audio track' });
      const plugin = track.channel.inserts.find((p) => p.id === req.query.plugin);
      if (plugin?.type !== 'replacer')
        return reply.code(404).send({ error: `${track.name} has no such Drum Replacer` });
      // (the engine is loaded when it's first asked for, not with the server)
      const { clipKey, compileClips, compileTempo, detectHits, frameToTick, kitSource, loadClipAudio } = await import(
        '@holo/engine'
      );
      const { dataFolderSource } = await import('@holo/engine/node');
      const rate = project.sampleRate ?? 48000;
      const segments = compileTempo(project, rate);
      const source = dataFolderSource(config.dataDir, project.id);
      const audioOf = new Map(track.regions.flatMap((r) => (r.audio ? [[clipKey(r.audio), r.audio] as const] : [])));
      // (the recordings as they were: hits are found in what was played, edits or not)
      const pieces = compileClips(track, segments, rate, () => false);
      const hits: [number, number][] = [];
      for (const key of new Set(pieces.map((c) => c.key))) {
        const audio = audioOf.get(key);
        if (!audio) continue;
        const channels = await loadClipAudio(source, audio, rate);
        for (const clip of pieces) {
          if (clip.key !== key) continue;
          const from = Math.max(0, clip.source);
          const to = Math.min(channels[0]?.length ?? 0, clip.source + (clip.end - clip.start));
          if (to <= from) continue;
          const played = channels.map((c) => c.slice(from, to).map((v) => v * clip.gain));
          for (const h of detectHits(played, rate, plugin.params))
            hits.push([clip.start + (from - clip.source) + h.frame, h.velocity]);
        }
      }
      hits.sort((a, b) => a[0] - b[0]);
      // in ticks of the song as played, and the kit it plays, as the agent makes its track of them
      return {
        hits: hits.map(([frame, velocity]) => [frameToTick(segments, frame), velocity]),
        kit: kitSource(plugin.settings?.kit),
      };
    },
  );

  /**
   * A recording's integrated loudness (LUFS, BS.1770) and sample peak: for the studio's reference A/B,
   * which plays a reference recording at the mix's loudness, read here from the WAV so a phone needn't
   * decode a whole song again to know it. One channel counts as both sides.
   */
  app.get<{ Params: { id: string; file: string } }>('/api/projects/:id/files/:file/loudness', async (req, reply) => {
    const path = audioPath(req.params.id, req.params.file);
    if (!path) return reply.code(404).send({ error: 'No such file' });
    if (!path.endsWith('.wav')) return reply.code(400).send({ error: 'The host reads WAV files only' });
    const { decodeWav } = await import('@holo/engine');
    const { integratedLufs } = await import('./agent/measure/analysis/loudness.ts');
    const wav = decodeWav(readFileSync(path));
    let peak = 0;
    for (const ch of wav.channels) for (const v of ch) peak = Math.max(peak, Math.abs(v));
    const lufs = integratedLufs(wav.channels, wav.rate);
    return { lufs: lufs === null ? null : Math.round(lufs * 100) / 100, peak };
  });

  // ---- bounces: songs rendered to WAV or FLAC by the studio (or here, for a device that asks), kept with the song ----

  app.addContentTypeParser(['audio/wav', 'audio/x-wav', 'audio/flac', 'audio/x-flac'], (_req, payload, done) =>
    done(null, payload),
  );
  const bounceDir = (id: string) => bounceFolder(config.dataDir, id);
  // (a bounce is a WAV or a FLAC; a song's stems are a ZIP of them, kept and listed with its bounces)
  const SAFE_FILE = /^[\w .()'-]+\.(wav|flac|zip)$/;
  const isZip = (file: string) => /\.zip$/i.test(file);
  /** A kept file's kind, by its name alone. */
  const kindOf = (file: string): 'wav' | 'flac' | 'zip' =>
    isZip(file) ? 'zip' : /\.flac$/i.test(file) ? 'flac' : 'wav';
  const TYPES = { wav: 'audio/wav', flac: 'audio/flac', zip: 'application/zip' } as const;

  /** An upload on its way: a name no list of bounces matches, the file's own once it's whole. */
  const UPLOADING = /^\.up_[a-z0-9]+\.part$/;
  const UPLOAD_STALE_MS = 3600_000;

  app.post<{ Params: { id: string }; Querystring: { name?: string } }>(
    '/api/projects/:id/bounces',
    async (req, reply) => {
      const project = store.get(req.params.id);
      if (!project) return reply.code(404).send({ error: 'No such project' });
      // a FLAC is named so by the device that made it ("<title>.flac"); a name without its kind is a WAV's
      // (as a page from before FLAC sends it). Never told by the bytes.
      const asked = req.query.name ?? project.title;
      const ext = /\.flac$/i.test(asked) ? 'flac' : 'wav';
      const file = bounceFileName(asked.replace(/\.(wav|flac)$/i, ''), new Date(), ext);
      const dir = bounceDir(project.id);
      // (what an upload broken off by the host stopping left behind)
      if (existsSync(dir))
        for (const f of readdirSync(dir)) {
          if (!UPLOADING.test(f)) continue;
          const left = join(dir, f);
          if (Date.now() - (statSync(left, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > UPLOAD_STALE_MS)
            rmSync(left, { force: true });
        }
      const part = join(dir, `.up_${randomBytes(6).toString('hex')}.part`);
      try {
        mkdirSync(dir, { recursive: true });
        // (an upload that breaks off is an error here, and leaves nothing)
        await pipeline(req.body as NodeJS.ReadableStream, createWriteStream(part));
        renameSync(part, join(dir, file));
      } catch (err) {
        rmSync(part, { force: true });
        throw err;
      }
      return reply.code(201).send({
        file,
        url: `/api/projects/${project.id}/bounces/${encodeURIComponent(file)}`,
        path: `bounces/${project.id}/${file}`,
      });
    },
  );

  /**
   * A song's bounces, the newest first (their names begin with when they were made). `made`: the
   * file's time, ms (what a measurement of a bounce goes by); `seconds`: its length, when the file
   * says.
   */
  app.get<{ Params: { id: string } }>('/api/projects/:id/bounces', async (req) => {
    const dir = bounceDir(req.params.id);
    if (!existsSync(dir)) return [];
    const out: { file: string; bytes: number; url: string; made: number; seconds?: number }[] = [];
    for (const f of readdirSync(dir)) {
      if (!SAFE_FILE.test(f)) continue;
      const path = join(dir, f);
      // (deleted since the folder was read: not listed)
      const stat = statSync(path, { throwIfNoEntry: false });
      if (!stat) continue;
      let seconds: number | undefined;
      try {
        const info = isZip(f) ? null : audioInfo(path);
        if (info && info.frames > 0 && info.rate > 0) seconds = info.frames / info.rate;
      } catch {
        // (not a file whose length can be read: listed without it)
      }
      out.push({
        file: f,
        bytes: stat.size,
        url: `/api/projects/${req.params.id}/bounces/${encodeURIComponent(f)}`,
        made: stat.mtimeMs,
        ...(seconds === undefined ? {} : { seconds }),
      });
    }
    return out.sort((a, b) => b.file.localeCompare(a.file));
  });

  app.get<{ Params: { id: string; file: string }; Querystring: { as?: string } }>(
    '/api/projects/:id/bounces/:file',
    async (req, reply) => {
      const file = req.params.file;
      const path = join(bounceDir(req.params.id), file);
      if (!SAFE_FILE.test(file) || !existsSync(path)) return reply.code(404).send({ error: 'No such bounce' });
      // `as`: the name it's saved under on the device (a studio's own bounce is saved under the song's)
      const ext = kindOf(file);
      const as = `${(req.query.as ?? '')
        .replace(/\.(wav|flac|zip)$/i, '')
        .trim()
        .slice(0, 80)}.${ext}`;
      reply.header(
        'content-disposition',
        `attachment; filename="${SAFE_FILE.test(as) && as !== `.${ext}` ? as : file}"`,
      );
      return sendFile(reply, path, TYPES[ext], 'no-cache');
    },
  );

  /** A bounce deleted for good (the studio asks first, as for anything it deletes). */
  app.delete<{ Params: { id: string; file: string } }>('/api/projects/:id/bounces/:file', async (req, reply) => {
    const file = req.params.file;
    const path = join(bounceDir(req.params.id), file);
    if (!SAFE_FILE.test(file) || !existsSync(path)) return reply.code(404).send({ error: 'No such bounce' });
    rmSync(path, { force: true });
    return { ok: true };
  });

  /**
   * What a FLAC bounce of the song is tagged with (host-bounce.ts, bounceTags): `name`, what it's of
   * (the song's title, or with "(cycle)"), the song's artist and album, this HO[LO]'s version. A
   * device bouncing a FLAC itself asks for them, so its file is the one the host would make.
   */
  app.get<{ Params: { id: string }; Querystring: { name?: string } }>(
    '/api/projects/:id/bounce-tags',
    async (req, reply) => {
      const row = store.row(req.params.id);
      if (!row) return reply.code(404).send({ error: 'No such project' });
      return bounceTags((req.query.name ?? '').slice(0, 300) || row.title, row, version);
    },
  );

  /**
   * A bounce made here, for a device that asks (host-bounce.ts): a phone's browser can't hold a big
   * song's samples to render it. The page sends the song as it has it (as its own bounce renders
   * what it has, saved or not), the stretch to bounce in ticks and the tail in seconds; the answer
   * is a job to ask about. 503 when too many wait already: the device bounces it itself. `format`:
   * "flac" for a FLAC (the stems' files FLACs), else a WAV.
   */
  app.post<{
    Params: { id: string };
    Body: {
      doc?: unknown;
      from?: unknown;
      to?: unknown;
      whole?: unknown;
      tail?: unknown;
      name?: unknown;
      stems?: unknown;
      format?: unknown;
    };
  }>('/api/projects/:id/bounces/host', async (req, reply) => {
    const row = store.row(req.params.id);
    if (!row) return reply.code(404).send({ error: 'No such project' });
    const { from, to, tail = 3, name } = req.body ?? {};
    const whole = req.body?.whole === true;
    const format = req.body?.format ?? 'wav';
    if (!isBounceFormat(format)) return reply.code(400).send({ error: 'format is "wav" or "flac"' });
    // `stems: true`: the song's stems (a WAV for each track, in a ZIP) instead of its mix; `"stacks"`:
    // a WAV for each stack, its tracks together, and each track in no stack
    const stemsBy = isStemsBy(req.body?.stems) ? req.body.stems : 'tracks';
    const stems = req.body?.stems === true || isStemsBy(req.body?.stems);
    let song: Project;
    try {
      song = parseProject(req.body?.doc);
    } catch (err) {
      return reply.code(400).send({ error: `Not a song (${err instanceof Error ? err.message : String(err)})` });
    }
    if (song.id !== req.params.id) return reply.code(400).send({ error: 'The id does not match' });
    // (both ends: without them the engine would render the song's loop, another file)
    const span = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    if (!span(from) || !span(to) || to <= from)
      return reply.code(400).send({ error: 'A bounce needs its start and end' });
    if (!span(tail) || tail > 60) return reply.code(400).send({ error: 'A tail of 0 to 60 seconds' });
    // (the device that asks, when it's one the agent knows: it's told when the bounce is done)
    const device = agent.auth.device(req.headers.authorization)?.id ?? null;
    if (stems && !stemSongs(song, stemsBy).length)
      return reply.code(400).send({ error: 'Nothing in the song would be heard: no track has anything to play' });
    const named = typeof name === 'string' && name ? name : stems ? `${song.title} (stems)` : song.title;
    const job = bounces.start(
      {
        song,
        from,
        to,
        ...(whole ? { whole } : {}),
        tail,
        name: named,
        ...(stems ? { stems: true, ...(stemsBy === 'stacks' ? { stemsBy } : {}) } : {}),
        // (a FLAC's tags: what it's of, as a device's own would be; each stem is titled by its name)
        ...(format === 'flac' ? { format, tags: bounceTags(named, row, version) } : {}),
      },
      device,
    );
    if (!job) return reply.code(503).send({ error: 'The host has bounces waiting already' });
    // (`started`, by this host's clock: its bounces' files are stamped by it, should the job be forgotten)
    return reply.code(202).send({ id: job.id, started: job.started });
  });

  app.get<{ Params: { id: string } }>('/api/bounce-jobs/:id', async (req, reply) => {
    return bounces.get(req.params.id) ?? reply.code(404).send({ error: 'No such bounce' });
  });

  /** A bounce or a freeze stopped: one waiting goes, one under way has its process stopped. */
  app.delete<{ Params: { id: string } }>('/api/bounce-jobs/:id', async (req, reply) => {
    if (!bounces.get(req.params.id)) return reply.code(404).send({ error: 'No such bounce' });
    return { stopped: bounces.cancel(req.params.id) };
  });

  /**
   * Tracks frozen (@holo/session freeze.ts): each rendered on the host, alone through its plugins
   * (host-bounce.ts), and once it's done, frozen to that render (`setFrozen`, through the studio that
   * has the song open, as a step you can undo; else here). `tracks` by id, or a `stack`'s; `doc` the
   * song as the studio has it (else as the host has it saved). One that can't be frozen says why; one
   * changed while it rendered isn't frozen, and its render goes.
   */
  app.post<{
    Params: { id: string };
    Body: { doc?: unknown; tracks?: unknown; stack?: unknown };
  }>('/api/projects/:id/freeze', async (req, reply) => {
    const stored = store.get(req.params.id);
    if (!stored) return reply.code(404).send({ error: 'No such project' });
    let song: Project = stored;
    if (req.body?.doc !== undefined) {
      try {
        song = parseProject(req.body.doc);
      } catch (err) {
        return reply.code(400).send({ error: `Not a song (${err instanceof Error ? err.message : String(err)})` });
      }
      if (song.id !== req.params.id) return reply.code(400).send({ error: 'The id does not match' });
    }
    const stack = typeof req.body?.stack === 'string' ? req.body.stack : null;
    const ids = stack
      ? song.tracks.filter((t) => t.stack === stack).map((t) => t.id)
      : Array.isArray(req.body?.tracks)
        ? req.body.tracks.filter((x): x is string => typeof x === 'string')
        : [];
    if (!ids.length) return reply.code(400).send({ error: stack ? `No tracks in the stack "${stack}"` : 'No tracks' });
    const device = agent.auth.device(req.headers.authorization)?.id ?? null;
    const jobs: { track: string; id: string }[] = [];
    const refused: { track: string; error: string }[] = [];
    for (const id of ids) {
      // (a track whose plugins play on a plugin host linked here is rendered there)
      const why = freezeRefusal(song, id, pluginRenders.reachable);
      if (why) {
        // (a stack's tracks that have nothing to play, or can't be, are passed over: said, not stopped)
        refused.push({ track: id, error: why });
        continue;
      }
      const t = song.tracks.find((x) => x.id === id) as Track;
      const key = freezeKey(song, id) ?? '';
      // (asked again while it renders: the same render, followed; the track changed since, a new one)
      const already = bounces.freezeOf(song.id, id);
      if (already?.freeze?.key === key) {
        jobs.push({ track: id, id: already.id });
        continue;
      }
      if (already) bounces.cancel(already.id);
      const job = bounces.start(
        {
          song,
          from: 0,
          to: 0,
          tail: 0,
          name: `${t.name} (frozen)`,
          freeze: { track: id, key },
        },
        device,
      );
      if (!job) {
        refused.push({ track: id, error: 'The host has renders waiting already: try again in a moment' });
        continue;
      }
      jobs.push({ track: id, id: job.id });
    }
    if (!jobs.length)
      return reply.code(stack ? 400 : 409).send({ error: refused[0]?.error ?? 'Nothing to freeze', refused });
    // (the studios with the song open follow them, whoever asked: the agent, the command line, another device)
    live.tell({ type: 'freezing', project: song.id, jobs }, song.id);
    return reply.code(202).send({ jobs, refused });
  });

  /**
   * Renders for a bounce a studio makes itself (in the page, or through its HO[LO] Engine): its tracks of
   * installed plugins on plugin hosts linked here (`tracks`, by id: those it asks for), each rendered by
   * its plugins' host as a freeze is, the track not frozen to it (host-bounce.ts renderForBounce). The
   * studio follows each job and plays its `freeze.file` in the bounce; `warnings` says what can't be
   * rendered so.
   */
  app.post<{ Params: { id: string }; Body: { doc?: unknown; tracks?: unknown } }>(
    '/api/projects/:id/bounce-renders',
    async (req, reply) => {
      let song: Project;
      try {
        song = parseProject(req.body?.doc);
      } catch (err) {
        return reply.code(400).send({ error: `Not a song (${err instanceof Error ? err.message : String(err)})` });
      }
      if (song.id !== req.params.id) return reply.code(400).send({ error: 'The id does not match' });
      if (!store.row(song.id)) return reply.code(404).send({ error: 'No such project' });
      const tracks = Array.isArray(req.body?.tracks)
        ? new Set(req.body.tracks.filter((x): x is string => typeof x === 'string'))
        : null;
      return bounces.renderForBounce(song, tracks);
    },
  );

  /** A song's freezes waiting or under way: a studio opening it (or back) follows them. */
  app.get<{ Params: { id: string } }>('/api/projects/:id/freezes', async (req) => ({
    jobs: bounces.freezesOf(req.params.id).map((j) => ({ track: j.freeze?.track ?? '', id: j.id })),
  }));

  // ---- the live channel, from the command line ----

  // `format`: "wav" or "flac"; none, the studio's own choice (Settings › Audio › Bounce as)
  app.post<{ Body: { format?: unknown } | null }>('/api/live/bounce', async (req, reply) => {
    const format = req.body?.format;
    if (format !== undefined && !isBounceFormat(format))
      return reply.code(400).send({ error: 'format is "wav" or "flac"' });
    const editor = live.editor();
    if (!editor) return reply.code(409).send({ error: 'No studio is open: bouncing happens in the studio' });
    return live.request(editor, { type: 'bounce', ...(format ? { format } : {}) }, 20 * 60 * 1000);
  });

  app.get('/api/live/state', async () => live.state());

  app.post<{ Body: Record<string, unknown> }>('/api/live/transport', async (req, reply) => {
    const editor = live.editor();
    if (!editor) return reply.code(409).send({ error: 'No studio is open' });
    return live.request(editor, { type: 'transport', ...req.body });
  });

  app.post<{ Body: { mode?: unknown; reference?: unknown; streaming?: unknown } }>(
    '/api/live/monitor',
    async (req, reply) => {
      const editor = live.editor();
      if (!editor) return reply.code(409).send({ error: 'No studio is open: Listen is the studio’s' });
      const b = req.body ?? {};
      return live.request(editor, {
        type: 'monitor',
        ...(b.mode !== undefined ? { mode: String(b.mode) } : {}),
        ...(b.reference !== undefined ? { reference: String(b.reference) } : {}),
        ...(typeof b.streaming === 'boolean' ? { streaming: b.streaming } : {}),
      });
    },
  );

  app.post<{ Body: { events: number[][]; track?: string; port?: string } }>('/api/live/midi', async (req, reply) => {
    const n = live.tell({
      type: 'play-notes',
      events: req.body.events,
      track: req.body.track ?? null,
      port: req.body.port ?? 'AI',
    });
    return n ? { ok: true } : reply.code(409).send({ error: 'No studio is open' });
  });

  app.post<{ Body: { project: string } }>('/api/live/open', async (req, reply) => {
    const editor = live.editor();
    if (!editor) return reply.code(409).send({ error: 'No studio is open' });
    return live.request(editor, { type: 'open', project: req.body.project });
  });

  // `holo voice --record`: a take recorded in the open studio, for the terminal
  liveVoiceRoutes(app, live);

  app.get<{ Querystring: { seconds?: string } }>('/api/live/listen', async (req, reply) => {
    if (!live.editor()) return reply.code(409).send({ error: 'No studio is open' });
    const seconds = Math.min(120, Math.max(1, Number(req.query.seconds ?? 8)));
    return { seconds, notes: await live.listen(seconds * 1000) };
  });

  // what was just played in a studio (its memory of the last minute, as the agent's `played` asks it):
  // the one with `project` open, or the most recently active
  app.get<{ Querystring: { seconds?: string; project?: string } }>('/api/live/played', async (req, reply) => {
    const seconds = req.query.seconds === undefined ? 20 : Number(req.query.seconds);
    if (!(seconds >= 1 && seconds <= 60)) return reply.code(400).send({ error: 'seconds is 1 to 60' });
    const project = req.query.project || undefined;
    const editor = live.editor(project);
    if (!editor) return reply.code(409).send({ error: project ? 'No studio has this song open' : 'No studio is open' });
    const answer = await live.request(editor, { type: 'agent-played', seconds }, 3000, true);
    if (!answer.ok || !Array.isArray(answer.notes)) {
      if (answer.error === NO_ANSWER)
        return reply.code(504).send({ error: 'The studio didn’t say in time what was just played' });
      return reply.code(409).send({ error: answer.error ?? 'The studio can’t say what was just played' });
    }
    return { notes: parsePlayed(answer.notes) };
  });

  // what a studio would keep of what was just played (Capture), as the operations that keep it: the
  // command line applies them through the song's ops, as the agent's `capture` does through its job's
  app.post<{ Querystring: { project?: string } }>('/api/live/capture', async (req, reply) => {
    const project = req.query.project || undefined;
    const editor = live.editor(project);
    if (!editor) return reply.code(409).send({ error: project ? 'No studio has this song open' : 'No studio is open' });
    const answer = await live.request(editor, { type: 'agent-capture' }, 3000, true);
    if (!answer.ok) {
      if (answer.error === NO_ANSWER)
        return reply.code(504).send({ error: 'The studio didn’t say in time what was just played' });
      return reply.code(409).send({ error: answer.error ?? 'The studio can’t keep what was just played' });
    }
    return parseCaptured(answer);
  });

  // ---- the studio itself (and, through its sendFile, the files sent from disk above) ----

  const webDir = existsSync(config.webDir) ? config.webDir : null;
  await app.register(fastifyStatic, {
    ...(webDir ? { root: webDir } : { serve: false }),
    wildcard: false,
    // the build writes .br and .gz beside its files: the browser gets whichever it takes
    preCompressed: true,
    cacheControl: false,
    setHeaders(reply, path) {
      // the studio's hashed files never change; the page and the manifests are checked each time
      if (webDir && path.startsWith(webDir))
        reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  if (webDir) {
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/packs')) {
        return reply.header('cache-control', 'no-cache').sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  // ---- network MIDI (an iPhone's USB keyboard, a Mac's network session) ----

  let networkMidi: NetworkMidi | null = null;
  let networkMidiError: string | null = null;
  if (config.networkMidi) {
    networkMidi = new NetworkMidi({
      ...config.networkMidi,
      name: 'HO[LO] Desk',
      onMidi: (from, data) => live.networkMidi(from, data),
      log: (line) => app.log.info(line),
    });
    try {
      await networkMidi.listen();
    } catch (err) {
      networkMidiError = err instanceof Error ? err.message : String(err);
      app.log.error(`network MIDI couldn't start: ${networkMidiError}`);
      networkMidi = null;
    }
  }
  app.get('/api/network-midi', async () => ({
    on: networkMidi !== null,
    port: config.networkMidi?.port ?? 5004,
    // in Docker, where the ports are published ("127.0.0.1": this machine only)
    reach: process.env.HOLO_NETWORK_MIDI_REACH ?? null,
    error: networkMidiError,
    sessions: (networkMidi?.list() ?? []).map((s) => ({
      name: s.name,
      since: s.since,
      seen: s.seen,
      messages: s.messages,
    })),
  }));

  // frozen tracks' renders their songs let go of a week ago and more: deleted, as it starts and each hour
  const sweepingRenders = () => {
    try {
      const n = sweepRenders(config.dataDir, (id) => store.get(id));
      if (n) console.log(`${n} frozen track render${n === 1 ? '' : 's'} no song names any more, deleted`);
    } catch (err) {
      console.warn(`The renders weren't swept (${err instanceof Error ? err.message : String(err)})`);
    }
  };
  void audioSwept.then(sweepingRenders);
  const rendersSwept = setInterval(sweepingRenders, 60 * 60 * 1000);
  rendersSwept.unref();

  app.addHook('onClose', async () => {
    clearInterval(rendersSwept);
    packs.close();
    if (dropping) clearTimeout(dropping);
    bounces.close();
    agent.close();
    speech.close();
    voice.close();
    networkMidi?.close();
    store.close();
    // (a container the server started, removed: quick, and nothing in it is kept)
    await engines.close?.().catch(() => undefined);
  });
  return {
    app,
    services: { store, packs, live, creations, audioSwept, jobs: agent.jobs, notify: agent.notify, bounces },
  };
}
