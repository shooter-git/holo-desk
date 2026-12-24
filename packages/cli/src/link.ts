/**
 * `holo link URL --creation DIR…`: an experience's music folder on this computer, linked to a HO[LO] on
 * another (the computer with the audio interface, the big screen and the speakers). Its songs show in
 * that studio's Songs, grouped under its title; you open, record, mix and master them there; Send puts
 * them back here, into its own folder, and *Hear it as Lantern Run* renders here with its own pinned
 * engine. The experience's folder stays the real copy.
 *
 * The link connects out to the studio's live channel (`role: 'link'`), so nothing has to reach into this
 * computer. The first time, it asks to be linked, and a device allowed in the studio approves it; the
 * link's token is kept in this computer's HO[LO] data folder (links.json, 0600), never in the project,
 * with the folders shared there: sharing one more never drops the others, and `holo link URL` alone
 * shares them all again.
 * It acts only on the creations given to it, by their manifest id: it writes a song into a private one's
 * .holo/ or a public one's sessions folder (music-send.ts, with every check a Send has), takes a piece out
 * of one with the same checks, reads a piece and its recordings for the studio to open, and runs a
 * creation's own render command. Nothing else.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { pieceFile, sessionText } from '@holo/agent/creation-files';
import { writeAtomic } from '@holo/host/layout';
import { audioFolder, type ExperienceManifest, openExperience, readManifest, writeManifest } from '@holo/music';
import type { Project } from '@holo/session';
import { type Found, type MusicJob, musicRemove, musicSend, readCreation } from './music-send.ts';
import { newExperienceId } from './private-music.ts';
import { renderJobOf, renderPiece, renderQueue } from './runner.ts';

type Log = (line: string) => void;

/** A link this computer holds: the studio it's linked to, its id there, and its token. */
export interface HeldLink {
  token: string;
  link: string;
  name: string;
  /** The experiences shared with that studio, by their manifest id: where each one's folder is here (kept
   * when the studio unlinks this computer, its token then '', for when it's linked again). */
  folders?: Record<string, SharedFolder>;
}

export interface SharedFolder {
  root: string;
  title: string;
}

/** Where this computer keeps its links' tokens: links.json in HO[LO]'s data folder, as runner.key is found. */
export function linksFile(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(resolve(repo, env.HOLO_DATA_DIR ?? './data'), 'links.json');
}

/** The links this computer holds, by the studio's address. */
export function readLinks(file: string): Record<string, HeldLink> {
  try {
    const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, HeldLink>;
    return typeof all === 'object' && all !== null ? all : {};
  } catch {
    return {};
  }
}

/** Keeps them: the file written whole and renamed into place, readable by its owner only. */
export function saveLinks(file: string, links: Record<string, HeldLink>): void {
  writeAtomic(file, `${JSON.stringify(links, null, 2)}\n`, 0o600);
}

const studioKey = (base: string) => base.replace(/\/+$/, '');

/** A piece as the studio lists it, read from its file here. */
function pieceOf(sessions: string, f: string) {
  const file = join(sessions, f);
  const bytes = readFileSync(file);
  const song = JSON.parse(bytes.toString('utf8')) as {
    title?: string;
    tracks?: { origin?: { edited?: boolean } }[];
    origin?: { sentAt?: string };
  };
  return {
    piece: f.slice(0, -'.holo.json'.length),
    title: typeof song.title === 'string' ? song.title : f,
    modified: statSync(file).mtime.toISOString(),
    tracks: Array.isArray(song.tracks) ? song.tracks.length : 0,
    edited: Array.isArray(song.tracks) ? song.tracks.filter((t) => t.origin?.edited).length : 0,
    sha: createHash('sha256').update(bytes).digest('hex'),
    // (a public one's says when it was sent: what it says apart from that, for the studio to know its song by)
    ...(song.origin?.sentAt !== undefined
      ? {
          plain: createHash('sha256')
            .update(sessionText(song as unknown as Project, false))
            .digest('hex'),
        }
      : {}),
  };
}

/**
 * What an offer is told apart by: all of it, so a change to anything the studio is offered (a piece,
 * or the creation's own manifest: its engine after `holo update-engine`, its title, its layout) is
 * offered again, and whatever offerOf comes to offer later is covered without a change here.
 */
export const offerSign = (offer: readonly ReturnType<typeof offerOf>[]): string => JSON.stringify(offer);

/** What the link offers of a creation: its id, name, title, layout, pinned engine and pieces. */
export function offerOf(found: Found) {
  const exp = openExperience(found.root);
  const m = exp.manifest;
  const pieces = existsSync(exp.sessions)
    ? readdirSync(exp.sessions)
        .filter((f) => f.endsWith('.holo.json'))
        .flatMap((f) => {
          try {
            return [pieceOf(exp.sessions, f)];
          } catch {
            // a broken file isn't offered
            return [];
          }
        })
    : [];
  return {
    id: m.id as string,
    name: m.name,
    title: m.title,
    layout: m.layout ?? 'public',
    exportHelp: m.exportHelp ?? null,
    renderHelp: m.renderHelp ?? null,
    canRender: Array.isArray(m.render?.command) && typeof m.render?.output === 'string',
    engine: m.engine ?? null,
    pieces,
  };
}

/**
 * The creations to link, from their folders: each must be a project set up with `holo init` (a pinned
 * engine). One from before ids is given one (the studio tells creations apart by it), and that's said.
 */
export function linkedCreations(roots: readonly string[], log: Log): Found[] {
  const out: Found[] = [];
  for (const given of roots) {
    const root = resolve(given);
    const found = readCreation(root);
    if (!found) throw new Error(`${root} isn't a creation: \`holo init\` sets a project's music up`);
    const m = readManifest(root) as ExperienceManifest;
    if (!m.engine) throw new Error(`${m.title} (${root}) pins no engine: \`holo init\` sets its music up to build`);
    if (!m.id) {
      const id = newExperienceId();
      writeManifest(root, { ...m, id });
      log(
        `${m.title} had no id (it was set up before ids): it's ${id} now, in its holo.creation.json. Commit that with the project.`,
      );
      found.manifest = { ...found.manifest, id };
    }
    if (out.some((f) => f.manifest.id === found.manifest.id))
      throw new Error(`${root} has the same id as another creation given: link each project once`);
    out.push(found);
  }
  return out;
}

/** The folders shared with a studio, as this computer keeps them. */
export const sharedFolders = (file: string, base: string): Record<string, SharedFolder> =>
  readLinks(file)[base]?.folders ?? {};

/**
 * Folders added to those shared with a studio (a folder that moved is found at its new place, by its
 * id). None is ever taken away here: that's `stopSharing`.
 */
function keepFolders(file: string, base: string, given: readonly Found[]): void {
  const all = readLinks(file);
  const held = all[base];
  if (!held || !given.length) return;
  const folders = { ...held.folders };
  for (const c of given) folders[c.manifest.id as string] = { root: c.root, title: c.manifest.title };
  if (JSON.stringify(folders) === JSON.stringify(held.folders)) return;
  saveLinks(file, { ...all, [base]: { ...held, folders } });
}

/** The experiences in those folders now, and those (by id) that aren't there any more: moved, or gone. */
export function foldersNow(folders: Record<string, SharedFolder>): { here: Found[]; missing: string[] } {
  const here: Found[] = [];
  const missing: string[] = [];
  for (const [id, f] of Object.entries(folders)) {
    const found = readCreation(f.root);
    if (found?.manifest.id === id) here.push(found);
    else missing.push(id);
  }
  return { here, missing };
}

/** What `holo link` asks of a studio the first time: approval, and then its token (once). */
export async function askToLink(
  base: string,
  name: string,
  offer: ReturnType<typeof offerOf>[],
  log: Log,
  every = 2000,
): Promise<HeldLink> {
  const asked = await fetch(`${base}/api/links/requests`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, creations: offer }),
  }).catch(() => {
    throw new Error(`HO[LO] isn't answering at ${base}: is that the studio's address, and is it running?`);
  });
  const r = (await asked.json()) as { id?: string; secret?: string; code?: string; error?: string };
  if (!asked.ok || !r.id || !r.secret) throw new Error(r.error ?? `HO[LO] at ${base} didn't take the request`);
  log(
    `Asked HO[LO] at ${base} to link ${offer.map((c) => `"${c.title}"`).join(', ')} from ${name}. Approve it there, from ` +
      `a device allowed in Settings › Agent: Settings › Other devices › Linked music, where it shows ${r.code}.`,
  );
  for (;;) {
    await new Promise((done) => setTimeout(done, every));
    const res = await fetch(`${base}/api/links/requests/${r.id}?secret=${encodeURIComponent(r.secret)}`);
    if (res.status === 404)
      throw new Error('The request lapsed (10 minutes) before it was approved: run holo link again');
    const s = (await res.json()) as { state?: string; token?: string; link?: { id: string; name: string } };
    if (s.state === 'denied') throw new Error('The studio denied the link');
    if (s.state === 'approved') {
      if (!s.token || !s.link) throw new Error('Approved, but the answer with its token was lost: run holo link again');
      return { token: s.token, link: s.link.id, name: s.link.name };
    }
  }
}

/** A creation pinned to an engine newer than the studio's, as the studio said it. */
interface EngineWarning {
  creation: string;
  title: string;
  engine: string;
  studio: string;
  version: string;
  commit: string | null;
}

/** What to do about such a creation, from this computer. */
export function engineFix(w: EngineWarning, base: string, root: string): string[] {
  return [
    `"${w.title}" is pinned to engine ${w.engine}, newer than the studio's ${w.studio}: the studio would refuse its Sends.`,
    `  Pin it to the studio's release here (an older engine, so on purpose: --older):`,
    `    holo update-engine ${root} --for-studio ${base} --older` +
      (w.commit ? `   (from a HO[LO] checkout; or --ref ${w.commit.slice(0, 12)} --older)` : ''),
    `  or with an installed HO[LO] ${w.version}, or update the studio.`,
  ];
}

export interface LinkOptions {
  base: string;
  /** Folders to share, beside those shared there already (none: those alone). */
  roots: readonly string[];
  /** links.json. */
  file: string;
  /** This computer's name, as the studio lists it. */
  name?: string;
  log?: Log;
  /** How often its folders are looked at for new or changed pieces. */
  lookEvery?: number;
  /** How often a request waiting for approval is asked about. */
  askEvery?: number;
  /** It runs in the background, and starts again when this computer does: the studio says so. */
  stays?: boolean;
  /** How often it says it's still there, and hears so (a test's own). */
  pingEvery?: number;
}

export interface LinkHandle {
  /** Linked and connected (the studio's warnings about its creations' engines), or why not. */
  ready: Promise<{ link: string; warnings: EngineWarning[] }>;
  /** Ends when the link stops for good (unlinked there, or refused); `stop` ends it here. */
  done: Promise<void>;
  /** Linked and connected now. */
  connected(): boolean;
  /** Its folders looked at now (one was added, or taken away), not at the next look. */
  look(): void;
  /** Writing a song, reading one, or rendering. */
  busy(): boolean;
  stop(): void;
}

/**
 * The folders given added to those shared with the studio, asking to be linked the first time (and
 * waiting for the answer): the link this computer holds from then on.
 */
export async function joinStudio(o: LinkOptions): Promise<HeldLink> {
  const base = studioKey(o.base);
  const log = o.log ?? ((line: string) => console.log(line));
  const name = o.name ?? hostname();
  const given = linkedCreations(o.roots, log);
  let held = readLinks(o.file)[base];
  if (!given.length && !Object.keys(held?.folders ?? {}).length)
    throw new Error(
      `Nothing is shared with ${base} from this computer yet: run holo link ${base} in an experience's folder, or name it with --creation DIR`,
    );
  if (!held?.token) {
    // (linked before, and removed there: what was shared then is asked for again with the rest)
    const folders = held?.folders ?? {};
    const again = foldersNow(folders).here.filter((c) => !given.some((g) => g.manifest.id === c.manifest.id));
    const asked = [...given, ...again].map(offerOf);
    if (!asked.length) throw new Error(`None of the folders shared with ${base} before are where they were`);
    held = { ...(await askToLink(base, name, asked, log, o.askEvery)), folders };
    saveLinks(o.file, { ...readLinks(o.file), [base]: held });
    log(`Linked as ${held.name}. The token is kept in ${o.file}, never in the project.`);
  }
  keepFolders(o.file, base, given);
  return held;
}

/** Starts the link: asks to be linked the first time, then stays connected, answering the studio's jobs. */
export async function startLink(o: LinkOptions): Promise<LinkHandle> {
  const base = studioKey(o.base);
  const log = o.log ?? ((line: string) => console.log(line));
  const name = o.name ?? hostname();
  const { token } = await joinStudio(o);
  /** The creations whose sharing was stopped in the studio: left alone until it's started again there. */
  let stoppedThere = new Set<string>();
  /**
   * What's shared now, as links.json has it (another `holo link` may have added a folder, `holo unlink
   * --creation` taken one away), those whose folder isn't there set apart.
   */
  const shared = () => {
    const { here, missing } = foldersNow(sharedFolders(o.file, base));
    return { here: here.filter((c) => !stoppedThere.has(c.manifest.id as string)), missing };
  };
  const byId = (id: string | null) => (id ? (shared().here.find((c) => c.manifest.id === id) ?? null) : null);
  let missingBefore = '';
  /** What's offered, and what can't be (each said once, when it goes and when it's back). */
  const offer = () => {
    const { here, missing } = shared();
    const gone = [...missing];
    const creations = here.flatMap((c) => {
      try {
        return [offerOf(c)];
      } catch {
        // (its folder is there, its music can't be read: not there for now, and the others go on)
        gone.push(c.manifest.id as string);
        return [];
      }
    });
    if (gone.join() !== missingBefore) {
      missingBefore = gone.join();
      const folders = sharedFolders(o.file, base);
      for (const id of gone)
        log(
          `"${folders[id]?.title}" isn't at ${folders[id]?.root}: put its folder back, or run holo link ${base} where it is now. The others are still shared.`,
        );
    }
    return { creations, missing: gone };
  };

  let ws: WebSocket | null = null;
  let stopped = false;
  /** Whether it's linked and connected now (said when that changes). */
  let up = false;
  let said = false;
  /** Whether the studio answers a ping, and when it last said anything. */
  let answers = false;
  let heard = 0;
  let looked = '';
  let timer: NodeJS.Timeout | null = null;
  let pinger: NodeJS.Timeout | null = null;
  /** What the studio asked for that isn't answered yet (writes, reads, renders), by its id. */
  const jobs = new Set<string>();
  let finish: () => void = () => undefined;
  const done = new Promise<void>((r) => {
    finish = r;
  });
  let settle: { ok: (v: { link: string; warnings: EngineWarning[] }) => void; fail: (e: Error) => void } | null = null;
  const ready = new Promise<{ link: string; warnings: EngineWarning[] }>((ok, fail) => {
    settle = { ok, fail };
  });
  // (a refusal after it was ready is told by `done`, not as an unhandled rejection)
  ready.catch(() => undefined);
  const send = (msg: unknown) => {
    const m = msg as { type?: string; id?: string };
    if (m.id && m.type !== 'render-progress') jobs.delete(m.id);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    if (pinger) clearInterval(pinger);
    up = false;
    ws?.close();
    finish();
  };
  /** The studio no longer knows this link: its token is let go here too (its folders are kept). */
  const forget = (why: string) => {
    const all = readLinks(o.file);
    const was = all[base];
    if (was) saveLinks(o.file, { ...all, [base]: { ...was, token: '' } });
    log(why);
    settle?.fail(new Error(why));
    stop();
  };
  const signOf = (now: ReturnType<typeof offer>) => offerSign(now.creations) + now.missing.join();
  /** What it offers, said again when its pieces changed, or its folders. */
  const offerAgain = () => {
    try {
      const now = offer();
      const sign = signOf(now);
      if (sign === looked) return;
      looked = sign;
      send({ type: 'offer', ...now });
    } catch (err) {
      log(`Its creations couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // renders, one at a time, by each creation's own renderer, here
  const render = renderQueue(send, (job, say) =>
    renderPiece(job, { base, found: byId(job.creationId ?? null), where: 'the creations linked here', say }),
  );

  const connect = () => {
    if (stopped) return;
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`);
    ws = socket;
    socket.onopen = () => {
      const now = offer();
      looked = signOf(now);
      // (`caps`: what it does besides writing songs, so the studio never hands it a job it doesn't know)
      socket.send(
        JSON.stringify({
          type: 'hello',
          role: 'link',
          name,
          token,
          ...now,
          caps: { musicRemove: true, ping: true, stays: o.stays === true },
        }),
      );
    };
    socket.onmessage = (e) => {
      heard = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(e.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (['music-send', 'music-remove', 'piece-get', 'render'].includes(String(msg.type))) jobs.add(String(msg.id));
      switch (msg.type) {
        case 'link-ok': {
          up = true;
          answers = msg.pings === true;
          said = false;
          const warnings = (Array.isArray(msg.warnings) ? msg.warnings : []) as EngineWarning[];
          stoppedThere = new Set(Array.isArray(msg.stopped) ? msg.stopped.map(String) : []);
          const { here } = shared();
          log(
            here.length
              ? `Connected to ${base}, sharing ${here.map((c) => `"${c.manifest.title}"`).join(', ')}.`
              : `Connected to ${base}, sharing nothing right now.`,
          );
          for (const id of stoppedThere) {
            const f = sharedFolders(o.file, base)[id];
            if (f) log(`"${f.title}" was stopped in the studio: Share again there (Songs) starts it.`);
          }
          for (const w of warnings) {
            const root = here.find((c) => c.manifest.name === w.creation)?.root ?? '.';
            for (const line of engineFix(w, base, root)) log(line);
          }
          settle?.ok({ link: String(msg.link), warnings });
          break;
        }
        case 'sharing': {
          // an experience's sharing stopped in the studio, or started again
          const now = new Set(Array.isArray(msg.stopped) ? msg.stopped.map(String) : []);
          const folders = sharedFolders(o.file, base);
          for (const [id, f] of Object.entries(folders))
            if (now.has(id) !== stoppedThere.has(id))
              log(`"${f.title}" ${now.has(id) ? 'is shared no more: stopped in the studio' : 'is shared again'}.`);
          stoppedThere = now;
          offerAgain();
          break;
        }
        case 'link-refused':
          forget(`${String(msg.error ?? 'The studio refused this link')} (its token here is let go)`);
          break;
        case 'link-removed':
          forget(
            `This computer was unlinked in the studio: holo link ${base} asks it again, for the same experiences.`,
          );
          break;
        case 'music-send':
        case 'music-remove':
          void (msg.type === 'music-send' ? musicSend : musicRemove)(msg as unknown as MusicJob, {
            base,
            linked: byId,
          }).then((answer) => {
            send(answer);
            offerAgain();
          });
          break;
        case 'piece-get':
          void pieceGet(base, msg as unknown as PieceJob, byId).then(send);
          break;
        case 'render':
          render(renderJobOf(msg));
          break;
      }
    };
    socket.onclose = () => lose(socket);
    socket.onerror = () => undefined;
  };
  /** A connection that ended, or that stopped answering: another is made. */
  const lose = (socket: WebSocket) => {
    if (ws !== socket) return;
    ws = null;
    if (!stopped) {
      // (said once each time it goes, not at every try)
      if (!said) {
        said = true;
        log(
          up
            ? `Lost ${base}: connecting again (Sends wait in the studio meanwhile)…`
            : `Can't reach ${base} yet: trying again every few seconds…`,
        );
      }
      up = false;
      answers = false;
      setTimeout(connect, 3000);
    }
  };
  connect();
  // it says it's still there every few seconds: a connection a sleep or a dropped network left dead (which
  // nothing else would tell) is given up, and made again
  const every = o.pingEvery ?? 10_000;
  pinger = setInterval(() => {
    const socket = ws;
    if (!answers || !socket) return;
    if (Date.now() - heard > 3 * every) {
      socket.close();
      lose(socket);
    } else send({ type: 'ping' });
  }, every);
  pinger.unref();
  // pieces the creation's side adds or changes (its build, its coding agent, a pull) show in the studio
  timer = setInterval(() => offerAgain(), o.lookEvery ?? 15_000);
  timer.unref();
  return { ready, done, stop, connected: () => up, look: () => offerAgain(), busy: () => jobs.size > 0 };
}

interface PieceJob {
  id: string;
  creation: string;
  creationId: string;
  piece: string;
  project: string;
  have?: Record<string, string>;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * A piece the studio opens: its recordings uploaded into the song it becomes (keeping their ids; those
 * it has already, by hash, aren't sent), then its file.
 */
export async function pieceGet(
  base: string,
  job: PieceJob,
  byId: (id: string | null) => Found | null,
): Promise<Record<string, unknown>> {
  const fail = (error: string) => ({ type: 'piece-failed', id: job.id, error });
  const found = byId(job.creationId);
  if (!found || !NAME.test(job.piece)) return fail(`No creation "${job.creation}" is linked here`);
  try {
    const exp = openExperience(found.root);
    const file = pieceFile(exp.sessions, job.piece);
    if (!existsSync(file)) return fail(`${exp.manifest.title} has no song "${job.piece}"`);
    const bytes = readFileSync(file);
    const renamed: Record<string, string> = {};
    const dir = audioFolder(exp.sessions, job.piece);
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      const m = /^(aud_[a-z0-9]+)\.[a-z0-9]{2,5}$/.exec(f);
      if (!m?.[1]) continue;
      const take = readFileSync(join(dir, f));
      const sha = createHash('sha256').update(take).digest('hex');
      if (job.have?.[m[1]] === sha) continue;
      const res = await fetch(
        `${base}/api/projects/${job.project}/files?name=${encodeURIComponent(f)}&id=${m[1]}&sha256=${sha}`,
        { method: 'POST', headers: { 'content-type': 'application/x-holo-audio' }, body: take },
      );
      const up = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !up.id) return fail(`${f} couldn't be sent: ${up.error ?? res.status}`);
      if (up.id !== m[1]) renamed[m[1]] = up.id;
    }
    return {
      type: 'piece',
      id: job.id,
      text: bytes.toString('utf8'),
      sha: createHash('sha256').update(bytes).digest('hex'),
      renamed,
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

/** How the studio says an experience stands (one from before it did says only whether its link is connected). */
export type ShareState = 'connected' | 'offline' | 'stopped' | 'missing' | 'left';

/** An experience's state as the terminal says it, with the sends that wait for it. */
export function shareLine(c: { state?: ShareState; waiting?: number }, connected: boolean): string {
  const words: Record<ShareState, string> = {
    connected: 'shared',
    offline: 'shared, its computer offline',
    stopped: 'not shared: stopped in the studio (Share again there starts it)',
    missing: "its folder isn't where it was",
    left: 'not shared from its computer now',
  };
  const waiting = c.waiting ? `, ${c.waiting} ${c.waiting === 1 ? 'song' : 'songs'} waiting to go in` : '';
  return `${words[c.state ?? (connected ? 'connected' : 'offline')]}${waiting}`;
}

/** `holo link status`: each link this computer holds, as its studio sees it. */
export async function linkStatus(file: string, log: Log): Promise<number> {
  const all = readLinks(file);
  if (!Object.keys(all).length) {
    log('This computer holds no links: holo link URL --creation DIR links an experience here to a studio.');
    return 0;
  }
  for (const [base, held] of Object.entries(all)) {
    if (!held.token) {
      log(`${base}: unlinked there (holo link ${base} asks again, holo unlink ${base} forgets it here)`);
      continue;
    }
    try {
      const res = await fetch(`${base}/api/links/self`, { headers: { authorization: `Bearer ${held.token}` } });
      if (res.status === 401) {
        log(`${base}: removed there (holo unlink ${base} lets it go here; holo link asks anew)`);
        continue;
      }
      const v = (await res.json()) as {
        name: string;
        connected: boolean;
        creations: { id: string; title: string; state?: ShareState; waiting?: number }[];
        lastSend: { piece: string; creation: string; at: number; commit: string | null } | null;
      };
      log(
        `${base}: linked as ${v.name}, ${v.connected ? 'connected' : `not connected (holo link ${base} connects it)`}`,
      );
      if (!v.creations.length) log('  nothing shared yet');
      for (const c of v.creations) {
        const root = held.folders?.[c.id]?.root;
        log(`  ${c.title}: ${shareLine(c, v.connected)}${root ? ` (${root})` : ''}`);
      }
      if (v.lastSend)
        log(
          `  last Send: ${v.lastSend.piece} into ${v.lastSend.creation}, ${new Date(v.lastSend.at).toLocaleString()}${v.lastSend.commit ? ` (${v.lastSend.commit.slice(0, 7)})` : ''}`,
        );
    } catch {
      log(`${base}: not answering`);
    }
  }
  return 0;
}

/** `holo unlink [URL]`: the studio forgets this link (its token works no more), and so does this computer. */
export async function unlink(file: string, base: string | undefined, log: Log): Promise<number> {
  const all = readLinks(file);
  const which = base ? [studioKey(base)] : Object.keys(all);
  if (!which.length || which.some((b) => !all[b])) {
    log(base ? `This computer holds no link to ${base}` : 'This computer holds no links');
    return 1;
  }
  if (which.length > 1) {
    log(`This computer is linked to several studios: say which (${which.join(', ')})`);
    return 1;
  }
  const b = which[0] as string;
  const held = all[b] as HeldLink;
  // (unlinked there already: only this computer has it still)
  let told = !held.token;
  try {
    const res = await fetch(`${b}/api/links/self`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${held.token}` },
    });
    told = told || res.ok || res.status === 401;
  } catch {
    // not answering: let go here all the same, and say so
  }
  delete all[b];
  saveLinks(file, all);
  log(
    told
      ? `Unlinked from ${b}.`
      : `Let go here; ${b} isn't answering, so remove ${held.name} there too (Settings › Other devices › Linked music).`,
  );
  return 0;
}

/**
 * `holo unlink [URL] --creation DIR`: one experience shared no more (its folder, title or name); the
 * others stay, and so does the link. The studio keeps its songs, and says it isn't shared.
 */
export async function stopSharing(file: string, base: string | undefined, which: string, log: Log): Promise<number> {
  const all = readLinks(file);
  const root = resolve(which);
  const name = readCreation(root)?.manifest.id;
  const same = (id: string, f: SharedFolder) =>
    id === name || id === which || f.root === root || f.title.toLowerCase() === which.toLowerCase();
  const hits = Object.entries(all)
    .filter(([b]) => !base || b === studioKey(base))
    .flatMap(([b, held]) =>
      Object.entries(held.folders ?? {})
        .filter(([id, f]) => same(id, f))
        .map(([id, f]) => ({ b, held, id, f })),
    );
  const [hit] = hits;
  if (!hit) {
    log(`"${which}" isn't shared from this computer: holo link status lists what is`);
    return 1;
  }
  if (hits.length > 1) {
    log(`"${hit.f.title}" is shared with several studios: say which (${hits.map((h) => h.b).join(', ')})`);
    return 1;
  }
  const { [hit.id]: _gone, ...folders } = hit.held.folders ?? {};
  saveLinks(file, { ...all, [hit.b]: { ...hit.held, folders } });
  const told = await fetch(`${hit.b}/api/links/self/creations/${encodeURIComponent(hit.id)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${hit.held.token}` },
  }).then(
    (r) => r.ok || r.status === 404,
    () => false,
  );
  log(
    `"${hit.f.title}" is no longer shared with ${hit.b}. Its songs there stay as they are; holo link ${hit.b} in its folder shares it again.${told ? '' : ' (The studio isn’t answering: it hears so when this computer next connects.)'}`,
  );
  return 0;
}
