/**
 * The packs a song plays that this computer doesn't have, of those HO[LO] can install. A song made
 * elsewhere (the demo song an installed copy starts with, a backup, someone else's) plays its tracks on
 * them silently until they're in; the studio says so in one line, and installs them only when asked.
 */
import { songImpulses, songKits } from '@holo/engine';
import { type Project, performed } from '@holo/session';
import type { AvailablePack } from '../audio/installs.ts';

/** The packs a song's heard tracks play (their instruments, the kits their plugins play, their spaces' responses), by id. */
export function packsOf(project: Project): string[] {
  const song = performed(project);
  const ids = new Set<string>();
  for (const t of song.tracks)
    for (const i of [t.instrument, ...t.articulations.map((a) => a.instrument)])
      if (i.type === 'sampler' || i.type === 'performance') ids.add(i.pack);
  for (const kit of songKits(song)) ids.add(kit.split('/')[0] ?? '');
  for (const { source } of songImpulses(song, 48000)) if (source.kind === 'file') ids.add(source.pack);
  ids.delete('');
  return [...ids].sort();
}

export interface MissingPacks {
  /** What Install installs, those they require first. */
  ids: string[];
  /** The packs the song plays, by name. */
  names: string[];
  /** The room they take. */
  bytes: number;
}

/**
 * Of the packs a song plays, those not installed that HO[LO] offers (`offered`: the pinned packs, each
 * marked installed or not; null until they're known, and then nothing is said). `installed`: what the
 * library has now (it knows of an install first). Null when none is missing.
 */
export function missingPacks(
  used: readonly string[],
  installed: readonly { id: string }[],
  offered: readonly AvailablePack[] | null,
): MissingPacks | null {
  if (!offered) return null;
  const have = new Set(installed.map((p) => p.id));
  const byId = new Map(offered.map((p) => [p.id, p]));
  const lacking = (id: string) => {
    const p = byId.get(id);
    return p !== undefined && !p.installed && !have.has(id);
  };
  const songs = used.filter(lacking);
  if (!songs.length) return null;
  const ids: string[] = [];
  const add = (id: string, path: string[]) => {
    if (ids.includes(id) || path.includes(id) || !lacking(id)) return;
    for (const r of byId.get(id)?.requires ?? []) add(r, [...path, id]);
    ids.push(id);
  };
  for (const id of songs) add(id, []);
  return {
    ids,
    names: songs.map((id) => byId.get(id)?.name ?? id),
    bytes: ids.reduce((sum, id) => sum + (byId.get(id)?.bytes ?? 0), 0),
  };
}

/** Names as a sentence says them: "A", "A and B", "A, B and C". */
export function andList(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
