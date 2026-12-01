/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import type { KitPad, PackSound, SampleMic } from '@holo/session';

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
  /** What a page holds of it (its map, which install, which pinned files): another when any of it is. */
  stamp: string;
  /**
   * Which install of it this is, for a pack whose files aren't known by their sha256: a pack of your
   * own's uid, else (one HO[LO] pins, installed before its map was pinned) its map's hash.
   */
  v?: string;
  /** A pinned pack's files' sha256 (the pinned map it was installed from), by path. */
  hashes?: Record<string, string>;
}

/** A pinned pack's files' sha256 as the map it was installed from has them, and which map that is (null: not known here). */
export type PinnedFiles = (id: string, mapText: string) => { files: Record<string, string>; digest: string } | null;

export interface PacksOptions {
  /** Whether a pack is one HO[LO] pins (packs.lock.json). */
  pinned?: (id: string) => boolean;
  pinnedFiles?: PinnedFiles;
  /**
   * A uid for a pack of your own that has none (written into its own map), or null where it can't be:
   * which pack it is, so which pack a device keeps the files of. Without one, its map's hash says it.
   */
  ownUid?: (id: string, dir: string) => string | null;
}

export class Packs {
  private packs = new Map<string, Loaded>();

  private readonly dir: string;
  private readonly pinned: (id: string) => boolean;
  private readonly pinnedFiles: PinnedFiles;
  private readonly ownUid: (id: string, dir: string) => string | null;
  private readonly scanned = new Set<() => void>();
  constructor(dir: string, opts: PacksOptions = {}) {
    this.dir = dir;
    this.pinned = opts.pinned ?? (() => false);
    this.pinnedFiles = opts.pinnedFiles ?? (() => null);
    this.ownUid = opts.ownUid ?? (() => null);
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
        let text = readFileSync(file, 'utf8');
        let pack = JSON.parse(text) as Pack;
        // a pack of your own without a uid: one made for it (which pack it is, wherever it goes), its map read again
        if (!this.pinned(pack.id) && typeof pack.uid !== 'string' && this.ownUid(pack.id, dir)) {
          text = readFileSync(file, 'utf8');
          pack = JSON.parse(text) as Pack;
        }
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
        // which files these are: a pinned pack's by their pinned sha256 (the map it was installed from), a
        // pack of your own's by its uid, any other (or one whose uid couldn't be written) by its map's hash
        const pinned = this.pinned(pack.id) ? this.pinnedFiles(pack.id, text) : null;
        const uid = typeof pack.uid === 'string' && /^[0-9a-f]{32}$/.test(pack.uid) ? pack.uid : null;
        const v = pinned
          ? undefined
          : !this.pinned(pack.id) && uid
            ? uid
            : createHash('sha256').update(text).digest('hex').slice(0, 16);
        const stamp = createHash('sha256')
          .update(`${text}\0${v ?? ''}\0${pinned?.digest ?? ''}`)
          .digest('hex')
          .slice(0, 16);
        // the whole folder (what removing it frees)
        this.packs.set(pack.id, {
          pack,
          dir,
          root,
          bytes: folderBytes(dir),
          stamp,
          ...(v ? { v } : {}),
          ...(pinned ? { hashes: pinned.files } : {}),
        });
      } catch (err) {
        console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  summaries() {
    return [...this.packs.values()].map(({ pack, bytes, stamp, v, hashes }) => ({
      id: pack.id,
      name: pack.name,
      // what a page holds of it, and how its files are asked for: a pinned pack's by their sha256 (their
      // addresses in the instruments' maps), any other's by which install it is (`v`)
      stamp,
      ...(v ? { v } : {}),
      ...(hashes ? { hashed: true } : {}),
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
        ...(hashes?.[i.file] ? { h: hashes[i.file] } : {}),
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

  /** What a page holds of a pack, and how its files are asked for (as the library lists them). */
  stampOf(packId: string): { stamp: string; v?: string; hashed?: boolean } | null {
    const found = this.packs.get(packId);
    if (!found) return null;
    return { stamp: found.stamp, ...(found.v ? { v: found.v } : {}), ...(found.hashes ? { hashed: true } : {}) };
  }

  /** A pinned pack's file's sha256 (null: its files aren't known by their hashes, or not this one). */
  hashOf(packId: string, rel: string): string | null {
    return this.packs.get(packId)?.hashes?.[rel] ?? null;
  }

  /** The sha256 of each file an instrument plays (a pinned pack's), by path: its files' addresses. */
  instrumentHashes(packId: string, name: string): Record<string, string> | null {
    const loaded = this.packs.get(packId);
    const inst = loaded?.pack.instruments.find((i) => i.name === name);
    if (!loaded?.hashes || !inst) return null;
    const out: Record<string, string> = {};
    const files = [
      ...inst.zones.map((z) => z.file),
      ...((inst as { performance?: { files?: string[] } }).performance?.files ?? []),
    ];
    for (const f of files) {
      const h = loaded.hashes[f];
      if (h) out[f] = h;
    }
    return out;
  }

  /** An installed pack as it's kept: its map, its folder and its samples' folder (null: none of that id). */
  loaded(packId: string): { pack: Pack; dir: string; root: string } | null {
    const found = this.packs.get(packId);
    return found ? { pack: found.pack, dir: found.dir, root: found.root } : null;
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
