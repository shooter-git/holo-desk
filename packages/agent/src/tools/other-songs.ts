/**
 * The user's other songs, for the tools that read (docs/agent.md, "The user's other songs"): one named by
 * its title or id, read and measured in place of the song the tools work on, and never changed; which
 * songs belong together (an album, an artist's, an experience's); and an album's levels, side by side.
 */
import type { LevelRow, SongListing } from '../api.ts';
import type { ArgDef, Args } from '../args.ts';
import { plural, str, type ToolContext, ToolError } from './common.ts';

/** A reading tool's `song`. */
export const SONG_ARG: ArgDef = {
  name: 'song',
  type: 'string',
  describe: 'Another of the user\'s songs to read instead, by title or id (song_status "songs" lists them)',
  maxLength: 200,
};

/** A song by its id or title (a title's start, when only one song's starts so). */
export function songNamed(songs: readonly SongListing[], ref: string): SongListing {
  const text = ref.trim();
  const lower = text.toLowerCase();
  const byId = songs.find((s) => s.id === text);
  if (byId) return byId;
  const same = songs.filter((s) => s.title.toLowerCase() === lower);
  const found = same.length ? same : songs.filter((s) => lower && s.title.toLowerCase().startsWith(lower));
  if (found.length === 1) return found[0] as SongListing;
  if (found.length > 1)
    throw new ToolError(
      `"${text}" could be ${found.map((s) => `"${s.title}" [${s.id}]`).join(' or ')}: say which by its id`,
    );
  throw new ToolError(`No song "${text}": song_status with "songs" lists them`);
}

/** The context a reading tool runs in: the song's own, or another's (named by "song"), which it can't change. */
export async function onSong(ctx: ToolContext, args: Args): Promise<ToolContext> {
  const ref = str(args, 'song')?.trim();
  if (!ref) return ctx;
  const song = songNamed(await ctx.api.songs(), ref);
  if (song.here) return ctx;
  const there = ctx.api.other(song.id);
  const ops = () => Promise.reject(new ToolError(`"${song.title}" is only read from here, never changed`));
  return { ...ctx, api: { ...ctx.api, ...there, ops } };
}

/** How the library files a song, in a few words. */
const filed = (s: SongListing): string =>
  s.creation
    ? `${s.creation}${s.piece ? `/${s.piece}` : ''}`
    : [s.artist, s.album && `on "${s.album}"`].filter(Boolean).join(', ');

/** How many songs are listed at once. */
const LISTED = 100;

/** Every song, a line each, newest first. */
export function songLines(songs: readonly SongListing[]): string[] {
  const lines = songs.slice(0, LISTED).map((s) => {
    const where = filed(s);
    return `- "${s.title}" [${s.id}]${where ? `: ${where}` : ''}${s.here ? ' (this song)' : ''}`;
  });
  if (songs.length > LISTED) lines.push(`- … and ${songs.length - LISTED} older ones`);
  return [`The user's songs, the latest worked on first (${songs.length}):`, ...lines];
}

/** A name as it's compared: "Night Songs", "night-songs" and "night songs" are one. */
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The songs an album's levels are of, and what they're called: those of an album, an artist or an
 * experience by name, every song ("all"), or those filed with the song itself.
 */
export function albumOf(songs: readonly SongListing[], name?: string): { name: string; songs: SongListing[] } {
  if (name && plain(name) !== 'all') {
    const want = plain(name);
    for (const field of ['album', 'artist', 'creation'] as const) {
      const of = songs.filter((s) => s[field] && plain(s[field] as string) === want);
      if (of.length) return { name: of[0]?.[field] as string, songs: of };
    }
    const names = [...new Set(songs.flatMap((s) => [s.album, s.artist, s.creation]).filter((x): x is string => !!x))];
    throw new ToolError(
      `No album, artist or experience "${name}"${names.length ? `: there are ${names.map((n) => `"${n}"`).join(', ')}` : ' (no song has one yet: song_set sets them)'}`,
    );
  }
  if (name) return { name: 'every song', songs: [...songs] };
  const here = songs.find((s) => s.here);
  if (!here) throw new ToolError('Say which "album" (an artist or an experience too), or "all"');
  if (here.creation) {
    const of = songs.filter((s) =>
      here.creationId && s.creationId ? s.creationId === here.creationId : s.creation === here.creation,
    );
    return { name: here.creation, songs: of };
  }
  if (here.album)
    return {
      name: here.album,
      songs: songs.filter((s) => !s.creation && s.album === here.album && (s.artist ?? null) === (here.artist ?? null)),
    };
  if (here.artist) return { name: here.artist, songs: songs.filter((s) => !s.creation && s.artist === here.artist) };
  return {
    name: 'the songs with no artist or album',
    songs: songs.filter((s) => !s.creation && !s.artist && !s.album),
  };
}

const db = (v: number | null | undefined) => (v === null || v === undefined ? 'silent' : v.toFixed(1));
/** The middle of some numbers (null: none). */
export function middle(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const half = s.length >> 1;
  return s.length % 2 ? (s[half] as number) : ((s[half - 1] as number) + (s[half] as number)) / 2;
}

/** A song this far from its album's middle (LU) is named: louder or quieter than a step most people hear. */
const APART = 1.5;

/** The songs whose loudness (`of`) stands apart from the middle, in a line; or that they're all near it. */
function apartLine(rows: readonly LevelRow[], what: string, of: (r: LevelRow) => number | null | undefined): string[] {
  const have = rows.flatMap((r) => {
    const v = of(r);
    return typeof v === 'number' ? [{ title: r.title, v }] : [];
  });
  const mid = middle(have.map((h) => h.v));
  if (mid === null || have.length < 2) return [];
  const apart = have.filter((h) => Math.abs(h.v - mid) >= APART).sort((a, b) => a.v - b.v);
  const said = apart.map((h) => `${h.title} ${Math.abs(h.v - mid).toFixed(1)} LU ${h.v < mid ? 'quieter' : 'louder'}`);
  return [
    `${what}, the middle of them is ${db(mid)} LUFS: ${said.length ? said.join(', ') : `every one is within ${APART} LU of it`}.`,
  ];
}

/** An album's levels in words: a line a song, then who stands apart and what's still to come. */
export function levelsText(name: string, rows: readonly LevelRow[], here: string | undefined): string {
  const lines = rows.map((r) => {
    const l = r.levels;
    const mark = r.id === here ? ' (this song)' : '';
    const waits =
      r.state === 'measuring'
        ? `being measured now, ${Math.round((r.progress ?? 0) * 100)}%`
        : r.state === 'waiting'
          ? 'waiting to be measured'
          : '';
    if (!l) return `- ${r.title}${mark}: ${waits || (r.error ? `couldn't be measured (${r.error})` : 'not measured')}`;
    const bounces =
      l.bounced && r.finish
        ? `; bounces at ${db(l.bounced.lufs)} LUFS, peak ${db(l.bounced.peak)} dBTP (aims for ${r.finish.lufs}, ceiling ${r.finish.ceiling})`
        : r.finish
          ? `; its bounces aim for ${r.finish.lufs} LUFS, ceiling ${r.finish.ceiling} (set since)`
          : '; no finish: bounces are as it plays';
    const old = r.stale ? `; changed since it was measured${waits ? `, ${waits}` : ''}` : '';
    const silent = l.silent.length ? `; silent here, its pack isn't installed: ${l.silent.join(', ')}` : '';
    return `- ${r.title}${mark}: plays at ${db(l.played.lufs)} LUFS, its loudest 3 s ${db(l.played.loudest)}, range ${l.played.range === null ? '–' : `${l.played.range.toFixed(1)} LU`}, peak ${db(l.played.peak)} dBTP${bounces}${old}${silent}`;
  });
  const out = [
    `The levels of ${name === 'every song' || name.startsWith('the ') ? name : `"${name}"`} (${plural(rows.length, 'song')}):`,
    ...lines,
  ];
  out.push(...apartLine(rows, 'As they play in the studio', (r) => r.levels?.played.lufs));
  out.push(
    ...apartLine(
      rows,
      'As their bounces are',
      (r) => (r.levels?.bounced ?? (r.finish ? null : r.levels?.played))?.lufs,
    ),
  );
  const aims = new Map<number, string[]>();
  for (const r of rows) if (r.finish) aims.set(r.finish.lufs, [...(aims.get(r.finish.lufs) ?? []), r.title]);
  if (aims.size > 1)
    out.push(
      `Their finishes aim for different loudness: ${[...aims]
        .sort(([a], [b]) => b - a)
        .map(([v, who]) => `${v} LUFS (${who.join(', ')})`)
        .join('; ')}.`,
    );
  const left = rows.filter((r) => r.state).length;
  if (left)
    out.push(
      `${plural(left, 'song')} still to measure: each is rendered whole, which can take minutes, and it goes on in HO[LO] by itself. Don't call again and again, and don't measure those songs one by one (it renders them twice): say it's on its way (the user sees each land in Songs › Levels, and their next request finds them here).`,
    );
  return out.join('\n');
}
