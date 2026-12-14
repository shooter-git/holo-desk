/**
 * What the runner does for a private creation on its computer: a song sent into it, checked against
 * the piece's file as the song last had it, written with its recordings (the server writes nothing into
 * a private project), its packs pinned, and committed in the project's .holo/. Answers with the
 * message to send back.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileSha, pieceFile, writePiece } from '@holo/agent/creation-files';
import {
  bytesAccess,
  describePackChange,
  manifestFile,
  OWN_PACKS,
  openExperience,
  type PackManifest,
  privateLeak,
  songPacks,
  syncPinnedPacks,
  ZipFile,
} from '@holo/music';
import type { Project } from '@holo/session';
import { commitMusic } from './private-music.ts';

interface Manifest {
  format: string;
  id?: string;
  layout?: 'public' | 'private';
  name: string;
  title: string;
  render?: { command: string[]; env?: Record<string, string>; output: string };
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * A creation in the folder, by its id when one is given (two of the same name never cross), else by
 * its name. A private one keeps its manifest in its .holo/.
 */
export function findCreation(
  dir: string,
  name: string,
  id?: string | null,
): { root: string; manifest: Manifest } | null {
  if (!existsSync(dir)) return null;
  let byName: { root: string; manifest: Manifest } | null = null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const root = join(dir, entry.name);
    try {
      const file = manifestFile(root);
      if (!file) continue;
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
      if (manifest.format !== 'holo-creation') continue;
      if (id && manifest.id === id) return { root, manifest };
      if (manifest.name === name && (!id || !manifest.id) && !byName) byName = { root, manifest };
    } catch {
      // not readable
    }
  }
  return byName;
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
  studioPacks?: Record<string, string>;
  mapsDir?: string | null;
}

/** A song sent into a private creation here. Returns the message to answer the host with. */
export async function musicSend(
  job: MusicJob,
  ctx: { base: string; creationsDir: string; log?: (line: string) => void },
): Promise<Record<string, unknown>> {
  const log = ctx.log ?? ((line: string) => console.log(`[send ${job.piece}] ${line}`));
  const fail = (reason: 'changed' | 'leak' | 'missing' | 'failed', error: string, current?: string | null) => {
    log(error);
    return { type: 'music-failed', id: job.id, reason, error, ...(current ? { current } : {}) };
  };
  const found = findCreation(ctx.creationsDir, job.creation, job.creationId);
  if (!found || !NAME.test(job.piece)) return fail('missing', `No creation "${job.creation}" in ${ctx.creationsDir}`);
  let scratch: string | null = null;
  try {
    const exp = openExperience(found.root);
    if (exp.manifest.layout !== 'private')
      return fail('failed', `${exp.manifest.title}'s music isn't private: the studio writes it`);
    const leak = privateLeak(exp);
    if (leak) return fail('leak', `Not sending into ${exp.manifest.title}: ${leak}`);
    const file = pieceFile(exp.sessions, job.piece);
    const current = fileSha(file);
    if (job.base !== null && current !== null && current !== job.base)
      return fail(
        'changed',
        `${job.piece} changed in ${exp.manifest.title} since this song was opened (by another studio, the terminal or a pull): choose which to keep`,
        current,
      );
    // the song, and the recordings it plays, from the host
    const res = await fetch(`${ctx.base}/api/projects/${job.project}`);
    if (!res.ok) return fail('failed', `The host didn't give the song (${res.status})`);
    const project = (await res.json()) as Project;
    scratch = mkdtempSync(join(tmpdir(), 'holo-send-'));
    for (const f of project.files ?? []) {
      if (!/^aud_[a-z0-9]+$/.test(f.id)) continue;
      const got = await fetch(`${ctx.base}/api/projects/${job.project}/files/${f.id}`);
      if (!got.ok) continue;
      const type = (got.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
      writeFileSync(join(scratch, `${f.id}.${AUDIO_EXT[type] ?? 'wav'}`), new Uint8Array(await got.arrayBuffer()));
    }
    const sha = writePiece({ sessions: exp.sessions, piece: job.piece, project, audioDir: scratch, stamp: false });
    // the packs of your own it plays, carried with the project's private sources
    const carried = await carryOwnPacks(ctx.base, job.project, found.root, project, exp.manifest.engine?.catalog);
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
        note = `${note.replace(/\s+$/, '')}${carried.added.length ? ` ${carried.added.map((n) => `"${n}"`).join(', ')} ${carried.added.length === 1 ? 'is' : 'are'} copied into the game's private music folder: check ${carried.added.length === 1 ? 'its licence lets' : 'their licences let'} you keep ${carried.added.length === 1 ? 'it' : 'them'} in that repository's remote.` : ''}`;
    } catch (err) {
      note = `${exp.manifest.title}'s packs couldn't be brought up to date: ${err instanceof Error ? err.message : String(err)}`;
    }
    const commit = commitMusic(found.root, `send ${job.piece}`, log);
    log(`written into ${exp.manifest.title}${commit ? ` (${commit.slice(0, 7)})` : ''}`);
    return {
      type: 'music-done',
      id: job.id,
      path: relative(found.root, file).split(sep).join('/'),
      sha,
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
  const res = await fetch(`${base}/api/projects/${project}/song?packs=only`);
  if (!res.ok) throw new Error(`The host didn't give the song's packs (${res.status})`);
  const zip = new ZipFile(bytesAccess(new Uint8Array(await res.arrayBuffer())));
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
      const merged: PackManifest = was
        ? {
            ...incoming,
            instruments: [
              ...was.instruments.filter((i) => !incoming.instruments.some((n) => n.name === i.name)),
              ...incoming.instruments,
            ],
            impulses: [
              ...(was.impulses ?? []).filter((r) => !(incoming.impulses ?? []).some((n) => n.name === r.name)),
              ...(incoming.impulses ?? []),
            ],
          }
        : incoming;
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'holo-pack.json'), `${JSON.stringify(merged, null, 2)}\n`);
      const prefix = `packs/${id}/files/`;
      for (const name of zip.names()) {
        if (!name.startsWith(prefix)) continue;
        const to = normalize(join(folder, 'files', name.slice(prefix.length)));
        if (!to.startsWith(join(folder, 'files') + sep)) continue;
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, zip.read(name));
      }
      if (fresh) added.push(incoming.name || id);
    }
  } finally {
    zip.close();
  }
  return { ids: own, added };
}
