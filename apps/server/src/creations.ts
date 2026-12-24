/**
 * Creations: projects of yours (a game, an app, a film) whose music HO[LO] edits. A creation opts in with a
 * holo.creation.json at its root naming the folder where its sessions live. A piece's session is
 * one file, <piece>.holo.json, that both sides read and write:
 *
 *   - the creation writes it from its own score (its adapter does), and HO[LO] opens it;
 *   - HO[LO] writes it back when you send, and the creation's renderer plays the edited tracks.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { fileSha, freePiece, pieceFile, removePieceFiles, writePiece } from '@holo/agent/creation-files';
import { audioFolder, manifestFile, openExperience, type PinnedEngine } from '@holo/music';
import { type Project, parseProject } from '@holo/session';

import { plainSha } from './creation-match.ts';

export { sessionText, withoutFrozen } from '@holo/agent/creation-files';

export interface CreationManifest {
  format: 'holo-creation';
  version: 1;
  /** What tells it from another of the same name (made by `holo init`). */
  id?: string;
  /** "private": its music's sources are in its .holo/, which only a runner on its computer writes. */
  layout?: 'public' | 'private';
  name: string;
  title: string;
  /** Folder of the creation's sessions, relative to its root. */
  sessions: string;
  /** How to bring a piece in from the creation's code, shown to people and read by the AI. */
  exportHelp?: string;
  /** How to hear the creation's own render of a piece, likewise. */
  renderHelp?: string;
  /**
   * How the creation renders a piece for HO[LO] to play (run on the host by `pnpm runner`, never by
   * the server): a command and environment, with {piece}, {out} and {sessions} filled in, and where
   * the WAV it writes lands. The renderer must read the session from {sessions} and write only into
   * {out}.
   */
  render?: { command: string[]; env?: Record<string, string>; output: string };
  /** An experience's pinned engine (`holo init`): what its songs are built with. */
  engine?: PinnedEngine;
}

export interface Piece {
  piece: string;
  title: string;
  modified: string;
  tracks: number;
  edited: number;
}

interface Found {
  manifest: CreationManifest;
  root: string;
  sessions: string;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// (a new piece's name is worked out where every route writes pieces: creation-files.ts)
export { freePiece };

export class Creations {
  private readonly dir: string | null;
  constructor(dir: string | null) {
    this.dir = dir;
  }

  private all(): Found[] {
    if (!this.dir || !existsSync(this.dir)) return [];
    const out: Found[] = [];
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const root = join(this.dir, entry.name);
      // a private project keeps it in its .holo/ (read here; never written by the server)
      let file: string | null;
      try {
        file = manifestFile(root);
      } catch {
        continue;
      }
      if (!file) continue;
      try {
        const manifest = JSON.parse(readFileSync(file, 'utf8')) as CreationManifest;
        if (manifest.format !== 'holo-creation' || !NAME.test(manifest.name)) continue;
        const sessions = normalize(join(root, manifest.sessions));
        if (!sessions.startsWith(root + sep)) continue;
        out.push({ manifest, root, sessions });
      } catch {
        // not readable: not listed
      }
    }
    return out;
  }

  /**
   * A creation here: by its id when one is given (and only that one: a creation of the same name
   * elsewhere, on a linked computer, is another), else by its name (a song from before ids).
   */
  private find(name: string, id?: string | null): Found | null {
    const all = this.all();
    if (id) return all.find((c) => c.manifest.id === id) ?? null;
    return all.find((c) => c.manifest.name === name) ?? null;
  }

  /** A creation by its id when one is given (else its name): where it is, and whether it's private. */
  info(name: string, id?: string | null): { root: string; sessions: string; manifest: CreationManifest } | null {
    const c = this.find(name, id);
    return c ? { root: c.root, sessions: c.sessions, manifest: c.manifest } : null;
  }

  /** Whether a creation keeps its music private (only a runner on its computer writes into it). */
  isPrivate(name: string, id?: string | null): boolean {
    return this.find(name, id)?.manifest.layout === 'private';
  }

  /** sha256 of a piece's session file as it is now, or null when it has none. */
  pieceSha(name: string, piece: string, id?: string | null): string | null {
    const c = this.find(name, id);
    return c && NAME.test(piece) ? fileSha(pieceFile(c.sessions, piece)) : null;
  }

  /** The same, with that of what the file says apart from when it was sent. */
  pieceShas(name: string, piece: string, id?: string | null): { sha: string; plain: string } | null {
    const c = this.find(name, id);
    const file = c && NAME.test(piece) ? pieceFile(c.sessions, piece) : null;
    const sha = file ? fileSha(file) : null;
    // (worked out only when it isn't the file the song last had: see listedPiece)
    return file && sha
      ? {
          sha,
          get plain() {
            return plainSha(readFileSync(file, 'utf8'));
          },
        }
      : null;
  }

  list() {
    return this.all().map(({ manifest, sessions }) => ({
      ...(manifest.id ? { id: manifest.id } : {}),
      layout: manifest.layout ?? 'public',
      name: manifest.name,
      title: manifest.title,
      exportHelp: manifest.exportHelp ?? null,
      renderHelp: manifest.renderHelp ?? null,
      canRender: Array.isArray(manifest.render?.command) && typeof manifest.render?.output === 'string',
      engine: manifest.engine ?? null,
      pieces: this.pieces(sessions),
    }));
  }

  private pieces(dir: string): Piece[] {
    if (!existsSync(dir)) return [];
    const out: Piece[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.holo.json')) continue;
      try {
        const project = parseProject(JSON.parse(readFileSync(join(dir, f), 'utf8')));
        out.push({
          piece: f.slice(0, -'.holo.json'.length),
          title: project.title,
          modified: statSync(join(dir, f)).mtime.toISOString(),
          tracks: project.tracks.length,
          edited: project.tracks.filter((t) => t.origin?.edited).length,
        });
      } catch {
        // a broken file isn't offered
      }
    }
    return out.sort((a, b) => a.piece.localeCompare(b.piece));
  }

  read(name: string, piece: string, id?: string | null): Project {
    const c = this.find(name, id);
    if (!c || !NAME.test(piece)) throw new Error(`No creation "${name}" or piece "${piece}"`);
    const file = join(c.sessions, `${piece}.holo.json`);
    if (!existsSync(file))
      throw new Error(`${name} has no session for "${piece}" yet: export it from the creation first`);
    return parseProject(JSON.parse(readFileSync(file, 'utf8')));
  }

  /** An experience's folder (a creation that builds its music with a pinned engine), else null. */
  experienceRoot(name: string, id?: string | null): string | null {
    const c = this.find(name, id);
    return c?.manifest.engine ? c.root : null;
  }

  /** Whether a creation exists here and declares a render. */
  renderable(name: string, id?: string | null): { title: string } | null {
    const c = this.find(name, id);
    return c?.manifest.render ? { title: c.manifest.title } : null;
  }

  /** A name for a new piece in a creation: the one asked for, or one from the title not yet taken. */
  freePiece(name: string, title: string, asked?: string, id?: string | null): string {
    const c = this.find(name, id);
    if (!c) throw Object.assign(new Error(`No creation "${name}" in the creations folder`), { statusCode: 404 });
    return freePiece(c.manifest.title, (p) => existsSync(join(c.sessions, `${p}.holo.json`)), title, asked);
  }

  /**
   * Write a session back into its creation (atomically: a renderer never reads half a file), and the
   * song's own audio files beside it (<piece>.audio/), so they travel with the creation.
   */
  write(project: Project, audioDir?: string, id?: string | null): { path: string; sha: string } {
    // (a creation's build has its own pinned engine and packs, and plays its tracks itself: frozen
    // tracks go in live, and their renders stay with the song here)
    const origin = project.origin;
    if (!origin) throw new Error('This song did not come from a creation');
    const c = this.find(origin.creation, id);
    if (!c || !NAME.test(origin.piece)) throw new Error(`No creation "${origin.creation}" here`);
    // a private project's sources are written only on its own computer, by a runner or the terminal
    if (c.manifest.layout === 'private')
      throw Object.assign(new Error(`${c.manifest.title}'s music is private: a runner on its computer sends it`), {
        statusCode: 409,
      });
    const sha = writePiece({
      sessions: c.sessions,
      piece: origin.piece,
      project,
      ...(audioDir ? { audioDir } : {}),
    });
    return { path: `${c.manifest.sessions}/${origin.piece}.holo.json`, sha };
  }

  /**
   * A piece taken out of its creation here: its session, its audio files and (an experience's) the files
   * built from it. Never a private project's: a runner on its computer takes those out. Whether it had one.
   */
  remove(name: string, piece: string, id?: string | null): { path: string; removed: boolean } {
    const c = this.find(name, id);
    if (!c || !NAME.test(piece)) throw Object.assign(new Error(`No creation "${name}" here`), { statusCode: 404 });
    if (c.manifest.layout === 'private')
      throw Object.assign(
        new Error(`${c.manifest.title}'s music is private: a runner on its computer takes its pieces out`),
        { statusCode: 409 },
      );
    // (an experience's built music goes with it, as `holo experience remove` takes it)
    let out: string | null = null;
    if (c.manifest.engine)
      try {
        out = openExperience(c.root).out;
      } catch {
        // its build can't be read: only its sources go
      }
    const removed = removePieceFiles({ sessions: c.sessions, piece, out });
    return { path: `${c.manifest.sessions}/${piece}.holo.json`, removed };
  }

  /** A piece's audio files in its creation (to bring in with it). */
  audioFiles(name: string, piece: string, id?: string | null): string[] {
    const c = this.find(name, id);
    if (!c || !NAME.test(piece)) return [];
    const dir = audioFolder(c.sessions, piece);
    return existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => /^aud_[a-z0-9]+\.[a-z0-9]{2,5}$/.test(f))
          .map((f) => join(dir, f))
      : [];
  }
}
