/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { PackSound, SampleMic } from '@holo/session';

export interface Zone {
  file: string;
  root: number;
  lo: number;
  hi: number;
  lovel: number;
  hivel: number;
  gain: number;
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  rate: number;
  rr: number;
  group?: number;
  offBy?: number;
  trigger?: 'release' | 'pedalDown' | 'pedalUp';
  part?: number;
  decay?: number;
  release?: number;
  fadeOut?: number;
  /** The microphone it was recorded with (one of its instrument's `mics`), and where it sits if mono. */
  mic?: string;
  pan?: number;
}

export interface PackInstrument {
  name: string;
  title: string;
  category: string;
  pitched?: boolean;
  release: number;
  attack: number;
  oneShot: boolean;
  velocityRange: number;
  /** How it plays (see the engine's SamplerSpec): notes at once, a key's own limit, a choke's fade. */
  polyphony?: number;
  notePolyphony?: number;
  offTime?: number;
  /** Keys from this one up have no dampers: letting them go doesn't stop them (a piano's top strings). */
  undamped?: number;
  zones: Zone[];
  /** A kit's pads, every piece once, in rows of four: the key each plays and what sounds there. */
  pads?: { key: number; name: string }[];
  /** A multi-microphone instrument's microphones: every one's zone for a hit sounds together. */
  mics?: SampleMic[];
  size?: number;
}

export type PackSource =
  | { kind: 'git'; url: string; branch?: string; commit?: string }
  /** Notes cut out of published downloads (the recipe is in the pack's manifest). */
  | { kind: 'cut'; note?: string }
  /** Files decoded from a published archive (which one, and what's taken from it, is in the manifest). */
  | { kind: 'archive'; note?: string }
  /** Files made from published recordings: mixed, trimmed and faded (the recipe is in the manifest). */
  | { kind: 'mix'; note?: string }
  | { kind: 'local'; note?: string }
  | { kind: 'imported'; from: string }
  /** No files at all: a palette, whose sounds play the packs it requires and the built-in synths. */
  | { kind: 'none'; note?: string };

export interface Pack {
  id: string;
  name: string;
  license: string;
  credit: string;
  source: PackSource;
  /** Folder of the sample files, relative to the pack's folder. */
  root: string;
  instruments: PackInstrument[];
  /** Impulse responses for Space Designer (WAV: 1, 2 or 4 channels), under the root. */
  impulses?: { name: string; title?: string; file: string; seconds?: number }[];
  /** What it is, in a line (a palette's). */
  description?: string;
  /** Other packs its sounds play. */
  requires?: string[];
  /** Ready-made sounds (a palette's): an instrument with its effects, room and level. */
  sounds?: PackSound[];
}

export interface CachedPayload {
  json: string;
  etag: string;
}

interface Loaded {
  pack: Pack;
  dir: string;
  root: string;
  /** Its folder's size on disk. */
  bytes: number;
  /** Relative POSIX paths of every file inside `root`, for O(1) lookup with zero syscalls. */
  files: Set<string>;
  /** Instruments keyed by name, for O(1) lookup. */
  instruments: Map<string, PackInstrument>;
  /** Pre-serialized JSON + weak ETag per instrument name. */
  instrumentPayloads: Map<string, CachedPayload>;
}

interface WalkResult {
  bytes: number;
  fileSizes: Map<string, number>;
  files: Set<string>;
}

function makePayload(value: unknown): CachedPayload {
  const json = JSON.stringify(value);
  const etag = `W/"${createHash('sha256').update(json).digest('base64url').slice(0, 16)}"`;
  return { json, etag };
}

function pathPrefix(dir: string): string {
  return dir.endsWith(sep) ? dir : dir + sep;
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(pathPrefix(dir));
}

function walkDirSync(dir: string, root: string | null): WalkResult {
  const seen = new Set<string>();
  const fileSizes = new Map<string, number>();
  const files = new Set<string>();
  const rootPrefix = root ? pathPrefix(root) : null;
  let bytes = 0;

  const recordFile = (absPath: string, size: number, dev: number, ino: number, countBytes: boolean) => {
    fileSizes.set(absPath, size);
    if (rootPrefix && absPath.startsWith(rootPrefix)) {
      files.add(absPath.slice(rootPrefix.length).split(sep).join('/'));
    }
    if (countBytes) {
      const key = `${dev}:${ino}`;
      if (!seen.has(key)) {
        seen.add(key);
        bytes += size;
      }
    }
  };

  const walk = (d: string, countBytes: boolean) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(d, e.name);
      if (e.isDirectory()) {
        walk(path, countBytes);
      } else if (e.isFile()) {
        try {
          const st = statSync(path);
          recordFile(path, st.size, st.dev, st.ino, countBytes);
        } catch {
          // disappeared during scan
        }
      } else if (e.isSymbolicLink()) {
        try {
          const st = statSync(path);
          if (st.isFile()) recordFile(path, st.size, st.dev, st.ino, false);
        } catch {
          // broken symlink
        }
      }
    }
  };

  walk(dir, true);
  if (root && !isInside(root, dir)) walk(root, false);
  return { bytes, fileSizes, files };
}

async function walkDirAsync(dir: string, root: string | null): Promise<WalkResult> {
  const seen = new Set<string>();
  const fileSizes = new Map<string, number>();
  const files = new Set<string>();
  const rootPrefix = root ? pathPrefix(root) : null;
  let bytes = 0;

  const recordFile = (absPath: string, size: number, dev: number, ino: number, countBytes: boolean) => {
    fileSizes.set(absPath, size);
    if (rootPrefix && absPath.startsWith(rootPrefix)) {
      files.add(absPath.slice(rootPrefix.length).split(sep).join('/'));
    }
    if (countBytes) {
      const key = `${dev}:${ino}`;
      if (!seen.has(key)) {
        seen.add(key);
        bytes += size;
      }
    }
  };

  const walk = async (d: string, countBytes: boolean): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(d, e.name);
      if (e.isDirectory()) {
        await walk(path, countBytes);
      } else if (e.isFile()) {
        try {
          const st = await stat(path);
          recordFile(path, st.size, st.dev, st.ino, countBytes);
        } catch {
          // disappeared during scan
        }
      } else if (e.isSymbolicLink()) {
        try {
          const st = await stat(path);
          if (st.isFile()) recordFile(path, st.size, st.dev, st.ino, false);
        } catch {
          // broken symlink
        }
      }
    }
  };

  await walk(dir, true);
  if (root && !isInside(root, dir)) await walk(root, false);
  return { bytes, fileSizes, files };
}

function buildLoaded(pack: Pack, dir: string, root: string, walked: WalkResult): Loaded {
  // a palette may have no instruments of its own
  pack.instruments ??= [];
  const instruments = new Map<string, PackInstrument>();
  const instrumentPayloads = new Map<string, CachedPayload>();
  // a pack's size on disk, per instrument, deduplicated across shared zones
  for (const inst of pack.instruments) {
    const counted = new Set<string>();
    let bytes = 0;
    for (const z of inst.zones) {
      const abs = resolve(root, z.file.replace(/\\/g, '/'));
      if (counted.has(abs)) continue;
      counted.add(abs);
      const size = walked.fileSizes.get(abs);
      if (size !== undefined) bytes += size;
    }
    inst.size = Math.round((bytes / 1048576) * 10) / 10;
    instruments.set(inst.name, inst);
    instrumentPayloads.set(inst.name, makePayload({ pack: pack.id, ...inst }));
  }
  return {
    pack,
    dir,
    root,
    bytes: walked.bytes,
    files: walked.files,
    instruments,
    instrumentPayloads,
  };
}

export class Packs {
  private packs = new Map<string, Loaded>();
  private cachedSummaries: CachedPayload = makePayload([]);

  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    this.scan();
  }

  scan(): void {
    const next = new Map<string, Loaded>();
    if (existsSync(this.dir)) {
      for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = resolve(this.dir, entry.name);
        const file = join(dir, 'holo-pack.json');
        if (!existsSync(file)) continue;
        try {
          const pack = JSON.parse(readFileSync(file, 'utf8')) as Pack;
          const root = resolve(dir, pack.root || 'samples');
          const walked = walkDirSync(dir, root);
          next.set(pack.id, buildLoaded(pack, dir, root, walked));
        } catch (err) {
          console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    this.packs = next;
    this.cachedSummaries = makePayload(this.summaries());
  }

  /** Non-blocking rescan using fs.promises; swaps the catalog atomically once ready. */
  async scanAsync(): Promise<void> {
    const next = new Map<string, Loaded>();
    let entries: Dirent[];
    try {
      entries = await readdir(this.dir, { withFileTypes: true });
    } catch {
      this.packs = next;
      this.cachedSummaries = makePayload([]);
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = resolve(this.dir, entry.name);
      const file = join(dir, 'holo-pack.json');
      let raw: string;
      try {
        raw = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      try {
        const pack = JSON.parse(raw) as Pack;
        const root = resolve(dir, pack.root || 'samples');
        const walked = await walkDirAsync(dir, root);
        next.set(pack.id, buildLoaded(pack, dir, root, walked));
      } catch (err) {
        console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.packs = next;
    this.cachedSummaries = makePayload(this.summaries());
  }

  summaries() {
    return [...this.packs.values()].map(({ pack, bytes }) => ({
      id: pack.id,
      name: pack.name,
      license: pack.license,
      credit: pack.credit,
      // what kind of pack it is (yours, or one HO[LO] pins): its recipe, a large map for a kit kept on
      // many microphones, stays here
      source: { kind: pack.source.kind },
      bytes,
      instruments: pack.instruments.map((i) => ({
        name: i.name,
        title: i.title,
        category: i.category,
        zones: i.zones.length,
        size: i.size ?? 0,
        // its knobs' window: a kit's tune and decay, and a level for each microphone
        ...(i.pads?.length || i.pitched === false ? { kit: true } : {}),
        ...(i.mics?.length ? { mics: i.mics } : {}),
      })),
      impulses: (pack.impulses ?? []).map((i) => ({
        name: i.name,
        title: i.title ?? i.name,
        seconds: i.seconds ?? null,
      })),
      ...(pack.description ? { description: pack.description } : {}),
      ...(pack.requires?.length ? { requires: pack.requires } : {}),
      ...(pack.sounds?.length ? { sounds: pack.sounds } : {}),
    }));
  }

  /** Pre-serialized JSON and weak ETag for GET /api/packs, invalidated on scan(). */
  summariesPayload(): CachedPayload {
    return this.cachedSummaries;
  }

  /** The path of an impulse response file, only if it's inside the pack's root. */
  impulse(packId: string, name: string): string | null {
    const found = this.packs.get(packId)?.pack.impulses?.find((i) => i.name === name);
    return found ? this.file(packId, found.file) : null;
  }

  instrument(packId: string, name: string) {
    const loaded = this.packs.get(packId);
    const inst = loaded?.instruments.get(name);
    if (!loaded || !inst) return null;
    return { pack: packId, ...inst };
  }

  /** Pre-serialized JSON and weak ETag for GET /api/packs/:pack/instruments/:name. */
  instrumentPayload(packId: string, name: string): CachedPayload | null {
    return this.packs.get(packId)?.instrumentPayloads.get(name) ?? null;
  }

  /** The path of a sample file, validated in O(1) against the scanned file set with zero syscalls. */
  file(packId: string, rel: string): string | null {
    const loaded = this.packs.get(packId);
    if (!loaded || !rel) return null;
    const path = resolve(loaded.root, rel.replace(/\\/g, '/'));
    const prefix = pathPrefix(loaded.root);
    if (!path.startsWith(prefix)) return null;
    const key = path.slice(prefix.length).split(sep).join('/');
    return loaded.files.has(key) ? path : null;
  }
}

/** The bytes a folder's files take (each file once, however many links it has here). */
export function folderBytes(dir: string): number {
  return walkDirSync(resolve(dir), null).bytes;
}
