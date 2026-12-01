/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import type { KitPad, PackSound, SampleMic } from '@holo/session';
import { FileHashes } from './file-hashes.ts';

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
  /** For an instrument that plays through a synth: the synth's source it's for, and whether it's a partial set. */
  source?: number;
  partials?: boolean;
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
  /**
   * A kit's pads, every piece once, in rows of four: the key each plays, what sounds there, and any
   * settings of its own (level, tune, pan, saturator, velocity curve, pitch envelope, filter, one-shot
   * or gated: packages/session/src/kit-pads.ts).
   */
  pads?: KitPad[];
  /** A multi-microphone instrument's microphones: every one's zone for a hit sounds together. */
  mics?: SampleMic[];
  /**
   * A built-in synth it plays through instead of the sampler (one of Prism's sounds), and its patch:
   * its zones are then that synth's samples and partial sets, each for the source it names.
   */
  synth?: string;
  params?: Record<string, number>;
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
  /** Which pack of your own it is, wherever a song file takes it (one imported before there were uids has none). */
  uid?: string;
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

interface Loaded {
  pack: Pack;
  dir: string;
  root: string;
  /** Its folder's size on disk. */
  bytes: number;
  /** What a page holds of it (its map, which pinned files): another when either is. */
  stamp: string;
  /** A pack of your own's uid (as its map has it): which pack it is, so a device lets go of another's files. */
  uid?: string;
  /** A pinned pack's files' sha256 (the pinned map it was installed from), by path. */
  hashes?: Record<string, string>;
}

/** A pinned pack's files' sha256 as the map it was installed from has them, and which map that is (null: not known here). */
export type PinnedFiles = (id: string, mapText: string) => { files: Record<string, string>; digest: string } | null;

export interface PacksOptions {
  /** Whether a pack is one HO[LO] pins (packs.lock.json). */
  pinned?: (id: string) => boolean;
  pinnedFiles?: PinnedFiles;
  /** Where the sha256 of files no pinned map says are kept (default: only while this runs). */
  fileHashes?: FileHashes;
}

export class Packs {
  private packs = new Map<string, Loaded>();

  private readonly dir: string;
  private readonly pinned: (id: string) => boolean;
  private readonly pinnedFiles: PinnedFiles;
  private readonly fileHashes: FileHashes;
  private readonly scanned = new Set<() => void>();
  constructor(dir: string, opts: PacksOptions = {}) {
    this.dir = dir;
    this.pinned = opts.pinned ?? (() => false);
    this.pinnedFiles = opts.pinnedFiles ?? (() => null);
    this.fileHashes = opts.fileHashes ?? new FileHashes(null);
    this.scan();
  }

  /** Called after each scan (an open studio is told its packs may have changed). */
  onScan(fn: () => void): () => void {
    this.scanned.add(fn);
    return () => this.scanned.delete(fn);
  }

  /** The packs read again from their folders (then whoever asked is told). */
  scan(): void {
    this.read();
    for (const fn of this.scanned) fn();
  }

  private read(): void {
    this.packs.clear();
    if (!existsSync(this.dir)) return;
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      // (a folder being put in place, or left by one that was cut short, isn't a pack)
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(this.dir, entry.name);
      const file = join(dir, 'holo-pack.json');
      if (!existsSync(file)) continue;
      try {
        const text = readFileSync(file, 'utf8');
        const pack = JSON.parse(text) as Pack;
        // a palette may have no instruments of its own
        pack.instruments ??= [];
        const root = resolve(dir, pack.root || 'samples');
        // each file looked at once (zones share them), for its size
        const stats = new Map<string, Stats | null>();
        const stat = (rel: string): Stats | null => {
          let st = stats.get(rel);
          if (st === undefined) {
            try {
              st = statSync(join(root, rel));
            } catch {
              // a missing file shows up when it's loaded
              st = null;
            }
            stats.set(rel, st);
          }
          return st;
        };
        // a pack's size on disk, per instrument, for the library to show
        for (const inst of pack.instruments) {
          let bytes = 0;
          for (const z of inst.zones) bytes += stat(z.file)?.size ?? 0;
          inst.size = Math.round((bytes / 1048576) * 10) / 10;
        }
        // a pinned pack's files' sha256 as the pinned map it was installed from says them (any other's are
        // worked out as they're asked for: fileHash)
        const pinned = this.pinned(pack.id) ? this.pinnedFiles(pack.id, text) : null;
        const uid =
          !this.pinned(pack.id) && typeof pack.uid === 'string' && /^[0-9a-f]{32}$/.test(pack.uid) ? pack.uid : null;
        const stamp = createHash('sha256')
          .update(`${text}\0${pinned?.digest ?? ''}`)
          .digest('hex')
          .slice(0, 16);
        // the whole folder (what removing it frees)
        this.packs.set(pack.id, {
          pack,
          dir,
          root,
          bytes: folderBytes(dir),
          stamp,
          ...(uid ? { uid } : {}),
          ...(pinned ? { hashes: pinned.files } : {}),
        });
      } catch (err) {
        console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // (the sha256 kept of the files of packs that aren't here any more let go of)
    this.fileHashes.keepOnly([...this.packs.values()].map((l) => l.root + sep));
  }

  /** The packs as the library lists them; `spaces`: each space's sha256 worked out (impulseHashes), by pack and file. */
  summaries(spaces: ReadonlyMap<string, string> = new Map()) {
    return [...this.packs.values()].map(({ pack, root, bytes, stamp, uid, hashes }) => ({
      id: pack.id,
      name: pack.name,
      // what a page holds of it (its files are asked for by their sha256, as the instruments' maps say),
      // and which pack of your own it is
      stamp,
      ...(uid ? { uid } : {}),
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
        // it plays through a synth: that synth's window
        ...(i.synth ? { synth: i.synth } : {}),
      })),
      impulses: (pack.impulses ?? []).map((i) => ({
        name: i.name,
        title: i.title ?? i.name,
        seconds: i.seconds ?? null,
        // its address (a pinned map's, else worked out from its bytes)
        ...this.knownHash(root, hashes, i.file, spaces.get(`${pack.id}\0${i.file}`)),
      })),
      ...(pack.description ? { description: pack.description } : {}),
      ...(pack.requires?.length ? { requires: pack.requires } : {}),
      ...(pack.sounds?.length ? { sounds: pack.sounds } : {}),
    }));
  }

  /** An impulse response's file (its path, only if it's inside the pack's root, and its path in the pack). */
  impulse(packId: string, name: string): { path: string; rel: string } | null {
    const found = this.packs.get(packId)?.pack.impulses?.find((i) => i.name === name);
    const path = found ? this.file(packId, found.file) : null;
    return found && path ? { path, rel: found.file } : null;
  }

  /** What a page holds of a pack, and which pack of your own it is (as the library lists them). */
  stampOf(packId: string): { stamp: string; uid?: string } | null {
    const found = this.packs.get(packId);
    if (!found) return null;
    return { stamp: found.stamp, ...(found.uid ? { uid: found.uid } : {}) };
  }

  /** A file's sha256 as a pinned map says it, else as it's known already (`{}`: not known yet). */
  private knownHash(
    root: string,
    hashes: Record<string, string> | undefined,
    rel: string,
    found: string | undefined,
  ): { h?: string } {
    const h = hashes?.[rel] ?? found ?? this.fileHashes.known(join(root, rel));
    return h ? { h } : {};
  }

  /**
   * A pack's file's address: its sha256 as the pinned map it was installed from says it, else (a pack of
   * your own, or one installed before its map was pinned) as its bytes are, worked out the first time
   * and kept while the file stays the one it was (null: no such file).
   */
  async fileHash(packId: string, rel: string): Promise<string | null> {
    const pinned = this.packs.get(packId)?.hashes?.[rel];
    if (pinned) return pinned;
    const path = this.file(packId, rel);
    return path ? this.fileHashes.of(path) : null;
  }

  /** A file's sha256 as its bytes are now (a pinned file's, checked against its pinned one before it's kept for good). */
  contentHash(path: string): Promise<string> {
    return this.fileHashes.of(path);
  }

  /** The address (sha256) of each file an instrument plays, by path (a file that can't be read has none). */
  async instrumentHashes(packId: string, name: string): Promise<Record<string, string> | null> {
    const loaded = this.packs.get(packId);
    const inst = loaded?.pack.instruments.find((i) => i.name === name);
    if (!loaded || !inst) return null;
    const files = [
      ...new Set([
        ...inst.zones.map((z) => z.file),
        ...((inst as { performance?: { files?: string[] } }).performance?.files ?? []),
      ]),
    ];
    const got = await Promise.all(files.map((f) => this.fileHash(packId, f).catch(() => null)));
    // (in the files' order, however they came: the same map, the same tag)
    const out: Record<string, string> = {};
    files.forEach((f, i) => {
      const h = got[i];
      if (h) out[f] = h;
    });
    return out;
  }

  /** The sha256 of every space no pinned map says, by pack and file (small files, read once each while they stay). */
  async impulseHashes(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const all: Promise<unknown>[] = [];
    for (const [id, loaded] of this.packs)
      for (const i of loaded.pack.impulses ?? [])
        if (!loaded.hashes?.[i.file])
          all.push(
            this.fileHash(id, i.file).then(
              (h) => h && out.set(`${id}\0${i.file}`, h),
              () => null,
            ),
          );
    await Promise.all(all);
    return out;
  }

  /** The packs as the library lists them, each space with its address. */
  async listed() {
    return this.summaries(await this.impulseHashes());
  }

  /** An installed pack as it's kept: its map, its folder and its samples' folder (null: none of that id). */
  loaded(packId: string): { pack: Pack; dir: string; root: string } | null {
    const found = this.packs.get(packId);
    return found ? { pack: found.pack, dir: found.dir, root: found.root } : null;
  }

  /** The uids the packs here have (which pack each is, wherever a song file takes it), and whose each is. */
  uids(): Map<string, string> {
    const out = new Map<string, string>();
    for (const { pack } of this.packs.values()) if (typeof pack.uid === 'string') out.set(pack.uid, pack.id);
    return out;
  }

  /** A uid written into a pack's map since it was read: the library knows it too (and lists it). */
  keptUid(packId: string, uid: string): void {
    const found = this.packs.get(packId);
    if (!found) return;
    found.pack.uid = uid;
    if (!this.pinned(packId) && /^[0-9a-f]{32}$/.test(uid)) found.uid = uid;
  }

  instrument(packId: string, name: string) {
    const loaded = this.packs.get(packId);
    const inst = loaded?.pack.instruments.find((i) => i.name === name);
    if (!loaded || !inst) return null;
    return { pack: packId, ...inst };
  }

  /** The path of a sample file, only if it really is inside the pack's root. */
  file(packId: string, rel: string): string | null {
    const loaded = this.packs.get(packId);
    if (!loaded) return null;
    const path = normalize(join(loaded.root, rel));
    if (!path.startsWith(loaded.root + sep)) return null;
    return existsSync(path) && statSync(path).isFile() ? path : null;
  }
}

/** The bytes a folder's files take (each file once, however many links it has here). */
export function folderBytes(dir: string): number {
  const seen = new Set<string>();
  let total = 0;
  const walk = (d: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(d, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) {
        const st = statSync(path);
        const key = `${st.dev}:${st.ino}`;
        if (seen.has(key)) continue;
        seen.add(key);
        total += st.size;
      }
    }
  };
  walk(dir);
  return total;
}
