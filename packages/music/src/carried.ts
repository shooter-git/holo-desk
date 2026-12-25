/**
 * The packs of your own a private project carries: those you imported yourself (no other computer can
 * install them) that its songs play, trimmed to what they play, in `.holo/packs/<id>/` as a song file
 * carries them (`holo-pack.json`, and the files it names under `files/`). They're kept in the project's
 * private repository, never its own: so its music builds wherever that repository is cloned. A carried
 * pack's files are read from there, never fetched.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import type { Project } from '@holo/session';
import { PRIVATE_DIR } from './manifest.ts';
import {
  type PackManifest,
  type PinnedPack,
  packPaths,
  songImpulseFiles,
  songInstruments,
  songPacks,
} from './packs.ts';

/** Where a private project keeps the packs of your own its songs play. */
export const OWN_PACKS = `${PRIVATE_DIR}/packs`;

/** A carried pack's file on disk, or null when the path would leave its folder. */
export function carriedFile(pack: Pick<PinnedPack, 'carried'>, path: string): string | null {
  if (!pack.carried) return null;
  const base = join(pack.carried, 'files');
  const file = normalize(join(base, path));
  return file.startsWith(base + sep) ? file : null;
}

/** The packs in a project's carried-packs folder, as pinned packs whose files are read from it. */
export function carriedPacks(dir: string): PinnedPack[] {
  if (!existsSync(dir)) return [];
  const out: PinnedPack[] = [];
  for (const id of readdirSync(dir).sort()) {
    const folder = join(dir, id);
    const map = join(folder, 'holo-pack.json');
    if (!statSync(folder).isDirectory() || !existsSync(map)) continue;
    try {
      const m = JSON.parse(readFileSync(map, 'utf8')) as PackManifest;
      if (m.format !== 'holo-pack' || m.id !== id) continue;
      const { format: _f, version: _v, ...rest } = m;
      out.push({ ...rest, files: {}, carried: folder });
    } catch {
      // a map that doesn't read: a song that plays it says so when it's built
    }
  }
  return out;
}

/** A file's part of a fingerprint: its size and time (a carried file is written only when it changes). */
const stamp = (file: string | null): string[] => {
  const st = file ? statSync(file, { throwIfNoEntry: false }) : undefined;
  return st ? [String(st.size), String(Math.round(st.mtimeMs))] : ['missing'];
};

/**
 * What a song plays of the carried packs, for its build's fingerprint: the maps of the instruments and
 * spaces it plays, and each file they name by its size and time. What only other songs play of a pack
 * isn't in it: carrying more of the pack for them leaves this song's build as it is.
 */
export function carriedPrint(packs: readonly PinnedPack[], project: Project): string {
  const own = new Map(packs.filter((p) => p.carried).map((p) => [p.id, p]));
  const parts: string[] = [];
  const part = (pack: PinnedPack, what: string, name: string, map: Pick<PackManifest, 'instruments' | 'impulses'>) => {
    parts.push(pack.id, what, name, JSON.stringify(map));
    for (const path of packPaths(map)) parts.push(path, ...stamp(carriedFile(pack, path)));
  };
  const byName = (a: { pack: string; name: string }, b: { pack: string; name: string }) =>
    a.pack.localeCompare(b.pack) || a.name.localeCompare(b.name);
  for (const { pack: id, name } of songInstruments(project).sort(byName)) {
    const pack = own.get(id);
    if (pack) part(pack, 'instrument', name, { instruments: pack.instruments.filter((i) => i.name === name) });
  }
  for (const { pack: id, name } of songImpulseFiles(project).sort(byName)) {
    const pack = own.get(id);
    if (pack)
      part(pack, 'space', name, { instruments: [], impulses: (pack.impulses ?? []).filter((r) => r.name === name) });
  }
  return parts.join('\0');
}

/**
 * The same, as engines up to 0.35 made it: each pack a song plays whole, whatever the song plays of it.
 * Only for telling whether a build one of those made is still the song's (`isAsBuilt`).
 */
export function carriedPrintWhole(packs: readonly PinnedPack[], project: Project): string {
  const ids = new Set(songPacks(project));
  const parts: string[] = [];
  for (const p of packs) {
    if (!p.carried || !ids.has(p.id)) continue;
    parts.push(p.id, readFileSync(join(p.carried, 'holo-pack.json'), 'utf8'));
    const base = join(p.carried, 'files');
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const f of readdirSync(d).sort()) {
        const full = join(d, f);
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else parts.push(full.slice(base.length), String(st.size), String(Math.round(st.mtimeMs)));
      }
    };
    walk(base);
  }
  return parts.join('\0');
}
