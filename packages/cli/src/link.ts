/**
 * `holo link URL --creation DIR…`: an experience's music folder on this computer, linked to a HO[LO] on
 * another (the computer with the audio interface, the big screen and the speakers). Its songs show in
 * that studio's Songs, grouped under its title; you open, record, mix and master them there; Send puts
 * them back here, into its own folder, and *Hear it as Lantern Run* renders here with its own pinned
 * engine. The experience's folder stays the real copy.
 *
 * The link connects out to the studio's live channel (`role: 'link'`), so nothing has to reach into this
 * computer. The first time, it asks to be linked, and a device allowed in the studio approves it; the
 * link's token is kept in this computer's HO[LO] data folder (links.json, 0600), never in the project.
 * It acts only on the creations given to it, by their manifest id: it writes a song into a private one's
 * .holo/ or a public one's sessions folder (music-send.ts, with every check a Send has), takes a piece out
 * of one with the same checks, reads a piece and its recordings for the studio to open, and runs a
 * creation's own render command. Nothing else.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pieceFile } from '@holo/agent/creation-files';
import { audioFolder, type ExperienceManifest, openExperience, readManifest, writeManifest } from '@holo/music';
import { type Found, type MusicJob, musicRemove, musicSend, readCreation } from './music-send.ts';
import { newExperienceId } from './private-music.ts';
import { renderJobOf, renderPiece, renderQueue } from './runner.ts';

type Log = (line: string) => void;

/** A link this computer holds: the studio it's linked to, its id there, and its token. */
export interface HeldLink {
  token: string;
  link: string;
  name: string;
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
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(links, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

const studioKey = (base: string) => base.replace(/\/+$/, '');

/** A piece as the studio lists it, read from its file here. */
function pieceOf(sessions: string, f: string) {
  const file = join(sessions, f);
  const bytes = readFileSync(file);
  const song = JSON.parse(bytes.toString('utf8')) as {
    title?: string;
    tracks?: { origin?: { edited?: boolean } }[];
  };
  return {
    piece: f.slice(0, -'.holo.json'.length),
    title: typeof song.title === 'string' ? song.title : f,
    modified: statSync(file).mtime.toISOString(),
    tracks: Array.isArray(song.tracks) ? song.tracks.length : 0,
    edited: Array.isArray(song.tracks) ? song.tracks.filter((t) => t.origin?.edited).length : 0,
    sha: createHash('sha256').update(bytes).digest('hex'),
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
}

export interface LinkHandle {
  /** Linked and connected (the studio's warnings about its creations' engines), or why not. */
  ready: Promise<{ link: string; warnings: EngineWarning[] }>;
  /** Ends when the link stops for good (unlinked there, or refused); `stop` ends it here. */
  done: Promise<void>;
  stop(): void;
}

/** Starts the link: asks to be linked the first time, then stays connected, answering the studio's jobs. */
export async function startLink(o: LinkOptions): Promise<LinkHandle> {
  const base = studioKey(o.base);
  const log = o.log ?? ((line: string) => console.log(line));
  const name = o.name ?? hostname();
  const creations = linkedCreations(o.roots, log);
  const byId = (id: string | null) => (id ? (creations.find((c) => c.manifest.id === id) ?? null) : null);
  const offer = () => creations.map(offerOf);
  let held = readLinks(o.file)[base];
  if (!held) {
    held = await askToLink(base, name, offer(), log, o.askEvery);
    saveLinks(o.file, { ...readLinks(o.file), [base]: held });
    log(`Linked as ${held.name}. The token is kept in ${o.file}, never in the project.`);
  }
  const token = held.token;

  let ws: WebSocket | null = null;
  let stopped = false;
  /** Whether it's linked and connected now (said when that changes). */
  let up = false;
  let said = false;
  let looked = '';
  let timer: NodeJS.Timeout | null = null;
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
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    ws?.close();
    finish();
  };
  /** The studio no longer knows this link: its token is let go here too. */
  const forget = (why: string) => {
    const all = readLinks(o.file);
    delete all[base];
    saveLinks(o.file, all);
    log(why);
    settle?.fail(new Error(why));
    stop();
  };
  /** What it offers, said again when its pieces changed. */
  const offerAgain = (force = false) => {
    try {
      const now = offer();
      const sign = offerSign(now);
      if (!force && sign === looked) return;
      looked = sign;
      send({ type: 'offer', creations: now });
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
      looked = offerSign(now);
      // (`caps`: what it does besides writing songs, so the studio never hands it a job it doesn't know)
      socket.send(
        JSON.stringify({ type: 'hello', role: 'link', name, token, creations: now, caps: { musicRemove: true } }),
      );
    };
    socket.onmessage = (e) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(e.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      switch (msg.type) {
        case 'link-ok': {
          up = true;
          said = false;
          const warnings = (Array.isArray(msg.warnings) ? msg.warnings : []) as EngineWarning[];
          log(
            `Linked to ${base}: ${creations.map((c) => `"${c.manifest.title}"`).join(', ')} ${creations.length === 1 ? 'is' : 'are'} in its Songs.`,
          );
          for (const w of warnings) {
            const root = creations.find((c) => c.manifest.name === w.creation)?.root ?? '.';
            for (const line of engineFix(w, base, root)) log(line);
          }
          settle?.ok({ link: String(msg.link), warnings });
          break;
        }
        case 'link-refused':
          forget(`${String(msg.error ?? 'The studio refused this link')} (its token here is let go)`);
          break;
        case 'link-removed':
          forget('This link was removed in the studio: run holo link again to ask anew.');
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
    socket.onclose = () => {
      ws = null;
      if (stopped) return;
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
      setTimeout(connect, 3000);
    };
    socket.onerror = () => undefined;
  };
  connect();
  // pieces the creation's side adds or changes (its build, its coding agent, a pull) show in the studio
  timer = setInterval(() => offerAgain(), o.lookEvery ?? 15_000);
  timer.unref();
  return { ready, done, stop };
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

/** `holo link status`: each link this computer holds, as its studio sees it. */
export async function linkStatus(file: string, log: Log): Promise<number> {
  const all = readLinks(file);
  if (!Object.keys(all).length) {
    log('This computer holds no links: holo link URL --creation DIR links an experience here to a studio.');
    return 0;
  }
  for (const [base, held] of Object.entries(all)) {
    try {
      const res = await fetch(`${base}/api/links/self`, { headers: { authorization: `Bearer ${held.token}` } });
      if (res.status === 401) {
        log(`${base}: removed there (holo unlink ${base} lets it go here; holo link asks anew)`);
        continue;
      }
      const v = (await res.json()) as {
        name: string;
        connected: boolean;
        creations: { title: string }[];
        lastSend: { piece: string; creation: string; at: number; commit: string | null } | null;
      };
      log(`${base}: linked as ${v.name}, ${v.connected ? 'connected' : 'not connected (holo link runs it)'}`);
      log(`  offers ${v.creations.map((c) => c.title).join(', ') || 'nothing yet'}`);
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
  let told = false;
  try {
    const res = await fetch(`${b}/api/links/self`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${held.token}` },
    });
    told = res.ok || res.status === 401;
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
