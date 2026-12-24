/**
 * The Songs dialog's groups: your own songs, then each artist you put some of them by (their albums
 * inside, each with its songs), then each album by no one said, then each experience's (the creation
 * a song belongs to), with the pieces its folder has that the studio hasn't opened yet. You move
 * between several artists' and experiences' music in one studio; each group says whose songs these
 * are and, for an experience, what builds them.
 */

import { newerStudio } from '@holo/host/words';
import { type Field, rank, WEIGHT, words } from '../ui/search.ts';
import type { Creation, CreationEngine, CreationPiece, ProjectRow } from './api.ts';
import type { PastShare } from './links.ts';
import type { Share } from './shares.ts';
import { studioInstall } from './version.ts';

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One of an artist's albums, with its songs (the latest worked on first). */
export interface SongAlbum {
  album: string;
  songs: ProjectRow[];
}

export interface SongGroup {
  /**
   * '' for your own songs, `artist:<name>` for an artist, `album:<name>` for an album by no one said,
   * the creation's id for one (its name, for one from before ids).
   */
  key: string;
  /** Your songs with neither artist nor album; an artist's; an album by no one said; an experience's. */
  kind: 'own' | 'artist' | 'album' | 'creation';
  /** "Your songs", the artist's name, the album's, the creation's. */
  title: string;
  /** An artist group's artist, an album group's album (null for any other group). */
  artist: string | null;
  album: string | null;
  /** As the creations folder has it (null for your own songs, an artist, an album, or a creation that isn't there). */
  creation: Creation | null;
  /** The computer it was on, for one whose computer was unlinked. */
  was: string | null;
  /** Its songs: an artist's on no album (those on one are in `albums`), and every song of any other group. */
  songs: ProjectRow[];
  /** An artist's albums, the latest worked on first (empty for any other group). */
  albums: SongAlbum[];
  /** Pieces in the creation's folder not yet open in the studio. */
  pieces: CreationPiece[];
}

/** When the latest of some songs was worked on ('' for none). */
const latestOf = (songs: readonly ProjectRow[]) => songs.reduce((m, s) => (s.modified > m ? s.modified : m), '');
/** Every song a group has, its albums' too. */
export const groupRows = (g: SongGroup): ProjectRow[] => [...g.songs, ...g.albums.flatMap((a) => a.songs)];
/** Those worked on last first; those with nothing in the studio after them, by title. */
const byLatest = (a: SongGroup, b: SongGroup) =>
  latestOf(groupRows(b)).localeCompare(latestOf(groupRows(a))) || a.title.localeCompare(b.title);

const group = (key: string, kind: SongGroup['kind'], title: string): SongGroup => ({
  key,
  kind,
  title,
  artist: null,
  album: null,
  creation: null,
  was: null,
  songs: [],
  albums: [],
  pieces: [],
});

export function groupSongs(rows: ProjectRow[], creations: Creation[], past: readonly PastShare[] = []): SongGroup[] {
  const own = group('', 'own', 'Your songs');
  const artists = new Map<string, SongGroup>();
  const albums = new Map<string, SongGroup>();
  const groups = new Map<string, SongGroup>();
  // (by id: two creations of one name, one here and one on a linked computer, say, are two groups)
  for (const c of creations) {
    const key = c.id ?? c.name;
    groups.set(key, {
      ...group(key, 'creation', c.title),
      creation: c,
      pieces: c.pieces.filter((p) => !p.project || !rows.some((r) => r.id === p.project)),
    });
  }
  for (const r of rows) {
    if (r.creation) {
      const key = r.creationId ?? r.creation;
      // a song from before ids goes with the creation of its name
      let g =
        groups.get(key) ??
        (r.creationId ? undefined : [...groups.values()].find((x) => x.creation?.name === r.creation));
      if (!g) {
        // (not listed any more: its computer unlinked, say, which still names it)
        const old = past.find((p) => p.id === r.creationId);
        g = { ...group(key, 'creation', old?.title ?? r.creation), was: old?.computer ?? null };
        groups.set(key, g);
      }
      g.songs.push(r);
    } else if (r.artist) {
      // an artist's songs, those on an album inside it: one artist is one group, however many albums
      let g = artists.get(r.artist);
      if (!g) {
        g = { ...group(`artist:${r.artist}`, 'artist', r.artist), artist: r.artist };
        artists.set(r.artist, g);
      }
      if (!r.album) g.songs.push(r);
      else {
        let a = g.albums.find((x) => x.album === r.album);
        if (!a) {
          a = { album: r.album, songs: [] };
          g.albums.push(a);
        }
        a.songs.push(r);
      }
    } else if (r.album) {
      let g = albums.get(r.album);
      if (!g) {
        g = { ...group(`album:${r.album}`, 'album', r.album), album: r.album };
        albums.set(r.album, g);
      }
      g.songs.push(r);
    } else own.songs.push(r);
  }
  for (const g of artists.values())
    g.albums.sort((a, b) => latestOf(b.songs).localeCompare(latestOf(a.songs)) || a.album.localeCompare(b.album));
  // your songs with neither, unless every one has one; then the artists A to Z, the albums by no one
  // said, and the experiences
  const filed = [
    ...[...artists.values()].sort((a, b) => a.title.localeCompare(b.title)),
    ...[...albums.values()].sort(byLatest),
  ];
  return [...(own.songs.length || !filed.length ? [own] : []), ...filed, ...[...groups.values()].sort(byLatest)];
}

/** How an experience on another computer stands, or null (any other group, or one on HO[LO]'s own disk). */
export function shareOf(g: SongGroup): Share | null {
  if (g.kind !== 'creation') return null;
  const waiting = groupRows(g).filter((r) => r.waitingFor).length;
  const c = g.creation;
  if (!c) return { state: 'unlinked', title: g.title, on: g.was, waiting };
  if (!c.on) return null;
  return { state: c.state ?? (c.connected ? 'connected' : 'offline'), title: g.title, on: c.on, seen: c.seen, waiting };
}

/** How many songs a group holds (its albums' and its folder's pieces with them). */
export const groupCount = (g: SongGroup): number => groupRows(g).length + g.pieces.length;

/**
 * Whether a group is folded in Songs: as this device last left it (`folds`, by group key). An
 * experience's starts folded: its songs are built by its own project, and opened less often.
 */
export const isFolded = (g: SongGroup, folds: Readonly<Record<string, boolean>>): boolean =>
  folds[g.key] ?? g.kind === 'creation';

/**
 * The creation a song belongs to, as listed: by the id it knows it by, else (a song from before ids) by
 * its name.
 */
export function songCreation(
  creations: readonly Creation[],
  name: string | undefined,
  id: string | null | undefined,
): Creation | undefined {
  if (!name) return undefined;
  return id ? creations.find((c) => c.id === id) : creations.find((c) => c.name === name);
}

/**
 * An experience's title where a button or a menu item can say it whole ("Keep Lantern Run’s"), or null
 * where it's too long to: the control then says it without the name.
 */
export function shortTitle(title: string | null | undefined): string | null {
  return title && title.length <= 16 ? title : null;
}

/** Where a song is filed, in words: "Your songs", its artist (and album), its album, its experience. */
export function songPlace(row: ProjectRow, g: SongGroup): string {
  if (g.kind === 'creation') return g.title;
  if (row.artist) return row.album ? `${row.artist} · ${row.album}` : row.artist;
  return row.album ?? 'Your songs';
}

/** The artists and albums your songs have, A to Z, to pick from when giving a song one. */
export function songDetailNames(rows: ProjectRow[]): { artists: string[]; albums: string[] } {
  const artists = new Set<string>();
  const albums = new Set<string>();
  for (const r of rows) {
    if (r.creation) continue;
    if (r.artist) artists.add(r.artist);
    if (r.album) albums.add(r.album);
  }
  const az = (s: Set<string>) => [...s].sort((a, b) => a.localeCompare(b));
  return { artists: az(artists), albums: az(albums) };
}

/** A song (or a piece in an experience's folder) a search found, and the group it's in. */
export interface SongHit {
  group: SongGroup;
  song: ProjectRow | null;
  piece: CreationPiece | null;
}

/**
 * The songs and pieces a search finds, best first, in one list: by their names, their artist and
 * album, the piece they are and the experience they're in ("mara" finds everything by Mara Vale).
 * Only when nothing matches as typed do near misses count ("lantrens"). No words: null.
 */
export function searchSongs(groups: SongGroup[], query: string): SongHit[] | null {
  const q = words(query);
  if (!q.length) return null;
  const items: SongHit[] = groups.flatMap((group) => [
    ...groupRows(group).map((song) => ({ group, song, piece: null })),
    ...group.pieces.map((piece) => ({ group, song: null, piece })),
  ]);
  const fields = ({ group: g, song, piece }: SongHit): Field[] => [
    { text: song?.title ?? piece?.title ?? '', weight: WEIGHT.title },
    { text: song?.artist ?? '', weight: WEIGHT.category },
    { text: song?.album ?? '', weight: WEIGHT.category },
    { text: g.kind === 'creation' ? `${g.title} ${g.key}` : '', weight: WEIGHT.source },
    { text: song?.piece ?? piece?.piece ?? '', weight: WEIGHT.note },
  ];
  return rank(q, items, fields).map((x) => x.item);
}

/**
 * A song's stamp, short, for its row: the time today ("8:09 PM"), the day earlier this week ("Wed"),
 * the date this year ("Nov 28"), with the year before then ("Nov 28, 2025"). In the reader's own
 * locale, unless one is given.
 */
export function shortWhen(iso: string, now = new Date(), locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const loc = locale ? [locale] : [];
  // (whole days between the two midnights: a day that changed the clocks is a day)
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (days === 0) return d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' });
  if (days > 0 && days < 7) return d.toLocaleDateString(loc, { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(loc, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(loc, { dateStyle: 'medium' });
}

/**
 * What a group says about the engine its experience builds with, when that isn't the studio's
 * (null when it is, or the creation pins none): a short badge and the longer story.
 */
export function engineBadge(title: string, e: CreationEngine | null): { text: string; detail: string } | null {
  if (!e || e.relation === 'same') return null;
  const day = (iso: string | null) => (iso ? ` of ${iso.slice(0, 10)}` : '');
  const builds = `${title} builds its music with HO[LO]'s engine ${e.label}${day(e.date)} (Node.js ${e.node})`;
  if (e.relation === 'older')
    return {
      text: `Builds with engine ${e.label} · holo update-engine`,
      detail:
        `${builds}; the studio plays a newer one, ${e.studio}${day(e.studioDate)}, so what you hear here can differ ` +
        `from its build. Run holo update-engine in the project to move it to the studio's engine: it rebuilds ` +
        `every song and says how far each one moved.`,
    };
  if (e.relation === 'newer')
    return {
      text: `Builds with a newer engine, ${e.label}`,
      detail: `${builds}, newer than the studio's (${e.studio}${day(e.studioDate)}). ${capital(newerStudio(studioInstall()))} to hear it as it builds.`,
    };
  return {
    text: `Builds with engine ${e.label}`,
    detail: `${builds}, not the studio's (${e.studio}). holo update-engine in the project moves it to the studio's engine.`,
  };
}
