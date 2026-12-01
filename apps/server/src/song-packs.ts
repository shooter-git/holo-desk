/**
 * The packs of your own a song file carries (song-file.ts): those you imported yourself (the Library's
 * Import a sample pack, `pnpm packs import`: SFZ, EXS, folders), which no other computer can install.
 * HO[LO]'s own packs (packs.lock.json) never go in: the studio offers to install those.
 *
 * Only what the song plays goes in: of each such pack, the instruments its tracks, their articulations
 * and its Drum Replacers play and the spaces its Space Designers and Shimmers play, in its map
 * (`packs/<id>/holo-pack.json`, trimmed to those), and exactly the files they name (every zone, the
 * release, round-robin and microphone ones among them, and a Performance instrument's files) under
 * `packs/<id>/files/`, at their paths in the pack.
 *
 * On another computer each carried pack is installed as a pack of your own: under its id when that's
 * free; into the pack of that id already there when it's the same pack (its instruments and spaces of
 * the same names mapped the same, its files at the same paths the same, by sha256), adding only what it
 * lacks; else under a new id (`<id>-2`…), the song's references to it made the same. Nothing already
 * there is changed or removed. A map is read as a file from anyone is: every file it names a sample at
 * a path inside the pack, every number a number; anything else refuses the whole file.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { packPaths, songImpulseFiles, songInstruments } from '@holo/music';
import type { Instrument, Project } from '@holo/session';
import { SAMPLE_TYPES } from './pack-import.ts';
import type { Pack, Packs } from './packs.ts';
import { moveInto, NO_ROOM, NOT_A_SONG, readJsonEntry, SongFileError } from './song-file-shared.ts';
import { extractEntry, type ZipEntry, type ZipFile } from './zip-read.ts';

/** What song.json says of a pack of your own it carries. */
export interface CarriedPack {
  /** Its id where the song was made (the song names it so). */
  id: string;
  name: string;
  /** The instruments and spaces of it the song plays, by name: what its map in the file holds. */
  instruments: string[];
  impulses?: string[];
  /** Files they name that the computer it came from didn't have: they play without them there too. */
  missing?: string[];
}

/** A pack's map as a song file carries it (trimmed to what the song plays). */
export interface PackMap {
  format: 'holo-pack';
  version: 1;
  id: string;
  name: string;
  license: string;
  credit: string;
  source: Pack['source'];
  root: string;
  instruments: Pack['instruments'];
  impulses?: NonNullable<Pack['impulses']>;
}

/** An installed pack of your own (never one of HO[LO]'s), as the library keeps it. */
export interface OwnPack {
  pack: Pack;
  /** Its folder (its map is there), and its samples' folder. */
  dir: string;
  root: string;
}

/** A pack's id as its folder may be named: letters, digits, `-`, `_` and `.`, and no `..`. */
const PACK_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const safeId = (id: string) => PACK_ID.test(id) && !id.includes('..');
const mapEntry = (id: string) => `packs/${id}/holo-pack.json`;
const fileEntry = (id: string, rel: string) => `packs/${id}/files/${rel}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Of each pack a song plays, the instruments and spaces it plays (every track's, active or not: it may be switched on). */
function played(project: Project): Map<string, { instruments: Set<string>; impulses: Set<string> }> {
  const out = new Map<string, { instruments: Set<string>; impulses: Set<string> }>();
  const of = (id: string) => {
    const wants = out.get(id) ?? { instruments: new Set<string>(), impulses: new Set<string>() };
    out.set(id, wants);
    return wants;
  };
  for (const i of songInstruments(project)) of(i.pack).instruments.add(i.name);
  for (const r of songImpulseFiles(project)) of(r.pack).impulses.add(r.name);
  return out;
}

/** A path inside a folder, or null where it would be outside it. */
function inside(root: string, rel: string): string | null {
  const path = normalize(join(root, rel));
  return path.startsWith(root + sep) ? path : null;
}

// ---- a pack's map, checked ----

class Bad extends Error {}

const ZONE_NUMBERS = [
  'root',
  'lo',
  'hi',
  'lovel',
  'hivel',
  'gain',
  'start',
  'end',
  'loopStart',
  'loopEnd',
  'rate',
  'rr',
];
const ZONE_MAYBE_NUMBERS = ['group', 'offBy', 'part', 'decay', 'release', 'fadeOut', 'pan', 'source'];
const TRIGGERS = new Set(['release', 'pedalDown', 'pedalUp']);

/** Every number a number (JSON's 1e999 isn't), every string of a bounded length, nothing nested deeper than a map is. */
function plain(v: unknown, where: string, depth = 0): void {
  if (depth > 16) throw new Bad(`${where} is nested too deep`);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Bad(`${where} isn’t a number`);
  } else if (typeof v === 'string') {
    if (v.length > 4096) throw new Bad(`${where} is too long`);
  } else if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) plain(v[i], `${where}[${i}]`, depth + 1);
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) plain(x, `${where}.${k}`, depth + 1);
  } else if (typeof v !== 'boolean' && v !== null) throw new Bad(`${where} isn’t what a pack’s map holds`);
}

/** A file a map names: a sample of a kind a pack of your own plays, at a path inside the pack. */
function sampleFile(v: unknown, where: string): string {
  const bad =
    typeof v !== 'string' ||
    !v ||
    v.length > 1024 ||
    v.includes('\\') ||
    v.startsWith('/') ||
    /^[a-z]:/i.test(v) ||
    v.split('/').some((s) => s === '' || s === '.' || s === '..') ||
    [...v].some((c) => c.charCodeAt(0) < 32);
  if (bad) throw new Bad(`${where} isn’t a file inside the pack (${String(v).slice(0, 80)})`);
  if (!SAMPLE_TYPES.has(extname(v).toLowerCase())) throw new Bad(`${where} isn’t a sample HO[LO] plays (${v})`);
  return v;
}

function checkInstrument(v: unknown, at: number): void {
  if (!isObj(v) || typeof v.name !== 'string' || !v.name || v.name.length > 200)
    throw new Bad(`its instrument ${at + 1} has no name`);
  const w = `its instrument ${v.name}`;
  for (const k of ['release', 'attack', 'velocityRange'])
    if (typeof v[k] !== 'number') throw new Bad(`${w}: its ${k} isn’t a number`);
  if (typeof v.oneShot !== 'boolean') throw new Bad(`${w}: whether it’s one-shot isn’t said`);
  for (const k of ['title', 'category', 'synth'])
    if (v[k] !== undefined && typeof v[k] !== 'string') throw new Bad(`${w}: its ${k} isn’t words`);
  if (!Array.isArray(v.zones)) throw new Bad(`${w} has no zones`);
  v.zones.forEach((z: unknown, i: number) => {
    const where = `${w}’s zone ${i + 1}`;
    if (!isObj(z)) throw new Bad(`${where} isn’t a zone`);
    sampleFile(z.file, where);
    for (const k of ZONE_NUMBERS) if (typeof z[k] !== 'number') throw new Bad(`${where}: its ${k} isn’t a number`);
    for (const k of ZONE_MAYBE_NUMBERS)
      if (z[k] !== undefined && typeof z[k] !== 'number') throw new Bad(`${where}: its ${k} isn’t a number`);
    if (z.trigger !== undefined && !TRIGGERS.has(String(z.trigger))) throw new Bad(`${where}: its trigger isn’t one`);
    if (z.mic !== undefined && typeof z.mic !== 'string') throw new Bad(`${where}: its microphone isn’t named`);
    // (a built-in synth's partial sets aren't audio, and only HO[LO]'s own packs have them)
    if (z.partials === true) throw new Bad(`${where} is a synth’s partial set, not a sample`);
  });
  if (v.performance !== undefined) {
    if (!isObj(v.performance) || !Array.isArray(v.performance.files))
      throw new Bad(`${w}: how it performs doesn’t name its files`);
    for (const [i, f] of (v.performance.files as unknown[]).entries())
      sampleFile(f, `${w}’s performance file ${i + 1}`);
  }
}

/** A pack's map, checked: what's wrong with it thrown as a Bad. */
function checkPackMap(raw: unknown, id: string): PackMap {
  if (!isObj(raw) || raw.format !== 'holo-pack' || raw.version !== 1) throw new Bad('it isn’t a pack’s map');
  if (raw.id !== id) throw new Bad('it’s the map of another pack');
  plain(raw, 'it');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 200) throw new Bad('it has no name');
  if (!Array.isArray(raw.instruments) || raw.instruments.length > 10_000)
    throw new Bad('its instruments aren’t a list');
  raw.instruments.forEach(checkInstrument);
  const names = new Set((raw.instruments as { name: string }[]).map((i) => i.name));
  if (names.size !== raw.instruments.length) throw new Bad('two of its instruments have the same name');
  let impulses: PackMap['impulses'];
  if (raw.impulses !== undefined) {
    if (!Array.isArray(raw.impulses)) throw new Bad('its spaces aren’t a list');
    raw.impulses.forEach((r: unknown, i: number) => {
      if (!isObj(r) || typeof r.name !== 'string' || !r.name) throw new Bad(`its space ${i + 1} has no name`);
      sampleFile(r.file, `its space ${r.name}`);
      if (r.title !== undefined && typeof r.title !== 'string')
        throw new Bad(`its space ${r.name}: its title isn’t words`);
      if (r.seconds !== undefined && typeof r.seconds !== 'number')
        throw new Bad(`its space ${r.name}: its length isn’t a number`);
    });
    impulses = raw.impulses as NonNullable<PackMap['impulses']>;
  }
  const words = (v: unknown) => (typeof v === 'string' ? v : '');
  const source =
    isObj(raw.source) && typeof raw.source.kind === 'string'
      ? (raw.source as Pack['source'])
      : { kind: 'imported' as const, from: raw.name };
  return {
    format: 'holo-pack',
    version: 1,
    id,
    name: raw.name,
    license: words(raw.license),
    credit: words(raw.credit),
    source,
    root: 'samples',
    instruments: raw.instruments as Pack['instruments'],
    ...(impulses?.length ? { impulses } : {}),
  };
}

/** A pack's map from a song file, checked (refused with a plain word); `id` is the pack the file says it is. */
export function parsePackMap(raw: unknown, id: string): PackMap {
  try {
    return checkPackMap(raw, id);
  } catch (err) {
    if (err instanceof Bad)
      throw new SongFileError(`One of the packs in this song file isn’t one HO[LO] reads (${id}: ${err.message})`);
    throw err;
  }
}

// ---- export ----

/** What a song file carries of the song's own packs: what song.json says of them, their maps and their files. */
export interface PackPlan {
  carried: CarriedPack[];
  maps: { name: string; json: Uint8Array }[];
  files: { name: string; path: string; size: number }[];
}

/**
 * The packs of your own a song plays (`own`: an installed pack of that id that isn't one of HO[LO]'s,
 * or null), each trimmed to what the song plays. One that couldn't be read back on another computer is
 * refused (409) here, with why, rather than there.
 */
export function planOwnPacks(project: Project, own: (id: string) => OwnPack | null): PackPlan {
  const plan: PackPlan = { carried: [], maps: [], files: [] };
  for (const [id, wants] of [...played(project)].sort(([a], [b]) => a.localeCompare(b))) {
    const found = own(id);
    if (!found) continue;
    const refuse = (why: string) =>
      new SongFileError(`Your pack ${found.pack.name} can’t go in a song file: ${why}`, 409);
    if (!safeId(id)) throw refuse('its id isn’t one a folder can have');
    // its map as it's kept on disk (not as the library holds it: the sizes it works out are no part of it)
    const kept = JSON.parse(readFileSync(join(found.dir, 'holo-pack.json'), 'utf8')) as Pack;
    const instruments = (kept.instruments ?? []).filter((i) => wants.instruments.has(i.name));
    const impulses = (kept.impulses ?? []).filter((r) => wants.impulses.has(r.name));
    if (!instruments.length && !impulses.length) continue;
    const trimmed = {
      format: 'holo-pack',
      version: 1,
      id,
      name: kept.name || id,
      license: kept.license ?? '',
      credit: kept.credit ?? '',
      source: kept.source ?? { kind: 'imported', from: kept.name || id },
      root: 'samples',
      instruments,
      ...(impulses.length ? { impulses } : {}),
    };
    let map: PackMap;
    try {
      map = checkPackMap(trimmed, id);
    } catch (err) {
      if (err instanceof Bad) throw refuse(err.message);
      throw err;
    }
    const missing: string[] = [];
    for (const rel of packPaths(map)) {
      const path = inside(found.root, rel);
      if (path && existsSync(path) && statSync(path).isFile())
        plan.files.push({ name: fileEntry(id, rel), path, size: statSync(path).size });
      else missing.push(rel);
    }
    plan.carried.push({
      id,
      name: map.name,
      instruments: map.instruments.map((i) => i.name),
      ...(map.impulses?.length ? { impulses: map.impulses.map((r) => r.name) } : {}),
      ...(missing.length ? { missing } : {}),
    });
    plan.maps.push({ name: mapEntry(id), json: new TextEncoder().encode(`${JSON.stringify(map, null, 1)}\n`) });
  }
  return plan;
}

// ---- import: read ----

/** A carried pack read and checked: its map (what the song plays of it) and the file's entry for each file it names. */
export interface CarriedContents {
  id: string;
  map: PackMap;
  files: Map<string, ZipEntry>;
}

/**
 * The packs a song file carries, read and checked (nothing unpacked): only those the song plays, and of
 * each only what it plays (anything else in the file is let go); each file its map names there, stored,
 * unless the file says the computer it came from didn't have it.
 */
export function readCarriedPacks(
  zip: ZipFile,
  entries: readonly ZipEntry[],
  said: unknown,
  project: Project,
  cap: number,
): CarriedContents[] {
  if (said === undefined) return [];
  const unreadable = new SongFileError(`${NOT_A_SONG}: its list of packs can’t be read`);
  if (!Array.isArray(said) || said.length > 1000) throw unreadable;
  const byName = new Map(entries.map((e) => [e.name, e]));
  const wants = played(project);
  const seen = new Set<string>();
  const out: CarriedContents[] = [];
  for (const h of said as unknown[]) {
    if (!isObj(h) || typeof h.id !== 'string' || !safeId(h.id) || seen.has(h.id)) throw unreadable;
    const id = h.id;
    seen.add(id);
    const want = wants.get(id);
    if (!want) continue;
    const entry = byName.get(mapEntry(id));
    if (!entry) throw new SongFileError(`This song file is missing the map of one of its packs (${id})`);
    const whole = parsePackMap(readJsonEntry(zip, entry, cap, `map of the pack ${id}`), id);
    const instruments = whole.instruments.filter((i) => want.instruments.has(i.name));
    const impulses = (whole.impulses ?? []).filter((r) => want.impulses.has(r.name));
    if (!instruments.length && !impulses.length) continue;
    const map: PackMap = { ...whole, instruments, ...(impulses.length ? { impulses } : {}) };
    if (!impulses.length) delete map.impulses;
    const missing = new Set(Array.isArray(h.missing) ? h.missing.filter((m) => typeof m === 'string') : []);
    const files = new Map<string, ZipEntry>();
    for (const rel of packPaths(map)) {
      const e = byName.get(fileEntry(id, rel));
      if (!e) {
        if (missing.has(rel)) continue;
        throw new SongFileError(`This song file is missing one of its packs’ samples (${id}: ${rel})`);
      }
      // stored, as HO[LO] writes them: what's unpacked is no more than what the file is
      if (e.method !== 0 || e.compressed !== e.length)
        throw new SongFileError(`${NOT_A_SONG}: its samples are packed, as HO[LO]’s never are (${e.name})`);
      files.set(rel, e);
    }
    out.push({ id, map, files });
  }
  return out;
}

// ---- import: put in place ----

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** JSON with every object's keys in order: the same map however its file happened to be written. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x,
  );

/** Written whole or not at all (a reader never sees half a map). */
function writeWhole(path: string, text: string): void {
  const part = `${path}.${randomBytes(6).toString('hex')}.part`;
  writeFileSync(part, text);
  renameSync(part, path);
}

/**
 * Whether a pack here is the one carried: every instrument and space of the same name mapped the same,
 * every file it names that's here the same (sha256), so adding what it lacks plays as it did there.
 */
async function sameAs(here: OwnPack, map: PackMap, hashes: ReadonlyMap<string, string>): Promise<boolean> {
  let kept: Pack;
  try {
    kept = JSON.parse(readFileSync(join(here.dir, 'holo-pack.json'), 'utf8')) as Pack;
  } catch {
    return false;
  }
  for (const i of map.instruments) {
    const k = (kept.instruments ?? []).find((x) => x.name === i.name);
    if (k && canonical(k) !== canonical(i)) return false;
  }
  for (const r of map.impulses ?? []) {
    const k = (kept.impulses ?? []).find((x) => x.name === r.name);
    if (k && canonical(k) !== canonical(r)) return false;
  }
  for (const rel of packPaths(map)) {
    const path = inside(here.root, rel);
    if (!path) return false;
    const want = hashes.get(rel);
    if (want && existsSync(path) && (await sha256Of(path)) !== want) return false;
  }
  return true;
}

/** The highest folder of `dir` that isn't there yet (what making it makes), or null when it's there. */
function firstMissing(dir: string): string | null {
  let top: string | null = null;
  for (let d = dir; !existsSync(d); d = dirname(d)) top = d;
  return top;
}

/** The carried packs, unpacked and placed here: put in place only as the song is saved. */
export interface PackPlacement {
  /** The packs whose id here isn't the one the song names (installed under another): the song's references to change. */
  renamed: Map<string, string>;
  /** The packs the song brought: installed here, or found here already (anything they lacked added). */
  count: number;
  /** Everything put in place (undone, should any of it fail). */
  commit(): void;
  /** What commit put in place, taken back (the song wasn't saved after all). */
  undo(): void;
}

/**
 * The carried packs unpacked in `work` (each file checked against its CRC as it comes out) and where
 * each goes decided: its own id when no pack here has it, the pack here of that id when it's the same
 * one, else the first free `<id>-<n>` (HO[LO]'s own packs' ids are never taken). Nothing outside `work`
 * is touched until commit.
 */
export async function stageCarriedPacks(
  file: string,
  carried: readonly CarriedContents[],
  o: { work: string; packsDir: string; packs: Packs; catalog: (id: string) => boolean },
): Promise<PackPlacement> {
  const places: { c: CarriedContents; stage: string; hashes: Map<string, string>; to: string; here: OwnPack | null }[] =
    [];
  const taken = new Set<string>();
  for (const [n, c] of carried.entries()) {
    const stage = join(o.work, 'packs', String(n));
    const hashes = new Map<string, string>();
    for (const [rel, entry] of c.files) {
      const out = join(stage, 'samples', rel);
      mkdirSync(dirname(out), { recursive: true });
      try {
        await extractEntry(file, entry, out);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new SongFileError(NO_ROOM, 507);
        throw new SongFileError(`This song file is damaged (${entry.name})`);
      }
      hashes.set(rel, await sha256Of(out));
    }
    let to: string | null = null;
    let here: OwnPack | null = null;
    for (let k = 1; k < 1000 && !to; k++) {
      const id = k === 1 ? c.id : `${c.id}-${k}`;
      if (taken.has(id) || o.catalog(id)) continue;
      const loaded = o.packs.loaded(id);
      if (!loaded) {
        if (!existsSync(join(o.packsDir, id))) to = id;
      } else if (await sameAs(loaded, c.map, hashes)) {
        to = id;
        here = loaded;
      }
    }
    if (!to) throw new SongFileError(`There’s no room here for another pack called ${c.map.name}`, 409);
    taken.add(to);
    places.push({ c, stage, hashes, to, here });
  }

  const done: (() => void)[] = [];
  const undo = () => {
    for (const step of done.splice(0).reverse()) {
      try {
        step();
      } catch {
        // (what's left of an undo that can't be done is what a restart's check finds)
      }
    }
    o.packs.scan();
  };
  const install = (p: (typeof places)[number]) => {
    mkdirSync(o.packsDir, { recursive: true });
    writeFileSync(join(p.stage, 'holo-pack.json'), `${JSON.stringify({ ...p.c.map, id: p.to }, null, 1)}\n`);
    const dest = join(o.packsDir, p.to);
    moveInto(p.stage, dest);
    done.push(() => rmSync(dest, { recursive: true, force: true }));
  };
  const addTo = (p: (typeof places)[number], here: OwnPack) => {
    for (const rel of p.hashes.keys()) {
      const dest = inside(here.root, rel);
      if (!dest || existsSync(dest)) continue;
      const made = firstMissing(dirname(dest));
      mkdirSync(dirname(dest), { recursive: true });
      moveInto(join(p.stage, 'samples', rel), dest);
      done.push(() => rmSync(made ?? dest, { recursive: true, force: true }));
    }
    const path = join(here.dir, 'holo-pack.json');
    const text = readFileSync(path, 'utf8');
    const kept = JSON.parse(text) as Pack;
    const has = (list: readonly { name: string }[] | undefined, name: string) =>
      (list ?? []).some((x) => x.name === name);
    const instruments = p.c.map.instruments.filter((i) => !has(kept.instruments, i.name));
    const impulses = (p.c.map.impulses ?? []).filter((r) => !has(kept.impulses, r.name));
    if (!instruments.length && !impulses.length) return;
    const next = {
      ...kept,
      instruments: [...(kept.instruments ?? []), ...instruments],
      ...(impulses.length ? { impulses: [...(kept.impulses ?? []), ...impulses] } : {}),
    };
    writeWhole(path, `${JSON.stringify(next, null, 1)}\n`);
    done.push(() => writeWhole(path, text));
  };
  return {
    renamed: new Map(places.filter((p) => p.to !== p.c.id).map((p) => [p.c.id, p.to])),
    count: places.length,
    commit() {
      if (!places.length) return;
      try {
        for (const p of places) {
          if (p.here) addTo(p, p.here);
          else install(p);
        }
      } catch (err) {
        undo();
        if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new SongFileError(NO_ROOM, 507);
        throw err;
      }
      o.packs.scan();
    },
    undo,
  };
}

/** The song with the packs it plays named as `ids` says, wherever it names one: an instrument, a Drum Replacer's kit, a space's response. */
export function withPackIds(project: Project, ids: ReadonlyMap<string, string>): Project {
  if (!ids.size) return project;
  const copy = structuredClone(project);
  const instrument = (i: Instrument) => {
    if (i.type !== 'sampler' && i.type !== 'performance') return;
    const to = ids.get(i.pack);
    if (to) i.pack = to;
  };
  // "pack/name", as a kit or a response is named
  const named = (v: string) => {
    const at = v.indexOf('/');
    const to = at > 0 ? ids.get(v.slice(0, at)) : undefined;
    return to ? `${to}${v.slice(at)}` : v;
  };
  for (const t of copy.tracks) {
    instrument(t.instrument);
    for (const a of t.articulations ?? []) instrument(a.instrument);
  }
  for (const c of [copy.master, ...copy.buses.map((b) => b.channel), ...copy.tracks.map((t) => t.channel)])
    for (const p of c.inserts ?? []) {
      const s = p.settings;
      if (!s) continue;
      if (p.type === 'replacer' && s.kit) s.kit = named(s.kit);
      if (p.type === 'space' || p.type === 'shimmer')
        for (const k of Object.keys(s)) if (/^ir\d*$/.test(k) && s[k]) s[k] = named(s[k] as string);
    }
  return copy;
}
