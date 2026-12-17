/**
 * A song written into its creation's sessions folder: one file, <piece>.holo.json, written whole (a
 * renderer never reads half of one), and the song's own recordings beside it in <piece>.audio/ (those
 * it plays, and no others). The one way every route writes a piece: the server for a creation on its
 * disk, the runner for a private one (the server writes nothing into those), and the terminal; and the
 * one way they take a piece out again. Node only; outside HO[LO] Engine's code (nothing here plays).
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { audioFolder, NAME, slug } from '@holo/music';
import { formatJson, type Project, renderFiles, withRenders } from '@holo/session';

/**
 * The song with its frozen tracks played live, and the files only their renders were (no longer
 * listed). A track that plays through installed plugins (which a creation's renderer never loads) is
 * written as the audio track that plays its render instead, its render kept; plugins on buses and the
 * master are left out (leftOut says which). Refused (409) while such a track's render is missing or
 * out of date, naming the tracks: they're frozen first.
 */
export function withoutFrozen(project: Project): Project {
  const r = withRenders(project);
  if (r.stale.length) {
    const names = r.stale.length === 1 ? r.stale[0] : `${r.stale.slice(0, -1).join(', ')} and ${r.stale.at(-1)}`;
    throw Object.assign(
      new Error(`Freeze ${names} first: a creation plays installed plugins' renders (its renderer loads no plugins)`),
      { statusCode: 409, freeze: r.stale },
    );
  }
  if (r.form)
    throw Object.assign(
      new Error(
        'This song repeats or jumps, and its installed plugins play as renders of the song as played: write its repeats out to send it',
      ),
      { statusCode: 409 },
    );
  const renders = new Set(project.tracks.flatMap((t) => renderFiles(t.frozen)));
  if (!renders.size) return r.project;
  const live = r.project;
  // (a file a region or an instrument plays too stays: songAudioIds-like, the places a file is named)
  const named = new Set<string>();
  for (const t of live.tracks) {
    for (const r of t.regions) if (r.audio) named.add(r.audio.file);
    for (const i of [t.instrument, ...t.articulations.map((a) => a.instrument)])
      if (i.type === 'sample') named.add(i.file);
  }
  for (const c of [live.master, ...live.buses.map((b) => b.channel), ...live.tracks.map((t) => t.channel)])
    for (const p of c.inserts) if (p.settings?.curve) named.add(p.settings.curve);
  return { ...live, files: (live.files ?? []).filter((f) => !renders.has(f.id) || named.has(f.id)) };
}

/** The installed plugins a creation's copy of the song leaves out ("<plugin> on <bus>"): said when it's sent. */
export function leftOut(project: Project): string[] {
  return withRenders(project).left;
}

/**
 * A song as its creation's session file (what Send writes, and what a render reads). `stamp`: the time
 * of the send in its origin (`sentAt`). A private project's files go without it: its history says when,
 * and a send that changed nothing then changes no file.
 */
export function sessionText(project: Project, stamp = true): string {
  const origin = project.origin;
  if (!origin) return formatJson(project);
  if (stamp) return formatJson({ ...project, origin: { ...origin, sentAt: new Date().toISOString() } });
  const { sentAt: _, ...rest } = origin as typeof origin & { sentAt?: string };
  return formatJson({ ...project, origin: rest });
}

/**
 * A name for a new piece in a creation (`taken` says which it has): the one asked for, or one from the
 * title not yet taken. (`title`: the creation's, said when the one asked for is taken.)
 */
export function freePiece(title: string, taken: (piece: string) => boolean, songTitle: string, asked?: string): string {
  const fail = (status: number, message: string) => Object.assign(new Error(message), { statusCode: status });
  if (asked) {
    if (!NAME.test(asked)) throw fail(400, `"${asked}" can't be a piece's name: lower case letters, digits, - and _`);
    if (taken(asked)) throw fail(409, `${title} has a song "${asked}" already`);
    return asked;
  }
  const base = slug(songTitle);
  let piece = base;
  for (let n = 2; taken(piece); n++) piece = `${base.slice(0, 60)}-${n}`;
  return piece;
}

/** A piece's session file in a sessions folder. */
export const pieceFile = (sessions: string, piece: string) => join(sessions, `${piece}.holo.json`);

/** sha256 of a file as hex, or null when there's no such file. */
export function fileSha(file: string): string | null {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
}

/**
 * Writes a song into a sessions folder as `piece` (frozen tracks played live), and the recordings it
 * plays from `audioDir` beside it. Returns the file's sha256.
 */
export function writePiece(o: {
  sessions: string;
  piece: string;
  project: Project;
  audioDir?: string;
  stamp?: boolean;
}): string {
  const project = withoutFrozen(o.project);
  mkdirSync(o.sessions, { recursive: true });
  const file = pieceFile(o.sessions, o.piece);
  const tmp = `${file}.tmp`;
  const text = sessionText(project, o.stamp !== false);
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  if (o.audioDir) writePieceAudio(o.sessions, o.piece, project, o.audioDir);
  return createHash('sha256').update(text).digest('hex');
}

/**
 * A piece taken out of its creation: its song file, its recordings (<piece>.audio/) and, when the
 * creation builds its music into `out`, the files built from it there. Whether it had a song file.
 */
export function removePieceFiles(o: { sessions: string; piece: string; out?: string | null }): boolean {
  const file = pieceFile(o.sessions, o.piece);
  const had = existsSync(file);
  rmSync(file, { force: true });
  rmSync(audioFolder(o.sessions, o.piece), { recursive: true, force: true });
  if (o.out)
    for (const f of [`${o.piece}.wav`, `${o.piece}.flac`, `${o.piece}.cues.json`])
      rmSync(join(o.out, f), { force: true });
  return had;
}

/**
 * The song's audio files into <piece>.audio/: those it plays, and no others. One it plays that's there
 * already and isn't in `audioDir` stays (a recording never changes under its id, so a link needn't
 * fetch it again).
 */
export function writePieceAudio(sessions: string, piece: string, project: Project, audioDir: string): void {
  const ids = new Set((project.files ?? []).map((f) => f.id));
  const idOf = (f: string) => f.replace(/\..*$/, '');
  const dest = audioFolder(sessions, piece);
  const have = existsSync(audioDir) ? readdirSync(audioDir).filter((f) => ids.has(idOf(f))) : [];
  if (!have.length && !existsSync(dest)) return;
  mkdirSync(dest, { recursive: true });
  for (const f of have) {
    const to = join(dest, f);
    if (!existsSync(to) || statSync(to).size !== statSync(join(audioDir, f)).size) copyFileSync(join(audioDir, f), to);
  }
  const given = new Set(have.map(idOf));
  for (const f of readdirSync(dest))
    if (/^aud_[a-z0-9]+\./.test(f) && !have.includes(f) && (!ids.has(idOf(f)) || given.has(idOf(f))))
      rmSync(join(dest, f));
}
