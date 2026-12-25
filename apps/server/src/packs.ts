/**
 * Sample packs: each is a folder in the data folder's packs/ with a holo-pack.json describing its
 * instruments (every sample's key and velocity range, true pitch, level and loop) and the sample
 * files under its root.
 */
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import type { KitPad, PackSound, SampleMic } from '@holo/session';
import { Hasher, type HashJob, holds, PackHashes } from './pack-hashes.ts';
import { heldBytes, type SampleLength, sampleLength } from './pack-import.ts';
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
  /** Impulse responses for Convolution Reverb (WAV: 1, 2 or 4 channels), under the root. */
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
  /** Its folder's name here (what its hashes are kept by: a map's id may say anything). */
  folder: string;
  dir: string;
  root: string;
  /** Its folder's size on disk. */
  bytes: number;
  /**
   * Which install of it this is, so a device keeps its files apart from another's (and lets go of
   * those): a pinned pack's by the files its pinned map says (the same through a map brought up to date
   * or its files renamed), a pack of your own's uid, else its map's hash.
   */
  gen: string;
  /** A pack of your own's uid (as its map has it): which pack it is. */
  uid?: string;
  /** A pinned pack's files' sha256 (the pinned map it was installed from), by path. */
  hashes?: Record<string, string>;
  /** Each instrument's stamp, by name: what a page holds of it is let go of only when it changes. */
  stamps: Map<string, string>;
  /** Each space's stamp, by name. */
  spaceStamps: Map<string, string>;
  /** The sha256 known of the files of a pack no pinned map says, by path (what its instruments' maps say). */
  known: Map<string, string>;
  /** Each file it names, by path. */
  files: Set<string>;
  /** Each instrument's files, by its name (as the scan found them: a map needn't look again). */
  instrumentFiles: Map<string, string[]>;
  /** How many times `known` has changed (an instrument's answer made for an earlier one is made again). */
  knownVersion: number;
  /** How long each file is once loaded, by path, as its header says (null: it doesn't), read as it's first asked for. */
  lengths: Map<string, SampleLength | null>;
}

/** A pinned pack's files' sha256 as the map it was installed from has them, and which map that is (null: not known here). */
export type PinnedFiles = (id: string, mapText: string) => { files: Record<string, string>; digest: string } | null;

export interface PacksOptions {
  /** Whether a pack is one HO[LO] pins (packs.lock.json). */
  pinned?: (id: string) => boolean;
  pinnedFiles?: PinnedFiles;
  /** Where the sha256 of files no pinned map says are kept (default: only while this runs). */
  hashes?: PackHashes;
  /** How long after it's made the background starts reading files (the server starting first). */
  hashAfterMs?: number;
  /** The clock files are read by (a test's: files it has just written, read as if a while after). */
  hashClock?: () => number;
}

/** How long files' headers are read for at once: then whatever else is waiting is answered. */
const SLICE_MS = 8;

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Each file a pack's map names, by its path in the pack. */
export function packFileList(pack: Pack): string[] {
  const named = namedFiles(pack);
  return [...new Set([...[...named.instruments.values()].flat(), ...named.spaces.values()])];
}

/** Each file a pack's map names: its instruments' samples (Performance data's too) and its spaces'. */
function namedFiles(pack: Pack): { instruments: Map<string, string[]>; spaces: Map<string, string> } {
  const instruments = new Map<string, string[]>();
  for (const i of pack.instruments)
    instruments.set(i.name, [
      ...new Set([
        ...i.zones.map((z) => z.file),
        ...((i as { performance?: { files?: string[] } }).performance?.files ?? []),
      ]),
    ]);
  const spaces = new Map<string, string>();
  for (const i of pack.impulses ?? []) spaces.set(i.name, i.file);
  return { instruments, spaces };
}

/** An instrument's Performance kind ("sus", "short"…) where its pack measured it, for the list. */
function performanceKind(i: PackInstrument): { performance?: string } {
  const kind = (i as { performance?: { kind?: unknown } }).performance?.kind;
  return typeof kind === 'string' ? { performance: kind } : {};
}

export class Packs {
  private packs = new Map<string, Loaded>();
  /** The same, by folder name. */
  private byFolder = new Map<string, Loaded>();
  /** Files a pack's moves name (pack-renames.ts): a new name checked first, an old one still answered. */
  private readonly moved = new MovedFiles(
    (line) => console.warn(line),
    // (a renamed file's bytes checked off the server's thread, ahead of the background)
    (path) => this.hasher.whole(path),
  );

  private readonly dir: string;
  private readonly pinned: (id: string) => boolean;
  private readonly pinnedFiles: PinnedFiles;
  private readonly store: PackHashes;
  /** Works out the files' sha256 no pinned map says, in the background (and one a request waits for). */
  readonly hasher: Hasher;
  private readonly scanned = new Set<() => void>();
  /** Each instrument's answer (its map, as a device asks for it) as last made, by pack and name. */
  private readonly answers = new Map<string, { version: number; body: Buffer; etag: string; unknown: HashJob[] }>();
  constructor(dir: string, opts: PacksOptions = {}) {
    this.dir = dir;
    this.pinned = opts.pinned ?? (() => false);
    this.pinnedFiles = opts.pinnedFiles ?? (() => null);
    this.store = opts.hashes ?? new PackHashes(null);
    this.hasher = new Hasher(this.store, {
      startAfterMs: opts.hashAfterMs ?? 0,
      ...(opts.hashClock ? { now: opts.hashClock } : {}),
    });
    // (each worked out: its instruments' maps say it from now on)
    this.hasher.onHashed((folder, rel, sha) => {
      const loaded = this.byFolder.get(folder);
      if (loaded && !loaded.hashes && loaded.files.has(rel) && loaded.known.get(rel) !== sha) {
        loaded.known.set(rel, sha);
        loaded.knownVersion++;
      }
    });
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

  /** What's been worked out kept on disk now, and nothing more started (the server is closing). */
  close(): void {
    this.hasher.stop();
    this.store.flush();
  }

  private read(): void {
    this.packs.clear();
    this.byFolder.clear();
    this.answers.clear();
    const present = new Map<string, Set<string>>();
    const later: HashJob[] = [];
    if (existsSync(this.dir))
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
          // each file looked at once (zones share them): its size, and whether it's the one hashed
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
          const named = namedFiles(pack);
          const files = new Set([...[...named.instruments.values()].flat(), ...named.spaces.values()]);
          // a pinned pack's files' sha256 as the pinned map it was installed from says them; any other's as
          // they're known here (worked out in the background: a file not known yet is left out of its map)
          const pinned = this.pinned(pack.id) ? this.pinnedFiles(pack.id, text) : null;
          const known = new Map<string, string>();
          if (!pinned) {
            const kept = this.store.of(entry.name);
            for (const rel of files) {
              const st = stat(rel);
              if (!st) continue;
              const h = kept.get(rel);
              const is = holds(h, st);
              if (is && h) known.set(rel, h.sha);
              // (one known by a copy of it alone is read through again, in the background)
              if (is !== 'strong') later.push({ id: entry.name, rel, path: join(root, rel) });
            }
          }
          // what a page holds of each instrument and space: its map, and its files (their pinned sha256,
          // else their size and write time: another only once a file is written again)
          const sig = (rel: string) => {
            const h = pinned?.files[rel];
            if (h) return h;
            const st = stat(rel);
            return st ? `${st.size}:${st.mtimeMs}` : '-';
          };
          const stamps = new Map<string, string>();
          for (const inst of pack.instruments)
            stamps.set(
              inst.name,
              short(`${JSON.stringify(inst)}\0${(named.instruments.get(inst.name) ?? []).map(sig).join('\0')}`),
            );
          const spaceStamps = new Map<string, string>();
          for (const [name, rel] of named.spaces) spaceStamps.set(name, short(`${rel}\0${sig(rel)}`));
          const uid =
            !this.pinned(pack.id) && typeof pack.uid === 'string' && /^[0-9a-f]{32}$/.test(pack.uid) ? pack.uid : null;
          const gen = pinned
            ? short(`pinned\0${[...new Set(Object.values(pinned.files))].sort().join('\0')}`)
            : (uid ?? short(text));
          present.set(entry.name, files);
          // the whole folder (what removing it frees)
          const loaded: Loaded = {
            pack,
            folder: entry.name,
            dir,
            root,
            bytes: folderBytes(dir),
            gen,
            ...(uid ? { uid } : {}),
            ...(pinned ? { hashes: pinned.files } : {}),
            stamps,
            spaceStamps,
            known,
            files,
            instrumentFiles: named.instruments,
            knownVersion: 0,
            lengths: new Map(),
          };
          this.packs.set(pack.id, loaded);
          this.byFolder.set(entry.name, loaded);
        } catch (err) {
          console.error(`Skipping pack ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    // (the sha256 kept of packs that aren't here any more let go of; the files not known yet worked out)
    this.store.keepOnly(present);
    this.hasher.want(later, 'later');
  }

  /** The packs as the library lists them (nothing waits: a space whose sha256 isn't known yet has none). */
  summaries() {
    return [...this.packs.values()].map(({ pack, bytes, gen, uid, hashes, known, stamps, spaceStamps }) => ({
      id: pack.id,
      name: pack.name,
      // which install of it this is (a device keeps each one's files apart), and which pack of your own
      gen,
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
        // what a page holds of it: let go of when this changes
        stamp: stamps.get(i.name) ?? '',
        // a kit (its pads' page in its window), and a level for each microphone it was recorded with
        ...(i.pads?.length || i.pitched === false ? { kit: true } : {}),
        ...(i.mics?.length ? { mics: i.mics } : {}),
        // it plays through a synth: that synth's window
        ...(i.synth ? { synth: i.synth } : {}),
        // it plays a Performance part too (its kind: "sus" for a sustain): what a Performance track is offered
        ...performanceKind(i),
      })),
      impulses: (pack.impulses ?? []).map((i) => {
        const h = hashes?.[i.file] ?? known.get(i.file);
        return {
          name: i.name,
          title: i.title ?? i.name,
          seconds: i.seconds ?? null,
          stamp: spaceStamps.get(i.name) ?? '',
          // its address, where its sha256 is known
          ...(h ? { h } : {}),
        };
      }),
      ...(pack.description ? { description: pack.description } : {}),
      ...(pack.requires?.length ? { requires: pack.requires } : {}),
      ...(pack.sounds?.length ? { sounds: pack.sounds } : {}),
    }));
  }

  /** An impulse response's path in its pack, as its map names it (only if that's inside the pack's root). */
  impulse(packId: string, name: string): { rel: string } | null {
    const loaded = this.packs.get(packId);
    const found = loaded?.pack.impulses?.find((i) => i.name === name);
    // (its file looked at as it's served: ask)
    return loaded && found && this.within(loaded, found.file) ? { rel: found.file } : null;
  }

  /** Which install of a pack this is, and which pack of your own (as the library lists them). */
  genOf(packId: string): { gen: string; uid?: string } | null {
    const found = this.packs.get(packId);
    if (!found) return null;
    return { gen: found.gen, ...(found.uid ? { uid: found.uid } : {}) };
  }

  /**
   * The address (sha256) of each file an instrument plays, by path, as known now: a pinned map's, else
   * worked out here. Nothing waits: one not known yet is left out (a device fetches it as it is, and keeps
   * nothing of it), and asked for soon, ahead of the rest of the background. Its stamp with it.
   */
  instrumentHashes(packId: string, name: string): { hashes: Record<string, string>; stamp: string } | null {
    const loaded = this.packs.get(packId);
    const files = loaded?.instrumentFiles.get(name);
    if (!loaded || !files) return null;
    const out: Record<string, string> = {};
    const soon: HashJob[] = [];
    for (const f of files) {
      const h = loaded.hashes?.[f] ?? loaded.known.get(f);
      if (h) out[f] = h;
      else if (!loaded.hashes) soon.push({ id: loaded.folder, rel: f, path: join(loaded.root, f) });
    }
    if (soon.length) this.hasher.want(soon, 'soon');
    return { hashes: out, stamp: loaded.stamps.get(name) ?? '' };
  }

  /**
   * A file a device asks for (`h`: by its sha256): null, no such file; else where it is, whether the
   * address isn't the file's now (`refuse`), its bytes' sha256 where known (`said`), and whether they're
   * known to be the address's for good (`forGood`, as nothing has written to the file since). A pinned
   * pack's file isn't read through for it, now or later (the device checks the bytes it gets): its own
   * sha256 is said only where it's known already. Any other's is known (strongly: nothing has
   * written to it since), else read through now, ahead of the background (one a copy of the data folder
   * has, or read just as it changed, is read again as it's served: its map said it as it was known).
   */
  async ask(
    packId: string,
    rel: string,
    h: string | null,
  ): Promise<{ path: string; refuse: boolean; said: string | null; forGood: boolean } | null> {
    const loaded = this.packs.get(packId);
    const named = loaded ? this.within(loaded, rel) : null;
    if (!loaded || !named) return null;
    // (a file the pack's moves name: its new name, or an old one a page still asks for, answered with
    // the file that has its bytes now: pack-renames.ts)
    const moved = await this.moved.file(loaded.dir, loaded.root, rel);
    if (moved === null) return null;
    const path = moved ?? named;
    let st: Stats;
    try {
      st = statSync(path);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    if (h === null) return { path, refuse: false, said: null, forGood: false };
    const kept = this.store.of(loaded.folder).get(rel);
    const is = holds(kept, st);
    const job = { id: loaded.folder, rel, path };
    const pinned = loaded.hashes?.[rel];
    if (pinned) {
      if (h !== pinned) return { path, refuse: true, said: null, forGood: false };
      if (is === 'strong' && kept) return { path, refuse: false, said: kept.sha, forGood: kept.sha === h };
      return { path, refuse: false, said: null, forGood: false };
    }
    let sha = is === 'strong' && kept ? kept.sha : null;
    if (!sha) {
      sha = await this.hasher.one(job);
      if (!sha) return null;
      // (its maps say it now, kept or not: a file just written is kept once it has settled)
      if (loaded.files.has(rel) && loaded.known.get(rel) !== sha) {
        loaded.known.set(rel, sha);
        loaded.knownVersion++;
      }
    }
    return { path, refuse: sha !== h, said: sha, forGood: is === 'strong' && sha === h };
  }

  /**
   * Files an importer wrote and hashed as it did (a song file's packs): kept as it says, each with what its
   * stat says now (`hashes`: sha256 by path in the pack). Read before the scan that lists them.
   */
  record(packId: string, hashes: Iterable<[string, string]>): void {
    const loaded = this.packs.get(packId);
    // (a pack not read yet: an importer makes its folder by its id, one folder right in the packs')
    const folder = loaded?.folder ?? packId;
    if (!loaded && (dirname(resolve(this.dir, folder)) !== resolve(this.dir) || folder.startsWith('.'))) return;
    const root = loaded?.root ?? resolve(this.dir, folder, this.rootOf(folder));
    for (const [rel, sha] of hashes) {
      try {
        const st = statSync(join(root, rel));
        this.store.set(folder, rel, { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, sha });
      } catch {
        // (a file that isn't there: nothing to say of it)
      }
    }
  }

  /** A pack just made here (an import): its files worked out soon, as written (ahead of the rest of the background). */
  hashSoon(packId: string): void {
    const loaded = this.packs.get(packId);
    if (!loaded || loaded.hashes) return;
    const jobs = [...loaded.files]
      .filter((rel) => !loaded.known.has(rel))
      .map((rel) => ({ id: loaded.folder, rel, path: join(loaded.root, rel) }));
    this.hasher.want(jobs, 'soon', true);
  }

  private rootOf(packId: string): string {
    try {
      const map = JSON.parse(readFileSync(join(this.dir, packId, 'holo-pack.json'), 'utf8')) as { root?: string };
      return map.root || 'samples';
    } catch {
      return 'samples';
    }
  }

  /**
   * An instrument's map as a device asks for it (its instrument, its install, its stamp, its files'
   * sha256 where known), and its tag: made once, and again only once a file of its pack's sha256 has
   * come to be known (or the packs are read again). Null: no such instrument.
   */
  instrumentAnswer(packId: string, name: string): { body: Buffer; etag: string } | null {
    const loaded = this.packs.get(packId);
    if (!loaded) return null;
    const key = `${packId}\0${name}`;
    const had = this.answers.get(key);
    if (had && had.version === loaded.knownVersion) {
      // (its files not known yet asked for soon all the same: the background may not have come to them)
      if (had.unknown.length) this.hasher.want(had.unknown, 'soon');
      return had;
    }
    const instrument = this.instrument(packId, name);
    const files = loaded.instrumentFiles.get(name);
    if (!instrument || !files) return null;
    const hashes: Record<string, string> = {};
    const unknown: HashJob[] = [];
    for (const f of files) {
      const h = loaded.hashes?.[f] ?? loaded.known.get(f);
      if (h) hashes[f] = h;
      else if (!loaded.hashes) unknown.push({ id: loaded.folder, rel: f, path: join(loaded.root, f) });
    }
    if (unknown.length) this.hasher.want(unknown, 'soon');
    const held = this.heldOf(loaded, instrument.zones ?? []);
    const body = Buffer.from(
      JSON.stringify({
        ...instrument,
        ...this.genOf(packId),
        stamp: loaded.stamps.get(name) ?? '',
        hashes,
        ...(held ? { held } : {}),
      }),
    );
    const etag = `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 16)}"`;
    const made = { version: loaded.knownVersion, body, etag, unknown };
    this.answers.set(key, made);
    return made;
  }

  /**
   * Whether a pack HO[LO] pins was read without its pinned map (not here yet: the packs' maps are fetched
   * at start), so its files are known only as they're read: the packs are read again once the maps are.
   */
  unmappedPinned(): boolean {
    for (const l of this.packs.values()) if (this.pinned(l.pack.id) && !l.hashes) return true;
    return false;
  }

  /**
   * Whether a map has come since for a pack read without its own: only then is there more to learn by
   * reading the packs again (an install older than every map kept here never finds one).
   */
  mappedSince(): boolean {
    for (const l of this.packs.values()) {
      if (l.hashes || !this.pinned(l.pack.id)) continue;
      try {
        if (this.pinnedFiles(l.pack.id, readFileSync(join(l.dir, 'holo-pack.json'), 'utf8'))) return true;
      } catch {
        // (its folder gone since, or being put in place: whoever does that reads the packs again)
      }
    }
    return false;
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
    // (its instruments' maps say it: made again)
    found.knownVersion++;
  }

  /**
   * What each of an instrument's zones holds in a page's memory once loaded (bytes at its file's own
   * rate, `heldBytes`; null where its header doesn't say): what a phone adds up before it loads a song,
   * so as not to take on more than its browser allows.
   */
  private heldOf(loaded: Loaded, zones: readonly { file: string; start: number; end: number }[]) {
    if (!zones.length) return null;
    return zones.map((z) => {
      const length = this.lengthOf(loaded, z.file);
      return length && heldBytes(length, z.start, z.end);
    });
  }

  /** How long a file is once loaded: read once for an install of the pack (its zones share files). */
  private lengthOf(loaded: Loaded, file: string): SampleLength | null {
    let length = loaded.lengths.get(file);
    if (length === undefined) {
      const path = this.within(loaded, file);
      try {
        length = path ? sampleLength(path) : null;
      } catch {
        // (a file that isn't there)
        length = null;
      }
      loaded.lengths.set(file, length);
    }
    return length;
  }

  /**
   * An instrument's files' headers read ahead of its answer, a little at a time: a large one has thousands,
   * seconds of them on a slow disk, and the server answers whatever's waiting in between. Should the packs
   * be read again meanwhile, the answer reads them itself (quickly: the disk has just been asked for them).
   */
  async prepareHeld(packId: string, name: string): Promise<void> {
    const loaded = this.packs.get(packId);
    if (!loaded) return;
    let until = 0;
    for (const { file } of this.instrument(packId, name)?.zones ?? []) {
      if (loaded.lengths.has(file)) continue;
      if (performance.now() >= until) {
        await this.turn();
        until = performance.now() + SLICE_MS;
      }
      this.lengthOf(loaded, file);
    }
  }

  /** The next free turn of the event loop: one each, so a song's instruments asked for together take turns. */
  private turn(): Promise<void> {
    this.turns = this.turns.then(() => new Promise((ok) => setImmediate(ok)));
    return this.turns;
  }
  private turns: Promise<void> = Promise.resolve();

  instrument(packId: string, name: string) {
    const loaded = this.packs.get(packId);
    const inst = loaded?.pack.instruments.find((i) => i.name === name);
    if (!loaded || !inst) return null;
    return { pack: packId, ...inst };
  }

  private within(loaded: Loaded, rel: string): string | null {
    const path = normalize(join(loaded.root, rel));
    return path.startsWith(loaded.root + sep) ? path : null;
  }

  /** The path of a sample file, only if it really is inside the pack's root (a renamed file's, as its moves say). */
  async file(packId: string, rel: string): Promise<string | null> {
    const loaded = this.packs.get(packId);
    const path = loaded ? this.within(loaded, rel) : null;
    if (!loaded || !path) return null;
    const moved = await this.moved.file(loaded.dir, loaded.root, rel);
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
