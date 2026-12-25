/**
 * Projects on disk: one SQLite file in the data folder. Every save keeps the session and its
 * revision; earlier versions are kept too (a few minutes apart), so nothing is ever lost to a bad
 * edit, yours or the AI's.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { freeName, type NewPreset, type Preset } from '@holo/agent/edits';
import { newId, type Project, parseProject } from '@holo/session';
import { namesInText, packsInText } from './pack-refs.ts';
import { type SongStats, songStats, storedStats } from './song-stats.ts';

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
  /** The id of the creation it belongs to, when it knows it (two creations of one name never mix). */
  creationId?: string | null;
}

/** A song as the list has it: its row, and its length and tracks (null: not worked out yet, or none). */
export type ListedSong = ProjectRow & SongStats;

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
 * The packs a song names, as they're kept beside it: found in its saved text (pack-refs.ts's
 * packsInText), each id on a line of its own, between line breaks (`\nmine-x\nmine-y\n`).
 */
function packsNamed(doc: string): string {
  const ids = [...packsInText(doc)].sort();
  return `\n${ids.join('\n')}${ids.length ? '\n' : ''}`;
}

/** Stored songs' text looked through at once, at most, by namesPack (then the server answers what's waiting). */
const TEXT_TURN = 8 * 1024 * 1024;

const SNAPSHOT_EVERY_MS = 3 * 60 * 1000;
const KEEP_SNAPSHOTS = 200;

export class Store {
  private db: DatabaseSync;
  /** How many copies of the database are being made now (`backup`). */
  private copying = 0;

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
    // (creation_id: the id of the creation a song belongs to, which tells two of the same name apart;
    // creation_base: the sha256 of its piece's file as the song last had it, opened or sent, so a Send
    // never writes over a version it hasn't seen)
    for (const column of ['artist', 'album', 'creation_id', 'creation_base'])
      if (!columns.has(column)) this.db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT`);
    // the packs each song names, as it was last saved (`modified`): a table of its own, its rows small, so
    // looking through it never reads a song (see packsNamed)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS song_packs (id TEXT PRIMARY KEY, modified TEXT NOT NULL, packs TEXT NOT NULL)',
    );
    // each song's length and tracks, as it was last saved, kept the same way: the list never reads a song
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS song_stats (id TEXT PRIMARY KEY, modified TEXT NOT NULL, seconds REAL, tracks INTEGER)',
    );
    // your own presets: effects', instruments' sounds, chains and tracks as sounds (agent edits/presets.ts),
    // kept here so every song and every device has them, and copied with holo.db before every update
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, kind TEXT NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, made TEXT NOT NULL)',
    );
  }

  /** Your presets, of a kind (and a type) when asked, by name. */
  presets(kind?: string, type?: string): Preset[] {
    const rows = this.db
      .prepare(
        `SELECT id, kind, type, name, data, made FROM presets WHERE (? IS NULL OR kind = ?) AND (? IS NULL OR type = ?) ORDER BY name COLLATE NOCASE`,
      )
      .all(kind ?? null, kind ?? null, type ?? null, type ?? null) as unknown as (Omit<Preset, 'data'> & {
      data: string;
    })[];
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data) }) as Preset);
  }

  /**
   * A preset kept: one of the same kind, type and name is replaced (saving again updates it), unless
   * `rename` asks for a free name instead ("Warm Vocal 2"), as an import does.
   */
  savePreset(p: NewPreset, rename = false): Preset {
    const same = this.presets(p.kind, p.type);
    const clash = same.find((x) => x.name.toLowerCase() === p.name.trim().toLowerCase());
    const name =
      rename && clash
        ? freeName(
            p.name.trim(),
            same.map((x) => x.name),
          )
        : p.name.trim();
    const id = !rename && clash ? clash.id : newId('pre');
    const made = new Date().toISOString();
    this.db
      .prepare('INSERT OR REPLACE INTO presets (id, kind, type, name, data, made) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, p.kind, p.type, name, JSON.stringify(p.data), made);
    return { id, kind: p.kind, type: p.type, name, data: p.data, made };
  }

  /** A preset renamed: null when there's no such preset; an Error when the name is taken. */
  renamePreset(id: string, name: string): Preset | null {
    const row = this.presets().find((x) => x.id === id);
    if (!row) return null;
    const clean = name.trim();
    if (this.presets(row.kind, row.type).some((x) => x.id !== id && x.name.toLowerCase() === clean.toLowerCase()))
      throw new Error(`There's a preset called "${clean}" already`);
    this.db.prepare('UPDATE presets SET name = ? WHERE id = ?').run(clean, id);
    return { ...row, name: clean };
  }

  /** A preset taken away: whether there was one. */
  deletePreset(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM presets WHERE id = ?').run(id).changes) > 0;
  }

  list(): ListedSong[] {
    return this.db
      .prepare(
        `SELECT p.id, p.title, p.revision, p.created, p.modified, p.creation, p.piece, p.artist, p.album,
           p.creation_id AS creationId, s.seconds, s.tracks
         FROM projects p LEFT JOIN song_stats s ON s.id = p.id AND s.modified = p.modified
         WHERE p.deleted = 0 ORDER BY p.modified DESC`,
      )
      .all() as unknown as ListedSong[];
  }

  get(id: string): Project | null {
    const row = this.db.prepare('SELECT doc FROM projects WHERE id = ? AND deleted = 0').get(id) as
      | { doc: string }
      | undefined;
    return row ? parseProject(JSON.parse(row.doc)) : null;
  }

  /**
   * Whether a song names a pack of this id anywhere (pack-refs.ts), as it is: one in the bin too (saving
   * it again takes it out). Looked up in what's kept of each song's packs; a song not kept yet (saved
   * before that was kept, or by an older HO[LO] since, worked out in the background: indexPacks) is
   * looked through as text, a few megabytes at a time, the server answering whatever's waiting between
   * them. Nothing is worked out or written here.
   */
  async namesPack(id: string): Promise<boolean> {
    const kept = this.db
      .prepare(
        'SELECT 1 FROM song_packs s JOIN projects p ON p.id = s.id WHERE s.modified = p.modified AND instr(s.packs, ?) > 0 LIMIT 1',
      )
      .get(`\n${id}\n`);
    if (kept) return true;
    // (from the last, as the background pass works from the first: one kept meanwhile is looked up)
    const rest = this.db
      .prepare(
        `SELECT p.id AS id, octet_length(p.doc) AS bytes FROM projects p LEFT JOIN song_packs s ON s.id = p.id
         WHERE s.modified IS NOT p.modified ORDER BY p.rowid DESC`,
      )
      .all() as { id: string; bytes: number }[];
    const keptNow = this.db.prepare(
      'SELECT s.packs AS packs FROM song_packs s JOIN projects p ON p.id = s.id WHERE s.id = ? AND s.modified = p.modified',
    );
    const one = this.db.prepare('SELECT doc FROM projects WHERE id = ?');
    let read = 0;
    for (const { id: song, bytes } of rest) {
      const now = keptNow.get(song) as { packs: string } | undefined;
      if (now) {
        if (now.packs.includes(`\n${id}\n`)) return true;
        continue;
      }
      const row = one.get(song) as { doc: string } | undefined;
      if (row && namesInText(row.doc, id)) return true;
      read += bytes;
      if (read >= TEXT_TURN) {
        read = 0;
        await new Promise((ok) => setImmediate(ok));
      }
    }
    return false;
  }

  /**
   * The packs songs name, worked out for those not kept as they were last saved (saved before they were
   * kept, or by an older HO[LO] since), as many as come to `bytes` of their text (one at least), in one
   * transaction: how many were. In the background from start, a little at a time.
   */
  indexPacks(bytes = Number.POSITIVE_INFINITY): number {
    const keep = this.db.prepare('INSERT OR REPLACE INTO song_packs (id, modified, packs) VALUES (?, ?, ?)');
    return this.index('song_packs', bytes, (id, modified, doc) => keep.run(id, modified, packsNamed(doc)));
  }

  /** Songs' lengths and tracks, worked out the same way for those not kept as they were last saved: how many were. */
  indexStats(bytes = Number.POSITIVE_INFINITY): number {
    return this.index('song_stats', bytes, (id, modified, doc) => this.keepStats(id, modified, storedStats(doc)));
  }

  private keepStats(id: string, modified: string, stats: SongStats): void {
    this.db
      .prepare('INSERT OR REPLACE INTO song_stats (id, modified, seconds, tracks) VALUES (?, ?, ?, ?)')
      .run(id, modified, stats.seconds, stats.tracks);
  }

  private index(
    table: 'song_packs' | 'song_stats',
    bytes: number,
    keep: (id: string, modified: string, doc: string) => void,
  ): number {
    const stale = this.db
      .prepare(
        `SELECT p.id AS id, p.modified AS modified, octet_length(p.doc) AS bytes FROM projects p
         LEFT JOIN ${table} s ON s.id = p.id WHERE s.modified IS NOT p.modified ORDER BY p.rowid`,
      )
      .all() as { id: string; modified: string; bytes: number }[];
    if (!stale.length) return 0;
    const one = this.db.prepare('SELECT doc FROM projects WHERE id = ? AND modified = ?');
    let done = 0;
    let read = 0;
    this.db.exec('BEGIN');
    try {
      for (const row of stale) {
        if (done && read + row.bytes > bytes) break;
        read += row.bytes;
        done++;
        const found = one.get(row.id, row.modified) as { doc: string } | undefined;
        if (found) keep(row.id, row.modified, found.doc);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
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

  /**
   * The song of a creation's piece. Given the creation's id, a song that knows its creation's id must
   * have that one (two creations of the same name never cross); a song from before ids goes by name.
   */
  findByOrigin(creation: string, piece: string, creationId?: string | null): ProjectRow | null {
    const row = creationId
      ? this.db
          .prepare(
            'SELECT id, title, revision, created, modified, creation, piece, artist, album FROM projects WHERE deleted = 0 AND piece = ? AND (creation_id = ? OR (creation_id IS NULL AND creation = ?)) ORDER BY modified DESC',
          )
          .get(piece, creationId, creation)
      : this.db
          .prepare(
            'SELECT id, title, revision, created, modified, creation, piece, artist, album FROM projects WHERE deleted = 0 AND creation = ? AND piece = ? ORDER BY modified DESC',
          )
          .get(creation, piece);
    return (row as unknown as ProjectRow | undefined) ?? null;
  }

  /** Which creation (by id) a song belongs to, and the piece file's sha256 it last had. */
  creationLink(id: string): { creationId: string | null; base: string | null } {
    const row = this.db.prepare('SELECT creation_id, creation_base FROM projects WHERE id = ?').get(id) as
      | { creation_id: string | null; creation_base: string | null }
      | undefined;
    return { creationId: row?.creation_id ?? null, base: row?.creation_base ?? null };
  }

  /** Records the creation a song belongs to (its id, when it has one) and the piece file's sha256 it has now. */
  linkCreation(id: string, link: { creationId?: string | null; base?: string | null }): void {
    const now = this.creationLink(id);
    this.db
      .prepare('UPDATE projects SET creation_id = ?, creation_base = ? WHERE id = ?')
      .run(
        link.creationId === undefined ? now.creationId : link.creationId,
        link.base === undefined ? now.base : link.base,
        id,
      );
  }

  /**
   * Writes that belong together, as one: all of them kept or, when one fails, none, and one wait for the
   * disk rather than one each. Within another's, they're part of that one. While the database is being
   * copied each is on its own: SQLite's backup fails when its first step comes in the middle of one.
   */
  private together<T>(writes: () => T): T {
    if (this.db.isTransaction || this.copying) return writes();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const done = writes();
      this.db.exec('COMMIT');
      return done;
    } catch (err) {
      // (a full disk ends it by itself: a ROLLBACK then would fail, and hide why)
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Save a session as the next revision. Returns the saved session, or null on a conflict. */
  save(project: Project, baseRevision: number | null, author: string): Project | null {
    return this.together(() => this.saveNow(project, baseRevision, author));
  }

  private saveNow(project: Project, baseRevision: number | null, author: string): Project | null {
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
      .run(saved.id, saved.modified, packsNamed(doc));
    this.keepStats(saved.id, saved.modified, songStats(saved));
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
    this.keepRevision(id, row.revision, row.doc, author);
    return row.revision;
  }

  /**
   * A song as one of its revisions had it (`doc`, as saved), kept in its history (one already kept is
   * left as it is), though it may no longer be the latest: the revision a studio picked up while the
   * agent saved again.
   */
  keepRevision(id: string, revision: number, doc: string, author: string): void {
    this.together(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO revisions (project, revision, saved, author, doc) VALUES (?, ?, ?, ?, ?)')
        .run(id, revision, new Date().toISOString(), author, doc);
      this.trim(id);
    });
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

  /** Whether a song is in the bin (moved there: its row kept, its recordings gone). */
  binned(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM projects WHERE id = ? AND deleted = 1').get(id) !== undefined;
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
  async backup(path: string): Promise<number> {
    this.copying++;
    try {
      return await backup(this.db, path);
    } finally {
      this.copying--;
    }
  }

  close(): void {
    this.db.close();
  }
}
