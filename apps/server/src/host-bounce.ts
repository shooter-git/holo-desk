/**
 * Bounces made on the host. A studio renders its own bounce in the page, with every sample of every
 * instrument loaded there as floats: more than a phone's browser holds for a big song. The host has
 * the same engine and the same files, so a device can ask it for the bounce instead, and gets the
 * file the studio's own bounce would be: the song as the page sends it, the same range, the same
 * options (host-bounce-child.ts).
 *
 * One bounce at a time, each in a process of its own at the lowest priority, forked when its turn
 * comes and gone when it ends (its memory goes back to the system): a long render never holds up
 * the server, and a host with little to spare is slow at it and nothing worse. A few may wait
 * their turn; past that the host says no, and the device bounces as it always has.
 *
 * The child writes `data/bounces/<song>/.<job>.part`, a name nothing lists; the server names the
 * file as an uploaded bounce is named and moves it into place when it's whole.
 *
 * A track's freeze (@holo/session freeze.ts) is rendered in the same queue (one render at a time, as
 * the host's update waits for): the track alone through its plugins (@holo/agent/edits freezeCopy),
 * written as one of the song's audio files (`data/audio/<song>/aud_<id>.wav`, whole or not at all),
 * which whoever asked then lists with the song as the track's render.
 *
 * A bounce of a song with installed plugins (renderers here load none): each heard track that plays
 * through them, whose render is missing or out of date, is first rendered by its plugins' host, as a
 * freeze is (in the queue just ahead of the bounce), and the bounce plays those renders. The song isn't
 * frozen to them: they go with the sweep, as any render no song names. A track that can't be rendered
 * so (its host isn't connected) plays the render it has, out of date, or nothing; the bounce says so
 * (`warnings`), as it does the installed plugins on buses it leaves out.
 */
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import { type StemsBy, stemSongs } from '@holo/agent/edits';
import { compiledEnv, loaderFlags } from '@holo/host/node-flags';
import type { FlacTags } from '@holo/music/flac-encode';
import {
  type AudioFile,
  bounceNeeds,
  bounceRefusal,
  bounceWith,
  freezeHosted,
  freezeKey,
  frozenFile,
  newId,
  type PlaysHosted,
  type Project,
} from '@holo/session';
import type { ChildLike } from './agent/measure/runner.ts';
import { noteRender } from './host-renders.ts';

/** What a bounce is written as: a 24-bit WAV, or a 24-bit FLAC (the same samples, about half the size). */
export type BounceFormat = 'wav' | 'flac';
export const isBounceFormat = (v: unknown): v is BounceFormat => v === 'wav' || v === 'flac';

/**
 * What a FLAC bounce is tagged with: what it's of (the song's title, "(cycle)" when it's the cycle;
 * a stem's, its track's or stack's name), the song's artist and album where they're set, and the
 * HO[LO] that made it. The host works them out for a bounce made here and for one a device makes
 * (GET /api/projects/:id/bounce-tags), so the two files are the same.
 */
export function bounceTags(
  title: string,
  details: { artist?: string | null; album?: string | null } | null,
  version: string,
): FlacTags {
  return {
    title,
    ...(details?.artist ? { artist: details.artist } : {}),
    ...(details?.album ? { album: details.album } : {}),
    encoder: `HO[LO] Desk ${version}`,
  };
}

/** A bounce's file, named for when it was made and what it's of (as the studio's upload is). */
export function bounceFileName(name: string, now = new Date(), ext: BounceFormat | 'zip' = 'wav'): string {
  const stamp = now.toISOString().replace('T', ' ').replace(/:/g, '.').slice(0, 19);
  const title =
    name
      .replace(/[^\w .()'-]+/g, '')
      .trim()
      .slice(0, 80) || 'Bounce';
  return `${stamp} ${title}.${ext}`;
}

/** Where a song's bounces are kept. */
/**
 * The most threads a bounce is rendered on, from whoever runs the host (HOLO_BOUNCE_THREADS; 1: one
 * engine, as before there were threads). Not set, or not a number: as many as the host's cores allow.
 */
export function threadsAllowed(env: NodeJS.ProcessEnv = process.env): number {
  const most = Number((env.HOLO_BOUNCE_THREADS ?? '').trim() || Number.NaN);
  return Number.isFinite(most) && most >= 0 ? most : Number.POSITIVE_INFINITY;
}

export const bounceDir = (dataDir: string, project: string) => join(dataDir, 'bounces', project.replace(/[^\w-]/g, ''));

/** Where a song's audio files are kept (as the server keeps them). */
const audioDir = (dataDir: string, project: string) => join(dataDir, 'audio', project.replace(/[^\w-]/g, ''));

/** A bounce the host was asked for, as a studio follows it. */
export interface BounceJob {
  id: string;
  project: string;
  name: string;
  state: 'waiting' | 'running' | 'done' | 'failed';
  /** How far it has got, as the engine says it. */
  line: string;
  started: number;
  finished: number | null;
  error: string | null;
  /**
   * It failed without the host having tried it through: the host was closing, or couldn't start it.
   * The device may as well bounce it itself. (One the host tried and couldn't make, for the song or
   * for want of memory or time, is said to have failed, with why.)
   */
  lost: boolean;
  /** Its stems (a ZIP of a WAV for each track) rather than the mix. */
  stems?: boolean;
  /** FLAC files rather than WAVs: the bounce, or each stem in its ZIP. */
  format?: 'flac';
  /**
   * A track's freeze rather than a bounce: the track, the key of what was rendered (freezeKey), and,
   * done, the song's audio file it is (to be listed with the song as the track's render); `landed` once
   * the track is frozen to it (app.ts).
   */
  freeze?: {
    track: string;
    key: string;
    file: AudioFile | null;
    /** Its installed plugin's other outputs' renders (into buses of their own), each by its pair. */
    outputs?: { pair: number; file: AudioFile }[];
    landed?: boolean;
    only?: true;
  };
  /**
   * What the bounce couldn't play as the song is: tracks of installed plugins it couldn't have rendered
   * (with what plays instead), and installed plugins on buses it left out.
   */
  warnings?: string[];
  /** Done: the file, where it's fetched, where it is in the data folder, and its length in seconds. */
  file: string | null;
  url: string | null;
  path: string | null;
  seconds: number | null;
}

/** What a bounce is of: the song, the stretch of it (ticks), and how long it rings on after (seconds). */
export interface BounceAsk {
  song: Project;
  from: number;
  to: number;
  /** The whole song: `to` is its written end (RenderOptions.whole). */
  whole?: boolean;
  tail: number;
  name: string;
  /**
   * The song's stems instead of its mix: a file for each track the mix is made of, without the
   * song's finish, in one ZIP (`@holo/agent/edits`, stems.ts).
   */
  stems?: boolean;
  /** With `stems`: a file for each stack, its tracks together, and each track in no stack (else one a track). */
  stemsBy?: StemsBy;
  /** FLAC rather than WAV (the same 24-bit samples), tagged with these. */
  format?: BounceFormat;
  tags?: FlacTags;
  /**
   * A track's freeze instead (freezeCopy decides what's rendered, and how long): the track, and its key;
   * `only`: a render for a bounce, the track not frozen to it.
   */
  freeze?: { track: string; key: string; only?: true };
}

export interface HostBouncesOptions {
  dataDir: string;
  /** Makes the rendering process (a test's stand-in; a fork of host-bounce-child.ts otherwise). */
  spawn?: () => ChildLike;
  /**
   * What renders a bounce elsewhere, when something else does (a freeze whose plugins play on a plugin
   * host, plugin-renders.ts): its stand-in for the rendering process, else null.
   */
  delegate?: (ask: BounceAsk) => ChildLike | null;
  /**
   * Whether a plugin host connected here plays an installed plugin (a track through it can be rendered
   * for a bounce, through `delegate`). Absent: none, and such a track plays the render it has.
   */
  reachable?: PlaysHosted;
  /** How long one bounce may take (ms). */
  limitMs?: number;
  /** How many may wait their turn. */
  waiting?: number;
}

const CHILD = join(import.meta.dirname, 'host-bounce-child.ts');
const forkChild = (dataDir: string): ChildLike =>
  fork(CHILD, [], {
    // an installed copy's loader (finds HO[LO]'s packages without links): nothing elsewhere
    execArgv: [...loaderFlags(), '--disable-warning=ExperimentalWarning'],
    // (it and its threads keep what they compile in the data folder: the next bounce starts sooner)
    env: { ...process.env, ...compiledEnv(dataDir) },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });

/** Finished bounces a studio can still ask about. */
const KEPT = 20;
/**
 * Freezes that may wait at once: a stack's tracks are asked for together, each its own render, and
 * they share the song they're from. They don't take a bounce's room, nor a bounce theirs.
 */
const FREEZE_ROOM = 64;
const PART = /^\.bnc_[a-z0-9]+\.part$/;

export const BOUNCE_STOPPED = 'The bounce stopped before it finished (the host may have run out of memory)';

export class HostBounces {
  private readonly dataDir: string;
  private readonly spawn: () => ChildLike;
  /** Settable after the queue is made (the live channel comes later). */
  delegate: ((ask: BounceAsk) => ChildLike | null) | null;
  /** Settable after the queue is made, as `delegate`. */
  reachable: PlaysHosted;
  private readonly limitMs: number;
  private readonly room: number;
  private readonly jobs = new Map<string, BounceJob>();
  private queue: { job: BounceJob; ask: BounceAsk; renders?: BounceJob[] }[] = [];
  /** Each render made for a bounce, and that bounce. */
  private readonly renderFor = new WeakMap<BounceJob, BounceJob>();
  private running: { job: BounceJob; child: ChildLike; limit: NodeJS.Timeout; part: string; file?: string } | null =
    null;
  private closed = false;
  /** The device that asked for each (the agent's id for it, when it has one): never part of the job a studio is shown. */
  private readonly askedBy = new WeakMap<BounceJob, string>();
  /**
   * Told once when a bounce ends, done or failed, with the device that asked for it (null: none
   * known): its notice outside HO[LO] goes from here. Not for one the server's closing ended.
   */
  onEnd: ((job: BounceJob, device: string | null) => void) | null = null;
  /** Stops the rendering process should this one go without closing (set only while one runs). */
  private readonly onExit = () => this.running?.child.kill();

  constructor(options: HostBouncesOptions) {
    this.dataDir = options.dataDir;
    this.spawn = options.spawn ?? (() => forkChild(options.dataDir));
    this.delegate = options.delegate ?? null;
    this.reachable = options.reachable ?? (() => false);
    this.limitMs = options.limitMs ?? 60 * 60 * 1000;
    this.room = options.waiting ?? 4;
  }

  /**
   * A bounce asked for: it runs when its turn comes. Null when too many of its kind wait already
   * (bounces, freezes), or the host is closing. `device`: who asked, to be told when it's done.
   */
  start(ask: BounceAsk, device: string | null = null): BounceJob | null {
    if (this.closed) return null;
    const freeze = !!ask.freeze;
    if (this.waiting(freeze) >= (freeze ? FREEZE_ROOM : this.room)) return null;
    const job = this.newJob(ask);
    if (device) this.askedBy.set(job, device);
    // (a bounce: its tracks of installed plugins rendered first, just ahead of it)
    const renders = freeze ? [] : this.rendersFor(ask.song, job);
    for (const r of renders) this.renderFor.set(r.job, job);
    this.queue.push(...renders, { job, ask, ...(renders.length ? { renders: renders.map((r) => r.job) } : {}) });
    this.forget();
    this.pump();
    return job;
  }

  /**
   * Renders of a song's tracks for a bounce on another renderer (a studio's own, which plays them as
   * bounceWith has it): each heard track of installed plugins whose render is missing or out of date,
   * on its plugins' host, as a freeze but not frozen to. Followed as freezes are (GET
   * /api/bounce-jobs/:id: its `freeze.file` once done); `warnings` says what can't be rendered so.
   */
  renderForBounce(
    song: Project,
    /** Only these tracks (by id): the others the studio's own renderer plays. */
    only: ReadonlySet<string> | null = null,
  ): { jobs: { track: string; id: string }[]; warnings: string[] } {
    const holder = this.newJob({ song, from: 0, to: 0, tail: 0, name: song.title });
    this.jobs.delete(holder.id);
    const renders = this.closed ? [] : this.rendersFor(song, holder, only);
    this.queue.push(...renders);
    this.forget();
    this.pump();
    return {
      jobs: renders.map((r) => ({ track: r.ask.freeze?.track ?? '', id: r.job.id })),
      warnings: holder.warnings ?? [],
    };
  }

  /** How many of a kind wait (freezes, or bounces). */
  private waiting(freeze: boolean): number {
    return this.queue.reduce((n, q) => n + (!!q.ask.freeze === freeze ? 1 : 0), 0);
  }

  /** The renders a bounce of a song needs first (bounceNeeds), made into jobs; what can't be is said on `job`. */
  private rendersFor(
    song: Project,
    job: BounceJob,
    only: ReadonlySet<string> | null = null,
  ): { job: BounceJob; ask: BounceAsk }[] {
    const needs = bounceNeeds(song);
    if (only) {
      needs.tracks = needs.tracks.filter((id) => only.has(id));
      needs.left = [];
    }
    const warnings: string[] = [];
    const out: { job: BounceJob; ask: BounceAsk }[] = [];
    for (const id of needs.tracks) {
      const t = song.tracks.find((x) => x.id === id);
      if (!t) continue;
      const instead = frozenFile(song, id) ? 'its out-of-date render plays' : 'it’s silent (it has no render)';
      const away = freezeHosted(song, id).find((h) => !this.reachable(h));
      const why = away
        ? `${away.plugin.name} plays on ${away.hostName || 'another computer'}, which isn’t connected here`
        : bounceRefusal(song, id, this.reachable);
      if (why) {
        warnings.push(`${t.name} wasn’t rendered (${why}): ${instead}`);
        continue;
      }
      if (this.waiting(true) + out.length >= FREEZE_ROOM) {
        warnings.push(`${t.name} wasn’t rendered (the host has too many renders waiting): ${instead}`);
        continue;
      }
      const ask: BounceAsk = {
        song,
        from: 0,
        to: 0,
        tail: 0,
        name: `${t.name} (rendered)`,
        freeze: { track: id, key: freezeKey(song, id) ?? '', only: true },
      };
      const render = this.newJob(ask);
      render.line = '';
      out.push({ job: render, ask });
    }
    for (const left of needs.left) warnings.push(`${left} was left out (only its plugin host plays it)`);
    if (warnings.length) job.warnings = warnings;
    return out;
  }

  private newJob(ask: BounceAsk): BounceJob {
    const job: BounceJob = {
      id: newId('bnc'),
      project: ask.song.id,
      name: ask.name,
      state: 'waiting',
      line: '',
      started: Date.now(),
      finished: null,
      error: null,
      lost: false,
      ...(ask.stems ? { stems: true } : {}),
      ...(ask.format === 'flac' && !ask.freeze ? { format: 'flac' as const } : {}),
      ...(ask.freeze
        ? {
            freeze: {
              track: ask.freeze.track,
              key: ask.freeze.key,
              file: null,
              ...(ask.freeze.only ? { only: true as const } : {}),
            },
          }
        : {}),
      file: null,
      url: null,
      path: null,
      seconds: null,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  get(id: string): BounceJob | null {
    return this.jobs.get(id) ?? null;
  }

  /** A freeze of a song's track that's waiting or under way, if there is one. */
  freezeOf(project: string, track: string): BounceJob | null {
    return this.freezesOf(project).find((job) => job.freeze?.track === track) ?? null;
  }

  /** A song's freezes waiting or under way, oldest first. */
  freezesOf(project: string): BounceJob[] {
    return [...this.jobs.values()].filter(
      (job) =>
        job.project === project &&
        job.freeze &&
        !job.freeze.only &&
        (job.state === 'waiting' || job.state === 'running'),
    );
  }

  /**
   * A bounce or a freeze stopped by whoever asked: one waiting is taken out of the queue, one under way
   * has its process stopped (what it had written goes). False: no such job, or it had ended.
   */
  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.finished !== null) return false;
    const waiting = this.queue.findIndex((q) => q.job === job);
    if (waiting >= 0) {
      const [entry] = this.queue.splice(waiting, 1);
      this.end(job, 'Stopped', false);
      // (a bounce stopped: the renders it was waiting for go with it)
      for (const r of entry?.renders ?? []) if (r.finished === null) this.cancel(r.id);
      return true;
    }
    if (this.running?.job !== job) return false;
    this.stop(job, 'Stopped');
    return true;
  }

  /** A bounce is waiting or under way: an update waits for it. */
  busy(): boolean {
    return this.running !== null || this.queue.length > 0;
  }

  /** The server is closing: nothing more runs, and what was running is stopped. */
  close(): void {
    this.closed = true;
    for (const { job } of this.queue) this.end(job, 'HO[LO] is closing', true);
    this.queue = [];
    const now = this.running;
    if (!now) return;
    this.finish();
    this.end(now.job, 'HO[LO] is closing', true);
    rmSync(now.part, { force: true });
    now.child.kill();
  }

  /** The next bounce's turn, when none is under way. */
  private pump(): void {
    if (this.running || this.closed) return;
    const next = this.queue.shift();
    if (!next) return;
    const { job } = next;
    let { ask } = next;
    // a bounce whose tracks of installed plugins were rendered just ahead of it: it plays them
    if (next.renders?.length) {
      const made: { track: string; key: string; file: AudioFile; outputs?: { pair: number; file: AudioFile }[] }[] = [];
      for (const r of next.renders) {
        const f = r.freeze;
        if (!f) continue;
        if (r.state === 'done' && f.file) {
          made.push({ track: f.track, key: f.key, file: f.file, ...(f.outputs ? { outputs: f.outputs } : {}) });
          continue;
        }
        const t = ask.song.tracks.find((x) => x.id === f.track);
        const instead = frozenFile(ask.song, f.track)
          ? 'its out-of-date render plays'
          : 'it’s silent (it has no render)';
        job.warnings = [
          ...(job.warnings ?? []),
          `${t?.name ?? 'A track'} couldn’t be rendered (${r.error ?? 'it didn’t say why'}): ${instead}`,
        ];
      }
      ask = { ...ask, song: bounceWith(ask.song, made) };
    }
    const forBounce = this.renderFor.get(job);
    if (forBounce) forBounce.line = `Rendering ${job.name.replace(/ \(rendered\)$/, '')} on its plugin host`;
    // a freeze's render is one of the song's audio files, written whole or not at all (writeWav)
    const file = ask.freeze ? newId('aud') : undefined;
    const dir = file ? audioDir(this.dataDir, job.project) : bounceDir(this.dataDir, job.project);
    const part = file ? join(dir, `${file}.wav`) : join(dir, `.${job.id}.part`);
    let child: ChildLike;
    try {
      mkdirSync(dir, { recursive: true });
      // (what an earlier bounce left half-written, stopped with the server)
      if (!file) for (const f of readdirSync(dir)) if (PART.test(f)) rmSync(join(dir, f), { force: true });
      const elsewhere = this.delegate?.(ask) ?? null;
      // (a track through installed plugins that nothing here renders now, its plugin host gone since it
      // was asked for: a render here would be silence)
      const away = !elsewhere && ask.freeze ? freezeHosted(ask.song, ask.freeze.track)[0] : undefined;
      if (away) {
        this.end(
          job,
          `${away.plugin.name} plays on ${away.hostName || 'another computer'}, which isn’t connected here`,
          false,
        );
        const forBounce = this.renderFor.get(job);
        if (forBounce) forBounce.line = '';
        this.pump();
        return;
      }
      child = elsewhere ?? this.spawn();
    } catch (err) {
      this.end(job, `The host couldn't start the bounce (${err instanceof Error ? err.message : String(err)})`, true);
      this.pump();
      return;
    }
    try {
      if (child.pid) setPriority(child.pid, 19);
    } catch {
      // (the child lowers its own, where it may)
    }
    job.state = 'running';
    // (a stems job renders the song once for each stem: each has a bounce's time)
    const renders = ask.stems ? Math.max(1, stemSongs(ask.song, ask.stemsBy).length) : 1;
    const limit = setTimeout(
      () => this.stop(job, 'The bounce took too long: the host stopped it'),
      Math.min(this.limitMs * renders, 2 ** 31 - 1),
    );
    limit.unref();
    this.running = { job, child, limit, part, ...(file ? { file } : {}) };
    process.once('exit', this.onExit);
    child.on('message', (raw) => this.heard(job, raw));
    child.on('exit', () => {
      // gone before it said it was done
      if (this.running?.job === job) this.stop(job, BOUNCE_STOPPED);
    });
    child.send({
      type: 'run',
      id: job.id,
      input: {
        dataDir: this.dataDir,
        project: ask.song,
        from: ask.from,
        to: ask.to,
        ...(ask.whole ? { whole: true } : {}),
        tail: ask.tail,
        part,
        ...(ask.stems ? { stems: true, ...(ask.stemsBy === 'stacks' ? { stemsBy: 'stacks' } : {}) } : {}),
        ...(ask.format === 'flac' && !ask.freeze ? { format: 'flac', ...(ask.tags ? { tags: ask.tags } : {}) } : {}),
        ...(ask.freeze ? { freeze: { track: ask.freeze.track } } : {}),
      },
    });
  }

  private heard(job: BounceJob, raw: unknown): void {
    const now = this.running;
    const msg = raw as {
      type?: string;
      id?: string;
      line?: unknown;
      seconds?: unknown;
      rate?: unknown;
      channels?: unknown;
      error?: unknown;
      outputs?: unknown;
    };
    if (!now || now.job !== job || msg.id !== job.id) return;
    if (msg.type === 'progress') {
      job.line = String(msg.line ?? '').slice(0, 120);
      return;
    }
    // (a render for a bounce, done or not: the bounce's line moves on)
    const forBounce = this.renderFor.get(job);
    if (forBounce) forBounce.line = '';
    if (msg.type !== 'done' && msg.type !== 'failed') return;
    this.finish();
    const seconds = typeof msg.seconds === 'number' && Number.isFinite(msg.seconds) ? msg.seconds : 0;
    if (msg.type === 'done' && now.file && job.freeze && existsSync(now.part)) {
      // a freeze: its file is where it was written, the song's to list
      job.freeze.file = {
        id: now.file,
        name: `${job.name}.wav`,
        seconds,
        rate: typeof msg.rate === 'number' && msg.rate > 0 ? msg.rate : 48000,
        channels: msg.channels === 1 ? 1 : 2,
      };
      job.file = now.file;
      job.path = `audio/${job.project}/${now.file}.wav`;
      // (a render: deleted, a while after the song stops naming it, host-renders.ts)
      noteRender(this.dataDir, job.project, now.file);
      // (its plugin's other outputs' renders, beside it: each a file of the song's too)
      const rate = job.freeze.file.rate;
      const outputs = Array.isArray(msg.outputs)
        ? (msg.outputs as { pair?: unknown; id?: unknown; seconds?: unknown; channels?: unknown }[]).flatMap((o) =>
            Number.isInteger(o.pair) && typeof o.id === 'string' && /^aud_[a-z0-9]+$/.test(o.id)
              ? [
                  {
                    pair: o.pair as number,
                    file: {
                      id: o.id,
                      name: `${job.name} (output ${(o.pair as number) + 1}).wav`,
                      seconds: typeof o.seconds === 'number' && Number.isFinite(o.seconds) ? o.seconds : 0,
                      rate,
                      channels: o.channels === 1 ? (1 as const) : (2 as const),
                    },
                  },
                ]
              : [],
          )
        : [];
      for (const o of outputs) noteRender(this.dataDir, job.project, o.file.id);
      if (outputs.length) job.freeze.outputs = outputs;
      job.seconds = seconds;
      job.state = 'done';
      job.finished = Date.now();
      this.ended(job);
      now.child.kill();
      this.pump();
      return;
    }
    if (msg.type === 'done' && existsSync(now.part)) {
      const file = bounceFileName(job.name, new Date(), job.stems ? 'zip' : (job.format ?? 'wav'));
      try {
        renameSync(now.part, join(bounceDir(this.dataDir, job.project), file));
        job.file = file;
        job.url = `/api/projects/${job.project}/bounces/${encodeURIComponent(file)}`;
        job.path = `bounces/${job.project}/${file}`;
        job.seconds = seconds;
        job.state = 'done';
        job.finished = Date.now();
        this.ended(job);
      } catch (err) {
        this.end(job, `The bounce couldn't be kept (${err instanceof Error ? err.message : String(err)})`, false);
      }
    } else {
      // what the render said was wrong with the song (a pack that isn't installed, a file it can't read)
      const said = msg.type === 'failed' ? String(msg.error ?? '').slice(0, 300) : '';
      this.end(job, said || 'The bounce came to nothing', false);
    }
    rmSync(now.part, { force: true });
    now.child.kill();
    this.pump();
  }

  /** The bounce under way stopped by the host (its process gone, too long): the next one's turn. */
  private stop(job: BounceJob, why: string): void {
    const now = this.running;
    if (!now || now.job !== job) return;
    this.finish();
    this.end(job, why, false);
    rmSync(now.part, { force: true });
    now.child.kill();
    this.pump();
  }

  /** Nothing is under way any more (its timer and this process's exit listener go with it). */
  private finish(): void {
    if (!this.running) return;
    clearTimeout(this.running.limit);
    process.removeListener('exit', this.onExit);
    this.running = null;
  }

  private end(job: BounceJob, error: string, lost: boolean): void {
    job.state = 'failed';
    job.error = error;
    job.lost = lost;
    job.finished = Date.now();
    this.ended(job);
  }

  /** A bounce has ended: whoever listens is told, once (and nothing it does is the bounce's trouble). */
  private ended(job: BounceJob): void {
    if (this.closed) return;
    try {
      this.onEnd?.(job, this.askedBy.get(job) ?? null);
    } catch {
      // (the notice is its own affair)
    }
  }

  /** The oldest finished bounces past the few kept are forgotten. */
  private forget(): void {
    let over = [...this.jobs.values()].filter((j) => j.finished !== null).length - KEPT;
    for (const [id, job] of this.jobs) {
      if (over <= 0) break;
      if (job.finished === null) continue;
      this.jobs.delete(id);
      over--;
    }
  }
}
