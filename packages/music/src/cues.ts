/**
 * What a game needs to play a built song musically: where its tempo changes, bars, markers and loop
 * fall in the file, in seconds and in samples, worked out the way the engine renders it (its repeats
 * played out, a loop's file starting at the loop's start). And a loop's turn marked in the WAV itself
 * (a `smpl` chunk), for game engines that loop a file by its own points.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compileTempo, tickToFrame } from '@holo/engine';
import { type Project, performed, playedEnd, tickToBarBeat } from '@holo/session';
import type { PinnedEngine } from './manifest.ts';

/** A place in the built file. */
export interface CuePlace {
  /** Seconds from the file's start. */
  at: number;
  /** Sample frames from the file's start. */
  frame: number;
  bar: number;
  beat: number;
}

export interface SongCues {
  format: 'holo-cues';
  version: 1;
  piece: string;
  title: string;
  rate: number;
  /** The file's length. */
  frames: number;
  seconds: number;
  /** Every tempo the file plays, from where it takes over (a gradual change is its steps). */
  tempo: (CuePlace & { bpm: number })[];
  /** Every time signature, from its bar. */
  meter: (CuePlace & { num: number; den: number; groups?: number[] })[];
  /** The song's markers, each to the next one (the last to the end of the music): its sections. */
  markers: (CuePlace & { name: string; end: number; endFrame: number })[];
  /**
   * A loop's turn in the file: it starts at the loop's start, so its turn is the file's first
   * `frames` frames. Anything after it (the loop's tail) is its start again, for a player to cross into.
   */
  loop?: { start: number; end: number; frames: number; seconds: number; tail: number };
  /** The seconds after the music's end left to ring (a song that isn't a loop). */
  tail?: number;
  /** The loudness and ceiling the song is mastered to, when it has a finish. */
  finish?: { lufs: number; ceiling: number };
  /**
   * Its layers, when the build makes them (`build.stems`): each stack's file, and each loose track's,
   * the same length as the song's, without its finish (together they're the mix before it).
   */
  layers?: { name: string; file: string }[];
  /** What it was made from: the session file, the engine, and the commit its sources were at. */
  from: {
    session: string;
    engine: { version: string; source: string; commit: string | null };
    commit: string | null;
  };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * A song's cues for its built file. `rate` and `tail` are the build's; `frames` the file's length;
 * `session` the sha256 of its session file; `commit` the commit its sources were at (or null).
 */
export function songCues(
  piece: string,
  project: Project,
  o: { rate: number; tail: number; frames: number; session: string; engine: PinnedEngine; commit: string | null },
): SongCues {
  // as the engine renders it (packages/engine/src/render.ts): the song as heard, its tempo compiled
  const song = performed(project);
  const segments = compileTempo(song, o.rate);
  const loop = song.loop;
  const from = loop ? loop.start : 0;
  const to = loop ? loop.end : playedEnd(project);
  const start = Math.round(tickToFrame(segments, from));
  const stop = Math.round(tickToFrame(segments, to));
  const place = (tick: number): CuePlace => {
    const frame = Math.round(tickToFrame(segments, tick)) - start;
    const bb = tickToBarBeat(song.meter, tick);
    return { at: round3(frame / o.rate), frame, bar: bb.bar, beat: bb.beat };
  };
  const inFile = (tick: number) => tick >= from && tick < to;

  // the tempo in force at the file's start, then each change inside it
  const tempo: SongCues['tempo'] = [];
  for (let i = 0; i < song.tempo.length; i++) {
    const t = song.tempo[i];
    const next = song.tempo[i + 1];
    if (!t) continue;
    const startsBefore = t.tick <= from && (!next || next.tick > from);
    if (startsBefore) tempo.push({ ...place(from), bpm: t.bpm });
    else if (inFile(t.tick)) tempo.push({ ...place(t.tick), bpm: t.bpm });
  }
  const meter: SongCues['meter'] = [];
  for (let i = 0; i < song.meter.length; i++) {
    const m = song.meter[i];
    const next = song.meter[i + 1];
    if (!m) continue;
    const at = m.tick <= from && (!next || next.tick > from) ? from : inFile(m.tick) ? m.tick : null;
    if (at === null) continue;
    meter.push({ ...place(at), num: m.num, den: m.den, ...(m.groups?.length ? { groups: [...m.groups] } : {}) });
  }
  const sorted = [...song.markers].sort((a, b) => a.tick - b.tick);
  const markers: SongCues['markers'] = [];
  for (let i = 0; i < sorted.length; i++) {
    const m = sorted[i];
    if (!m || !inFile(m.tick)) continue;
    const endTick = Math.min(to, sorted[i + 1]?.tick ?? to);
    const end = place(endTick);
    markers.push({ ...place(m.tick), name: m.name, end: end.at, endFrame: end.frame });
  }

  const turn = stop - start;
  const cues: SongCues = {
    format: 'holo-cues',
    version: 1,
    piece,
    title: project.title,
    rate: o.rate,
    frames: o.frames,
    seconds: round3(o.frames / o.rate),
    tempo,
    meter,
    markers,
    ...(loop
      ? { loop: { start: 0, end: turn, frames: turn, seconds: round3(turn / o.rate), tail: loop.tail } }
      : { tail: o.tail }),
    ...(project.finish ? { finish: { lufs: project.finish.lufs, ceiling: project.finish.ceiling } } : {}),
    from: {
      session: o.session,
      engine: { version: o.engine.version, source: o.engine.source, commit: o.engine.commit },
      commit: o.commit,
    },
  };
  return cues;
}

/**
 * The WAV with a `smpl` chunk after its data, marking one forward loop over frames [start, end)
 * (the chunk counts its end inclusively), played forever. The samples are untouched.
 */
export function withLoopPoints(wav: Uint8Array, rate: number, start: number, end: number): Uint8Array {
  if (end <= start) return wav;
  const chunk = new Uint8Array(8 + 36 + 24);
  const v = new DataView(chunk.buffer);
  chunk.set([0x73, 0x6d, 0x70, 0x6c], 0); // "smpl"
  v.setUint32(4, 36 + 24, true);
  v.setUint32(8, 0, true); // manufacturer
  v.setUint32(12, 0, true); // product
  v.setUint32(16, Math.round(1e9 / rate), true); // sample period, nanoseconds
  v.setUint32(20, 60, true); // unity note
  v.setUint32(24, 0, true); // pitch fraction
  v.setUint32(28, 0, true); // SMPTE format
  v.setUint32(32, 0, true); // SMPTE offset
  v.setUint32(36, 1, true); // one loop
  v.setUint32(40, 0, true); // sampler data
  v.setUint32(44, 0, true); // cue point id
  v.setUint32(48, 0, true); // forward
  v.setUint32(52, start, true);
  v.setUint32(56, end - 1, true); // the last frame of the loop
  v.setUint32(60, 0, true); // fraction
  v.setUint32(64, 0, true); // forever
  const out = new Uint8Array(wav.length + chunk.length);
  out.set(wav, 0);
  out.set(chunk, wav.length);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

/** The commit HEAD names in the git repository holding `dir`, looking no higher than `top`; null if none. */
export function headCommit(dir: string, top: string): string | null {
  let at = resolve(dir);
  const stop = resolve(top);
  for (;;) {
    const git = join(at, '.git');
    if (existsSync(git)) return readHead(git);
    if (at === stop) return null;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

function readHead(git: string): string | null {
  try {
    let dir = git;
    // a worktree's .git is a file naming the real folder
    if (statSync(git).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, 'utf8'));
      if (!m?.[1]) return null;
      dir = resolve(dirname(git), m[1].trim());
    }
    const head = readFileSync(join(dir, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (!ref) return null;
    // a linked worktree keeps its refs in the main repository's folder
    const common = existsSync(join(dir, 'commondir'))
      ? resolve(dir, readFileSync(join(dir, 'commondir'), 'utf8').trim())
      : dir;
    for (const base of [dir, common]) {
      const loose = join(base, ref);
      if (existsSync(loose)) {
        const sha = readFileSync(loose, 'utf8').trim();
        if (/^[0-9a-f]{40}$/.test(sha)) return sha;
      }
      const packed = join(base, 'packed-refs');
      if (existsSync(packed)) {
        for (const line of readFileSync(packed, 'utf8').split('\n')) {
          const [sha, name] = line.split(' ');
          if (name === ref && sha && /^[0-9a-f]{40}$/.test(sha)) return sha;
        }
      }
    }
    return null; // a repository with no commits yet
  } catch {
    return null;
  }
}
