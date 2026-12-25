/**
 * What the runner does for a private creation on its computer, and a link (`holo link`) for a creation
 * it offers: a song sent into it, checked against the piece's file as the song last had it, written
 * with its recordings (the server writes nothing into a private project, nor into anything on another
 * computer), its packs pinned, and committed in the project's .holo/ when its music is private; or a
 * piece taken out of it, with the same checks. Answers with the message to send back.
 */
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  fileSha,
  pieceFile,
  removePieceFiles,
  sessionText,
  withoutFrozen,
  writePiece,
} from '@holo/agent/creation-files';
import { withTempoUpToDate } from '@holo/agent/edits';
import {
  audioFolder,
  describePackChange,
  fileAccess,
  manifestFile,
  OWN_PACKS,
  openExperience,
  type PackManifest,
  privateLeak,
  songImpulseFiles,
  songInstruments,
  songPacks,
  syncPinnedPacks,
  ZipFile,
} from '@holo/music';
import type { Project } from '@holo/session';
import { commitMusic } from './private-music.ts';

export interface Manifest {
  format: string;
  id?: string;
  layout?: 'public' | 'private';
  name: string;
  title: string;
  sessions?: string;
  render?: { command: string[]; env?: Record<string, string>; output: string };
}

export interface Found {
  root: string;
  manifest: Manifest;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A creation's manifest, read from its folder (its .holo/ for a private one), or null. */
export function readCreation(root: string): Found | null {
  try {
    const file = manifestFile(root);
    if (!file) return null;
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
    return manifest.format === 'holo-creation' ? { root, manifest } : null;
  } catch {
    return null;
  }
}

/**
 * A creation in the folder, by its id when one is given (two of the same name never cross), else by
 * its name. A private one keeps its manifest in its .holo/.
 */
export function findCreation(dir: string, name: string, id?: string | null): Found | null {
  if (!existsSync(dir)) return null;
  let byName: Found | null = null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const found = readCreation(join(dir, entry.name));
    if (!found) continue;
    if (id && found.manifest.id === id) return found;
    if (found.manifest.name === name && (!id || !found.manifest.id) && !byName) byName = found;
  }
  return byName;
}

/** The creations in a folder, one level down (what a runner says it has). */
export function creationsIn(dir: string): Found[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .flatMap((e) => readCreation(join(dir, e.name)) ?? []);
}

/** The extension a recording keeps, from the type the host serves it as. */
const AUDIO_EXT: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
};

export interface MusicJob {
  id: string;
  project: string;
  creation: string;
  creationId: string | null;
  piece: string;
  base: string | null;
  /** The studio's computer, said in the commit. */
  from?: string;
  studioPacks?: Record<string, string>;
  mapsDir?: string | null;
}

export interface MusicContext {
  base: string;
  /** Where the runner finds creations: its `--creations` folder, one level down. */
  creationsDir?: string;
  /**
   * A link's creations, by id, and nothing else: it writes into either layout (a public one's sessions
   * folder, or a private one's .holo/), since the studio can't reach this computer's disk.
   */
  linked?: (id: string | null) => Found | null;
  log?: (line: string) => void;
  /** What the commit says was done: "send" unless told ("new", for a piece just made). */
  verb?: 'send' | 'new';
}

type Failure = (
  reason: 'changed' | 'leak' | 'missing' | 'failed',
  error: string,
  current?: string | null,
) => Record<string, unknown>;

/**
 * The creation a job is for, as this runner or link has it (a link, only those it offers, by id), and
 * how to say the job failed; or the answer when it has none.
 */
function jobCreation(
  job: MusicJob,
  ctx: MusicContext,
  what: string,
): { found: Found; fail: Failure; log: (line: string) => void } | { answer: Record<string, unknown> } {
  const log = ctx.log ?? ((line: string) => console.log(`[${what} ${job.piece}] ${line}`));
  const fail: Failure = (reason, error, current) => {
    log(error);
    return { type: 'music-failed', id: job.id, reason, error, ...(current ? { current } : {}) };
  };
  const found = ctx.linked
    ? ctx.linked(job.creationId)
    : ctx.creationsDir
      ? findCreation(ctx.creationsDir, job.creation, job.creationId)
      : null;
  if (!found || !NAME.test(job.piece))
    return {
      answer: fail(
        'missing',
        ctx.linked
          ? `No creation "${job.creation}" is linked here`
          : `No creation "${job.creation}" in ${ctx.creationsDir}`,
      ),
    };
  return { found, fail, log };
}

/** A song sent into a creation here. Returns the message to answer the host with. */
export async function musicSend(job: MusicJob, ctx: MusicContext): Promise<Record<string, unknown>> {
  const at = jobCreation(job, ctx, 'send');
  if ('answer' in at) return at.answer;
  const { found, fail, log } = at;
  let scratch: string | null = null;
  try {
    const exp = openExperience(found.root);
    const kept = exp.manifest.layout === 'private';
    // the runner writes private projects only; a link writes whichever it offers
    if (!kept && !ctx.linked)
      return fail('failed', `${exp.manifest.title}'s music isn't private: the studio writes it`);
    const leak = privateLeak(exp);
    if (leak) return fail('leak', `Not sending into ${exp.manifest.title}: ${leak}`);
    // the song, from the host
    const res = await fetch(`${ctx.base}/api/projects/${job.project}`);
    if (!res.ok) return fail('failed', `The host didn't give the song (${res.status})`);
    // (its ramps' and fermatas' steps made, as the studio's Send makes them: the pinned engine plays steps)
    const project = withTempoUpToDate((await res.json()) as Project);
    const file = pieceFile(exp.sessions, job.piece);
    const current = fileSha(file);
    const path = relative(found.root, file).split(sep).join('/');
    // in already (sent before, its answer lost on the way): nothing to write
    const text = sessionText(withoutFrozen(project), !kept);
    const sha = createHash('sha256').update(text).digest('hex');
    // (and its packs of your own with it: a piece a send once wrote without them, its packs refused,
    // is sent again for them)
    const catalog = exp.manifest.engine?.catalog;
    if (current === sha && (!kept || ownPacksHere(found.root, project, catalog)))
      return { type: 'music-done', id: job.id, path, sha, commit: null };
    if (current !== sha && job.base !== null && current !== null && current !== job.base)
      return fail(
        'changed',
        `${job.piece} changed in ${exp.manifest.title} since this song was opened (by another studio, the terminal or a pull): choose which to keep`,
        current,
      );
    // the recordings it plays that the piece hasn't yet (one never changes under its id)
    scratch = mkdtempSync(join(tmpdir(), 'holo-send-'));
    const there = existsSync(audioFolder(exp.sessions, job.piece))
      ? new Set(readdirSync(audioFolder(exp.sessions, job.piece)).map((f) => f.replace(/\..*$/, '')))
      : new Set<string>();
    for (const f of withoutFrozen(project).files ?? []) {
      if (!/^aud_[a-z0-9]+$/.test(f.id) || there.has(f.id)) continue;
      const got = await fetch(`${ctx.base}/api/projects/${job.project}/files/${f.id}`);
      if (!got.ok) continue;
      const type = (got.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
      writeFileSync(join(scratch, `${f.id}.${AUDIO_EXT[type] ?? 'wav'}`), new Uint8Array(await got.arrayBuffer()));
    }
    // the packs of your own it plays, carried with a private project's sources (a public one never takes
    // them: they'd be published with it, and its build says so); first, so a send that can't carry them
    // leaves the piece as it was, and sending it again isn't taken for a change made in the project
    const carried = kept
      ? await carryOwnPacks(ctx.base, job.project, found.root, project, catalog)
      : { ids: [], added: [] };
    // (its folder may have been moved while the recordings came: writing would make an empty one in its place)
    if (readCreation(found.root)?.manifest.id !== found.manifest.id)
      return fail('missing', `${exp.manifest.title}'s folder isn't there any more: ${job.piece} wasn't written`);
    const written = writePiece({ sessions: exp.sessions, piece: job.piece, project, audioDir: scratch, stamp: !kept });
    // the packs its songs play, pinned beside its engine
    let note: string | undefined;
    let packs: unknown;
    try {
      const changed = await syncPinnedPacks(found.root, {
        mapsDir: job.mapsDir && existsSync(job.mapsDir) ? job.mapsDir : null,
        ...(job.studioPacks ? { studioPacks: job.studioPacks } : {}),
      });
      packs = changed;
      note = describePackChange(exp.manifest.title, changed, (id) => id);
      // (packs of your own aren't missing any more once they're carried: their lines go)
      if (carried.ids.length)
        note = `${note.replace(/\s+$/, '')}${carried.added.length ? ` ${carried.added.map((n) => `"${n}"`).join(', ')} ${carried.added.length === 1 ? 'is' : 'are'} copied into ${exp.manifest.title}'s private music folder: check ${carried.added.length === 1 ? 'its licence lets' : 'their licences let'} you keep ${carried.added.length === 1 ? 'it' : 'them'} in that repository's remote.` : ''}`;
    } catch (err) {
      note = `${exp.manifest.title}'s packs couldn't be brought up to date: ${err instanceof Error ? err.message : String(err)}`;
    }
    const commit = commitMusic(
      found.root,
      `${ctx.verb ?? 'send'} ${job.piece}${job.from ? `, from ${job.from}` : ''}`,
      log,
    );
    log(`written into ${exp.manifest.title}${commit ? ` (${commit.slice(0, 7)})` : ''}`);
    return {
      type: 'music-done',
      id: job.id,
      path,
      sha: written,
      commit,
      ...(note ? { note } : {}),
      ...(packs ? { packs } : {}),
    };
  } catch (err) {
    return fail('failed', err instanceof Error ? err.message : String(err));
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A piece taken out of a creation here, as the studio asked (its song moved to the bin there, with
 * "remove it from Lantern Run too"): its song file, recordings and built music, committed in the project's
 * .holo/ when its music is private ("HO[LO]: remove <piece>", as `holo experience remove` commits it).
 * With the checks a Send has: the leak guard, and the piece's file as the song last had it (`base`), so a
 * piece changed since (by another studio, the terminal, a pull) is never taken out unseen. A piece that
 * isn't there any more is done already. Returns the message to answer the host with.
 */
export async function musicRemove(job: MusicJob, ctx: MusicContext): Promise<Record<string, unknown>> {
  const at = jobCreation(job, ctx, 'remove');
  if ('answer' in at) return at.answer;
  const { found, fail, log } = at;
  try {
    const exp = openExperience(found.root);
    const kept = exp.manifest.layout === 'private';
    // (as for a send: the runner takes pieces out of private projects only, a link out of whichever it offers)
    if (!kept && !ctx.linked)
      return fail('failed', `${exp.manifest.title}'s music isn't private: the studio takes its pieces out`);
    const leak = privateLeak(exp);
    if (leak) return fail('leak', `Not removing ${job.piece} from ${exp.manifest.title}: ${leak}`);
    const file = pieceFile(exp.sessions, job.piece);
    const path = relative(found.root, file).split(sep).join('/');
    const current = fileSha(file);
    if (current === null) return { type: 'music-done', id: job.id, path, sha: '', commit: null, removed: false };
    if (job.base !== null && current !== job.base)
      return fail(
        'changed',
        `${job.piece} changed in ${exp.manifest.title} since this song had it (by another studio, the terminal or a pull): it wasn't removed`,
        current,
      );
    removePieceFiles({ sessions: exp.sessions, piece: job.piece, out: exp.out });
    const commit = commitMusic(found.root, `remove ${job.piece}`, log);
    log(`removed from ${exp.manifest.title}${commit ? ` (${commit.slice(0, 7)})` : ''}`);
    return { type: 'music-done', id: job.id, path, sha: '', commit, removed: true };
  } catch (err) {
    return fail('failed', err instanceof Error ? err.message : String(err));
  }
}

/** `was` with what came: one of the same name in its place, a new one after the rest. */
function withAdded<T extends { name: string }>(was: readonly T[], came: readonly T[]): T[] {
  return [
    ...was.map((w) => came.find((c) => c.name === w.name) ?? w),
    ...came.filter((c) => !was.some((w) => w.name === c.name)),
  ];
}

/**
 * A carried file written only when it isn't there as it is already: a build tells whether a song's packs
 * changed by their files' times, so a file written again would have every song that plays it built again.
 */
function writeIfChanged(path: string, bytes: Uint8Array): void {
  if (statSync(path, { throwIfNoEntry: false })?.size === bytes.length && readFileSync(path).equals(bytes)) return;
  writeFileSync(path, bytes);
}

/**
 * The packs of your own a song plays (none of HO[LO]'s), carried into the project's `.holo/packs/` from
 * the host's song file, trimmed to what the song plays and added to what the project's other songs
 * play of them (nothing carried is taken away here). Says which it carried, and those carried for the
 * first time (so their licences are pointed at once).
 */
async function carryOwnPacks(
  base: string,
  project: string,
  root: string,
  song: Project,
  catalog: Record<string, string> | undefined,
): Promise<{ ids: string[]; added: string[] }> {
  const own = songPacks(song).filter((id) => !catalog?.[id]);
  if (!own.length) return { ids: [], added: [] };
  // (onto the disk, never held whole: a song playing big sampled kits carries gigabytes of them)
  const scratch = mkdtempSync(join(tmpdir(), 'holo-packs-'));
  let zip: ZipFile;
  try {
    const status = await download(`${base}/api/projects/${project}/song?packs=only`, join(scratch, 'packs.holo'));
    if (status < 200 || status > 299) throw new Error(`The host didn't give the song's packs (${status})`);
    zip = new ZipFile(fileAccess(join(scratch, 'packs.holo')));
  } catch (err) {
    rmSync(scratch, { recursive: true, force: true });
    throw err;
  }
  const added: string[] = [];
  try {
    const dir = join(root, OWN_PACKS);
    for (const id of own) {
      const mapName = `packs/${id}/holo-pack.json`;
      if (!zip.has(mapName)) continue;
      const folder = join(dir, id);
      const fresh = !existsSync(join(folder, 'holo-pack.json'));
      const incoming = JSON.parse(Buffer.from(zip.read(mapName)).toString('utf8')) as PackManifest;
      // what the project's other songs play of it stays: instruments and spaces are added by name
      const was = fresh ? null : (JSON.parse(readFileSync(join(folder, 'holo-pack.json'), 'utf8')) as PackManifest);
      // (each where it was, so a send that brings nothing new leaves the map as it is)
      const merged: PackManifest = was
        ? {
            ...incoming,
            instruments: withAdded(was.instruments, incoming.instruments),
            ...(was.impulses || incoming.impulses
              ? { impulses: withAdded(was.impulses ?? [], incoming.impulses ?? []) }
              : {}),
          }
        : incoming;
      mkdirSync(folder, { recursive: true });
      writeIfChanged(join(folder, 'holo-pack.json'), Buffer.from(`${JSON.stringify(merged, null, 2)}\n`));
      const prefix = `packs/${id}/files/`;
      for (const name of zip.names()) {
        if (!name.startsWith(prefix)) continue;
        const to = normalize(join(folder, 'files', name.slice(prefix.length)));
        if (!to.startsWith(join(folder, 'files') + sep)) continue;
        mkdirSync(dirname(to), { recursive: true });
        writeIfChanged(to, zip.read(name));
      }
      if (fresh) added.push(incoming.name || id);
    }
  } finally {
    zip.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  return { ids: own, added };
}

/**
 * Whether the project has every instrument and space a song plays from its packs of your own, as a
 * send carries them into `.holo/packs/`.
 */
function ownPacksHere(root: string, song: Project, catalog: Record<string, string> | undefined): boolean {
  const maps = new Map<string, PackManifest | null>();
  const map = (pack: string): PackManifest | null => {
    if (!maps.has(pack)) {
      const file = join(root, OWN_PACKS, pack, 'holo-pack.json');
      try {
        maps.set(pack, existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as PackManifest) : null);
      } catch {
        maps.set(pack, null);
      }
    }
    return maps.get(pack) ?? null;
  };
  const own = (pack: string) => !catalog?.[pack];
  for (const i of songInstruments(song))
    if (own(i.pack) && !map(i.pack)?.instruments.some((n) => n.name === i.name)) return false;
  for (const r of songImpulseFiles(song))
    if (own(r.pack) && !(map(r.pack)?.impulses ?? []).some((n) => n.name === r.name)) return false;
  return true;
}

/**
 * A GET written to `to` as it arrives; its status. Without fetch's five-minute waits: the host makes a
 * song's packs into one file before it answers, and many gigabytes of them take longer than that.
 */
function download(url: string, to: string): Promise<number> {
  const get = url.startsWith('https:') ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const req = get(url, (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 299) {
        res.resume();
        res.on('end', () => resolve(status));
        return;
      }
      pipeline(res, createWriteStream(to)).then(() => resolve(status), reject);
    });
    req.on('error', reject);
  });
}
