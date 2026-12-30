/**
 * Songs: the open song on top, with Export (its bounce, its stems, its file, MIDI and score, and the
 * bounces kept on the host); then the songs, grouped: your own, each artist (their albums inside), each
 * album by no one said, then each experience's, with the engine each experience builds with. A group
 * folds, as this device last left it. A search finds songs across them all, in one list. A new song
 * and an import are behind the dialog's New.
 */

import type { Op } from '@holo/session';
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Disc3,
  Download,
  Ellipsis,
  FileMusic,
  FileText,
  FolderOpen,
  Gauge,
  History,
  MessageSquareText,
  Mic,
  Music2,
  Package,
  Pencil,
  Plus,
  Search,
  Share,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  apply,
  binSong,
  bounceClock,
  bounceSong,
  deleteListedBounce,
  exportMidi,
  exportScore,
  exportSong,
  getCreationsCopy,
  IMPORT_ACCEPT,
  importMidiFile,
  openPiece,
  openProject,
  renameSong,
  saveListedBounce,
} from '../app/actions.ts';
import { agent, isOn, songSigns, useAgent } from '../app/agent.ts';
import { api, type Creation, type CreationPiece, type ProjectRow } from '../app/api.ts';
import { diskSize } from '../app/disk-size.ts';
import { type ListedBounce, songBounces } from '../app/host-bounce.ts';
import { isTouch } from '../app/layout.ts';
import { type LinksList, loadLinks, onLinksChange, setSharing } from '../app/links.ts';
import { shareWords } from '../app/shares.ts';
import {
  engineBadge,
  groupCount,
  groupRows,
  groupSongs,
  isFolded,
  type SongGroup,
  searchSongs,
  shareOf,
  shortTitle,
  shortWhen,
  songCreation,
  songDetailNames,
  songPlace,
} from '../app/songs.ts';
import { openBar, store, toast, useApp } from '../app/store.ts';
import { CommentsText, commentLine } from './Comments.tsx';
import { speakOnOpen } from './command-field.tsx';
import { useFocusInside } from './focus-inside.ts';
import { type MenuEntry, openMenuAt } from './menu.tsx';
import { ShareStatus, whenSeen } from './ShareStatus.tsx';

/** Songs' menu item that brings in the open song's copy from its experience: by its title when that fits. */
const getCopyLabel = (title: string | null) => (title ? `Get its copy from ${title}` : 'Get the copy from its folder');

/**
 * What's known of a song's length, tracks and size on the host, each as it's shown, in that order;
 * what isn't known, or there's none of (an empty song, one with no recordings), is left out.
 */
export function songStats(
  r: Pick<ProjectRow, 'seconds' | 'tracks' | 'bytes'>,
  only: readonly ('length' | 'tracks' | 'size')[] = ['length', 'tracks', 'size'],
): string {
  const said = {
    length: r.seconds ? bounceClock(r.seconds) : '',
    tracks: r.tracks ? (r.tracks === 1 ? '1 track' : `${r.tracks} tracks`) : '',
    size: r.bytes ? diskSize(r.bytes) : '',
  };
  return only
    .map((k) => said[k])
    .filter(Boolean)
    .join(' · ');
}

/** Enter or Space on a row that isn't a button (it holds one of its own) acts as a click. */
function pressable(open: () => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    open();
  };
}

/**
 * A song's icon in the list. With the agent on: a ring in its place while a request works on the
 * song, and a dot on it while that request's reply hasn't been read, whichever device asked.
 */
function SongIcon({ sign }: { sign: 'busy' | 'done' | undefined }) {
  if (!sign) return <FileMusic size={16} className="muted" />;
  const says = sign === 'busy' ? 'The agent is at work on this song' : 'A reply is waiting on this song';
  return (
    <span className="song-sign" role="img" aria-label={says} title={says}>
      {sign === 'busy' ? (
        <span className="ring" />
      ) : (
        <>
          <FileMusic size={16} className="muted" />
          <span className="song-dot" />
        </>
      )}
    </span>
  );
}

type Change = (change: (rows: ListedBounce[]) => ListedBounce[]) => void;

/**
 * The bounces a song keeps on the host, asked for again when a bounce has just been made; and a way
 * to change the list here (one deleted goes from it at once).
 */
export function useSongBounces(id: string | null): [ListedBounce[], Change] {
  const [rows, setRows] = useState<ListedBounce[]>([]);
  const making = useApp((s) => s.bouncing !== null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `making` is why it's asked again
  useEffect(() => {
    if (!id) {
      setRows([]);
      return;
    }
    let stale = false;
    void songBounces(id).then(
      (list) => {
        if (!stale) setRows(list);
      },
      () => {
        if (!stale) setRows([]);
      },
    );
    return () => {
      stale = true;
    };
  }, [id, making]);
  return [rows, setRows];
}

/** A song's new name kept, when there is one: whether it was. */
async function saveName(r: ProjectRow, typed: string): Promise<boolean> {
  const name = typed.trim();
  return !!name && name !== r.title && (await renameSong(r.id, name));
}

/** A song's artist and album kept, when they've changed: whether they were (it's said when they couldn't be). */
async function saveDetails(r: ProjectRow, artist: string, album: string): Promise<boolean> {
  const tidy = (s: string) => s.trim().replace(/\s+/g, ' ') || null;
  const next = { artist: tidy(artist), album: tidy(album) };
  if (next.artist === r.artist && next.album === r.album) return false;
  try {
    await api.setDetails(r.id, next);
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return false;
  }
}

export function SongGroups({
  rows,
  creations,
  current,
  bounces,
  when,
  reload,
  onExport,
  onComments,
  onLevels,
  onRename,
  onDetails,
}: {
  rows: ProjectRow[] | null;
  creations: Creation[];
  current: string | null;
  /** The open song's bounces kept on the host (its card says how many). */
  bounces: readonly ListedBounce[];
  when: (iso: string) => string;
  reload: () => void;
  /** The open song's Export was pressed. */
  onExport: () => void;
  /** A song's Comments was picked. */
  onComments: (song: { id: string; title: string }) => void;
  /** A group's or an album's Levels was pressed. */
  onLevels: (title: string, songs: { id: string; title: string }[]) => void;
  /** On a touch screen, a song's Rename or its Artist and album was picked (with a mouse, its row asks). */
  onRename: (song: ProjectRow) => void;
  onDetails: (song: ProjectRow) => void;
}) {
  const songComment = useApp((s) => s.project?.notes ?? '');
  // the linked computers: what this device may do about them, and those unlinked
  const [links, setLinks] = useState<LinksList | null>(null);
  useEffect(() => {
    const load = () => void loadLinks().then(setLinks, () => undefined);
    load();
    return onLinksChange(load);
  }, []);
  // what the search has so far
  const [query, setQuery] = useState('');
  // the song whose Move to the bin was picked: it asks on its row before it goes
  const [binning, setBinning] = useState<string | null>(null);
  // the song being renamed, and its name so far
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  // the song whose artist and album are being set, and them so far
  const [describing, setDescribing] = useState<string | null>(null);
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const folds = useApp((s) => s.songFolds);
  // the requests to the agent, by song, whichever device asked: at work, or replied to and not read
  const signs = songSigns(useAgent((a) => a));
  // the songs whose piece changed in its experience since they last had it (sent, or opened)
  const changedSongs = new Set(
    creations.flatMap((c) => c.pieces.flatMap((p) => (p.changed && p.project ? [p.project] : []))),
  );
  if (rows === null) return <div className="list-item muted">Loading…</div>;
  const groups = groupSongs(rows, creations, links?.past);
  const hits = searchSongs(groups, query);
  const names = songDetailNames(rows);
  const open = rows.find((r) => r.id === current);
  const openGroup = groups.find(
    (g) => g.songs.some((r) => r.id === current) || g.albums.some((a) => a.songs.some((r) => r.id === current)),
  );
  const fold = (g: SongGroup) =>
    store.set((s) => ({ songFolds: { ...s.songFolds, [g.key]: !isFolded(g, s.songFolds) } }));
  const describe = async (r: ProjectRow) => {
    setDescribing(null);
    if (await saveDetails(r, artist, album)) reload();
  };
  const rename = async (r: ProjectRow) => {
    setRenaming(null);
    if (await saveName(r, newName)) reload();
  };
  /** A creation's song to the bin: asked, in a dialog, whether its piece leaves the creation too. */
  const askBin = (r: ProjectRow) => {
    const c = songCreation(creations, r.creation ?? undefined, r.creationId);
    store.set({
      binAsk: {
        id: r.id,
        title: r.title,
        piece: r.piece ?? '',
        creation: c?.title ?? r.creation ?? '',
        private: c?.layout === 'private',
        on: c?.on ?? null,
      },
    });
  };
  // a song's ⋯: rename, its artist and album, the bin; its dates at the foot
  const entries = (r: ProjectRow): MenuEntry[] => [
    { heading: r.title },
    {
      label: 'Rename',
      icon: <Pencil size={14} />,
      onSelect: () => {
        setBinning(null);
        if (isTouch()) return onRename(r);
        setDescribing(null);
        setNewName(r.title);
        setRenaming(r.id);
      },
    },
    ...(r.creation
      ? []
      : [
          {
            label: 'Artist and album',
            icon: <Disc3 size={14} />,
            hint: [r.artist, r.album].filter(Boolean).join(' · ') || undefined,
            onSelect: () => {
              setBinning(null);
              if (isTouch()) return onDetails(r);
              setRenaming(null);
              setArtist(r.artist ?? '');
              setAlbum(r.album ?? '');
              setDescribing(r.id);
            },
          },
        ]),
    {
      label: 'Comments',
      icon: <MessageSquareText size={14} />,
      // (the open song's are at hand; another's are read when its sheet opens)
      hint: r.id === current ? commentLine(songComment, 18) || undefined : undefined,
      onSelect: () => onComments({ id: r.id, title: r.title }),
    },
    // the open song, an experience's: its piece as it is there now, in its place as one undo step (the
    // experience named when its title fits)
    ...(r.id === current && r.creation
      ? [
          {
            label: getCopyLabel(shortTitle(songCreation(creations, r.creation, r.creationId)?.title)),
            icon: <Download size={14} />,
            hint: changedSongs.has(r.id) ? 'changed there' : undefined,
            onSelect: () =>
              void getCreationsCopy().then((got) => {
                if (got) store.set({ dialog: null });
              }),
          },
        ]
      : []),
    'sep',
    {
      label: 'Move to the bin',
      icon: <Trash2 size={14} />,
      danger: true,
      // (an experience's song asks too whether its piece leaves it; another, on its row)
      onSelect: () => (r.creation && r.piece ? askBin(r) : setBinning(r.id)),
    },
    ...(songStats(r) ? [{ note: songStats(r) }] : []),
    { note: `Saved ${when(r.modified)} · made ${when(r.created)}` },
  ];
  const fieldKeys = (save: () => void, cancel: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') save();
    else if (e.key === 'Escape') {
      e.stopPropagation();
      cancel();
    }
  };
  /** A song's row: its name (and a quiet line under it), when it was saved, and its ⋯. */
  const songRow = (r: ProjectRow, under: string | null = r.piece) => {
    const active = current === r.id ? ' active' : '';
    if (describing === r.id)
      return (
        <div key={r.id} className={`list-item renaming details${active}`}>
          <Disc3 size={16} className="muted" />
          <input
            className="input"
            // biome-ignore lint/a11y/noAutofocus: the fields appear because Artist and album was picked
            autoFocus
            list="song-artists"
            placeholder="Artist"
            aria-label={`Who ${r.title} is by`}
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            onKeyDown={fieldKeys(
              () => void describe(r),
              () => setDescribing(null),
            )}
          />
          <input
            className="input"
            list="song-albums"
            placeholder="Album"
            aria-label={`The album ${r.title} is on`}
            value={album}
            onChange={(e) => setAlbum(e.target.value)}
            onKeyDown={fieldKeys(
              () => void describe(r),
              () => setDescribing(null),
            )}
          />
          <button type="button" className="btn primary" onClick={() => void describe(r)}>
            Save
          </button>
          <button type="button" className="btn ghost" onClick={() => setDescribing(null)}>
            Cancel
          </button>
        </div>
      );
    if (renaming === r.id)
      return (
        <div key={r.id} className={`list-item renaming${active}`}>
          <FileMusic size={16} className="muted" />
          <input
            className="input"
            // biome-ignore lint/a11y/noAutofocus: the field appears because Rename was picked
            autoFocus
            aria-label={`A new name for ${r.title}`}
            value={newName}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={fieldKeys(
              () => void rename(r),
              () => setRenaming(null),
            )}
          />
          <button type="button" className="btn primary" disabled={!newName.trim()} onClick={() => void rename(r)}>
            Rename
          </button>
          <button type="button" className="btn ghost" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </div>
      );
    return (
      // biome-ignore lint/a11y/useSemanticElements: a row with a button of its own (its ⋯) can't be a button itself
      <div
        key={r.id}
        className={`list-item song-row${active}`}
        role="button"
        tabIndex={0}
        aria-current={current === r.id ? 'true' : undefined}
        onClick={() => void openProject(r.id)}
        onKeyDown={pressable(() => void openProject(r.id))}
      >
        <SongIcon sign={signs.get(r.id)} />
        <span className="song-name">
          <span className="strong">{r.title}</span>
          {(under || changedSongs.has(r.id) || r.waitingFor !== undefined) && (
            <span className="muted">
              {[waitingText(r), under, changedSongs.has(r.id) ? 'changed there' : ''].filter(Boolean).join(' · ')}
            </span>
          )}
        </span>
        {binning === r.id ? (
          <span className="hstack song-asking" onClick={(e) => e.stopPropagation()}>
            <span className="muted">Move to the bin?</span>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setBinning(null);
                // (a reply waiting on it has nowhere to be read: its dot goes with the song; the open
                // song's place is taken by an empty one)
                void binSong(r.id).then(
                  () => {
                    agent.dispatch({ type: 'seen', project: r.id });
                    reload();
                  },
                  (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error', 8000),
                );
              }}
            >
              Move
            </button>
            <button type="button" className="btn ghost" onClick={() => setBinning(null)}>
              Keep
            </button>
          </span>
        ) : (
          <>
            {/* (its length on a computer; on a phone, in its ⋯) */}
            <span className="meta length" title={songStats(r) || undefined}>
              {songStats(r, ['length'])}
            </span>
            <span className="meta" title={`Saved ${when(r.modified)} · made ${when(r.created)}`}>
              {shortWhen(r.modified)}
            </span>
            <button
              type="button"
              className="btn ghost icon song-more"
              title="Rename, artist and album, move to the bin"
              aria-label={`More for ${r.title}`}
              onClick={(e) => {
                e.stopPropagation();
                openMenuAt(e.currentTarget, entries(r));
              }}
            >
              <Ellipsis />
            </button>
          </>
        )}
      </div>
    );
  };
  /** Levels, for songs that belong together: two or more (one has nothing to be set against). */
  const levelsButton = (title: string, songs: readonly ProjectRow[]) =>
    songs.length > 1 && (
      <button
        type="button"
        className="btn ghost song-levels"
        title={`How loud the songs of ${title} are next to each other`}
        aria-label={`Levels of ${title}`}
        onClick={() =>
          onLevels(
            title,
            songs.map((s) => ({ id: s.id, title: s.title })),
          )
        }
      >
        <Gauge size={13} /> Levels
      </button>
    );
  /** A piece in an experience's folder, not yet open in the studio: pressed, it opens. */
  const pieceRow = (g: SongGroup, p: CreationPiece, place?: string) => (
    <button
      key={`${g.key}:${p.piece}`}
      type="button"
      className="list-item song-row"
      title="In its folder: pressed, it opens in the studio"
      onClick={() => void openPiece(g.creation?.name ?? g.key, p.piece, g.creation?.id)}
    >
      <FolderOpen size={16} className="muted" />
      <span className="song-name">
        <span className="strong">{p.title}</span>
        <span className="muted">
          {[place, p.piece, 'in its folder', p.edited > 0 ? `${p.edited} edited` : ''].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="meta">{p.modified ? shortWhen(p.modified) : ''}</span>
    </button>
  );
  const groupView = (g: SongGroup) => {
    const folded = isFolded(g, folds);
    const badge = engineBadge(g.title, g.creation?.engine ?? null);
    const count = groupCount(g);
    // beside its name: how many albums an artist has; an experience's folder, when its title isn't that,
    // or the computer it's on (linked here), and whether that's connected
    const made = g.creation;
    const share = shareOf(g);
    const about =
      g.kind === 'artist' && g.albums.length
        ? g.albums.length === 1
          ? '1 album'
          : `${g.albums.length} albums`
        : g.kind !== 'creation'
          ? ''
          : share
            ? shareWords(share, whenSeen).short
            : made && made.name !== g.title
              ? made.name
              : '';
    return (
      <section className="song-group" aria-label={g.title}>
        <div className="song-group-line">
          <button type="button" className="song-group-head" aria-expanded={!folded} onClick={() => fold(g)}>
            {folded ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
            <span className="song-group-title">{g.title}</span>
            {about && <span className="muted">{about}</span>}
            <span className="count">{count}</span>
          </button>
          {levelsButton(g.title, groupRows(g))}
        </div>
        {!folded && (
          <>
            {badge && (
              <span className="engine-badge" title={badge.detail}>
                <History size={12} /> {badge.text}
              </span>
            )}
            {share && (
              <ShareStatus
                share={share}
                onShare={
                  links?.canApprove && made?.link && made.id
                    ? () =>
                        void setSharing(made.link as string, made.id as string, true).catch((err: unknown) =>
                          toast(err instanceof Error ? err.message : String(err), 'error', 8000),
                        )
                    : null
                }
              />
            )}
            <div className="list boxed">
              {count === 0 && (
                <div className="list-item muted still">
                  {g.kind === 'creation' ? (g.creation?.exportHelp ?? 'No songs yet.') : 'No songs yet.'}
                </div>
              )}
              {g.songs.map((r) => songRow(r))}
              {g.albums.flatMap((a) => [
                <div key={`${g.key}/${a.album}`} className="song-album">
                  <Disc3 size={13} aria-hidden="true" />
                  <span>{a.album}</span>
                  <span className="count">{a.songs.length}</span>
                  {/* (an artist with one album and nothing else: the group's own Levels is this one's) */}
                  {groupRows(g).length > a.songs.length && levelsButton(a.album, a.songs)}
                </div>,
                ...a.songs.map((r) => songRow(r)),
              ])}
              {g.pieces.map((p) => pieceRow(g, p))}
            </div>
          </>
        )}
      </section>
    );
  };
  const experiences = groups.findIndex((g) => g.kind === 'creation');
  return (
    <>
      <div className="song-search">
        <Search aria-hidden="true" />
        <input
          className="input"
          type="search"
          placeholder="Search songs, artists, albums"
          aria-label="Search songs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Escape clears the search first, and closes the dialog only when there's none
            if (e.key === 'Escape' && query) {
              e.stopPropagation();
              setQuery('');
            }
          }}
        />
      </div>
      <datalist id="song-artists">
        {names.artists.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <datalist id="song-albums">
        {names.albums.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      {hits ? (
        hits.length === 0 ? (
          <div className="list-item muted still">No songs match "{query.trim()}".</div>
        ) : (
          <>
            <div className="label song-section">{hits.length === 1 ? '1 song' : `${hits.length} songs`}</div>
            <div className="list boxed">
              {hits.map((h) =>
                h.song
                  ? songRow(h.song, songPlace(h.song, h.group))
                  : h.piece && pieceRow(h.group, h.piece, h.group.title),
              )}
            </div>
          </>
        )
      ) : (
        <>
          {open && openGroup && (
            <OpenSong row={open} place={songPlace(open, openGroup)} bounces={bounces} onExport={onExport} />
          )}
          {groups.map((g, i) => (
            <Fragment key={g.key || '-own'}>
              {i === experiences && <div className="label song-section">Experiences</div>}
              {groupView(g)}
            </Fragment>
          ))}
        </>
      )}
    </>
  );
}

/** A song whose Send waits, in words: for its experience's computer, or the runner here ('' for any other). */
export const waitingText = (r: Pick<ProjectRow, 'waitingFor'>): string =>
  r.waitingFor === undefined ? '' : `waiting for ${r.waitingFor || 'the runner'}`;

/** What a song has kept on the host, counted: "2 bounces", "1 set of stems", "3 bounces and 1 set of stems". */
export function bouncesCount(rows: readonly Pick<ListedBounce, 'stems'>[]): string {
  const stems = rows.filter((r) => r.stems).length;
  const mixes = rows.length - stems;
  return [
    mixes ? (mixes === 1 ? '1 bounce' : `${mixes} bounces`) : '',
    stems ? (stems === 1 ? '1 set of stems' : `${stems} sets of stems`) : '',
  ]
    .filter(Boolean)
    .join(' and ');
}

/** The open song, over the groups: its name, where it's filed, and Export. */
function OpenSong({
  row,
  place,
  bounces,
  onExport,
}: {
  row: ProjectRow;
  place: string;
  bounces: readonly ListedBounce[];
  onExport: () => void;
}) {
  const stats = songStats(row, ['length', 'size']);
  const kept =
    waitingText(row) || (bounces.length ? `${bouncesCount(bounces)} kept` : `saved ${shortWhen(row.modified)}`);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card of words and one button, not a form's set of fields
    <div className="song-open" role="group" aria-label="The open song">
      <FileMusic aria-hidden="true" />
      <span className="song-open-text">
        <span className="label">
          Open now{' '}
          {stats && (
            <span className="label-more" title={songStats(row)}>
              {stats}
            </span>
          )}
        </span>
        <span className="strong">{row.title}</span>
        <span className="meta">
          {place} · {kept}
        </span>
      </span>
      <button
        type="button"
        className="btn"
        title="Bounce it to a WAV or FLAC, make its stems, or save it as a song file, MIDI or a score; and the bounces it keeps on the host"
        onClick={onExport}
      >
        <Share /> Export
      </button>
    </div>
  );
}

/**
 * A sheet over Songs (Export, New): up from the bottom on a phone, in the middle on a bigger screen.
 * The keyboard moves into it while it's up, and back to what opened it after; Escape, its X or a
 * press beside it puts it away, leaving Songs open. One that's typed in (`typed`) is by the top of a
 * touch screen instead, clear of its keyboard.
 */
export function SongsSheet({
  label,
  title,
  className,
  typed,
  onClose,
  children,
}: {
  label?: string;
  title: string;
  className?: string;
  typed?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useFocusInside(box);
  return (
    <>
      {/* (put away on the click, not the press: the songs under it would take the rest of a tap) */}
      <div className="songs-sheet-scrim" onClick={onClose} />
      <div
        ref={box}
        className={['songs-sheet', typed && 'typed', className].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-label={label ? `${label} ${title}` : title}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          onClose();
        }}
      >
        <div className="songs-sheet-head">
          <div className="songs-sheet-title">
            {label && <span className="label">{label}</span>}
            <h3>{title}</h3>
          </div>
          <button type="button" className="btn ghost icon" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </>
  );
}

/** One of a sheet's actions: its icon, what it is, a line on what it makes, and › where it opens more. */
function SheetAction({
  icon,
  name,
  line,
  more,
  title,
  onClick,
}: {
  icon: ReactNode;
  name: string;
  line: string;
  more?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="list-item song-action" title={title} onClick={onClick}>
      {icon}
      <span className="song-action-text">
        <span className="strong">{name}</span>
        <span className="muted">{line}</span>
      </span>
      {more && <ChevronRight className="song-action-more" aria-hidden="true" />}
    </button>
  );
}

/**
 * Export, for the open song: a bounce or its stems (audio), its song file, MIDI or score (files), and
 * the bounces it keeps on the host, to save on this device again or delete for good.
 */
export function ExportSheet({
  title,
  bounces,
  setBounces,
  when,
  onClose,
}: {
  title: string;
  bounces: readonly ListedBounce[];
  setBounces: Change;
  when: (iso: string) => string;
  onClose: () => void;
}) {
  // (as this device bounces: Settings › Audio › Bounce as)
  const flac = useApp((s) => s.bounceAs) === 'flac';
  return (
    <SongsSheet label="Export" title={title} onClose={onClose}>
      <div className="label">Audio</div>
      <div className="list boxed">
        <SheetAction
          icon={<AudioLines aria-hidden="true" />}
          name={flac ? 'Bounce to FLAC' : 'Bounce to WAV'}
          line={`24-bit${flac ? ' FLAC' : ''}: the whole song, or the cycle when it’s on`}
          title={`Render the song (or the cycle) to a 24-bit ${flac ? 'FLAC' : 'WAV'} (Ctrl B)`}
          onClick={() => {
            store.set({ dialog: null });
            void bounceSong(true);
          }}
        />
        <SheetAction
          icon={<Package aria-hidden="true" />}
          name="Stems"
          line={`A ${flac ? 'FLAC' : 'WAV'} for each track, in one ZIP, made on the host`}
          more
          onClick={() => store.set({ dialog: 'stems' })}
        />
      </div>
      <div className="label">Files</div>
      <div className="list boxed">
        <SheetAction
          icon={<FileMusic aria-hidden="true" />}
          name="Song file (.holo)"
          line="With its recordings and what it plays of your own packs, to open on another computer"
          title="A big pack of yours from before song files takes a while the first time: its files are read through once"
          onClick={() => void exportSong()}
        />
        <SheetAction
          icon={<Music2 aria-hidden="true" />}
          name="MIDI (.mid)"
          line="The notes, for any music program"
          onClick={exportMidi}
        />
        <SheetAction
          icon={<FileText aria-hidden="true" />}
          name="MusicXML"
          line="The score, for MuseScore or another notation program"
          onClick={exportScore}
        />
      </div>
      <KeptBounces rows={bounces} setRows={setBounces} when={when} />
    </SongsSheet>
  );
}

/** How many of a song's bounces show before the rest are asked for. */
const BOUNCES_SHOWN = 3;

/**
 * The open song's bounces, kept with it on the host: each to save on this device again or to delete
 * for good. Nothing is shown of a song with none.
 */
function KeptBounces({
  rows,
  setRows,
  when,
}: {
  rows: readonly ListedBounce[];
  setRows: Change;
  when: (iso: string) => string;
}) {
  const [all, setAll] = useState(false);
  // the bounce whose delete is being asked about
  const [deleting, setDeleting] = useState<string | null>(null);
  // the one whose line is showing (where saving goes through the share sheet, a row follows it)
  const shown = useApp((s) => s.bounced);
  if (!rows.length) return null;
  const remove = async (b: ListedBounce) => {
    setDeleting(null);
    if (await deleteListedBounce(b)) setRows((list) => list.filter((r) => r.file !== b.file));
  };
  const visible = all ? rows : rows.slice(0, BOUNCES_SHOWN);
  return (
    <>
      <div className="label">
        Kept on the host
        <span className="label-more">
          {rows.length} · {diskSize(rows.reduce((sum, b) => sum + b.bytes, 0))}
        </span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a list of files, not a form's set of fields */}
      <div className="list boxed" role="group" aria-label="Bounces kept on the host">
        {visible.map((b) => {
          const made = b.made ? when(new Date(b.made).toISOString()) : '';
          // (a FLAC is said: a WAV is what a bounce has always been)
          const size = [b.seconds === null ? '' : bounceClock(b.seconds), diskSize(b.bytes), b.flac ? 'FLAC' : '']
            .filter(Boolean)
            .join(' · ');
          const details = [made, size].filter(Boolean).join(' · ');
          const mine = shown?.url === b.url ? shown : null;
          return deleting === b.file ? (
            <div key={b.file} className="list-item still song-kept asking">
              <span className="muted grow">
                Delete “{b.title}”{made ? ` of ${made}` : ''} for good?
              </span>
              <span className="hstack">
                <button type="button" className="btn danger" onClick={() => void remove(b)}>
                  Delete
                </button>
                <button type="button" className="btn ghost" onClick={() => setDeleting(null)}>
                  Keep
                </button>
              </span>
            </div>
          ) : (
            <div key={b.file} className="list-item still song-kept">
              {b.stems ? <Package size={16} className="muted" /> : <AudioLines size={16} className="muted" />}
              <span className="song-action-text">
                <span>{b.title}</span>
                <span className="muted">{details}</span>
              </span>
              <button
                type="button"
                className={`btn${mine?.ready ? ' primary' : ' ghost'}${mine && !mine.ready ? '' : ' icon'}`}
                disabled={mine !== null && !mine.ready}
                title={mine?.ready ? 'Save it now' : 'Save on this device'}
                aria-label={`Save ${b.stems ? '' : 'the bounce '}“${b.title}”${made ? ` of ${made}` : ''} on this device`}
                onClick={() => void saveListedBounce(b)}
              >
                {mine && !mine.ready ? 'Getting…' : <Download />}
              </button>
              <button
                type="button"
                className="btn ghost icon"
                title={b.stems ? 'Delete these stems' : 'Delete this bounce'}
                aria-label={`Delete ${b.stems ? '' : 'the bounce '}“${b.title}”${made ? ` of ${made}` : ''}`}
                onClick={() => setDeleting(b.file)}
              >
                <Trash2 />
              </button>
            </div>
          );
        })}
        {!all && rows.length > BOUNCES_SHOWN && (
          <button type="button" className="list-item muted song-kept-all" onClick={() => setAll(true)}>
            All {rows.length}
          </button>
        )}
      </div>
    </>
  );
}

/** Where a new song can go: your songs, an artist (on an album of theirs, or none), an album, an experience. */
export interface SongPlace {
  key: string;
  name: string;
  /** The album, beside its artist's name. */
  sub?: string;
  artist: string | null;
  album: string | null;
  creation: Creation | null;
}

/** The places a new song can go, in the groups' order; your songs first, always. */
export function newSongPlaces(groups: readonly SongGroup[]): SongPlace[] {
  const places: SongPlace[] = [{ key: '', name: 'Your songs', artist: null, album: null, creation: null }];
  for (const g of groups) {
    if (g.kind === 'artist' && g.artist) {
      places.push({ key: g.key, name: g.artist, artist: g.artist, album: null, creation: null });
      for (const a of g.albums)
        places.push({
          key: `${g.key}/${a.album}`,
          name: g.artist,
          sub: a.album,
          artist: g.artist,
          album: a.album,
          creation: null,
        });
    } else if (g.kind === 'album' && g.album)
      places.push({ key: g.key, name: g.album, artist: null, album: g.album, creation: null });
    // (an experience takes new songs into its folder only when it builds its own music)
    else if (g.kind === 'creation' && g.creation?.engine)
      places.push({
        key: g.key,
        name: g.creation.on ? `${g.title} (on ${g.creation.on})` : g.title,
        artist: null,
        album: null,
        creation: g.creation,
      });
  }
  return places;
}

/**
 * New: a name, where the song goes (your songs, an artist and album, an experience that builds its own
 * music), Create; and, apart, a song, MIDI or score brought in from a file.
 */
export function NewSongSheet({
  rows,
  creations,
  onClose,
}: {
  rows: ProjectRow[];
  creations: Creation[];
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [into, setInto] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const places = newSongPlaces(groupSongs(rows, creations));
  const place = places.find((p) => p.key === into) ?? places[0];
  // an experience's song is a file in its folder, named after it: it needs a name
  const ready = !place?.creation || !!name.trim();
  const on = useAgent(isOn);
  /** The song made and opened: its id (null: it couldn't be, and that was said). */
  const create = async (): Promise<string | null> => {
    if (!place || !ready) return null;
    const title = name.trim() || 'Untitled';
    try {
      if (place.creation) {
        const r = await api.newSongFor(place.creation.name, title, place.creation.id);
        // (an experience on a linked computer that isn't connected, or a private one with no runner: it waits, and says so)
        toast(
          `"${r.project.title}" is ${place.creation.title}'s now (${r.waiting ? (r.note ?? 'waiting to be written') : r.path})`,
          'info',
          r.waiting ? 10000 : 3500,
        );
        await openProject(r.project.id);
        return r.project.id;
      }
      const p = await api.create(title);
      if (place.artist || place.album) await api.setDetails(p.id, { artist: place.artist, album: place.album });
      await openProject(p.id);
      return p.id;
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error', 8000);
      return null;
    }
  };
  /** Started by voice: the song made and opened, then its bar, recording (say what it is, hum its melody). */
  const speak = async () => {
    const from = store.get().project?.id ?? null;
    const id = await create();
    if (!id || store.get().project?.id !== id) return;
    speakOnOpen(id, from);
    openBar();
  };
  return (
    <SongsSheet title="New song" typed onClose={onClose}>
      <div className="hstack song-new-line">
        <input
          className="input song-new-name"
          // biome-ignore lint/a11y/noAutofocus: the sheet opens because New was pressed, for this name
          autoFocus
          placeholder="The new song’s name"
          aria-label="The new song’s name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void create()}
        />
        {on && (
          <button
            type="button"
            className="btn icon song-new-mic"
            disabled={!ready}
            title="Start it by voice: say what it is, and hum its melody"
            aria-label="Start it by voice"
            onClick={() => void speak()}
          >
            <Mic aria-hidden="true" />
          </button>
        )}
      </div>
      {places.length > 1 && (
        <>
          <div className="label">In</div>
          <div className="song-chips" role="radiogroup" aria-label="Where the new song goes">
            {places.map((p) => {
              const on = p === place;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a chip that's one of a set, as a radio
                <button
                  key={p.key || '-own'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`song-chip${on ? ' on' : ''}`}
                  onClick={() => setInto(p.key)}
                >
                  {on && <Check aria-hidden="true" />}
                  {p.name}
                  {p.sub && <span className="muted"> · {p.sub}</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
      <button type="button" className="btn primary song-create" disabled={!ready} onClick={() => void create()}>
        <Plus /> Create
      </button>
      <div className="song-or">or bring one in</div>
      <input
        ref={file}
        type="file"
        accept={IMPORT_ACCEPT}
        hidden
        onChange={(e) => e.target.files?.[0] && void importMidiFile(e.target.files[0])}
      />
      <div className="list boxed">
        <SheetAction
          icon={<Upload aria-hidden="true" />}
          name="Import a file"
          line="A song from another computer (.holo), a MIDI file, or a score (MusicXML, .mxl)"
          title="A song from another computer's Export (.holo), a MIDI file, or a score from MuseScore or another notation program (MusicXML, .mxl)"
          onClick={() => file.current?.click()}
        />
      </div>
    </SongsSheet>
  );
}

/** The keyboard into a sheet's first field as it opens, what's there selected (after the sheet has taken it). */
function useFirstField() {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  return field;
}

/**
 * Rename, on a touch screen: a sheet of its own, the field as wide as it goes. (In the song's row, the
 * phone's keyboard, or the bar iOS floats over it, would be over the field.)
 */
export function RenameSheet({ song, reload, onClose }: { song: ProjectRow; reload: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(song.title);
  const field = useFirstField();
  const save = async () => {
    onClose();
    if (await saveName(song, title)) reload();
  };
  return (
    <SongsSheet label="Rename" title={song.title} typed onClose={onClose}>
      <form
        className="song-typed"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {/* (a title, not a name: an iPhone offers a contact's for a field that says name) */}
        <input
          ref={field}
          className="input"
          autoComplete="off"
          enterKeyHint="done"
          aria-label={`A new title for ${song.title}`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button type="submit" className="btn primary" disabled={!title.trim()}>
          Rename
        </button>
      </form>
    </SongsSheet>
  );
}

/** Artist and album, on a touch screen: a sheet of its own, as RenameSheet is. */
export function SongDetailsSheet({
  song,
  reload,
  onClose,
}: {
  song: ProjectRow;
  reload: () => void;
  onClose: () => void;
}) {
  const [artist, setArtist] = useState(song.artist ?? '');
  const [album, setAlbum] = useState(song.album ?? '');
  const field = useFirstField();
  const save = async () => {
    onClose();
    if (await saveDetails(song, artist, album)) reload();
  };
  return (
    <SongsSheet label="Artist and album" title={song.title} typed onClose={onClose}>
      <form
        className="song-typed"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          ref={field}
          className="input"
          list="song-artists"
          enterKeyHint="done"
          placeholder="Artist"
          aria-label={`Who ${song.title} is by`}
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
        <input
          className="input"
          list="song-albums"
          enterKeyHint="done"
          placeholder="Album"
          aria-label={`The album ${song.title} is on`}
          value={album}
          onChange={(e) => setAlbum(e.target.value)}
        />
        <button type="submit" className="btn primary">
          Save
        </button>
      </form>
    </SongsSheet>
  );
}

/**
 * A song's comments, in a sheet over Songs: kept when it's put away. The open song's are an undo step
 * here; another song's are read from the host and changed there (or by a studio that has it open).
 */
export function SongCommentsSheet({ song, onClose }: { song: { id: string; title: string }; onClose: () => void }) {
  const open = useApp((s) => (s.project?.id === song.id ? s.project : null));
  // (another song's, once the host has said: null meanwhile)
  const [theirs, setTheirs] = useState<string | null>(null);
  const before = open ? (open.notes ?? '') : theirs;
  const [value, setValue] = useState<string | null>(open ? (open.notes ?? '') : null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, as the sheet opens for its song
  useEffect(() => {
    if (open) return;
    let gone = false;
    api
      .project(song.id)
      .then((p) => {
        if (gone) return;
        setTheirs(p.notes ?? '');
        setValue((v) => v ?? p.notes ?? '');
      })
      .catch(() => {
        if (gone) return;
        toast(`${song.title}’s comments couldn’t be read`, 'error');
        onClose();
      });
    return () => {
      gone = true;
    };
  }, [song.id]);
  const close = () => {
    const next = (value ?? '').replace(/\s+$/, '');
    if (before !== null && value !== null && next !== before.replace(/\s+$/, '')) {
      const ops: Op[] = [{ op: 'setProject', patch: { notes: next } }];
      if (open) apply(ops, 'Song Comments');
      else
        api.songOps(song.id, ops, 'Song Comments').catch((err: unknown) => {
          toast(`${song.title}’s comments weren’t kept: ${err instanceof Error ? err.message : String(err)}`, 'error');
        });
    }
    onClose();
  };
  return (
    <SongsSheet label="Comments" title={song.title} typed onClose={close}>
      <CommentsText
        label={`${song.title}: comments`}
        value={value ?? ''}
        disabled={value === null}
        placeholder={
          value === null
            ? 'Reading…'
            : 'What’s worth remembering about this song: where it was recorded, who played, what’s still to do…'
        }
        onChange={setValue}
      />
      <button type="button" className="btn primary songs-sheet-done" onClick={close}>
        Done
      </button>
    </SongsSheet>
  );
}
