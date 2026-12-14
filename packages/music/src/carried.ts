/**
 * The packs of your own a private project carries: those you imported yourself (no other computer can
 * install them) that its songs play, trimmed to what they play, in `.holo/packs/<id>/` as a song file
 * carries them (`holo-pack.json`, and the files it names under `files/`). They're kept in the project's
 * private repository, never its own: so its music builds wherever that repository is cloned. A carried
 * pack's files are read from there, never fetched.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { PRIVATE_DIR } from './manifest.ts';
import type { PackManifest, PinnedPack } from './packs.ts';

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

/**
 * What the carried packs a song plays are made of, for its build's fingerprint: each map's bytes, and
 * each file it names by size and time (a carried file changes only when it's carried again).
 */
export function carriedPrint(packs: readonly PinnedPack[], ids: ReadonlySet<string>): string {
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
