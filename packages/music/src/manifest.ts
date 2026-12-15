/**
 * An experience's holo.creation.json: the creation manifest HO[LO] already reads (its name, title
 * and sessions folder), with the engine it builds its music with and how.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EngineIdentity } from './identity.ts';

/** The engine an experience carries, as its manifest records it. */
export interface PinnedEngine extends EngineIdentity {
  /** The Node.js version its music builds with (exactly), so a rebuild is the same on any computer. */
  node: string;
  /** The pinned renderer, relative to the experience's root. */
  file: string;
  /** sha256 of that file. */
  sha256: string;
  /** The pinned sample libraries' maps and checksums, relative to the root. */
  packs: string;
  /** sha256 of that file. */
  packsSha256: string;
  /** Every pack the engine knows (its lock), by id and hash: absent from engines pinned before the lock. */
  catalog?: Record<string, string>;
  /** The packs in that file, by id (the ones the songs play). */
  pinned?: string[];
  /** The packs repository's commit the catalog is from: where a pack a new song plays is fetched. */
  packsAt?: { repo: string; commit: string };
}

export interface BuildSettings {
  /** Where the built songs go, relative to the root. */
  out: string;
  /**
   * "wav": 32-bit float, exactly the engine's numbers; "wav24": 24-bit PCM; "flac24": a FLAC of the
   * very same 24-bit samples (a `.flac` per song, about half the size: lossless, but not every engine
   * or player reads it).
   */
  format: 'wav' | 'wav24' | 'flac24';
  /** Frames a second; each song's own rate (48000 when it has none) unless set. */
  rate?: number;
  /** Seconds after a song's end for its reverb and ringing notes (a loop has its own tail). */
  tail: number;
  /**
   * Where the build keeps what it has built, relative to the root (`<out>/.holo-build.json` when it
   * isn't said): a private project keeps it with its sources, so the folder the game commits holds
   * only the music.
   */
  state?: string;
  /** Write `<piece>.cues.json` beside each song: where its bars, markers and loop are, in seconds and samples. */
  cues?: boolean;
  /** Mark a loop's turn in its WAV (a `smpl` chunk), for game engines that loop a file by its own points (a WAV's alone: not with flac24). */
  loopPoints?: boolean;
  /** Keep a README in the build folder: what the files are, and the credits of the libraries they play. */
  readme?: boolean;
  /**
   * Where a private project keeps the packs of your own its songs play (`.holo/packs` when it isn't
   * said): read from there by the build, never fetched.
   */
  ownPacks?: string;
  /**
   * "stacks": beside each song, its layers: a file for each of its stacks (the stack's tracks together)
   * and for each track in none, `<piece>.<layer>.wav` (or `.flac`), each with the loop applied and without the
   * song's finish, so together they're the mix before it. For a game to bring parts in and out.
   */
  stems?: 'stacks';
}

export interface ExperienceManifest {
  format: 'holo-creation';
  version: 1;
  /** Made once when the project is set up: what tells two projects of the same name apart. */
  id?: string;
  /**
   * "private": the music's sources are in the project's `.holo/` folder, out of its repository (the
   * manifest is there too); "public" (or none): they're kept with the project.
   */
  layout?: 'public' | 'private';
  /** A private project's .holo/ keeps its recordings in Git LFS. */
  lfs?: boolean;
  /** false: nothing in the project's own repository names .holo/ (it's ignored by .git/info/exclude). */
  trace?: boolean;
  /** false: HO[LO] doesn't commit to .holo/ by itself. */
  autoCommit?: boolean;
  /** true: HO[LO] pushes .holo/ to its remote after each commit. */
  autoPush?: boolean;
  name: string;
  title: string;
  /** Folder of the songs (<piece>.holo.json), relative to the root. */
  sessions: string;
  exportHelp?: string;
  renderHelp?: string;
  render?: { command: string[]; env?: Record<string, string>; output: string };
  engine?: PinnedEngine;
  build?: BuildSettings;
}

export const MANIFEST = 'holo.creation.json';

/** The folder a private project keeps its music's sources in, out of its own repository. */
export const PRIVATE_DIR = '.holo';

/**
 * Where a project's manifest is: `.holo/holo.creation.json` for a private project, else
 * `holo.creation.json` at its root; null when there's neither. Both at once is a mistake to say.
 */
export function manifestFile(root: string): string | null {
  const open = join(root, MANIFEST);
  const kept = join(root, PRIVATE_DIR, MANIFEST);
  const isOpen = existsSync(open);
  const isKept = existsSync(kept);
  if (isOpen && isKept)
    throw new Error(
      `${root} has two manifests, ${MANIFEST} and ${PRIVATE_DIR}/${MANIFEST}: keep the one for its layout`,
    );
  return isKept ? kept : isOpen ? open : null;
}

export const DEFAULT_BUILD: BuildSettings = { out: 'music/build', format: 'wav', tail: 4 };

export function readManifest(root: string): ExperienceManifest {
  const file = manifestFile(root);
  if (!file) throw new Error(`No ${MANIFEST} in ${root}: set the project up with \`holo init\``);
  const m = JSON.parse(readFileSync(file, 'utf8')) as ExperienceManifest;
  if (m.format !== 'holo-creation') throw new Error(`${file} isn't a HO[LO] creation manifest`);
  return m;
}

/** Writes the manifest where its layout keeps it. */
export function writeManifest(root: string, m: ExperienceManifest): void {
  const file = m.layout === 'private' ? join(root, PRIVATE_DIR, MANIFEST) : join(root, MANIFEST);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`);
}

/** A creation's name: lower case, digits, - and _ (what the studio accepts). */
export const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A name from a title: "Night Window" → "night-window". */
export function slug(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
      .replace(/-+$/, '') || 'song'
  );
}

/** A title from a name: "night-window" → "Night Window". */
export function titleOf(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(' ');
}
