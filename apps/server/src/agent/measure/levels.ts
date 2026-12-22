/**
 * An album's levels: each song's loudness as it plays in the studio and as its bounces are, measured on
 * the host and kept, so songs can be set against each other (docs/agent.md, "An album's levels"). The
 * Songs window shows them, and the agent and `holo measure levels` read them.
 *
 * - `GET /api/levels?songs=id,id` answers what's kept of those songs, and how far measuring them has got.
 * - `POST /api/levels {songs, again?}` measures those never measured or changed since (`again`: all of
 *   them), one after another, in the background.
 * - `DELETE /api/levels` stops: what's measured is kept.
 *
 * A whole song is rendered for it, which takes minutes, so songs are only measured when someone asks,
 * and one is handed to the runner only while no other render runs or waits there: a measurement the
 * agent asks for meanwhile waits for one song at most, never for the album.
 *
 * What's kept goes by what's heard of the song (its tracks, mix, tempo, finish…), not its revision:
 * renaming it, moving its cycle or writing a comment leaves its levels up to date.
 */
import { createHash } from 'node:crypto';
import type { Project } from '@holo/session';
import type { Body } from '../check.ts';
import { bad, ID, isObj } from '../check.ts';
import type { JobRouteKit } from '../job-routes/index.ts';
import { Refusal } from '../jobs.ts';
import { planLevels } from './plan.ts';
import type { MeasureAnswer, MeasureRunner } from './runner.ts';
import type { LevelsResult } from './tasks.ts';
import { songNow } from './terminal.ts';

/** Who asks, as the runner keeps its askers. */
const ASKER = 'holo-levels';
/** How many songs one call names, at most. */
const MOST = 500;
/** How long between looks at whether another render is done (ms). */
const LOOK_MS = 1500;
/** How long each wait on the runner is (ms): a stop is noticed at once all the same. */
const WAIT_MS = 30_000;

/** One reading: integrated loudness and the loudest 3 seconds (LUFS), loudness range (LU), true peak (dBTP). */
export interface Level {
  lufs: number | null;
  loudest: number | null;
  range: number | null;
  peak: number | null;
}

/** What's kept of a song. */
export interface SongLevels {
  /** When (ISO). */
  measured: string;
  seconds: number;
  /** As it plays in the studio. */
  played: Level;
  /** As its bounces are; null: it has no finish, so they're as it plays. */
  bounced: Level | null;
  /** Tracks and plugins left silent (a pack that isn't installed): the numbers are without them. */
  silent: string[];
}

export interface LevelRow {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  creation: string | null;
  /** Its finish now: what its bounces aim for. */
  finish: { lufs: number; ceiling: number } | null;
  levels: SongLevels | null;
  /** The song has changed since it was measured. */
  stale: boolean;
  state: 'waiting' | 'measuring' | null;
  /** While it's measured: how far (0–1), and about how many seconds are left. */
  progress?: number;
  eta?: number | null;
  /** Why it couldn't be measured, the last time. */
  error?: string;
}

/** What of a song isn't heard: a change to these leaves its levels as they were. */
const UNHEARD: ReadonlySet<string> = new Set([
  'format',
  'version',
  'id',
  'title',
  'revision',
  'created',
  'modified',
  'markers',
  'chords',
  'busOrder',
  'midiMap',
  'cycle',
  'origin',
  'notes',
  'score',
] satisfies (keyof Project)[]);

/** What's heard of a song, as a short key. */
export function heardKey(song: Project): string {
  const heard = Object.entries(song)
    .filter(([k, v]) => !UNHEARD.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(heard)).digest('hex').slice(0, 24);
}

/** Song ids as a query's "a,b" or a body's list. */
export function songIds(v: unknown): string[] {
  const list = typeof v === 'string' ? v.split(',').filter(Boolean) : v;
  if (
    !Array.isArray(list) ||
    !list.length ||
    list.length > MOST ||
    list.some((x) => typeof x !== 'string' || !ID.test(x))
  )
    throw bad(`songs is a list of song ids (1 to ${MOST})`);
  return [...new Set(list as string[])];
}

type Kit = Pick<JobRouteKit, 'live' | 'store' | 'dataDir'>;

export class Levels {
  private readonly kit: Kit;
  private readonly runner: MeasureRunner;
  private readonly lookMs: number;
  private queue: string[] = [];
  private now: { id: string; progress: number; eta: number | null; stopped: boolean } | null = null;
  private readonly errors = new Map<string, string>();
  /** What a song's row needs of its document, by song, while its revision stays. */
  private readonly known = new Map<string, { revision: number; key: string; finish: LevelRow['finish'] }>();
  private pumping = false;
  private closed = false;

  constructor(kit: Kit, runner: MeasureRunner, lookMs = LOOK_MS) {
    this.kit = kit;
    this.runner = runner;
    this.lookMs = lookMs;
    kit.store.database.exec(
      'CREATE TABLE IF NOT EXISTS song_levels (project TEXT PRIMARY KEY, heard TEXT NOT NULL, data TEXT NOT NULL)',
    );
  }

  /** The songs' levels, in the order asked (one that's gone is left out). */
  rows(ids: readonly string[]): LevelRow[] {
    return ids.flatMap((id) => {
      const row = this.kit.store.row(id);
      const song = row && this.heard(id, row.revision);
      if (!row || !song) return [];
      const kept = this.kept(id);
      const measuring = this.now?.id === id && !this.now.stopped ? this.now : null;
      const error = this.errors.get(id);
      return [
        {
          id,
          title: row.title,
          artist: row.artist,
          album: row.album,
          creation: row.creation,
          finish: song.finish,
          levels: kept?.levels ?? null,
          stale: !!kept && kept.heard !== song.key,
          state: measuring ? 'measuring' : this.queue.includes(id) ? 'waiting' : null,
          ...(measuring ? { progress: measuring.progress, eta: measuring.eta } : {}),
          ...(error ? { error } : {}),
        } satisfies LevelRow,
      ];
    });
  }

  /** Measure the songs that need it (`again`: every one), after those waiting already. */
  measure(ids: readonly string[], again = false): void {
    for (const r of this.rows(ids)) {
      if (r.state || (!again && r.levels && !r.stale)) continue;
      this.errors.delete(r.id);
      this.queue.push(r.id);
    }
    void this.pump();
  }

  /** Stop: the songs waiting are let go, and the one being measured. */
  stop(): void {
    this.queue = [];
    if (!this.now) return;
    this.now.stopped = true;
    this.runner.jobEnded(ASKER, true);
  }

  close(): void {
    this.closed = true;
    this.stop();
  }

  // ---- inside ----

  private heard(id: string, revision: number) {
    const had = this.known.get(id);
    if (had?.revision === revision) return had;
    const song = this.kit.store.get(id);
    if (!song) return null;
    const finish = song.finish ? { lufs: song.finish.lufs, ceiling: song.finish.ceiling } : null;
    const now = { revision, key: heardKey(song), finish };
    this.known.set(id, now);
    return now;
  }

  private kept(id: string): { heard: string; levels: SongLevels } | null {
    const row = this.kit.store.database.prepare('SELECT heard, data FROM song_levels WHERE project = ?').get(id) as
      | { heard: string; data: string }
      | undefined;
    return row ? { heard: row.heard, levels: JSON.parse(row.data) as SongLevels } : null;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.closed) {
        const { running, queued } = this.runner.status().render;
        if (running || queued) {
          await new Promise<void>((done) => {
            setTimeout(done, this.lookMs).unref?.();
          });
          continue;
        }
        const id = this.queue.shift() as string;
        const now = { id, progress: 0, eta: null, stopped: false };
        this.now = now;
        try {
          await this.one(id, now);
        } catch (err) {
          if (!now.stopped) this.errors.set(id, err instanceof Error ? err.message : String(err));
        } finally {
          this.now = null;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async one(id: string, now: NonNullable<Levels['now']>): Promise<void> {
    const song = await songNow(this.kit, id);
    if (now.stopped) return;
    const { key, lane, estimate, input, label } = planLevels({ dataDir: this.kit.dataDir, runner: this.runner }, song);
    const told = (a: Extract<MeasureAnswer, { done: false }>) => {
      now.progress = a.progress;
      now.eta = a.eta;
    };
    let answer = await this.runner.request(
      { job: ASKER, project: id, key, lane, estimate, input, label },
      WAIT_MS,
      told,
    );
    while (!answer.done) {
      told(answer);
      const more = this.runner.check(answer.task, id, ASKER, WAIT_MS, told);
      if (!more) throw new Error('The measurement was lost');
      answer = await more;
    }
    const r = answer.result as LevelsResult;
    const level = (l: LevelsResult['played']): Level => ({
      lufs: l.integrated,
      loudest: l.shortTermMax,
      range: l.range,
      peak: l.truePeak,
    });
    const levels: SongLevels = {
      measured: new Date().toISOString(),
      seconds: r.played.seconds,
      played: level(r.played),
      bounced: r.bounced ? level(r.bounced) : null,
      silent: [...(r.unplayable?.tracks ?? []), ...(r.unplayable?.plugins ?? [])].map((x) => x.name),
    };
    this.kit.store.database
      .prepare('INSERT OR REPLACE INTO song_levels (project, heard, data) VALUES (?, ?, ?)')
      .run(id, heardKey(song), JSON.stringify(levels));
  }
}

/** The studio's and the command line's routes; and the levels themselves, for the agent's (made when first asked for). */
export default function levelRoutes(kit: JobRouteKit, runner: MeasureRunner): () => Levels {
  const { app } = kit;
  let made: Levels | null = null;
  const levels = () => {
    made ??= new Levels(kit, runner);
    return made;
  };
  kit.onClose(() => made?.close());

  const answer = async (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, get: () => unknown) => {
    try {
      return get();
    } catch (err) {
      if (err instanceof Refusal) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  };
  app.get('/api/levels', (req, reply) =>
    answer(reply, () => ({ rows: levels().rows(songIds((req.query as { songs?: unknown }).songs)) })),
  );
  app.post('/api/levels', (req, reply) =>
    answer(reply, () => {
      if (!isObj(req.body)) throw bad('The body is a JSON object');
      const b = req.body as Body;
      const ids = songIds(b.songs);
      levels().measure(ids, b.again === true);
      return { rows: levels().rows(ids) };
    }),
  );
  app.delete('/api/levels', (_req, reply) =>
    answer(reply, () => {
      levels().stop();
      return { ok: true };
    }),
  );
  return levels;
}
