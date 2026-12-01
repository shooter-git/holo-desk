/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { type PackManifest, packPaths } from '@holo/music';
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
  /** Which install of it this is (packStamp). */
  stamp: string;
  /** One HO[LO] pins (packs.lock.json), not one of your own. */
  pinned: boolean;
}

/**
 * Which install of a pack this is, as a device keeps its files (by their address): the same while the
 * pack is, another once a pack of that id is installed again with other files. A pack of your own with
 * a uid: its uid (a pack's files never change under it: a song file only ever adds files to one).
 * Otherwise its source (where its files came from) and every file it names, each with its size, the
 * time it was last written and its inode, hashed: a file written again, or by another install, is
 * another file then (even within one tick of a coarse clock), while a restart, an update's new map for
 * the same files, or samples linked again from the same source, leave them as they were. (Not the
 * folder's birth time and inode: Docker's file systems may have no birth time, and a removed folder's
 * inode is soon another's.) `stat`: a file's, by its path in the pack.
 */
export function packStamp(pack: Pack, stat: (rel: string) => Stats | null): string {
  if (pack.uid && /^[0-9a-f]{32}$/.test(pack.uid)) return pack.uid.slice(0, 16);
  const hash = createHash('sha256').update(JSON.stringify(pack.source ?? null));
  for (const rel of packPaths(pack as unknown as PackManifest)) {
    const st = stat(rel);
    hash.update(`\n${rel}\0${st ? `${st.size}\0${st.mtimeMs}\0${st.ino}` : '-'}`);
  }
  return hash.digest('hex').slice(0, 16);
}

export class Packs {
  private packs = new Map<string, Loaded>();

  private readonly dir: string;
  private readonly pinned: (id: string) => boolean;
  /** `pinned`: whether a pack is one HO[LO] pins (its files' addresses then carry no stamp). */
  constructor(dir: string, pinned: (id: string) => boolean = () => false) {
    this.dir = dir;
    this.pinned = pinned;
    this.scan();
  }

  scan(): void {
    this.packs.clear();
    if (!existsSync(this.dir)) return;
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      // (a folder being put in place, or left by one that was cut short, isn't a pack)
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(this.dir, entry.name);
      const file = join(dir, 'holo-pack.json');
      if (!existsSync(file)) continue;
      try {
        const pack = JSON.parse(readFileSync(file, 'utf8')) as Pack;
        // a palette may have no instruments of its own
        pack.instruments ??= [];
        const root = resolve(dir, pack.root || 'samples');
        // each file looked at once (zones share them), for its size and for the pack's stamp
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
        // the whole folder (what removing it frees)
        this.packs.set(pack.id, {
          pack,
          dir,
          root,
          bytes: folderBytes(dir),
          stamp: packStamp(pack, stat),
          pinned: this.pinned(pack.id),
        });
      } catch (err) {
        console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  summaries() {
    return [...this.packs.values()].map(({ pack, bytes, stamp, pinned }) => ({
      id: pack.id,
      name: pack.name,
      // which install of it this is: a device's kept files of another are let go; a pack of your own's
      // files' addresses carry it (`?v=`), a pinned pack's stay as they are (its files are checked)
      stamp,
      ...(pinned ? {} : { v: stamp }),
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
      })),
      ...(pack.description ? { description: pack.description } : {}),
      ...(pack.requires?.length ? { requires: pack.requires } : {}),
      ...(pack.sounds?.length ? { sounds: pack.sounds } : {}),
    }));
  }

  /** The path of an impulse response file, only if it's inside the pack's root. */
  impulse(packId: string, name: string): string | null {
    const found = this.packs.get(packId)?.pack.impulses?.find((i) => i.name === name);
    return found ? this.file(packId, found.file) : null;
  }

  /** Which install of a pack this is, and what its files' addresses carry (`v`: none for a pinned pack). */
  stampOf(packId: string): { stamp: string; v?: string } | null {
    const found = this.packs.get(packId);
    return found ? { stamp: found.stamp, ...(found.pinned ? {} : { v: found.stamp }) } : null;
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
