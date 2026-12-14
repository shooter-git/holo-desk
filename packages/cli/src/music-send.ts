/**
 * What the runner does for a private creation on its computer: a song sent into it, checked against
 * the piece's file as the song last had it, written with its recordings (the server writes nothing into
 * a private project), its packs pinned, and committed in the project's .holo/. Answers with the
 * message to send back.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileSha, pieceFile, writePiece } from '@holo/agent/creation-files';
import { describePackChange, manifestFile, openExperience, privateLeak, syncPinnedPacks } from '@holo/music';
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
