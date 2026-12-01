/**
 * Projects on disk: one SQLite file in the data folder. Every save keeps the session and its
 * revision; earlier versions are kept too (a few minutes apart), so nothing is ever lost to a bad
 * edit, yours or the AI's.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { type Project, parseProject } from '@holo/session';
import { namedInText, packIdsNamed } from './pack-refs.ts';

export interface ProjectRow {
  id: string;
  title: string;
  revision: number;
  created: string;
  modified: string;
  creation: string | null;
  piece: string | null;
  /**
   * Who the song is by and the album it's on (null: not said). The library's, not the song's: they
   * aren't in the session, so setting them makes no new revision and never clashes with an edit.
   */
  artist: string | null;
  album: string | null;
}

/** A song's artist and album as they change: a value sets it, null clears it, left out keeps it. */
export interface SongDetails {
  artist?: string | null;
  album?: string | null;
}

/** An artist's or album's name, at most. */
export const DETAIL_MAX = 120;

/** An artist's or album's name as it's kept: trimmed, its spaces each one; none (null) when empty. */
export const cleanDetail = (raw: string | null): string | null =>
  raw === null ? null : raw.trim().replace(/\s+/g, ' ') || null;

export interface HistoryRow {
  revision: number;
  saved: string;
  author: string | null;
}

/**
 * The packs a song names, as they're kept beside it: each id on a line of its own, between line breaks
 * (`\nmine-x\nmine-y\n`), or `*` for a stored song that can't be read as one (namesPack then looks
 * through its text).
 */
function packsNamed(song: Project | string): string {
  try {
    const ids = packIdsNamed(typeof song === 'string' ? (JSON.parse(song) as Project) : song);
    return `\n${[...ids].sort().join('\n')}${ids.size ? '\n' : ''}`;
  } catch {
    return '*';
  }
}

const SNAPSHOT_EVERY_MS = 3 * 60 * 1000;
const KEEP_SNAPSHOTS = 200;

export class Store {
  private db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, 'holo.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created TEXT NOT NULL,
        modified TEXT NOT NULL,
        doc TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        creation TEXT,
        piece TEXT
      );
      CREATE TABLE IF NOT EXISTS revisions (
        project TEXT NOT NULL,
        revision INTEGER NOT NULL,
        saved TEXT NOT NULL,
        author TEXT,
        doc TEXT NOT NULL,
        PRIMARY KEY (project, revision)
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // added after the first release: a data folder from before gets the columns, empty
    const columns = new Set(
      (this.db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map((c) => c.name),
    );
    for (const column of ['artist', 'album'])
      if (!columns.has(column)) this.db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT`);
    // the packs each song names, as it was last saved (`modified`): a table of its own, its rows small, so
    // looking through it never reads a song (see packsNamed)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS song_packs (id TEXT PRIMARY KEY, modified TEXT NOT NULL, packs TEXT NOT NULL)',
    );
  }

  list(): ProjectRow[] {
    return this.db
      .prepare(
        'SELECT id, title, revision, created, modified, creation, piece, artist, album FROM projects WHERE deleted = 0 ORDER BY modified DESC',
      )
      .all() as unknown as ProjectRow[];
  }

  get(id: string): Project | null {
    const row = this.db.prepare('SELECT doc FROM projects WHERE id = ? AND deleted = 0').get(id) as
      | { doc: string }
      | undefined;
    return row ? parseProject(JSON.parse(row.doc)) : null;
  }

  /**
   * Whether a song (none in the bin) names a pack of this id anywhere (pack-refs.ts), as it is: looked
   * up in what's kept of each song's packs, no song read whole. Songs saved before that was kept (or by
   * an older HO[LO] since) are worked out first, each once; one that can't be read as a song is looked
   * through as text.
   */
  namesPack(id: string): boolean {
    this.indexPacks();
    const kept = this.db
      .prepare("SELECT id, modified, packs FROM song_packs WHERE instr(packs, ?) > 0 OR packs = '*'")
      .all(`\n${id}\n`) as { id: string; modified: string; packs: string }[];
    const song = this.db.prepare('SELECT 1 FROM projects WHERE id = ? AND modified = ? AND deleted = 0');
    const text = this.db.prepare('SELECT 1 FROM projects WHERE id = ? AND (instr(doc, ?) > 0 OR instr(doc, ?) > 0)');
    const [pack, kit] = namedInText(id);
    for (const k of kept) {
      if (!song.get(k.id, k.modified)) continue;
      if (k.packs !== '*' || text.get(k.id, pack as string, kit as string)) return true;
    }
    return false;
  }

  /**
   * The packs songs name, worked out for up to `most` of those not kept as they were last saved (saved
   * before they were kept, or by an older HO[LO] since): how many were. In the background at start, and
   * whatever's left before namesPack looks. (A song in the bin names none; saving it again keeps its own.)
   */
  indexPacks(most = Number.POSITIVE_INFINITY): number {
    const stale = this.db
      .prepare(
        'SELECT p.id, p.modified FROM projects p LEFT JOIN song_packs s ON s.id = p.id WHERE s.modified IS NOT p.modified',
      )
      .all() as { id: string; modified: string }[];
    const one = this.db.prepare('SELECT doc, deleted FROM projects WHERE id = ? AND modified = ?');
    const keep = this.db.prepare('INSERT OR REPLACE INTO song_packs (id, modified, packs) VALUES (?, ?, ?)');
    let done = 0;
    for (const { id, modified } of stale.slice(0, most)) {
      const row = one.get(id, modified) as { doc: string; deleted: number } | undefined;
      if (!row) continue;
      keep.run(id, modified, row.deleted ? '\n' : packsNamed(row.doc));
      done++;
    }
    return done;
  }

  /** One song as the list has it, or null. */
  row(id: string): ProjectRow | null {
    const row = this.db
      .prepare(
        'SELECT id, title, revision, created, modified, creation, piece, artist, album FROM projects WHERE id = ? AND deleted = 0',
      )
      .get(id);
    return (row as unknown as ProjectRow | undefined) ?? null;
  }

  findByOrigin(creation: string, piece: string): ProjectRow | null {
    const row = this.db
      .prepare(
        'SELECT id, title, revision, created, modified, creation, piece, artist, album FROM projects WHERE deleted = 0 AND creation = ? AND piece = ? ORDER BY modified DESC',
      )
      .get(creation, piece);
    return (row as unknown as ProjectRow | undefined) ?? null;
  }

  /** Save a session as the next revision. Returns the saved session, or null on a conflict. */
  save(project: Project, baseRevision: number | null, author: string): Project | null {
    const current = this.db.prepare('SELECT revision FROM projects WHERE id = ?').get(project.id) as
      | { revision: number }
      | undefined;
    if (current && baseRevision !== null && current.revision !== baseRevision) return null;
    const saved: Project = {
      ...project,
      revision: (current?.revision ?? project.revision) + (current ? 1 : 0),
      modified: new Date().toISOString(),
    };
    const doc = JSON.stringify(saved);
    this.db
      .prepare(
        `INSERT INTO projects (id, title, revision, created, modified, doc, deleted, creation, piece)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, revision = excluded.revision,
           modified = excluded.modified, doc = excluded.doc, deleted = 0,
           creation = excluded.creation, piece = excluded.piece`,
      )
      .run(
        saved.id,
        saved.title,
        saved.revision,
        saved.created,
        saved.modified,
        doc,
        saved.origin?.creation ?? null,
        saved.origin?.piece ?? null,
      );
    this.db
      .prepare('INSERT OR REPLACE INTO song_packs (id, modified, packs) VALUES (?, ?, ?)')
      .run(saved.id, saved.modified, packsNamed(saved));
    this.snapshot(saved, doc, author);
    return saved;
  }

  /**
   * A restore point now: the song as saved, kept in its history whatever the last one was (before the
   * agent changes it, say). A revision already kept is the same song, so it's left as it is.
   */
  snapshotNow(id: string, author: string): number | null {
    const row = this.db.prepare('SELECT revision, modified, doc FROM projects WHERE id = ? AND deleted = 0').get(id) as
      | { revision: number; modified: string; doc: string }
      | undefined;
    if (!row) return null;
    this.db
      .prepare('INSERT OR IGNORE INTO revisions (project, revision, saved, author, doc) VALUES (?, ?, ?, ?, ?)')
      .run(id, row.revision, new Date().toISOString(), author, row.doc);
    this.trim(id);
    return row.revision;
  }

  /**
   * A song as one of its revisions had it (`doc`, as saved), kept in its history (one already kept is
   * left as it is), though it may no longer be the latest: the revision a studio picked up while the
   * agent saved again.
   */
  keepRevision(id: string, revision: number, doc: string, author: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO revisions (project, revision, saved, author, doc) VALUES (?, ?, ?, ?, ?)')
      .run(id, revision, new Date().toISOString(), author, doc);
    this.trim(id);
  }

  private snapshot(project: Project, doc: string, author: string): void {
    const last = this.db
      .prepare('SELECT saved, author FROM revisions WHERE project = ? ORDER BY revision DESC LIMIT 1')
      .get(project.id) as { saved: string; author: string | null } | undefined;
    const due = !last || last.author !== author || Date.now() - Date.parse(last.saved) > SNAPSHOT_EVERY_MS;
    if (!due) return;
    this.db
      .prepare('INSERT OR REPLACE INTO revisions (project, revision, saved, author, doc) VALUES (?, ?, ?, ?, ?)')
      .run(project.id, project.revision, project.modified, author, doc);
    this.trim(project.id);
  }

  /** Only the latest few hundred versions are kept. */
  private trim(id: string): void {
    this.db
      .prepare(
        `DELETE FROM revisions WHERE project = ? AND revision NOT IN
         (SELECT revision FROM revisions WHERE project = ? ORDER BY revision DESC LIMIT ?)`,
      )
      .run(id, id, KEEP_SNAPSHOTS);
  }

  history(id: string): HistoryRow[] {
    return this.db
      .prepare('SELECT revision, saved, author FROM revisions WHERE project = ? ORDER BY revision DESC')
      .all(id) as unknown as HistoryRow[];
  }

  revision(id: string, revision: number): Project | null {
    const row = this.db.prepare('SELECT doc FROM revisions WHERE project = ? AND revision = ?').get(id, revision) as
      | { doc: string }
      | undefined;
    return row ? parseProject(JSON.parse(row.doc)) : null;
  }

  /** Set a song's artist or album, or clear them. False when there's no such song. Saving the song keeps them. */
  setDetails(id: string, details: SongDetails): boolean {
    const row = this.db.prepare('SELECT artist, album FROM projects WHERE id = ? AND deleted = 0').get(id) as
      | { artist: string | null; album: string | null }
      | undefined;
    if (!row) return false;
    this.db
      .prepare('UPDATE projects SET artist = ?, album = ? WHERE id = ?')
      .run(
        details.artist === undefined ? row.artist : details.artist,
        details.album === undefined ? row.album : details.album,
        id,
      );
    return true;
  }

  /** Into the bin: hidden from the list, still on disk. */
  remove(id: string): boolean {
    return Number(this.db.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(id).changes) > 0;
  }

  /** The database itself, for the parts of the server that keep tables of their own (the agent's: agent/store.ts). */
  get database(): DatabaseSync {
    return this.db;
  }

  setting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  /**
   * A copy of the whole database in a file of its own (SQLite's online backup: the copy is as the
   * database was at one moment, whatever is saved while it's made). The pages copied.
   */
  backup(path: string): Promise<number> {
    return backup(this.db, path);
  }

  close(): void {
    this.db.close();
  }
}
