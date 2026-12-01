/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import type { KitPad, PackSound, SampleMic } from '@holo/session';
import { MovedFiles } from './pack-renames.ts';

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
}

export class Packs {
  private packs = new Map<string, Loaded>();
  /** Files a pack's moves name (pack-renames.ts): a new name checked first, an old one still answered. */
  private readonly moved = new MovedFiles((line) => console.warn(line));

  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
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
        // a pack's size on disk, per instrument, for the library to show
        for (const inst of pack.instruments) {
          let bytes = 0;
          for (const z of inst.zones) {
            try {
              bytes += statSync(join(root, z.file)).size;
            } catch {
              // a missing file shows up when it's loaded
            }
          }
          inst.size = Math.round((bytes / 1048576) * 10) / 10;
        }
        // the whole folder (what removing it frees)
        this.packs.set(pack.id, { pack, dir, root, bytes: folderBytes(dir) });
      } catch (err) {
        console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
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

  /** A uid written into a pack's map since it was read: the library knows it too. */
  keptUid(packId: string, uid: string): void {
    const found = this.packs.get(packId);
    if (found) found.pack.uid = uid;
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
    const moved = this.moved.file(loaded.dir, loaded.root, rel);
    if (moved !== undefined) return moved;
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
