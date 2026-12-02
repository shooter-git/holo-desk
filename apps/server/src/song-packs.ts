/**
 * The packs of your own a song file carries (song-file.ts): those you imported yourself (the Library's
 * Import a sample pack, `pnpm packs import`: SFZ, EXS, folders), which no other computer can install.
 * HO[LO]'s own packs (packs.lock.json) never go in: the studio offers to install those.
 *
 * Only what the song plays goes in: of each such pack, the instruments its tracks, their articulations
 * and its Drum Replacers play and the spaces its Convolution Reverbs and Shimmers play, in its map
 * (`packs/<id>/holo-pack.json`, trimmed to those), and exactly the files they name (every zone, the
 * release, round-robin and microphone ones among them, and a Performance instrument's files) under
 * `packs/<id>/files/`. Each file goes in at its path in the pack as every computer keeps it
 * (portablePaths: one kept everywhere as it is keeps it, any other takes one worked out from its own path
 * alone; the pack here is never changed for it), and the map's words are cut to what a map may hold. A
 * carried pack always says which pack it is: its `uid` (one made before there were uids is given one at
 * its first song file, written into its map: ensureOwnUid).
 *
 * On another computer each carried pack becomes a pack of your own there (`source` "imported", an id
 * starting `mine-`: one that isn't becomes one, the song changed to name it). It's added to a pack there
 * that's the same pack, adding only what it lacks: one under that id or a later `<id>-2`, `<id>-3`…,
 * with the same `uid` (or one taken after it); or one without a uid (imported before there were any)
 * that something carried is in already, the same (an instrument or space mapped alike, or a file at the
 * same path with the same bytes); and in either case nothing conflicting (an instrument or space of the
 * same name mapped otherwise, a file at the same path with other bytes, one another file is on Windows
 * or macOS, or a file the pack there names but lacks: adding it would change what songs there play).
 * Else it's installed under the first of those ids that's free, its uid the carried one (so the next song
 * from where it came finds it; one after it, uidAgain, where another pack there has that one: never two
 * packs one uid), the song changed to name it. A free id is one no pack or folder there has (case and
 * trailing dots aside), never one HO[LO] pins, one the song names for something else, or one a song there names,
 * one in the bin too (the carried pack's own too: a song there whose pack is gone would start playing
 * this one). Nothing already there is changed or removed: a pack added to only gains instruments, spaces
 * and files. The pack there is compared as a song file would carry it, so its own song file finds it.
 *
 * A map is read as a file from anyone is: its instruments' and zones' settings of the types the engine
 * and the studio read, each number within what a real pack has, every file it names a sample (WAV,
 * FLAC, OGG, MP3) at a path that's the same file on every computer; anything else refuses the whole file
 * with what's wrong. An export that couldn't be read back is refused there, with why.
 */
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, normalize, sep } from 'node:path';
import { packPaths, songImpulseFiles, songInstruments } from '@holo/music';
import { type Project, padKnobs } from '@holo/session';
import {
  canonicalJson,
  claimPackFolder,
  fileSha256,
  freeUid,
  type HashedHere,
  isPortablePath,
  ownUidSync,
  PRIVATE_PREFIX,
  portablePaths,
  privateId,
  releaseClaim,
  SAMPLE_TYPES,
  sameFileKey,
  slug,
  uidAndAfter,
} from './pack-import.ts';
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
  /** Which pack of your own it is, wherever it goes (one made before song files carried packs has none). */
  uid?: string;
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

/** A pack's id as it's named in a song file (a folder of the archive): letters, digits, `-`, `_` and `.`, no `..`. */
const PACK_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const safeId = (id: string) => PACK_ID.test(id) && !id.includes('..');
const mapEntry = (id: string) => `packs/${id}/holo-pack.json`;
const fileEntry = (id: string, rel: string) => `packs/${id}/files/${rel}`;

/** A pack of your own's id, as an import makes them: `mine-`, then lower-case letters, digits, `-` and `_`. */
const OWN_ID = new RegExp(`^${PRIVATE_PREFIX}[a-z0-9][a-z0-9_-]{0,90}$`);

/** The id a carried pack takes here at first: its own when it's one of your own's, else one made from it (`mine-…`). */
export function ownPackId(id: string): string {
  if (OWN_ID.test(id)) return id;
  const words = slug(id.replace(/\./g, '-')).replace(/^[-_]+|[-_]+$/g, '');
  const made = privateId(words || 'pack');
  return OWN_ID.test(made) ? made : `${PRIVATE_PREFIX}pack`;
}

/** A pack id as one folder is on every computer: case and trailing dots and spaces aside. */
const folderKey = (name: string) => name.toLowerCase().replace(/[. ]+$/, '');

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

/** A number from `lo` to `hi` (a whole one if asked), or refused with where it is. */
function within(v: unknown, where: string, lo: number, hi: number, whole = false): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi || (whole && !Number.isInteger(v)))
    throw new Bad(`${where} isn’t a${whole ? ' whole' : ''} number from ${lo} to ${hi}`);
  return v;
}
/** The same, of a setting that may be left out. */
function maybe(o: Record<string, unknown>, k: string, where: string, lo: number, hi: number, whole = false): void {
  if (o[k] !== undefined) within(o[k], `${where}: its ${k}`, lo, hi, whole);
}
function words(v: unknown, where: string, max: number, empty = true): string {
  if (typeof v !== 'string' || v.length > max || (!empty && !v.trim())) throw new Bad(`${where} isn’t words`);
  return v;
}
function oneOf(o: Record<string, unknown>, k: string, where: string, choices: readonly string[]): void {
  if (o[k] !== undefined && !choices.includes(String(o[k]))) throw new Bad(`${where}: its ${k} isn’t one`);
}
function list(v: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new Bad(`${where} aren’t a list`);
  return v;
}

/** A frame or byte offset, at most what a 4 GB file holds. */
const FRAMES = 2 ** 32;

/**
 * A file a map names: a sample of a kind a pack of your own plays, at a path inside the pack that's the
 * same one file on every computer (pack-import.ts's isPortablePath: none of `:*?"<>|\` or a control
 * character, no part empty, `.`, `..` or ending in a dot or a space, no device name such as `NUL` or
 * `COM1`, at most 1024 characters).
 */
function sampleFile(v: unknown, where: string): string {
  if (typeof v !== 'string' || !isPortablePath(v))
    throw new Bad(`${where} isn’t a file inside the pack that every computer can keep (${String(v).slice(0, 80)})`);
  if (!SAMPLE_TYPES.has(extname(v).toLowerCase())) throw new Bad(`${where} isn’t a sample HO[LO] plays (${v})`);
  return v;
}

const TRIGGERS = ['release', 'pedalDown', 'pedalUp'];
const PAD_CHOICES: Record<string, readonly string[]> = {
  character: ['soft', 'hard'],
  curve: ['db', 'cubic', 'linear'],
  filter: ['off', 'lowpass', 'highpass'],
  play: ['oneShot', 'gated'],
};
/** A pad's numeric settings and their knobs' ranges (kit-pads.ts). */
const PAD_RANGES = padKnobs({ velocityRange: 0, oneShot: true }).filter((d) => !PAD_CHOICES[d.id]);

function checkZone(z: unknown, where: string): void {
  if (!isObj(z)) throw new Bad(`${where} isn’t a zone`);
  sampleFile(z.file, where);
  // (any pitch plays: an SFZ's or EXS's transposing puts a root far outside the keys)
  within(z.root, `${where}: its root`, -1000, 1000);
  const lo = within(z.lo, `${where}: its lo`, 0, 127, true);
  within(z.hi, `${where}: its hi`, lo, 127, true);
  const lovel = within(z.lovel, `${where}: its lovel`, 0, 127, true);
  within(z.hivel, `${where}: its hivel`, lovel, 127, true);
  // (an SFZ's volume goes down to -144 dB, an EXS zone's and its group's to -128 dB each: silence)
  within(z.gain, `${where}: its gain`, -1000, 72);
  for (const k of ['start', 'end', 'loopStart', 'loopEnd']) within(z[k], `${where}: its ${k}`, 0, FRAMES);
  within(z.rate, `${where}: its rate`, 1000, 768_000);
  within(z.rr, `${where}: its rr`, 0, 65_535, true);
  for (const k of ['group', 'offBy', 'part']) maybe(z, k, where, 0, 65_535, true);
  maybe(z, 'source', where, 0, 1024, true);
  for (const k of ['decay', 'release']) maybe(z, k, where, 0, 600);
  maybe(z, 'fadeOut', where, 0, FRAMES);
  maybe(z, 'pan', where, -1, 1);
  oneOf(z, 'trigger', where, TRIGGERS);
  if (z.mic !== undefined) words(z.mic, `${where}: its microphone`, 100, false);
  // (a built-in synth's partial sets aren't audio, and only HO[LO]'s own packs have them)
  if (z.partials !== undefined && z.partials !== false)
    throw new Bad(`${where} is a synth’s partial set, not a sample`);
}

function checkPerformance(v: unknown, w: string): void {
  if (!isObj(v)) throw new Bad(`${w}: how it performs isn’t said`);
  const files = list(v.files, `${w}: its performance’s files`, 100_000);
  for (const [i, f] of files.entries()) sampleFile(f, `${w}’s performance file ${i + 1}`);
  oneOf(v, 'kind', `${w}’s performance`, ['sus', 'short', 'oneshot', 'drum']);
  if (v.kind === undefined) throw new Bad(`${w}’s performance has no kind`);
  for (const k of ['release', 'rebow']) maybe(v, k, `${w}’s performance`, 0, 600);
  for (const k of ['lag', 'maxLead', 'legatoSkip', 'xfade', 'maxAttack']) maybe(v, k, `${w}’s performance`, 0, 10);
  maybe(v, 'pan', `${w}’s performance`, -1, 1);
  maybe(v, 'width', `${w}’s performance`, 0, 2);
  for (const [i, row] of list(v.rows, `${w}: its performance’s rows`, 1_000_000).entries()) {
    const where = `${w}’s performance row ${i + 1}`;
    if (!isObj(row)) throw new Bad(`${where} isn’t one`);
    within(row.sample, `${where}: its sample`, 0, files.length - 1, true);
    if (row.midi !== null) within(row.midi, `${where}: its midi`, 0, 127);
    within(row.layer, `${where}: its layer`, 0, 1000, true);
    for (const k of ['start', 'attack', 'frames']) within(row[k], `${where}: its ${k}`, 0, FRAMES);
    for (const k of ['cleanEnd', 'loopStart', 'loopEnd']) maybe(row, k, where, 0, FRAMES);
    within(row.tune, `${where}: its tune`, -1200, 1200);
    within(row.gainDb, `${where}: its gainDb`, -120, 72);
    maybe(row, 'loopRho', where, 0, 1);
  }
}

function checkInstrument(v: unknown, at: number): void {
  if (!isObj(v) || typeof v.name !== 'string' || !v.name || v.name.length > 200)
    throw new Bad(`its instrument ${at + 1} has no name`);
  const w = `its instrument ${v.name}`;
  // what the Library shows and searches by, and what a Drum Replacer lists
  words(v.title, `${w}: its title`, 200);
  words(v.category, `${w}: its category`, 100);
  within(v.release, `${w}: its release`, 0, 600);
  within(v.attack, `${w}: its attack`, 0, 60);
  within(v.velocityRange, `${w}: its velocityRange`, 0, 200);
  if (typeof v.oneShot !== 'boolean') throw new Bad(`${w}: whether it’s one-shot isn’t said`);
  if (v.pitched !== undefined && typeof v.pitched !== 'boolean') throw new Bad(`${w}: whether it’s pitched isn’t said`);
  maybe(v, 'polyphony', w, 1, 4096, true);
  maybe(v, 'notePolyphony', w, 1, 4096, true);
  maybe(v, 'offTime', w, 0, 60);
  maybe(v, 'undamped', w, 0, 128, true);
  maybe(v, 'releaseDecay', w, 0, 1000);
  maybe(v, 'releaseVelocityRange', w, 0, 200);
  if (v.synth !== undefined) words(v.synth, `${w}: its synth`, 64, false);
  if (v.params !== undefined) {
    if (!isObj(v.params) || Object.keys(v.params).length > 1024) throw new Bad(`${w}: its settings aren’t numbers`);
    for (const [k, x] of Object.entries(v.params)) within(x, `${w}: its setting ${k}`, -1e6, 1e6);
  }
  if (v.mics !== undefined) {
    const ids = new Set<string>();
    for (const [i, m] of list(v.mics, `${w}: its microphones`, 64).entries()) {
      const where = `${w}’s microphone ${i + 1}`;
      if (!isObj(m)) throw new Bad(`${where} isn’t one`);
      ids.add(words(m.id, `${where}: its id`, 64, false));
      words(m.name, `${where}: its name`, 200);
      maybe(m, 'level', where, -120, 24);
      maybe(m, 'pan', where, -1, 1);
    }
    if (ids.size !== (v.mics as unknown[]).length) throw new Bad(`${w}: two of its microphones have one id`);
  }
  if (v.pads !== undefined) {
    for (const [i, pad] of list(v.pads, `${w}: its pads`, 128).entries()) {
      const where = `${w}’s pad ${i + 1}`;
      if (!isObj(pad)) throw new Bad(`${where} isn’t one`);
      within(pad.key, `${where}: its key`, 0, 127, true);
      words(pad.name, `${where}: its name`, 200);
      for (const d of PAD_RANGES) maybe(pad, d.id, where, d.min, d.max);
      for (const [k, choices] of Object.entries(PAD_CHOICES)) oneOf(pad, k, where, choices);
    }
  }
  for (const [i, z] of list(v.zones, `${w}: its zones`, 1_000_000).entries()) checkZone(z, `${w}’s zone ${i + 1}`);
  if (v.performance !== undefined) checkPerformance(v.performance, w);
}

/** Two of these paths that are one file where names are compared without case (Windows, macOS), or null. */
function twins(paths: readonly string[]): [string, string] | null {
  const seen = new Map<string, string>();
  for (const p of paths) {
    const key = sameFileKey(p);
    const other = seen.get(key);
    if (other !== undefined && other !== p) return [other, p];
    seen.set(key, p);
  }
  return null;
}

/** A pack's map, checked: what's wrong with it thrown as a Bad. */
function checkPackMap(raw: unknown, id: string): PackMap {
  if (!isObj(raw) || raw.format !== 'holo-pack' || raw.version !== 1) throw new Bad('it isn’t a pack’s map');
  if (raw.id !== id) throw new Bad('it’s the map of another pack');
  plain(raw, 'it');
  if (raw.uid !== undefined && (typeof raw.uid !== 'string' || !/^[0-9a-f]{32}$/.test(raw.uid)))
    throw new Bad('which pack it is (its uid) can’t be read');
  const name = words(raw.name, 'its name', 200, false);
  const license = raw.license === undefined ? '' : words(raw.license, 'its license', 2000);
  const credit = raw.credit === undefined ? '' : words(raw.credit, 'its credit', 4000);
  const instruments = list(raw.instruments, 'its instruments', 10_000);
  instruments.forEach(checkInstrument);
  if (new Set((instruments as { name: string }[]).map((i) => i.name)).size !== instruments.length)
    throw new Bad('two of its instruments have the same name');
  let impulses: PackMap['impulses'];
  if (raw.impulses !== undefined) {
    for (const [i, r] of list(raw.impulses, 'its spaces', 1000).entries()) {
      if (!isObj(r) || typeof r.name !== 'string' || !r.name || r.name.length > 200)
        throw new Bad(`its space ${i + 1} has no name`);
      sampleFile(r.file, `its space ${r.name}`);
      if (r.title !== undefined) words(r.title, `its space ${r.name}: its title`, 200);
      maybe(r, 'seconds', `its space ${r.name}`, 0, 3600);
    }
    impulses = raw.impulses as NonNullable<PackMap['impulses']>;
    if (new Set(impulses.map((r) => r.name)).size !== impulses.length)
      throw new Bad('two of its spaces have the same name');
  }
  const pair = twins(packPaths({ instruments: instruments as Pack['instruments'], ...(impulses ? { impulses } : {}) }));
  if (pair) throw new Bad(`${pair[0]} and ${pair[1]} are one file on some computers`);
  // where it came from, as a pack of your own says it ("Imported from …")
  const from = isObj(raw.source) && typeof raw.source.from === 'string' ? raw.source.from.slice(0, 200) : name;
  return {
    format: 'holo-pack',
    version: 1,
    id,
    ...(typeof raw.uid === 'string' ? { uid: raw.uid } : {}),
    name,
    license,
    credit,
    source: { kind: 'imported', from },
    root: 'samples',
    instruments: instruments as Pack['instruments'],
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
  maps: { name: string; json: Uint8Array; pack: string }[];
  files: { name: string; path: string; size: number }[];
}

/** Words cut to what a map may hold (a character never split in two): what the Library shows, never what plays. */
const clip = (v: unknown, max: number): unknown =>
  typeof v === 'string' && v.length > max ? `${v.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : v;

/** Every file a pack's map names, as it's kept (whatever's there: what's wrong with it is said when it's checked). */
function keptPaths(kept: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (f: unknown) => typeof f === 'string' && out.push(f);
  for (const i of Array.isArray(kept.instruments) ? kept.instruments : []) {
    if (!isObj(i)) continue;
    for (const z of Array.isArray(i.zones) ? i.zones : []) if (isObj(z)) add(z.file);
    if (isObj(i.performance) && Array.isArray(i.performance.files)) for (const f of i.performance.files) add(f);
  }
  for (const r of Array.isArray(kept.impulses) ? kept.impulses : []) if (isObj(r)) add(r.file);
  return out;
}

/** An instrument as a song file carries it: its files at their paths there (`path`), its words cut to what a map holds. */
function carriedInstrument(i: Record<string, unknown>, path: (f: unknown) => unknown): Record<string, unknown> {
  const out = { ...i };
  if (Array.isArray(i.zones)) out.zones = i.zones.map((z) => (isObj(z) ? { ...z, file: path(z.file) } : z));
  if (isObj(i.performance) && Array.isArray(i.performance.files))
    out.performance = { ...i.performance, files: i.performance.files.map(path) };
  if (i.title !== undefined) out.title = clip(i.title, 200);
  if (i.category !== undefined) out.category = clip(i.category, 100);
  for (const k of ['mics', 'pads'] as const) {
    const list = i[k];
    if (Array.isArray(list))
      out[k] = list.map((m) => (isObj(m) && m.name !== undefined ? { ...m, name: clip(m.name, 200) } : m));
  }
  return out;
}

/**
 * The packs of your own a song plays (`own`: an installed pack of that id that isn't one of HO[LO]'s,
 * or null), each trimmed to what the song plays, its files at paths every computer keeps and its words
 * cut to what a map holds. One that still couldn't be read back on another computer is refused (409)
 * here, with why, rather than there. (song-file.ts holds the plan to a song file's limits.)
 */
export function planOwnPacks(
  project: Project,
  own: (id: string) => OwnPack | null,
  /** The uids worked out for packs whose maps have none (song-file.ts: hashed, and kept where they can be). */
  uids: ReadonlyMap<string, string> = new Map(),
): PackPlan {
  const plan: PackPlan = { carried: [], maps: [], files: [] };
  for (const [id, wants] of [...played(project)].sort(([a], [b]) => a.localeCompare(b))) {
    const found = own(id);
    if (!found) continue;
    const refuse = (why: string) =>
      new SongFileError(`Your pack ${found.pack.name} can’t go in a song file: ${why}`, 409);
    if (!safeId(id)) throw refuse('its id isn’t one a folder can have');
    // its map as it's kept on disk (not as the library holds it: the sizes it works out are no part of it)
    const kept = JSON.parse(readFileSync(join(found.dir, 'holo-pack.json'), 'utf8')) as Record<string, unknown>;
    // every file's path in a song file, worked out over the whole pack (the same whatever song carries it)
    const paths = portablePaths(keptPaths(kept));
    const original = new Map([...paths].map(([from, to]) => [to, from]));
    const path = (f: unknown) => (typeof f === 'string' ? (paths.get(f) ?? f) : f);
    const instruments = (Array.isArray(kept.instruments) ? kept.instruments : [])
      .filter((i) => isObj(i) && typeof i.name === 'string' && wants.instruments.has(i.name))
      .map((i) => carriedInstrument(i, path));
    const impulses = (Array.isArray(kept.impulses) ? kept.impulses : [])
      .filter((r) => isObj(r) && typeof r.name === 'string' && wants.impulses.has(r.name))
      .map((r) => ({ ...r, file: path(r.file), ...(r.title !== undefined ? { title: clip(r.title, 200) } : {}) }));
    if (!instruments.length && !impulses.length) continue;
    const name = typeof kept.name === 'string' && kept.name ? kept.name : id;
    const trimmed = {
      format: 'holo-pack',
      version: 1,
      id,
      // which pack it is, always: one made before there were uids is given one (worked out, kept in its map)
      uid:
        typeof kept.uid === 'string' ? kept.uid : (uids.get(id) ?? ownUidSync(dirname(found.dir), basename(found.dir))),
      name: clip(name, 200),
      license: clip(kept.license ?? '', 2000),
      credit: clip(kept.credit ?? '', 4000),
      source: kept.source ?? { kind: 'imported', from: name },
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
      const at = inside(found.root, original.get(rel) ?? rel);
      if (at && existsSync(at) && statSync(at).isFile())
        plan.files.push({ name: fileEntry(id, rel), path: at, size: statSync(at).size });
      else missing.push(rel);
    }
    plan.carried.push({
      id,
      name: map.name,
      instruments: map.instruments.map((i) => i.name),
      ...(map.impulses?.length ? { impulses: map.impulses.map((r) => r.name) } : {}),
      ...(missing.length ? { missing } : {}),
    });
    plan.maps.push({ name: mapEntry(id), json: new TextEncoder().encode(JSON.stringify(map)), pack: map.name });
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

/** How much of a song file's packs is read: one map, all of them, how many packs. */
export interface CarriedLimits {
  packMap: number;
  packMaps: number;
  packs: number;
}

/**
 * The packs a song file carries, read and checked (nothing unpacked): only those the song plays, and of
 * each only what it plays (anything else in the file is let go); each file its map names there, stored,
 * unless the file says the computer it came from didn't have it. Before any map is read: no more packs,
 * and no more bytes of maps, than a song file carries.
 */
export function readCarriedPacks(
  zip: ZipFile,
  entries: readonly ZipEntry[],
  said: unknown,
  project: Project,
  limits: CarriedLimits,
): CarriedContents[] {
  if (said === undefined) return [];
  const unreadable = new SongFileError(`${NOT_A_SONG}: its list of packs can’t be read`);
  if (!Array.isArray(said) || said.length > 1000) throw unreadable;
  const byName = new Map(entries.map((e) => [e.name, e]));
  const wants = played(project);
  const seen = new Set<string>();
  const taking: { h: Record<string, unknown>; id: string; entry: ZipEntry }[] = [];
  for (const h of said as unknown[]) {
    if (!isObj(h) || typeof h.id !== 'string' || !safeId(h.id) || seen.has(h.id)) throw unreadable;
    const id = h.id;
    seen.add(id);
    if (!wants.has(id)) continue;
    const entry = byName.get(mapEntry(id));
    if (!entry) throw new SongFileError(`This song file is missing the map of one of its packs (${id})`);
    taking.push({ h, id, entry });
  }
  if (taking.length > limits.packs)
    throw new SongFileError(`This song file carries more packs than HO[LO] takes (${limits.packs})`);
  if (taking.reduce((sum, t) => sum + t.entry.length, 0) > limits.packMaps)
    throw new SongFileError(`${NOT_A_SONG}: the maps of its packs are too big`);
  const out: CarriedContents[] = [];
  for (const { h, id, entry } of taking) {
    const want = wants.get(id) as { instruments: Set<string>; impulses: Set<string> };
    const whole = parsePackMap(readJsonEntry(zip, entry, limits.packMap, `map of the pack ${id}`), id);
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

export type { HashedHere };

/** Written whole or not at all (a reader never sees half a map); a rename Windows holds a moment tried again. */
async function writeWhole(path: string, text: string): Promise<void> {
  const part = `${path}.${randomBytes(6).toString('hex')}.part`;
  writeFileSync(part, text);
  try {
    await moveInto(part, path);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/** Removed, tried again a moment later while Windows holds it. */
const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

type Kept = Pack & { uid?: string };
interface Adds {
  files: string[];
  instruments: Pack['instruments'];
  impulses: NonNullable<Pack['impulses']>;
}

/**
 * What adding a carried pack to one here would add (its files, instruments and spaces), or null when it
 * isn't the same pack: where the pack here has a uid, another one; where it has none, nothing carried
 * in it already and the same (an instrument or space mapped alike, a file at its path with the same
 * bytes). Or when something conflicts: an instrument or space of the same name mapped otherwise, a file
 * at the same path with other bytes or one another file is on Windows or macOS, or a file the pack here
 * names and lacks (bringing it would change what its songs play). The pack here is compared as a song
 * file would carry it (its paths as portablePaths makes them, its words cut as a map holds them), so its
 * own song file finds it; what's added names its files where they are here.
 */
async function addingTo(
  here: OwnPack,
  map: PackMap,
  hashes: ReadonlyMap<string, string>,
  hashed?: HashedHere,
): Promise<Adds | null> {
  let kept: Kept;
  let named: Set<string>;
  let paths: Map<string, string>;
  try {
    kept = JSON.parse(readFileSync(join(here.dir, 'holo-pack.json'), 'utf8')) as Kept;
    named = new Set(packPaths({ instruments: kept.instruments ?? [], impulses: kept.impulses ?? [] }));
    paths = portablePaths(named);
  } catch {
    return null;
  }
  // (one installed beside another pack that had its uid took one after it: still the same pack)
  if (kept.uid !== undefined && !(map.uid && uidAndAfter(map.uid).includes(kept.uid))) return null;
  // each path as a song file carries it, and back
  const carriedPath = (f: unknown) => (typeof f === 'string' ? (paths.get(f) ?? f) : f);
  const original = new Map([...paths].map(([from, to]) => [to, from]));
  const hereNamed = (f: unknown) => (typeof f === 'string' ? (original.get(f) ?? f) : f);
  // (a uid that's the same says it's the same pack; without one, what's here already and the same does)
  let shown = kept.uid !== undefined;
  const instruments: Pack['instruments'] = [];
  for (const i of map.instruments) {
    const k = (kept.instruments ?? []).find((x) => x.name === i.name);
    if (!k) instruments.push(carriedInstrument(i as never, hereNamed) as never);
    else if (canonicalJson(carriedInstrument(k as never, carriedPath)) !== canonicalJson(i)) return null;
    else shown = true;
  }
  const impulses: NonNullable<Pack['impulses']> = [];
  for (const r of map.impulses ?? []) {
    const k = (kept.impulses ?? []).find((x) => x.name === r.name);
    const asCarried = k && {
      ...k,
      file: carriedPath(k.file),
      ...(k.title !== undefined ? { title: clip(k.title, 200) } : {}),
    };
    if (!k) impulses.push({ ...r, file: hereNamed(r.file) as string });
    else if (canonicalJson(asCarried) !== canonicalJson(r)) return null;
    else shown = true;
  }
  const keys = new Set([...named].map(sameFileKey));
  const files: string[] = [];
  for (const [rel, want] of hashes) {
    // the file here it is (one whose path a song file carries otherwise, at its own path here)
    const at = original.get(rel) ?? rel;
    const path = inside(here.root, at);
    if (!path) return null;
    // (one the pack here doesn't name but one of its files is, on Windows or macOS)
    if (!named.has(at) && keys.has(sameFileKey(at))) return null;
    if (existsSync(path)) {
      if ((await fileSha256(path, hashed)) !== want) return null;
      shown = true;
    } else if (named.has(at)) return null;
    else files.push(rel);
  }
  if (!shown) return null;
  // what it adds is written into the pack here: one HO[LO] can't write isn't added to (a copy goes in)
  if ((files.length || instruments.length || impulses.length) && !canWrite(here, files)) return null;
  return { files, instruments, impulses };
}

/** Whether a path may be written (a folder: what's in it). */
function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether what adding to a pack here writes can be: its map (replaced whole, in its folder), and each file's folder. */
function canWrite(here: OwnPack, files: readonly string[]): boolean {
  if (!writable(here.dir) || !writable(join(here.dir, 'holo-pack.json'))) return false;
  for (const rel of files) {
    const dest = inside(here.root, rel);
    if (!dest) return false;
    let dir = dirname(dest);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    if (!writable(dir)) return false;
  }
  return true;
}

/** The highest folder of `dir` that isn't there yet (what making it makes), or null when it's there. */
function firstMissing(dir: string): string | null {
  let top: string | null = null;
  for (let d = dir; !existsSync(d); d = dirname(d)) top = d;
  return top;
}

/** A carried pack unpacked in the work folder (its files under `stage/samples`), each file's sha256 worked out. */
export interface StagedPack {
  c: CarriedContents;
  stage: string;
  hashes: Map<string, string>;
}

/**
 * The carried packs unpacked in `work` (each file checked against its CRC as it comes out) and hashed:
 * all before the packs here are looked at, so none of it holds anything else up.
 */
export async function unpackCarriedPacks(
  file: string,
  carried: readonly CarriedContents[],
  work: string,
): Promise<StagedPack[]> {
  const staged: StagedPack[] = [];
  for (const [n, c] of carried.entries()) {
    const stage = join(work, 'packs', String(n));
    // (made first: a pack whose every file was missing where it was made has none to unpack)
    mkdirSync(join(stage, 'samples'), { recursive: true });
    const hashes = new Map<string, string>();
    for (const [rel, entry] of c.files) {
      const out = join(stage, 'samples', rel);
      try {
        mkdirSync(dirname(out), { recursive: true });
        await extractEntry(file, entry, out);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOSPC') throw new SongFileError(NO_ROOM, 507);
        if (code === 'ENAMETOOLONG')
          throw new SongFileError(`A sample in this song file has a name too long for this computer (${c.id}: ${rel})`);
        throw new SongFileError(`This song file is damaged (${entry.name})`);
      }
      hashes.set(rel, await fileSha256(out));
    }
    staged.push({ c, stage, hashes });
  }
  return staged;
}

/** What where the carried packs go is decided on: the packs and the songs here. */
export interface PlaceOptions {
  packsDir: string;
  packs: Packs;
  catalog: (id: string) => boolean;
  /** Whether a song here (one in the bin too: it may be saved again) names a pack of this id. */
  namedHere?: (id: string) => boolean | Promise<boolean>;
  /** The pack ids the song being imported names. */
  namedBySong?: ReadonlySet<string>;
  /** The files here hashed by an earlier look (lookAtCarriedPacks), kept for the next. */
  hashed?: HashedHere;
}

interface Place {
  s: StagedPack;
  to: string;
  here: OwnPack | null;
  adds: Adds | null;
  /** The uid a pack installed takes: the carried one, or one after it where another pack here has that. */
  uid?: string;
}

/**
 * Where each carried pack goes (see the top of this file). With `claim`, the folder of each pack to
 * be installed is made as it's chosen, so nothing else takes it meanwhile (another import's, another
 * process's: `pnpm packs import`); one something else took first is passed over. Without, only the
 * packs here it could be added to are looked at (what hashes their files), and nothing is decided.
 */
async function decide(
  staged: readonly StagedPack[],
  o: PlaceOptions,
  claim: ((id: string) => boolean) | null,
): Promise<Place[]> {
  const places: Place[] = [];
  const folders = new Set(existsSync(o.packsDir) ? readdirSync(o.packsDir).map(folderKey) : []);
  // the uids the packs here have: one installed never takes another pack's
  const uids = o.packs.uids();
  const taken = new Set<string>();
  const bySong = new Set([...(o.namedBySong ?? [])].map(folderKey));
  const named = new Map<string, boolean>();
  const namedHere = async (id: string) => {
    const known = named.get(id);
    if (known !== undefined) return known;
    const is = (await o.namedHere?.(id)) ?? false;
    named.set(id, is);
    return is;
  };
  for (const s of staged) {
    const base = ownPackId(s.c.id);
    const ids: string[] = [];
    for (let k = 1; k < 1000; k++) {
      const id = k === 1 ? base : `${base}-${k}`;
      const key = folderKey(id);
      // never one HO[LO] pins, nor, other than the one the song names this pack by, one it names for something else
      if (taken.has(key) || o.catalog(id) || (id !== s.c.id && bySong.has(key))) continue;
      ids.push(id);
    }
    let place: Place | null = null;
    // the same pack here, under any of them: added to
    for (const id of ids) {
      const loaded = o.packs.loaded(id);
      const adds = loaded && (await addingTo(loaded, s.c.map, s.hashes, o.hashed));
      if (loaded && adds) {
        place = { s, to: id, here: loaded, adds };
        break;
      }
    }
    if (!place && !claim) continue;
    // else the first free: no pack or folder of it here (whatever its case), and no song here naming it
    // (one whose pack is gone would start playing this one)
    for (const id of place ? [] : ids) {
      if (o.packs.loaded(id) || folders.has(folderKey(id)) || (await namedHere(id))) continue;
      if (claim && !claim(id)) {
        folders.add(folderKey(id));
        continue;
      }
      const uid = s.c.map.uid && freeUid(s.c.map.uid, (u) => uids.has(u));
      if (uid) uids.set(uid, id);
      place = { s, to: id, here: null, adds: null, ...(uid ? { uid } : {}) };
      break;
    }
    if (!place) throw new SongFileError(`There’s no room here for another pack called ${s.c.map.name}`, 409);
    taken.add(folderKey(place.to));
    places.push(place);
  }
  return places;
}

/**
 * A look at where the carried packs would go, taken before the packs' turn: it changes nothing, but the
 * files here it compares are hashed now (`o.hashed`), so the look taken in the turn reads only what
 * changed since.
 */
export async function lookAtCarriedPacks(staged: readonly StagedPack[], o: PlaceOptions): Promise<void> {
  try {
    await decide(staged, o, null);
  } catch {
    // (a file here that changed as it was read: the look in the turn reads it again)
  }
}

/** The carried packs, unpacked and placed here: put in place only as the song is saved. */
export interface PackPlacement {
  /** The packs whose id here isn't the one the song names: the song's references to change. */
  renamed: Map<string, string>;
  /** The packs the song brought that changed this computer's library: installed, or added to (not those it found whole). */
  count: number;
  /** Everything put in place (undone, should any of it fail). */
  commit(): Promise<void>;
  /** What was put in place (and each folder taken for a pack) taken back: the song wasn't saved after all. */
  undo(): Promise<void>;
}

/**
 * Where each staged pack goes, decided on the packs here as they are now, each folder a pack will be
 * installed in taken at once (undo gives it back). Nothing else changes until commit. A caller holds
 * the packs' turn (packsTurn) from here to the song's save, so what's decided is what's there when it's
 * put in place.
 */
export async function placeCarriedPacks(staged: readonly StagedPack[], o: PlaceOptions): Promise<PackPlacement> {
  const done: (() => void | Promise<void>)[] = [];
  const undo = async () => {
    for (const step of done.splice(0).reverse()) {
      try {
        await step();
      } catch {
        // (a step that can't be undone leaves what it put there: a pack that plays, or a file no map names)
      }
    }
    o.packs.scan();
  };
  const claim = (id: string) => {
    const dest = join(o.packsDir, id);
    mkdirSync(o.packsDir, { recursive: true });
    if (!claimPackFolder(dest)) return false;
    done.push(() => remove(dest));
    return true;
  };
  let places: Place[];
  try {
    places = await decide(staged, o, claim);
  } catch (err) {
    await undo();
    throw err;
  }
  // the sha256 of each file put in place, as it was hashed when it was unpacked: kept for the library,
  // which then needn't read them through again (a pack's files are kept on devices by them)
  const written: [string, [string, string][]][] = [];
  const install = async (p: Place) => {
    // into the folder taken for it: its samples, then its map (the library reads a folder with a map),
    // then its mark taken off (a folder a stop left marked and without a map is cleared at start)
    const dest = join(o.packsDir, p.to);
    await moveInto(join(p.s.stage, 'samples'), join(dest, 'samples'));
    const map = { ...p.s.c.map, id: p.to, ...(p.uid ? { uid: p.uid } : {}) };
    await writeWhole(join(dest, 'holo-pack.json'), `${JSON.stringify(map, null, 1)}\n`);
    releaseClaim(dest);
    written.push([p.to, [...p.s.hashes]]);
  };
  const addTo = async (p: Place, here: OwnPack) => {
    const adds = p.adds;
    if (!adds) return;
    for (const rel of adds.files) {
      const dest = inside(here.root, rel);
      if (!dest || existsSync(dest)) continue;
      const made = firstMissing(dirname(dest));
      mkdirSync(dirname(dest), { recursive: true });
      await moveInto(join(p.s.stage, 'samples', rel), dest);
      done.push(() => remove(made ?? dest));
      const sha = p.s.hashes.get(rel);
      if (sha) written.push([p.to, [[rel, sha]]]);
    }
    if (!adds.instruments.length && !adds.impulses.length) return;
    const path = join(here.dir, 'holo-pack.json');
    const text = readFileSync(path, 'utf8');
    const kept = JSON.parse(text) as Kept;
    const next = {
      ...kept,
      instruments: [...(kept.instruments ?? []), ...adds.instruments],
      ...(adds.impulses.length ? { impulses: [...(kept.impulses ?? []), ...adds.impulses] } : {}),
    };
    await writeWhole(path, `${JSON.stringify(next, null, 1)}\n`);
    done.push(() => writeWhole(path, text));
  };
  const changes = (p: Place) =>
    !p.here || Boolean(p.adds && (p.adds.files.length || p.adds.instruments.length || p.adds.impulses.length));
  return {
    renamed: new Map(places.filter((p) => p.to !== p.s.c.id).map((p) => [p.s.c.id, p.to])),
    count: places.filter(changes).length,
    async commit() {
      if (!places.some(changes)) return;
      try {
        for (const p of places) {
          if (p.here) await addTo(p, p.here);
          else await install(p);
        }
      } catch (err) {
        await undo();
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOSPC') throw new SongFileError(NO_ROOM, 507);
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
          throw new SongFileError(
            'A pack here couldn’t be written to as this song file was taken: nothing was changed',
            409,
          );
        throw err;
      }
      for (const [id, hashes] of written) o.packs.record(id, hashes);
      o.packs.scan();
    },
    undo,
  };
}
