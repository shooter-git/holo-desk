/**
 * The engine an experience gets from a copy of HO[LO] that isn't a checkout (an installed copy, the
 * studio's Docker image). Such a copy has no git and no rolldown, so it can't pin the engine itself as a
 * checkout does (packages/music/src/pin.ts). The release pins it instead, with that same code at its own
 * commit, and ships the pin in packages/music/shipped/:
 *   holo-music.mjs             the renderer, one file;
 *   LICENSE, NOTICE.md         as a pin has them;
 *   README.md                  as a pin has it, with the Node.js left open (a project is pinned with
 *                              the Node.js that sets it up);
 *   engine.json                what it is: the engine (version, fingerprints, commit and date), the packs
 *                              its lock pins (the catalog), the renderer's sha256, the commit it was
 *                              pinned at and the Node.js that pinned it.
 * `holo init` and `holo update-engine` copy it into a project and pin the packs its songs play from
 * that catalog, as a checkout's pin does: a project set up from an installed release and one set up from
 * a checkout of the same commit hold the same files, byte for byte.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type EngineIdentity,
  engineSource,
  formatPinnedPacks,
  mapsDir,
  type PackLock,
  PackMaps,
  sha256,
  withRequired,
} from '@holo/music';
import { PACKS, type Pin, pinEngine, RENDERER } from '@holo/music/pin';

/** Where a copy of HO[LO] keeps the engine its release pinned, relative to its folder. */
export const SHIPPED_DIR = 'packages/music/shipped';
/** What that engine is. */
export const SHIPPED_FILE = 'engine.json';
/** Stands for the Node.js in the shipped README.md, until a project is pinned with one. */
const NODE_MARK = '{holo:node}';
const FILES = [RENDERER, PACKS, 'LICENSE', 'NOTICE.md', 'README.md'];

export interface ShippedEngine {
  format: 'holo-shipped-engine';
  version: 1;
  /** The engine, as its renderer knows itself. */
  engine: EngineIdentity;
  /** Every pack the engine's lock pins, by id and hash. */
  catalog: Record<string, string>;
  /** The packs repository's commit that catalog is from (where the packs' maps are fetched). */
  packsAt: { repo: string; commit: string };
  /** sha256 of the renderer. */
  sha256: string;
  /** HO[LO]'s commit it was pinned at. */
  commit: string;
  /** The Node.js that pinned it. */
  node: string;
}

/** Whether a folder of HO[LO] is a checkout of its repository (which pins from git). */
export function isCheckout(repo: string): boolean {
  return existsSync(join(repo, '.git'));
}

/**
 * Pin the engine at `ref` of a checkout (its last commit by default) into `dir`, as a release ships it:
 * the engine a project plays no packs with, its Node.js left open, and what it is.
 */
export async function shipEngine(opts: { repo: string; dir: string; ref?: string }): Promise<ShippedEngine> {
  const ref = opts.ref ?? 'HEAD';
  rmSync(opts.dir, { recursive: true, force: true });
  const pin = await pinEngine({ repo: opts.repo, ref, dir: opts.dir, node: NODE_MARK, packs: [] });
  if (!pin.catalog || !pin.packsAt) throw new Error(`The engine at ${ref} is from before packs.lock.json`);
  // a project's own packs.json is made when it's set up, from the catalog
  rmSync(join(opts.dir, PACKS));
  const commit = execFileSync('git', ['-C', opts.repo, 'rev-parse', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
  const shipped: ShippedEngine = {
    format: 'holo-shipped-engine',
    version: 1,
    engine: pin.identity,
    catalog: pin.catalog,
    packsAt: pin.packsAt,
    sha256: pin.sha256,
    commit,
    node: process.versions.node,
  };
  writeFileSync(join(opts.dir, SHIPPED_FILE), `${JSON.stringify(shipped, null, 2)}\n`);
  return shipped;
}

/** The engine this copy of HO[LO] ships, checked: its own engine, and its renderer as it was pinned. */
export function readShipped(repo: string): ShippedEngine {
  const dir = join(repo, SHIPPED_DIR);
  const file = join(dir, SHIPPED_FILE);
  if (!existsSync(file)) {
    throw new Error(
      `This HO[LO] isn't a checkout and has no engine pinned for experiences (${SHIPPED_DIR}): a release's ` +
        `installed copy has one, as do the images CI publishes and those \`pnpm run up\` builds`,
    );
  }
  const shipped = JSON.parse(readFileSync(file, 'utf8')) as ShippedEngine;
  if (shipped.format !== 'holo-shipped-engine' || shipped.version !== 1 || !shipped.catalog || !shipped.packsAt) {
    throw new Error(`${SHIPPED_DIR}/${SHIPPED_FILE} isn't an engine this HO[LO] can read`);
  }
  const renderer = join(dir, RENDERER);
  if (!existsSync(renderer) || sha256(readFileSync(renderer)) !== shipped.sha256) {
    throw new Error(`${SHIPPED_DIR}/${RENDERER} changed since it was pinned: install (or pull) HO[LO] again`);
  }
  if (engineSource(repo) !== shipped.engine.source) {
    throw new Error(
      `The engine in ${SHIPPED_DIR} isn't this HO[LO]'s own (its files changed since): install (or pull) HO[LO] again`,
    );
  }
  return shipped;
}

export interface ShippedPinOptions {
  /** HO[LO]'s folder (with the shipped engine). */
  repo: string;
  /** Where the pin goes (made if needed). */
  dir: string;
  /** The packs to put in packs.json (those the songs play, and what they require): none by default. */
  packs?: string[];
  /** The Node.js the project is pinned with: this one by default. */
  node?: string;
  /** Where packs' maps come from: by default fetched from the packs repository, kept in HO[LO]'s data folder. */
  maps?: PackMaps;
}

/** Pin the engine this copy of HO[LO] ships into `dir`: the same files a checkout's pin of its commit writes. */
export async function pinShipped(opts: ShippedPinOptions): Promise<Pin> {
  const shipped = readShipped(opts.repo);
  const from = join(opts.repo, SHIPPED_DIR);
  const { catalog, packsAt } = shipped;
  // the lock the engine was pinned with, as its catalog has it
  const lock: PackLock = {
    format: 'holo-packs-lock',
    version: 1,
    repo: packsAt.repo,
    commit: packsAt.commit,
    packs: catalog,
  };
  const maps = opts.maps && opts.maps.lock.commit === lock.commit ? opts.maps : new PackMaps(lock, mapsDir(opts.repo));
  const want = [...new Set(opts.packs ?? [])].sort();
  // the packs those require come too
  const ids = await withRequired(want, async (id) => (catalog[id] ? (await maps.get(id)).requires : null));
  const known = ids.filter((id) => catalog[id]).sort();
  const unpinned = ids.filter((id) => !catalog[id]).sort();
  const packs = await Promise.all(known.map((id) => maps.get(id)));
  const packsText = formatPinnedPacks(packs);
  mkdirSync(opts.dir, { recursive: true });
  copyFileSync(join(from, RENDERER), join(opts.dir, RENDERER));
  writeFileSync(join(opts.dir, PACKS), packsText);
  copyFileSync(join(from, 'LICENSE'), join(opts.dir, 'LICENSE'));
  copyFileSync(join(from, 'NOTICE.md'), join(opts.dir, 'NOTICE.md'));
  const readme = readFileSync(join(from, 'README.md'), 'utf8');
  writeFileSync(join(opts.dir, 'README.md'), readme.split(NODE_MARK).join(opts.node ?? process.versions.node));
  return {
    identity: shipped.engine,
    catalog,
    packsAt,
    pinned: packs.map((p) => p.id).sort(),
    unpinned,
    sha256: shipped.sha256,
    packsSha256: sha256(Buffer.from(packsText)),
    files: FILES,
  };
}

/** Pins this copy of HO[LO]'s engine into a folder, with the packs its songs play. */
export type Pinner = (opts: { dir: string; packs: string[] }) => Promise<Pin>;

/**
 * How this copy of HO[LO] pins its engine: a checkout from git (at `ref`, its last commit by default),
 * anything else with the engine its release shipped (and never another: `ref` needs a checkout). Says
 * so before anything is written when it can't.
 */
export function pinnerFor(repo: string, ref?: string): Pinner {
  if (isCheckout(repo)) return ({ dir, packs }) => pinEngine({ repo, dir, packs, ...(ref ? { ref } : {}) });
  if (ref) throw new Error('An installed HO[LO] pins its own release: --ref needs a checkout of HO[LO]');
  readShipped(repo);
  return ({ dir, packs }) => pinShipped({ repo, dir, packs });
}
