/**
 * The agent's HTTP routes (docs/agent.md): turning it on and pairing a device with the runner's code
 * (the first, or one that lost its way back in) or the ticket `holo host open` gives the window it opens,
 * devices asking to join, settings, the harnesses'
 * sign-in, updates and installs, requests and their jobs, threads; and the job-scoped routes its tools call
 * (`/api/agent/jobs/:job/*`, with the job's token).
 *
 * Only `GET /api/agent`, pairing, and asking to join are open; everything else needs an allowed
 * device's token (401 without one), or for the tools, the running job's token (403 when it isn't).
 * Every body is checked: its types, its lengths, and ids of the shapes HO[LO] makes. With the agent
 * off, only turning it on, Settings (to turn it on again), removing devices, and reading or turning
 * off a device's notices answer.
 *
 * Attachments a device sends are kept a week, each the device's own for the song it was sent for;
 * a job reads only those its request (or an earlier one on its thread) named.
 */
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { describeSong } from '@holo/agent/edits';
import { checkDock, checkGo, checkView, DOCK_NEEDS_VIEW } from '@holo/agent/view';
import { installKind } from '@holo/host/install-kind';
import { pairCommand } from '@holo/host/words';
import { SCAN_ID, type Scan } from '@holo/score';
import type { Op } from '@holo/session';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Store } from '../db.ts';
import { secureOrigin } from '../guard.ts';
import type { Live } from '../live.ts';
import { stagesText } from '../stages-text.ts';
import {
  ATTACHMENT_ID,
  ATTACHMENT_TYPES,
  Attachments,
  type AttachmentType,
  HEAD,
  isAudio,
  isScore,
  MAX_AUDIO,
  MAX_META,
  maxSize,
  metaSummary,
  scoreText,
  sniff,
  tooBigText,
} from './attachments.ts';
import { Auth, bearer } from './auth.ts';
import { type Body, bad, body, CONTROL, ID, int, isObj, line, num, type Params, text } from './check.ts';
import { type JobHandler, type JobRouteKit, type OwnMethod, registerJobRoutes } from './job-routes/index.ts';
import { type AgentJob, Jobs, type Limits, MODEL, PERMISSION_KINDS, QUEUED_ID, Refusal } from './jobs.ts';
import { madePushKey, type PushKey, pushKey } from './keys.ts';
import type { PermissionKind, RequestContext, ScanPreset } from './prompt.ts';
import { checkSubscription, Notify } from './push.ts';
import { AgentStore, HARNESSES, type HarnessId } from './store.ts';
import { Threads } from './threads.ts';

export interface AgentOptions {
  store: Store;
  live: Live;
  repoDir: string;
  /** HO[LO]'s version (a session carried on across an update is told of it). */
  version?: string;
  /** HO[LO]'s data folder (attachments are kept in agent/attachments there). */
  dataDir: string;
  /** The URL the agent's tools reach this server at. */
  base: () => string;
  scans: { get: (id: string) => Scan | null };
  limits?: Partial<Limits>;
}

const NOT_ALLOWED = 'This device isn’t allowed to use the agent';
const OFF = 'The agent is off: turn it on in Settings › Agent';
const GET_A_CODE = `Get a code on the computer HO[LO] runs on: ${pairCommand(installKind())}`;
/** MusicXML is passed on whole (as text) up to this size; past it, only what was measured. */
const MAX_XML_DATA = 1024 * 1024;

// ---- checking what comes in (the checks every route uses are in check.ts) ----

/** What the studio sees, as a request carries it: each part checked, anything else left out. */
function context(v: unknown): RequestContext | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw bad('context is an object');
  const out: RequestContext = {};
  if (v.view !== undefined) {
    if (typeof v.view !== 'string' || !/^[\w .-]{1,40}$/.test(v.view)) throw bad('context.view is a view’s name');
    out.view = v.view;
  }
  if (v.selection !== undefined && v.selection !== null) {
    const s = v.selection;
    if (!isObj(s)) throw bad('context.selection is an object');
    const sel: NonNullable<RequestContext['selection']> = {};
    if (s.track !== undefined && s.track !== null) {
      if (typeof s.track !== 'string' || !ID.test(s.track)) throw bad('context.selection.track is a track’s id');
      sel.track = s.track;
    }
    if (s.regions !== undefined) {
      if (
        !Array.isArray(s.regions) ||
        s.regions.length > 1000 ||
        !s.regions.every((r) => typeof r === 'string' && ID.test(r))
      )
        throw bad('context.selection.regions are regions’ ids');
      sel.regions = s.regions as string[];
    }
    if (s.notes !== undefined) sel.notes = int(s.notes, 'context.selection.notes', 0, 1_000_000);
    if (s.from !== undefined) sel.from = num(s.from, 'context.selection.from', 0, 1e10);
    if (s.to !== undefined) sel.to = num(s.to, 'context.selection.to', 0, 1e10);
    out.selection = sel;
  }
  if (v.playhead !== undefined) out.playhead = num(v.playhead, 'context.playhead', 0, 1e10);
  if (v.cycle !== undefined && v.cycle !== null) {
    const c = v.cycle;
    if (!isObj(c) || typeof c.on !== 'boolean') throw bad('context.cycle is {on, start, end}');
    out.cycle = {
      on: c.on,
      start: num(c.start, 'context.cycle.start', 0, 1e10),
      end: num(c.end, 'context.cycle.end', 0, 1e10),
    };
    if (c.from !== undefined) {
      if (c.from !== 'playhead' && c.from !== 'top') throw bad('context.cycle.from is playhead or top');
      out.cycle.from = c.from;
    }
  }
  if (v.scan !== undefined && v.scan !== null) {
    if (typeof v.scan !== 'string' || !SCAN_ID.test(v.scan)) throw bad('context.scan is a scan’s id');
    out.scan = v.scan;
  }
  return out;
}

function preset(v: unknown): ScanPreset | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v) || v.kind !== 'scan') throw bad('preset is {kind: "scan", task, scan}');
  if (v.task !== 'read' && v.task !== 'check' && v.task !== 'fix') throw bad('preset.task is read, check or fix');
  if (typeof v.scan !== 'string' || !SCAN_ID.test(v.scan)) throw bad('preset.scan is a scan’s id');
  return { kind: 'scan', task: v.task, scan: v.scan };
}

function harnessId(v: unknown): HarnessId {
  if (!HARNESSES.includes(v as HarnessId)) throw new Refusal(404, 'No such harness');
  return v as HarnessId;
}

/** A refusal as the studio (or the agent) reads it: `{error, reason?}` with its status. */
function refuse(reply: FastifyReply, err: Refusal) {
  return reply.code(err.status).send({
    error: err.message,
    ...(err.reason ? { reason: err.reason } : {}),
    ...(err.harness ? { harness: err.harness } : {}),
  });
}

export function agentRoutes(
  app: FastifyInstance,
  o: AgentOptions,
): {
  jobs: Jobs;
  auth: Auth;
  notify: Notify;
  attachments: Attachments;
  enabled: () => boolean;
  close: () => void;
} {
  const { store, live } = o;
  const agentStore = new AgentStore(store.database);
  const threads = new Threads(agentStore);
  let jobs: Jobs | null = null;
  const auth = new Auth({
    store: agentStore,
    changed: () => live.toDevices({ type: 'agent-devices' }),
    removed: (device) => {
      // its job stops (the studio hears so), then the studio loses the agent
      jobs?.deviceRemoved(device);
      live.downgrade(device);
    },
  });
  const attachments = new Attachments(join(o.dataDir, 'agent', 'attachments'));
  attachments.start();
  const theJobs = new Jobs({
    live,
    store,
    agentStore,
    threads,
    repoDir: o.repoDir,
    ...(o.version ? { version: o.version } : {}),
    base: o.base,
    scan: o.scans.get,
    attachment: (id, project, device) => {
      const a = ATTACHMENT_ID.test(id) ? attachments.get(id) : null;
      if (!a || a.project !== project || a.device !== device) return null;
      const summary = metaSummary(a.meta);
      return { id, name: a.name, type: a.type, size: a.size, ...(summary ? { summary } : {}) };
    },
    deviceFor: (token) => auth.deviceFor(token)?.id ?? null,
    allowed: (device) => auth.allowed(device),
    ...(o.limits ? { limits: o.limits } : {}),
  });
  jobs = theJobs;
  // (what wasn't over when HO[LO] last stopped: a click still waited for, a request that says it was cut short)
  theJobs.recover();
  live.agent = theJobs;
  // notices outside HO[LO], for devices that turned them on (push.ts); the key is made only once a
  // device subscribes (GET /api/agent/push?key=1), never as the server or a studio starts
  let madeKey: PushKey | null = null;
  const key = () => {
    madeKey ??= pushKey(o.dataDir);
    return madeKey;
  };
  /** The key if it has been made (null: none yet). */
  const keyIfMade = () => {
    madeKey ??= madePushKey(o.dataDir);
    return madeKey;
  };
  const notify = new Notify({
    agentStore,
    live,
    key,
    title: (project) => store.row(project)?.title ?? null,
    deviceName: (device) => agentStore.device(device)?.name ?? null,
  });
  notify.attach(theJobs);

  type DeviceHandler = (req: FastifyRequest, reply: FastifyReply, device: string) => Promise<unknown>;
  /** A route for allowed devices (401 without a device's token; with the agent off, 409 unless `whenOff`). */
  const forDevice =
    (handler: DeviceHandler, whenOff = false) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const device = auth.device(req.headers.authorization);
      if (!device) return reply.code(401).send({ error: NOT_ALLOWED });
      if (!whenOff && !agentStore.settings().enabled) return reply.code(409).send({ error: OFF, reason: 'off' });
      try {
        return await handler(req, reply, device.id);
      } catch (err) {
        if (err instanceof Refusal) return refuse(reply, err);
        throw err;
      }
    };

  /** A refusal said as such, for the open routes. */
  const open =
    (handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await handler(req, reply);
      } catch (err) {
        if (err instanceof Refusal) return refuse(reply, err);
        throw err;
      }
    };

  /**
   * A route for a job's tools: its token, while it runs (403 otherwise); with `studio`, only while the
   * requester's studio has the job's song open (409 `away` while it's in the background or closed). The
   * job isn't quiet while the call is under way.
   */
  const forJob =
    (handler: JobHandler, studio = false) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const token = bearer(req.headers.authorization);
      if (!token) return reply.code(401).send({ error: 'This needs the job’s token' });
      const job = theJobs.forTool((req.params as Params).job ?? '', token);
      if (!job) return reply.code(403).send({ error: 'This job has ended, or the token isn’t its' });
      const answered = theJobs.toolCall(job);
      try {
        // (a studio away a moment, reloading or its network dropped, is waited for: 409 `away` if it isn't back)
        if (studio) await theJobs.studioBack(job);
        return await handler(req, reply, job);
      } catch (err) {
        if (err instanceof Refusal) return refuse(reply, err);
        throw err;
      } finally {
        answered();
      }
    };

  /** One of the server's own routes, asked from here (the tools get exactly what the studio does). */
  const own = async (method: OwnMethod, url: string, payload?: Body) => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    return res;
  };
  const relayJson = async (reply: FastifyReply, method: OwnMethod, url: string, payload?: Body) => {
    const res = await own(method, url, payload);
    return reply.code(res.statusCode).type('application/json; charset=utf-8').send(res.body);
  };

  const settingsView = () => theJobs.settingsView();

  /** At most 10 attachments' ids, as HO[LO] makes them. */
  const attachmentIds = (v: unknown): string[] => {
    const ids = v ?? [];
    if (!Array.isArray(ids) || ids.length > 10 || !ids.every((a) => typeof a === 'string' && ATTACHMENT_ID.test(a)))
      throw bad('attachments are at most 10 attachments’ ids');
    return ids as string[];
  };

  // ---- open ----

  app.get('/api/agent', async (req) => {
    const allowed = auth.device(req.headers.authorization) !== null;
    const { host, ...runner } = live.runners();
    return {
      enabled: agentStore.settings().enabled,
      allowed,
      // no device is allowed yet (a code works either way: from `holo pair`, or a keyed runner)
      pairing: auth.unpaired(),
      // the runner's computer is named only to an allowed device
      runner: allowed && host ? { ...runner, host } : runner,
    };
  });

  app.post(
    '/api/agent/pairing',
    open(async (req, reply) => {
      if (auth.locked()) return reply.code(429).send({ error: auth.lockedText() });
      // with devices allowed or not: the code is the way back in for a device that lost its token
      const key = req.headers['x-holo-runner-key'];
      if (key !== undefined) {
        // `holo pair` on this computer, with the runner key: the code is its answer, a new one each time
        if (!live.isRunnerKey(key))
          return reply.code(403).send({
            error: 'That isn’t this HO[LO]’s runner key: run holo pair from the checkout whose data folder HO[LO] uses',
          });
        return auth.startPairing();
      }
      const runners = live.keyedRunners();
      if (!runners.length) return reply.code(409).send({ error: GET_A_CODE, reason: 'no-runner' });
      // the studio: a code that still works is kept (`holo pair` may have just printed it), unless it asks for a new one
      const { code, expires } = auth.startPairing(body(req).fresh === true);
      for (const r of runners) live.sendTo(r, { type: 'pairing-code', code, expires });
      return { expires };
    }),
  );

  app.post(
    '/api/agent/pair',
    open(async (req, reply) => {
      const b = body(req);
      if (typeof b.code !== 'string' || b.code.length > 20) throw bad('code is the 6 digits the runner shows');
      const name = line(b.name, 'name', 60);
      const r = auth.pair(b.code.trim(), name);
      if (!r.ok) return reply.code(r.status).send({ error: r.error });
      const was = agentStore.settings().enabled;
      agentStore.setSettings({ enabled: true });
      if (!was) {
        theJobs.announce(true);
        theJobs.turnedOn();
      }
      return { token: r.token, device: r.device };
    }),
  );

  // `holo agent`, with the runner key: each harness's plan or API key (Settings › Agent's Uses), read or set
  app.get(
    '/api/agent/uses',
    open(async (req, reply) => {
      if (!live.isRunnerKey(req.headers['x-holo-runner-key']))
        return reply.code(403).send({ error: 'That isn’t this HO[LO]’s runner key' });
      return { auths: agentStore.settings().auths };
    }),
  );
  app.put(
    '/api/agent/uses',
    open(async (req, reply) => {
      if (!live.isRunnerKey(req.headers['x-holo-runner-key']))
        return reply.code(403).send({ error: 'That isn’t this HO[LO]’s runner key' });
      const b = body(req);
      const harness = harnessIdOr400(b.harness);
      if (b.auth !== 'plan' && b.auth !== 'key') throw bad('auth is plan or key');
      if (harness === 'cursor' && b.auth === 'key')
        throw bad('Grok Build (Cursor) takes no API key: it runs on its plan');
      const { auths } = agentStore.settings();
      const after = agentStore.setSettings({ auths: { ...auths, [harness]: b.auth } });
      theJobs.announce(false);
      return { auths: after.auths };
    }),
  );

  // `holo host open` on this computer, with the runner key: a ticket for the window it opens there
  app.post(
    '/api/agent/here-ticket',
    open(async (req, reply) => {
      if (!live.isRunnerKey(req.headers['x-holo-runner-key']))
        return reply.code(403).send({ error: 'That isn’t this HO[LO]’s runner key' });
      return auth.hereTicket();
    }),
  );

  // that window, with its ticket: its browser is allowed with no code, and the agent stays as it is
  // (on or off: the window asks as it opens, not as the agent is turned on)
  app.post(
    '/api/agent/pair-here',
    open(async (req, reply) => {
      const b = body(req);
      if (typeof b.ticket !== 'string' || b.ticket.length > 100) throw bad('ticket is the one in the window’s address');
      const name = line(b.name, 'name', 60);
      const r = auth.pairHere(b.ticket, name);
      if (!r.ok) return reply.code(r.status).send({ error: r.error });
      return { token: r.token, device: r.device };
    }),
  );

  app.post(
    '/api/agent/devices/requests',
    open(async (req, reply) => {
      if (!agentStore.settings().enabled) return reply.code(409).send({ error: OFF, reason: 'off' });
      const name = line(body(req).name, 'name', 60);
      const r = auth.ask(name);
      if ('error' in r) return reply.code(r.status).send({ error: r.error });
      return r;
    }),
  );

  app.get(
    '/api/agent/devices/requests/:id',
    open(async (req, reply) => {
      const secret = (req.query as Record<string, unknown>).secret;
      const r = auth.poll((req.params as Params).id ?? '', typeof secret === 'string' ? secret : '');
      return r ?? reply.code(404).send({ error: 'No such request' });
    }),
  );

  // ---- devices and settings ----

  app.get(
    '/api/agent/devices',
    forDevice(async (_req, _reply, device) => auth.list(device), true),
  );

  for (const answer of ['approve', 'deny'] as const) {
    app.post(
      `/api/agent/devices/requests/:id/${answer}`,
      forDevice(async (req, reply) =>
        auth.answer((req.params as Params).id ?? '', answer === 'approve')
          ? { ok: true }
          : reply.code(404).send({ error: 'No such request waiting' }),
      ),
    );
  }

  app.delete(
    '/api/agent/devices/:id',
    forDevice(
      async (req, reply) =>
        auth.remove((req.params as Params).id ?? '') ? { ok: true } : reply.code(404).send({ error: 'No such device' }),
      true,
    ),
  );

  app.get(
    '/api/agent/settings',
    forDevice(async () => settingsView(), true),
  );

  app.put(
    '/api/agent/settings',
    forDevice(async (req) => {
      const b = body(req);
      const patch: Parameters<AgentStore['setSettings']>[0] = {};
      if (b.enabled !== undefined) {
        if (typeof b.enabled !== 'boolean') throw bad('enabled is true or false');
        patch.enabled = b.enabled;
      }
      if (b.playbook !== undefined) {
        if (typeof b.playbook !== 'boolean') throw bad('playbook is true or false');
        patch.playbook = b.playbook;
      }
      if (b.harness !== undefined) patch.harness = b.harness === null ? null : harnessIdOr400(b.harness);
      for (const key of ['model', 'effort'] as const) {
        const v = b[key];
        if (v === undefined) continue;
        if (typeof v !== 'string' || (v !== '' && !MODEL.test(v)))
          throw bad(`${key} is a name of letters, digits and . : - _ [ ] =, or empty for the harness's own`);
        patch[key] = v;
      }
      // each harness's plan or API key ("Uses"), the ones given changed and the rest as they are
      if (b.auths !== undefined) {
        if (typeof b.auths !== 'object' || b.auths === null || Array.isArray(b.auths))
          throw bad('auths names harnesses, each plan or key');
        const given = b.auths as Record<string, unknown>;
        const auths = { ...agentStore.settings().auths };
        for (const [id, a] of Object.entries(given)) {
          const harness = harnessIdOr400(id);
          if (a !== 'plan' && a !== 'key') throw bad('auths names harnesses, each plan or key');
          if (harness === 'cursor' && a === 'key')
            throw bad('Grok Build (Cursor) takes no API key: it runs on its plan');
          auths[harness] = a;
        }
        patch.auths = auths;
      }
      const before = agentStore.settings();
      const after = agentStore.setSettings(patch);
      if (before.enabled && !after.enabled) theJobs.stopAll('The agent was turned off');
      if (!before.enabled && after.enabled) theJobs.turnedOn();
      // the studios hear of it: whether it's on, and (allowed devices) the rest
      const enabledChanged = before.enabled !== after.enabled;
      if (
        enabledChanged ||
        before.harness !== after.harness ||
        before.model !== after.model ||
        before.effort !== after.effort ||
        before.playbook !== after.playbook ||
        JSON.stringify(before.auths) !== JSON.stringify(after.auths)
      )
        theJobs.announce(enabledChanged);
      return settingsView();
    }, true),
  );

  // ---- harnesses: found, signed in, up to date (on the runner's computer) ----

  app.post(
    '/api/agent/harnesses/refresh',
    forDevice(async () => {
      theJobs.relay('refresh');
      return { ok: true };
    }),
  );
  // Settings › Agent was opened: a runner that looked an hour ago or more looks again, quietly
  app.post(
    '/api/agent/harnesses/look',
    forDevice(async () => ({ ok: true, asked: theJobs.look() })),
  );
  app.post(
    '/api/agent/harnesses/:id/login',
    forDevice(async (req) => {
      theJobs.relay('login', harnessId((req.params as Params).id));
      return { ok: true };
    }),
  );
  app.post(
    '/api/agent/harnesses/:id/login/code',
    forDevice(async (req) => {
      const harness = harnessId((req.params as Params).id);
      const code = body(req).code;
      if (typeof code !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(code.trim()))
        throw bad('code is the code the sign-in page showed');
      theJobs.relay('login-code', harness, code.trim());
      return { ok: true };
    }),
  );
  app.post(
    '/api/agent/harnesses/:id/update',
    forDevice(async (req) => {
      theJobs.relay('update', harnessId((req.params as Params).id));
      return { ok: true };
    }),
  );
  /**
   * An API key added for a harness, from an allowed device's page that came over a way the browser counts
   * as secure (https, or this computer: never plain http across a network, where the key could be read on
   * the way). It's handed to the runner that has the harness, which keeps it there and says how that went;
   * nothing here keeps or logs it. (`holo agent key`, in a terminal on that computer, writes the runner's
   * keys file itself.)
   */
  app.put(
    '/api/agent/harnesses/:id/key',
    forDevice(async (req) => {
      const harness = harnessId((req.params as Params).id);
      if (!secureOrigin(req.headers.origin))
        throw new Refusal(
          403,
          'Add a key from the computer HO[LO] runs on, or over Tailscale: here it could be read on the way',
          'not-secure',
        );
      const key = body(req).key;
      // (its shape is the runner's to check: here only that it's one line of what a key is made of)
      if (typeof key !== 'string' || !/^[\x21-\x7e]{8,400}$/.test(key.trim()))
        throw bad('key is the API key, as its provider gave it');
      theJobs.setKey(harness, key.trim());
      return { ok: true };
    }),
  );
  // a key forgotten: no secret goes, so from any allowed device, and with the agent off too
  app.delete(
    '/api/agent/harnesses/:id/key',
    forDevice(async (req) => {
      theJobs.setKey(harnessId((req.params as Params).id), null);
      return { ok: true };
    }, true),
  );

  // the vendor's official installer, on the runner's computer: the runner runs its own fixed command
  app.post(
    '/api/agent/harnesses/:id/install',
    forDevice(async (req) => {
      theJobs.relay('install', harnessId((req.params as Params).id));
      return { ok: true };
    }),
  );

  // ---- requests, jobs and threads ----

  app.post(
    '/api/agent/requests',
    forDevice(async (req, _reply, device) => {
      const b = body(req);
      if (typeof b.project !== 'string' || !ID.test(b.project)) throw bad('project is a song’s id');
      const p = preset(b.preset);
      const request = p ? text(b.text, 'text', 4000, true) : text(b.text, 'text', 4000);
      const ids = attachmentIds(b.attachments);
      const ctx = context(b.context);
      // `queue: true`: sent while another works on the song, it waits its turn (`{queued}` instead of `{job}`)
      return theJobs.ask(
        device,
        { project: b.project, text: request, attachments: ids, preset: p, ...(ctx ? { context: ctx } : {}) },
        b.queue === true,
      );
    }),
  );

  // the requests that wait on a song: one's words changed (by the device that sent it), one moved, one
  // taken out, and Send, which lets a held queue's first go
  const queuedId = (req: { params: unknown }) => {
    const id = (req.params as Params).id ?? '';
    if (!QUEUED_ID.test(id)) throw bad('id is a waiting request’s id');
    return id;
  };
  app.put(
    '/api/agent/queue/:id',
    forDevice(async (req, _reply, device) => {
      theJobs.editQueued(device, queuedId(req), text(body(req).text, 'text', 4000));
      return { ok: true };
    }),
  );
  app.delete(
    '/api/agent/queue/:id',
    forDevice(async (req) => {
      theJobs.removeQueued(queuedId(req));
      return { ok: true };
    }),
  );
  app.post(
    '/api/agent/queue/:id/move',
    forDevice(async (req) => {
      const { by } = body(req);
      if (by !== -1 && by !== 1) throw bad('by is -1 (a place sooner) or 1 (a place later)');
      theJobs.moveQueued(queuedId(req), by);
      return { ok: true };
    }),
  );
  app.post(
    '/api/agent/queue/:id/send',
    forDevice(async (req) => ({ job: await theJobs.sendQueued(queuedId(req)) })),
  );

  app.post(
    '/api/agent/jobs/:job/cancel',
    forDevice(async (req) => {
      theJobs.cancel((req.params as Params).job ?? '');
      return { ok: true };
    }),
  );

  /** A choice of harness, model and effort as a body gives it (the model and effort empty: the harness's own). */
  const choiceIn = (b: Record<string, unknown>) => {
    const text = (key: 'model' | 'effort') => {
      const v = b[key] ?? '';
      if (typeof v !== 'string' || (v !== '' && !MODEL.test(v)))
        throw bad(`${key} is a name of letters, digits and . : - _ [ ] =, or empty for the harness's own`);
      return v;
    };
    if (b.auth !== undefined && b.auth !== null && b.auth !== 'plan' && b.auth !== 'key')
      throw bad('auth is plan or key, or none for Settings › Agent’s');
    return {
      harness: harnessIdOr400(b.harness),
      model: text('model'),
      effort: text('effort'),
      auth: b.auth === 'plan' || b.auth === 'key' ? (b.auth as 'plan' | 'key') : null,
    };
  };

  // Try again: a request whose last go failed, carried on in the same conversation; with a harness
  // (and its model and effort), carried on with that one, which becomes the song's own choice
  app.post(
    '/api/agent/jobs/:job/continue',
    forDevice(async (req, _reply, device) => {
      const b = body(req);
      // (no harness named: as the song's requests run now; null: as Settings › Agent says, from here on)
      const choice = b.harness === undefined ? undefined : b.harness === null ? null : choiceIn(b);
      return { job: await theJobs.carryOn(device, (req.params as Params).job ?? '', choice) };
    }),
  );
  // "Carry on when it resets": a request out of usage is carried on by itself once its harness's
  // limit has started again; DELETE calls that off
  app.post(
    '/api/agent/jobs/:job/wait',
    forDevice(async (req, _reply, device) => ({
      until: theJobs.waitForReset(device, (req.params as Params).job ?? ''),
    })),
  );
  app.delete(
    '/api/agent/jobs/:job/wait',
    forDevice(async (req, _reply, device) => {
      theJobs.cancelWait(device, (req.params as Params).job ?? '');
      return { ok: true };
    }),
  );
  // the song's own choice of what its conversation runs with; `harness: null`: as Settings › Agent says again
  app.put(
    '/api/agent/threads/:project/choice',
    forDevice(async (req) => {
      const b = body(req);
      const project = (req.params as Params).project ?? '';
      theJobs.choose(project, b.harness === null ? null : choiceIn(b));
      return { ...theJobs.threadView(project), now: Date.now() };
    }),
  );

  const askPermission = async (req: FastifyRequest, job: AgentJob) => {
    const b = body(req);
    if (!PERMISSION_KINDS.includes(b.kind as PermissionKind))
      throw bad(`kind is one of ${PERMISSION_KINDS.join(', ')}`);
    const kind = b.kind as PermissionKind;
    const detail = line(b.detail, 'detail', 300);
    // only a creation can render its own song
    if (kind === 'render' && !store.get(job.view.project)?.origin)
      throw bad('This song didn’t come from a creation, so there’s none to render it');
    let pack: string | undefined;
    if (b.pack !== undefined && b.pack !== null) {
      if (typeof b.pack !== 'string' || !/^[\w.-]{1,80}$/.test(b.pack)) throw bad('pack is a pack’s id');
      pack = b.pack;
    }
    if (kind === 'install-pack' && !pack) throw bad('install-pack names its pack');
    if (kind !== 'install-pack' && pack) throw bad('pack goes only with install-pack');
    // a bounce's or the stems' files, when the agent was asked for one
    const format = b.format ?? undefined;
    if (format !== undefined && format !== 'wav' && format !== 'flac') throw bad('format is wav or flac');
    if (format && kind !== 'bounce' && kind !== 'stems' && kind !== 'stems-stacks')
      throw bad('format goes only with bounce, stems and stems-stacks');
    theJobs.permission(job, { kind, detail, ...(pack ? { pack } : {}), ...(format ? { format } : {}) });
    return { ok: true };
  };

  // the same path for the job's tools (its token: they ask) and for the device (its token: it answers)
  app.post('/api/agent/jobs/:job/permission', async (req, reply) => {
    const token = bearer(req.headers.authorization);
    const job = token ? theJobs.forTool((req.params as Params).job ?? '', token) : null;
    if (job) return forJob(async (r) => askPermission(r, job))(req, reply);
    return forDevice(async (r, _reply, device) => {
      const b = body(r);
      if (typeof b.grant !== 'boolean') throw bad('grant is true or false');
      const result = text(b.result, 'result', 1000, true);
      // a screenshot, a photo or a recording the click took comes as an attachment
      const ids = attachmentIds(b.attachments);
      const next = await theJobs.permit(device, (r.params as Params).job ?? '', b.grant, result, ids);
      return next ? { ok: true, job: next } : { ok: true };
    })(req, reply);
  });

  // the user pressed Done while the agent listened
  app.post(
    '/api/agent/jobs/:job/done-listening',
    forDevice(async (req, _reply, device) => {
      theJobs.doneListening(device, (req.params as Params).job ?? '');
      return { ok: true };
    }),
  );

  // (with the host's time, as agent-status has it: the studio counts a job's time on the host's clock)
  app.get(
    '/api/agent/threads/:project',
    forDevice(async (req) => ({ ...theJobs.threadView((req.params as Params).project ?? ''), now: Date.now() })),
  );
  // what this device's studio, back on a song, picks up of the changes its job saved here while it was away
  app.get(
    '/api/agent/away/:project',
    forDevice(async (req, _reply, device) => {
      const raw = (req.query as Record<string, unknown>).from;
      const from = typeof raw === 'string' && /^\d{1,12}$/.test(raw) ? Number(raw) : Number.NaN;
      return { away: theJobs.awayFor(device, (req.params as Params).project ?? '', int(from, 'from', 0, 1e12)) };
    }),
  );
  app.post(
    '/api/agent/threads/:project/reset',
    forDevice(async (req, reply) => {
      const project = (req.params as Params).project ?? '';
      // (nor while one is being started on it: its studio saving)
      if (theJobs.busyOn(project)) return reply.code(409).send({ error: 'Still working on this song', reason: 'busy' });
      threads.reset(project);
      // (its own choice went with it, and what waited to carry on at a time doesn't: the studios with
      // the song open read it again)
      theJobs.startedOver(project);
      return { ok: true };
    }),
  );

  // ---- notices outside HO[LO] (push.ts): each device's own ----

  /**
   * This device's notices: the key a subscription is made for, its mode, and its unseen replies (its
   * badge). The key is made only when it's wanted (`make`: a device subscribing); until then it's null.
   */
  const pushView = (device: string, make = false) => {
    const row = agentStore.push(device);
    let made: PushKey | null;
    try {
      made = make ? key() : keyIfMade();
    } catch {
      throw new Refusal(500, 'HO[LO] couldn’t make its key for notices in its data folder');
    }
    return {
      key: made ? made.publicKey.toString('base64url') : null,
      mode: row?.mode ?? 'off',
      ...(row ? { endpoint: row.endpoint } : {}),
      unseen: agentStore.badge(device),
    };
  };
  app.get(
    '/api/agent/push',
    forDevice(
      async (req, _reply, device) => pushView(device, (req.query as Record<string, unknown>).key === '1'),
      true,
    ),
  );
  app.put(
    '/api/agent/push',
    forDevice(async (req, _reply, device) => {
      const b = body(req);
      if (b.mode !== 'long' && b.mode !== 'every') throw bad('mode is long or every (Off is DELETE)');
      const sub = checkSubscription(b.subscription);
      if (typeof sub === 'string') throw bad(sub);
      agentStore.setPush({ device, ...sub, mode: b.mode, added: Date.now() });
      return pushView(device);
    }),
  );
  app.delete(
    '/api/agent/push',
    forDevice(async (_req, _reply, device) => {
      agentStore.removePush(device);
      return pushView(device);
    }, true),
  );
  // a song's conversation was seen on this device: its replies are unseen on no device now (every
  // device's dot for it goes)
  app.post(
    '/api/agent/seen',
    forDevice(async (req, _reply, device) => {
      const project = body(req).project;
      if (typeof project !== 'string' || !ID.test(project)) throw bad('project is a song’s id');
      theJobs.seen(project);
      return { unseen: agentStore.badge(device) };
    }),
  );

  // ---- attachments: what a device sends with a request ----

  // any type comes in as bytes, straight to disk as they arrive, cut off at the type's limit (the type
  // it is is in the query, and checked against its first bytes); the device and the agent being on are
  // checked before the body is read
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
    scope.post(
      '/api/agent/attachments',
      {
        bodyLimit: MAX_AUDIO,
        onRequest: async (req, reply) => {
          if (!auth.device(req.headers.authorization)) return reply.code(401).send({ error: NOT_ALLOWED });
          if (!agentStore.settings().enabled) return reply.code(409).send({ error: OFF, reason: 'off' });
        },
      },
      forDevice(async (req, _reply, device) => {
        const q = req.query as Record<string, unknown>;
        if (typeof q.project !== 'string' || !ID.test(q.project)) throw bad('project is a song’s id');
        if (!store.get(q.project)) throw new Refusal(404, 'No such song');
        const name = line(q.name, 'name', 120);
        if (!ATTACHMENT_TYPES.includes(q.type as AttachmentType))
          throw new Refusal(415, `HO[LO] takes ${ATTACHMENT_TYPES.join(', ')}`);
        const type = q.type as AttachmentType;
        const max = maxSize(type);
        // too big by what it says: not read at all
        if (Number(req.headers['content-length']) > max) throw new Refusal(413, tooBigText(type));
        const body = req.body as AsyncIterable<Uint8Array> | null | undefined;
        const got = body && Symbol.asyncIterator in Object(body) ? await attachments.receive(body, max) : null;
        if (body && !got) throw new Refusal(413, tooBigText(type));
        if (!got?.size) {
          if (got) attachments.discard(got.id);
          throw bad('The file is the body, and it’s empty');
        }
        // a recording by its first bytes; anything else (at most 25 MB) whole
        const wrong = sniff(type, attachments.head(got.id, isAudio(type) ? HEAD : undefined));
        if (wrong) {
          attachments.discard(got.id);
          throw new Refusal(415, wrong);
        }
        const a = attachments.keep(got.id, device, q.project, name, type, got.size);
        return { id: a.id, name: a.name, type: a.type, size: a.size };
      }),
    );
  });

  // a file's bytes, for the device that sent it (the studio imports a recording it can decode); or for
  // the device whose running job may read it (an earlier request on the job's thread, from another device)
  app.get(
    '/api/agent/attachments/:id/data',
    forDevice(async (req, reply, device) => {
      const id = (req.params as Params).id ?? '';
      const a = ATTACHMENT_ID.test(id) ? attachments.get(id) : null;
      const path = a ? attachments.file(id) : null;
      if (!a || !path) throw new Refusal(404, 'No such attachment');
      const job = theJobs.running(a.project);
      const jobs = !!job && job.view.device === device && theJobs.mayRead(job, id);
      if (a.device !== device && !jobs) throw new Refusal(403, 'Not this device’s');
      return reply
        .type(a.type)
        .header('content-length', a.size)
        .header('cache-control', 'no-store')
        .send(createReadStream(path));
    }),
  );

  app.put(
    '/api/agent/attachments/:id/meta',
    { bodyLimit: MAX_META },
    forDevice(async (req, _reply, device) => {
      const id = (req.params as Params).id ?? '';
      const a = ATTACHMENT_ID.test(id) ? attachments.get(id) : null;
      if (!a) throw new Refusal(404, 'No such attachment');
      if (a.device !== device) throw new Refusal(403, 'Not this device’s');
      if (!isObj(req.body)) throw bad('What was measured is a JSON object');
      attachments.setMeta(id, req.body);
      return { ok: true };
    }),
  );

  // ---- the job's tools ----

  const J = '/api/agent/jobs/:job';

  app.get(
    `${J}/song`,
    forJob(async (_req, _reply, job) => theJobs.song(job)),
  );
  app.get(
    `${J}/describe`,
    forJob(async (_req, _reply, job) => {
      // the song as text, after who it's by, its album and its creation (the library's, beside the song)
      const song = await theJobs.song(job);
      const text = describeSong(song) + stagesText(song);
      const about = theJobs.about(job.view.project);
      return { text: about.length ? `${about.join('\n')}\n${text}` : text };
    }),
  );
  // (while the studio is away: what it showed as it went)
  app.get(
    `${J}/state`,
    forJob(async (_req, _reply, job) => theJobs.studioState(job)),
  );

  app.post(
    `${J}/ops`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      const ops = b.ops;
      if (
        !Array.isArray(ops) ||
        ops.length === 0 ||
        ops.length > 5000 ||
        !ops.every((op) => isObj(op) && typeof op.op === 'string')
      )
        throw bad('ops are 1 to 5000 operations');
      const label = line(b.label, 'label', 80);
      if (typeof b.batch !== 'string' || !/^[\w.:-]{1,80}$/.test(b.batch)) throw bad('batch is an id for this batch');
      return theJobs.ops(job, ops as Op[], label, b.batch);
    }),
  );

  app.post(
    `${J}/transport`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      if (b.action === 'cycleFrom') {
        if (b.from !== 'playhead' && b.from !== 'top') throw bad('from is playhead or top');
        return theJobs.transport(job, 'cycleFrom', undefined, b.from);
      }
      if (b.action !== 'play' && b.action !== 'stop' && b.action !== 'locate')
        throw bad('action is play, stop, locate or cycleFrom');
      const bar = b.bar === undefined || b.bar === null ? undefined : int(b.bar, 'bar', 1, 100_000);
      if (b.action === 'locate' && bar === undefined) throw bad('locate needs a bar');
      return theJobs.transport(job, b.action, bar);
    }, true),
  );

  app.post(
    `${J}/audition`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      const events = b.events;
      if (!Array.isArray(events) || events.length === 0 || events.length > 1024)
        throw bad('events are 1 to 1024 [delayMs, status, data1, data2]');
      const checked = events.map((e) => {
        if (!Array.isArray(e) || e.length !== 4) throw bad('each event is [delayMs, status, data1, data2]');
        return [
          num(e[0], 'delayMs', 0, 60_000),
          int(e[1], 'status', 0x80, 0xef),
          int(e[2], 'data1', 0, 127),
          int(e[3], 'data2', 0, 127),
        ];
      });
      const track = b.track === undefined || b.track === null ? undefined : line(b.track, 'track', 64);
      await theJobs.audition(job, checked, track);
      return { ok: true };
    }, true),
  );

  // listening (a part at a time: a tool call is cut at 60 s by some harnesses), what was just played, A/B
  app.post(
    `${J}/listen`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      if (b.last !== undefined && typeof b.last !== 'boolean') throw bad('last is true or false');
      const maxMs = int(b.maxMs, 'maxMs', 100, 45_000);
      const quietMs = int(b.quietMs, 'quietMs', 500, 10_000);
      // (a studio away a moment is waited for, and the part is that much shorter: the call keeps its time)
      let waited = 0;
      if (!theJobs.studio(job)) {
        const from = Date.now();
        await theJobs.studioBack(job);
        waited = Date.now() - from;
      }
      return theJobs.listen(job, Math.max(100, maxMs - waited), quietMs, b.last === true);
    }),
  );
  app.get(
    `${J}/played`,
    forJob(async (req, _reply, job) => {
      const raw = (req.query as Record<string, unknown>).seconds;
      const seconds = typeof raw === 'string' && /^\d{1,3}(\.\d+)?$/.test(raw) ? Number(raw) : Number.NaN;
      return theJobs.played(job, num(seconds, 'seconds', 1, 60));
    }, true),
  );
  app.post(
    `${J}/capture`,
    forJob(async (_req, _reply, job) => theJobs.capture(job), true),
  );
  app.post(
    `${J}/compare`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      const from = int(b.from, 'from', 1, 100_000);
      const to = int(b.to, 'to', 2, 100_001);
      if (to <= from) throw bad('to is after from (the bar it stops at, not played)');
      return theJobs.compare(job, from, to);
    }, true),
  );

  app.get(
    `${J}/packs`,
    forJob(async (_req, reply) => relayJson(reply, 'GET', '/api/packs')),
  );
  // your presets: the agent uses them (an effect's, a sound, a chain); saving them is yours, in the studio or holo
  app.get(
    `${J}/presets`,
    forJob(async (_req, reply) => relayJson(reply, 'GET', '/api/presets')),
  );
  app.get(
    `${J}/packs/available`,
    forJob(async (_req, reply) => relayJson(reply, 'GET', '/api/packs/available')),
  );
  // the computers linked here (holo link) and what they offer, as anyone may see them: read only (no
  // request asking, nothing to approve or remove)
  app.get(
    `${J}/links`,
    forJob(async (_req, reply) => relayJson(reply, 'GET', '/api/links')),
  );
  app.get(
    `${J}/instruments/:pack/:name`,
    forJob(async (req, reply) => {
      const { pack, name } = req.params as Params;
      if (!pack || !name || !/^[\w.-]{1,80}$/.test(pack) || name.length > 120 || CONTROL.test(name))
        throw new Refusal(404, 'No such instrument');
      return relayJson(reply, 'GET', `/api/packs/${encodeURIComponent(pack)}/instruments/${encodeURIComponent(name)}`);
    }),
  );

  // where a recording of the job's song has its hits (for a Sampler's slices)
  app.get(
    `${J}/files/:file/hits`,
    forJob(async (req, reply, job) => {
      const { file } = req.params as Params;
      if (!file || !/^aud_[a-z0-9]+$/.test(file)) throw new Refusal(404, 'No such file');
      const q = req.query as Record<string, unknown>;
      const query = ['sensitivity', 'from', 'to']
        .filter((k) => typeof q[k] === 'string' && /^-?[\d.]{1,12}$/.test(q[k] as string))
        .map((k) => `${k}=${q[k]}`)
        .join('&');
      return relayJson(reply, 'GET', `/api/projects/${job.view.project}/files/${file}/hits${query ? `?${query}` : ''}`);
    }),
  );

  // where a Drum Replacer on the job's song hears hits (for its Hits to MIDI)
  app.get(
    `${J}/drum-hits`,
    forJob(async (req, reply, job) => {
      const q = req.query as Record<string, unknown>;
      const track = typeof q.track === 'string' && /^trk_[a-z0-9]+$/.test(q.track) ? q.track : null;
      const plugin = typeof q.plugin === 'string' && /^fx_[a-z0-9]+$/.test(q.plugin) ? q.plugin : null;
      if (!track || !plugin) throw new Refusal(404, 'No such Drum Replacer');
      return relayJson(reply, 'GET', `/api/projects/${job.view.project}/drum-hits?track=${track}&plugin=${plugin}`);
    }),
  );

  /** A scan of the job's song (another song's is no business of this job's). */
  const scanOf = (job: AgentJob, id: string | undefined) => {
    const scan = id && SCAN_ID.test(id) ? o.scans.get(id) : null;
    if (!scan) throw new Refusal(404, 'No such scan');
    if (scan.project !== job.view.project) throw new Refusal(403, 'That scan is another song’s');
    return scan;
  };
  const INDEX = /^\d{1,3}$/;

  app.get(
    `${J}/scans/:id`,
    forJob(async (req, _reply, job) => scanOf(job, (req.params as Params).id)),
  );
  app.get(
    `${J}/scans/:id/strip/:page/:system`,
    forJob(async (req, reply, job) => {
      const { id, page, system } = req.params as Params;
      const scan = scanOf(job, id);
      if (!page || !system || !INDEX.test(page) || !INDEX.test(system)) throw new Refusal(404, 'No such strip');
      const res = await own('GET', `/api/scans/${scan.id}/strips/${Number(page)}/${Number(system)}`);
      if (res.statusCode !== 200) return reply.code(404).send({ error: 'No such strip' });
      return reply
        .type(String(res.headers['content-type'] ?? 'image/png'))
        .header('cache-control', 'no-store')
        .send(res.rawPayload);
    }),
  );
  app.patch(
    `${J}/scans/:id/systems/:page/:system`,
    forJob(async (req, reply, job) => {
      const { id, page, system } = req.params as Params;
      const scan = scanOf(job, id);
      if (!page || !system || !INDEX.test(page) || !INDEX.test(system)) throw new Refusal(404, 'No such system');
      const b = body(req);
      const patch: Body = {};
      if (b.state !== undefined) {
        if (!['new', 'read', 'checked', 'approved'].includes(b.state as string))
          throw bad('state is new, read, checked or approved');
        patch.state = b.state;
      }
      if (b.written !== undefined) {
        if (!Array.isArray(b.written) || b.written.length !== 2) throw bad('written is [first bar, last bar]');
        patch.written = [int(b.written[0], 'written', 0, 100_000), int(b.written[1], 'written', 0, 100_000)];
      }
      if (b.flags !== undefined) {
        if (!Array.isArray(b.flags) || b.flags.length > 40) throw bad('flags are at most 40 lines');
        patch.flags = b.flags.map((f) => line(f, 'a flag', 300));
      }
      return relayJson(reply, 'PATCH', `/api/scans/${scan.id}/systems/${Number(page)}/${Number(system)}`, patch);
    }),
  );

  app.get(
    `${J}/attachments/:id`,
    forJob(async (req, _reply, job) => {
      const id = (req.params as Params).id ?? '';
      const a = ATTACHMENT_ID.test(id) ? attachments.get(id) : null;
      if (!a) throw new Refusal(404, 'No such attachment');
      // only what this job's request (or an earlier one on its thread) named, for its song
      if (a.project !== job.view.project || !theJobs.mayRead(job, id))
        throw new Refusal(403, 'That attachment isn’t this request’s');
      const whole = a.type.startsWith('image/') || a.type === 'text/plain';
      let data = whole ? attachments.data(id) : null;
      // a score as UTF-8 text, whatever it came as (UTF-16, or zipped in an .mxl), up to MAX_XML_DATA
      if (isScore(a.type)) {
        const bytes = attachments.data(id);
        const xml = bytes ? await scoreText(a.type, bytes).catch(() => null) : null;
        const utf8 = xml === null ? null : Buffer.from(xml, 'utf8');
        if (utf8 && utf8.length <= MAX_XML_DATA) data = utf8;
      }
      return {
        name: a.name,
        type: a.type,
        size: a.size,
        meta: a.meta ?? null,
        ...(data ? { data: data.toString('base64') } : {}),
      };
    }),
  );

  app.post(
    `${J}/progress`,
    forJob(async (req, _reply, job) => {
      theJobs.progress(job, line(body(req).line, 'line', 200));
      return { ok: true };
    }),
  );
  app.post(
    `${J}/handoff`,
    forJob(async (req, _reply, job) => {
      theJobs.handoff(job, text(body(req).brief, 'brief', 4000));
      return { ok: true };
    }),
  );
  app.post(
    `${J}/finish`,
    forJob(async (req, _reply, job) => {
      const b = body(req);
      // what the reply shows under it, checked as the studio will draw it (the tool resolved its names)
      const view = b.view === undefined || b.view === null ? null : checkView(b.view, true);
      if (view && !view.ok) throw bad(view.error);
      const go = b.go === undefined || b.go === null ? null : checkGo(b.go, true);
      if (go && !go.ok) throw bad(go.error);
      // a few of the view's controls again, for a phone's tray: only with the view they come from
      const dock = b.dock === undefined || b.dock === null ? null : checkDock(b.dock, true);
      if (dock && !view) throw bad(DOCK_NEEDS_VIEW);
      if (dock && !dock.ok) throw bad(dock.error);
      theJobs.finish(
        job,
        line(b.label, 'label', 80),
        text(b.reply, 'reply', 600),
        view?.ok ? view.blocks : undefined,
        go?.ok ? go.go : undefined,
        dock?.ok ? dock.blocks : undefined,
      );
      return { ok: true };
    }),
  );

  // the rest of the job's tools: each area's routes in its own module (job-routes/index.ts lists them)
  const closing: (() => void)[] = [];
  const kit: JobRouteKit = {
    app,
    J,
    forJob,
    jobs: theJobs,
    live,
    store,
    attachments,
    dataDir: o.dataDir,
    scans: o.scans,
    own,
    relayJson,
    onClose: (fn) => closing.push(fn),
  };
  registerJobRoutes(kit);

  return {
    jobs: theJobs,
    auth,
    notify,
    attachments,
    enabled: () => agentStore.settings().enabled,
    close: () => {
      theJobs.close();
      attachments.stop();
      for (const fn of closing) fn();
    },
  };
}

/** A harness named in a body (400 if it isn't one). */
function harnessIdOr400(v: unknown): HarnessId {
  if (!HARNESSES.includes(v as HarnessId)) throw bad('harness is claude, codex, cursor or antigravity');
  return v as HarnessId;
}
