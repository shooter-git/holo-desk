/**
 * `holo mcp --creation DIR`'s own tools: an experience's music (a game's, an app's, a film's), worked on
 * in its folder on the computer `holo mcp` runs on, whichever HO[LO] the songs are in (#547, section 1b).
 * The folder is the real copy; the studio holds working copies.
 *
 * - piece_new, piece_send, piece_pull, piece_rename and piece_remove write and read the folder here, with
 *   the code every route uses (music-send.ts's `musicSend`, as a runner and a link run it: the guards, the
 *   base-hash check, the version guard, the recordings by id, one commit per action in a private project's
 *   .holo/), and keep the studio's record of each piece (its creation's id, and the file's sha256 as the
 *   song last had it) in step, so a Send from a studio afterwards finds the file as the song left it.
 * - creation_status, creation_check, creation_pull and creation_build are `holo experience status | check |
 *   pull` and `holo build`: the build runs only the project's own pinned engine, with the exact Node.js it
 *   pins.
 *
 * Nothing here writes outside the creation's folder (the build's sample cache aside, which is the pinned
 * engine's own, as `npm run music` keeps it).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { type ArgDef, type Args, type Tool, type ToolCall, ToolError, type ToolResult } from '@holo/agent';
import { fileSha, freePiece, pieceFile } from '@holo/agent/creation-files';
import {
  audioFolder,
  type EngineIdentity,
  type Experience,
  engineLabel,
  engineRelation,
  manifestFile,
  NAME,
  openExperience,
  type PinnedEngine,
  readManifest,
} from '@holo/music';
import { type Instrument, newProject, type Project, parseProject } from '@holo/session';
import { musicSend, readCreation as readFound } from './music-send.ts';
import { pinReads, unmade, unmadeLine } from './pin-reads.ts';
import { installNode, pinnedNode } from './pinned-node.ts';
import { privateProblems, pullMusic, removePiece, renamePiece } from './private-music.ts';

/** An instrument as the tools name it ("synth:PRESET", "pack/name"). */
function instrumentWords(i: Instrument): string {
  if (i.type === 'synth') return `synth:${i.preset}`;
  if (i.type === 'sampler' || i.type === 'performance') return `${i.pack}/${i.name}`;
  return i.type === 'none' ? 'no instrument' : i.type;
}

/**
 * What a new song has, as the studio's New makes it (HO[LO]'s new song, which song_new and piece_new
 * make too): said from it, so the tools' words stay true.
 */
export function newSongWords(): string {
  const p = newProject('');
  const bpm = p.tempo[0]?.bpm ?? 120;
  const meter = p.meter[0] ? `${p.meter[0].num}/${p.meter[0].den}` : '4/4';
  if (!p.tracks.length) return `${bpm} bpm, ${meter}, and no tracks (track_add adds them)`;
  const tracks = p.tracks.map((t) => {
    const sends = t.channel.sends.map((s) => p.buses.find((b) => b.id === s.bus)?.name).filter(Boolean);
    const about = [
      instrumentWords(t.instrument),
      t.armed ? 'armed' : '',
      sends.length ? `sending to the ${sends.join(' and ')} bus` : '',
    ].filter(Boolean);
    return `${t.name} (${about.join(', ')})`;
  });
  const one = tracks.length === 1;
  return `${bpm} bpm, ${meter}, and ${one ? 'one empty track' : `${tracks.length} empty tracks`}, ${tracks.join(', ')}: write on ${one ? 'it' : 'them'} (track_set changes a track's name and instrument) rather than leave ${one ? 'it' : 'them'} empty beside tracks of your own`;
}

/** A tool of the terminal's own: listed as any tool, run with the call (its progress, its context). */
export interface OwnTool extends Tool {
  call(call: ToolCall): Promise<ToolResult>;
}

export const own = (t: Omit<OwnTool, 'run'>): OwnTool => ({
  ...t,
  run: () => Promise.reject(new Error(`${t.name} runs only in holo mcp`)),
});

/** The creation's tools, served only with `--creation` (mcp-tools.ts has their groups). */
export const CREATION_TOOLS = [
  'creation_status',
  'creation_check',
  'creation_build',
  'creation_pull',
  'piece_new',
  'piece_send',
  'piece_pull',
  'piece_rename',
  'piece_remove',
] as const;

/** An experience `--creation` names: its folder and what its manifest says it is. */
export interface Creation {
  /** The folder given, as it really is (links followed): files are read and written only inside it. */
  root: string;
  /** Its holo.creation.json (in .holo/ for a private project). */
  manifest: string;
  /** Its id (what the host files its songs under, and tells two of one name apart); none from before ids. */
  id: string | null;
  name: string;
  title: string;
  layout: 'public' | 'private';
}

/** The experience in a folder, from its manifest; or why it isn't one. */
export function creationAt(dir: string): Creation {
  const given = resolve(dir);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new Error(`--creation: no folder ${dir}`);
  const root = realpathSync(given);
  const manifest = manifestFile(root);
  if (!manifest)
    throw new Error(
      `--creation: ${dir} has no holo.creation.json (nor .holo/holo.creation.json): set it up with holo init`,
    );
  let m: { format?: unknown; id?: unknown; name?: unknown; title?: unknown; layout?: unknown };
  try {
    m = JSON.parse(readFileSync(manifest, 'utf8')) as typeof m;
  } catch (err) {
    throw new Error(`--creation: ${manifest} isn't JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (m.format !== 'holo-creation' || typeof m.name !== 'string' || !NAME.test(m.name))
    throw new Error(`--creation: ${manifest} isn't a HO[LO] creation manifest`);
  return {
    root,
    manifest,
    id: typeof m.id === 'string' && m.id ? m.id : null,
    name: m.name,
    title: typeof m.title === 'string' && m.title ? m.title : m.name,
    layout: m.layout === 'private' ? 'private' : 'public',
  };
}

/** A song as the host lists it. */
export interface SongRow {
  id: string;
  title: string;
  modified: string;
  creation: string | null;
  piece: string | null;
  /** The id of the creation it belongs to, when the host knows it. */
  creationId?: string | null;
}

/**
 * Whether a song is a creation's: by the creation's id, or, for a song from before ids (the host knows
 * no id for it), by its name.
 */
export const belongsTo = (c: Pick<Creation, 'id' | 'name'>, r: SongRow): boolean =>
  c.id ? r.creationId === c.id || (!r.creationId && r.creation === c.name) : r.creation === c.name;

/** What the creation's tools need of `holo mcp`. */
export interface CreationContext {
  base: string;
  creation: Creation;
  /** A request to HO[LO] (its error said as an ApiError). */
  get: <T>(path: string, init?: RequestInit) => Promise<T>;
  /** The songs the host has, newest first. */
  all: () => Promise<SongRow[]>;
  /** The song the tools are on now. */
  current: () => Promise<SongRow>;
  /** A song the tools reach, by id or title. */
  find: (ref: string) => Promise<SongRow>;
  /** The tools work on this song from now on. */
  pin: (id: string) => void;
  /** Opened in the studio, when one is open (false when none is). */
  open: (id: string) => Promise<boolean>;
  /** Who the changes are by (the app's name). */
  author: () => string;
  /** Progress as the app is told it (a share when known, else a count). */
  ticker: (call: ToolCall) => (done: number | null, line: string) => void;
  /** How long a call waits for a long job: longer when the app follows its progress. */
  waitMs: (call: ToolCall) => number;
  log: (line: string) => void;
}

const lines = (log: string[]) => (line: string) => void log.push(line);
const str = (a: Args, k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');

/** The engine the studio plays, as the host says it. */
type Studio = EngineIdentity & { packs?: Record<string, string>; label?: string };

/** The creation's tools, over a context. */
export function creationTools(c: CreationContext): { tools: OwnTool[]; manifest: () => string } {
  const { creation } = c;
  const { root, title } = creation;
  const mine = async () => (await c.all()).filter((r) => belongsTo(creation, r));
  /** The creation's song for a piece (the one that knows the creation by its id first, then the newest). */
  const songOf = async (piece: string): Promise<SongRow | null> => {
    const list = (await mine()).filter((r) => r.piece === piece);
    return list.find((r) => creation.id && r.creationId === creation.id) ?? list[0] ?? null;
  };
  const experience = (): Experience => {
    try {
      return openExperience(root);
    } catch (err) {
      throw new ToolError(`${title} can't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const studio = async (): Promise<Studio | null> =>
    (await c.get<{ engine?: Studio }>('/api/health').catch(() => null))?.engine ?? null;
  const linkOf = (id: string) =>
    c.get<{ creationId: string | null; base: string | null; recordings?: Record<string, string> }>(
      `/api/projects/${id}/creation`,
    );
  const setLink = (id: string, body: { creationId?: string | null; base?: string | null }) =>
    c.get(`/api/projects/${id}/creation`, { method: 'PUT', body: JSON.stringify(body) });
  const checkPiece = (piece: string) => {
    if (!NAME.test(piece)) throw new ToolError(`"${piece}" isn't a piece's name: lower case letters, digits, - and _`);
    return piece;
  };
  const shortSha = (sha: string | null | undefined) => (sha ? ` (${sha.slice(0, 7)})` : '');

  /** A name for a new piece: the one asked for, or one from the title that neither the folder nor a song has. */
  const newPieceName = async (songTitle: string, asked?: string): Promise<string> => {
    const exp = experience();
    const songs = await mine();
    try {
      return freePiece(
        title,
        (p) => existsSync(pieceFile(exp.sessions, p)) || songs.some((r) => r.piece === p),
        songTitle,
        asked || undefined,
      );
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : String(err));
    }
  };

  /**
   * A song of the host's written into the folder as `piece`: the version guard (a studio older than the
   * creation's engine would leave out what it doesn't know), then musicSend (the leak guard, the base-hash
   * check against `base`, the song and the recordings it hasn't got yet, its packs pinned, one commit),
   * then the studio's record of the piece brought up to date.
   */
  async function send(project: string, piece: string, base: string | null, verb: 'send' | 'new' = 'send') {
    const exp = experience();
    const engine = await studio();
    if (engine && exp.manifest.engine && engineRelation(exp.manifest.engine, engine) === 'newer')
      throw new ToolError(
        `${title}'s engine is newer than the one HO[LO] at ${c.base} plays: update HO[LO] there before sending into it (an older one would leave out what it doesn't know), or pin ${title} to that studio's engine here: holo update-engine ${root} --for-studio ${c.base} --older`,
      );
    const found = readFound(root);
    if (!found) throw new ToolError(`${root} isn't a creation`);
    const said: string[] = [];
    const r = (await musicSend(
      {
        id: `snd_${randomBytes(6).toString('hex')}`,
        project,
        creation: creation.name,
        creationId: creation.id,
        piece,
        base,
        from: c.author(),
        ...(engine?.packs ? { studioPacks: engine.packs } : {}),
        mapsDir: null,
      },
      { base: c.base, linked: () => found, log: lines(said), verb },
    )) as {
      type: string;
      reason?: string;
      error?: string;
      path?: string;
      sha?: string;
      commit?: string | null;
      note?: string;
    };
    if (r.type !== 'music-done') {
      if (r.reason === 'changed')
        throw new ToolError(
          `${piece} changed in ${title} since this song last had it (sent from another studio, written by hand, or brought in by creation_pull). piece_pull brings ${title}'s version into the studio (with "mode": "new", beside this one), or piece_send with "force": true keeps this one.`,
        );
      throw new ToolError(r.error ?? `${piece} couldn't be written into ${title}`);
    }
    await setLink(project, { creationId: creation.id, base: r.sha ?? null });
    // a commit git couldn't make is said, as the terminal says it: the file is written, not committed
    const unsaved = said.map((l) => /^\s*\(not committed: (.*)\)$/.exec(l)?.[1]).find(Boolean);
    if (unsaved) {
      const line = `Not committed: ${unsaved}.`;
      return { ...r, note: r.note ? `${r.note.trimEnd()}\n${line}` : line };
    }
    return r;
  }

  // ---- the creation ----

  /**
   * A build under way, by project: a call again waits for the same one. `before` is its folder's files as
   * they were (each one's time and size), so its answer can say what it wrote.
   */
  let building: {
    child: ChildProcess;
    lines: string[];
    done: Promise<number | null>;
    out: string;
    before: Map<string, string>;
  } | null = null;

  /** The files in a build's folder, each as it stands (its time and size): what changed is what a build wrote. */
  const filesIn = (dir: string): Map<string, string> => {
    const found = new Map<string, string>();
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      const st = statSync(join(dir, f), { throwIfNoEntry: false });
      if (st?.isFile()) found.set(f, `${st.mtimeMs}:${st.size}`);
    }
    return found;
  };

  const status = own({
    name: 'creation_status',
    kind: 'see',
    summary: `${title}'s music, in its folder here: its engine (and how it stands to the studio's), the Node.js it builds with, each piece (its song in HO[LO], whether the two are in step, whether its build is older than it), the songs not yet in the folder, and, for private music, its history's state.`,
    args: [],
    async call() {
      const out: string[] = [];
      const m = readManifest(root);
      out.push(
        `${title} (${m.name}${creation.id ? `, id ${creation.id}` : ''}): ${creation.layout === 'private' ? 'private music, its sources in .holo/' : 'public music, kept with the project'}, in ${root}`,
      );
      const e: PinnedEngine | undefined = m.engine;
      if (!e) out.push('  It pins no engine: holo init sets its music up to build.');
      else {
        const s = await studio();
        const rel = s ? engineRelation(e, s) : null;
        const how =
          rel === 'same'
            ? "the studio's"
            : rel === 'older'
              ? `older than the studio's ${s?.label ?? ''}: holo update-engine moves it, when the user wants it`
              : rel === 'newer'
                ? `newer than the studio's ${s?.label ?? ''}: piece_send is refused until one of them moves`
                : `not known against the studio's ${s?.label ?? ''}`;
        const node = pinnedNode(e.node);
        out.push(`  Engine ${engineLabel(e)} (${how}).`);
        out.push(
          `  Builds with Node.js ${e.node}: ${node ? `here, ${node}` : `not installed here (${installNode(e.node)})`}.`,
        );
      }
      let exp: Experience | null = null;
      try {
        exp = openExperience(root);
      } catch (err) {
        out.push(`  ✗ ${err instanceof Error ? err.message : String(err)}`);
      }
      if (exp) {
        const songs = await mine();
        const pieces = existsSync(exp.sessions)
          ? readdirSync(exp.sessions)
              .filter((f) => f.endsWith('.holo.json'))
              .map((f) => f.slice(0, -'.holo.json'.length))
              .sort()
          : [];
        out.push(pieces.length ? 'Pieces:' : 'No pieces yet: piece_new makes one.');
        for (const piece of pieces) {
          const file = pieceFile(exp.sessions, piece);
          const sha = fileSha(file);
          let name = piece;
          try {
            name = (JSON.parse(readFileSync(file, 'utf8')) as { title?: string }).title ?? piece;
          } catch {
            // its title unread
          }
          const song = await songOf(piece);
          let step = 'no song in HO[LO] (piece_pull brings it in)';
          if (song) {
            const base = (await linkOf(song.id).catch(() => null))?.base ?? null;
            step =
              base === sha
                ? `in step with ${song.id}`
                : base
                  ? `the file changed since ${song.id} last had it (piece_pull brings it in)`
                  : `${song.id} has no record of this file (piece_pull or piece_send sets it)`;
          }
          // (its WAV, or its FLAC: "flac24")
          const made = [`${piece}.wav`, `${piece}.flac`].some((f) => existsSync(join(exp.out, f)));
          let built = building
            ? 'a build is under way (creation_build waits for it)'
            : made
              ? 'built'
              : 'not built yet';
          const cues = join(exp.out, `${piece}.cues.json`);
          if (!building && existsSync(cues)) {
            try {
              const from = (JSON.parse(readFileSync(cues, 'utf8')) as { from?: { session?: string } }).from?.session;
              if (from && from !== sha) built = 'built from an older version: creation_build';
            } catch {
              // a cues file of another shape
            }
          }
          out.push(`  ${piece}: "${name}", ${step}; ${built}`);
        }
        const loose = songs.filter((r) => !r.piece || !pieces.includes(r.piece));
        for (const r of loose)
          out.push(
            `  ${r.id} "${r.title}" (piece ${r.piece ?? '?'}): in HO[LO], not in the folder (piece_send writes it)`,
          );
        if (creation.layout === 'private') {
          const { problems, notes } = privateProblems(root);
          for (const n of notes) out.push(`  ${n}`);
          for (const p of problems) out.push(`  ✗ ${p}`);
        }
      }
      return { text: out.join('\n') };
    },
  });

  /** The pinned engine's file, checked to be the one the manifest pins (nothing else is ever run). */
  const engineFile = (exp: Experience): string => {
    const file = resolve(root, exp.engine.file);
    const rel = relative(root, file);
    if (rel.startsWith(`..${sep}`) || rel === '..' || !existsSync(file))
      throw new ToolError(
        `${title}'s pinned engine (${exp.engine.file}) isn't in its folder: holo update-engine pins it`,
      );
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== exp.engine.sha256)
      throw new ToolError(
        `${exp.engine.file} isn't the engine ${title} pinned (it changed): restore it, or holo update-engine pins it again`,
      );
    return file;
  };

  const check = own({
    name: 'creation_check',
    kind: 'see',
    summary: `What would let ${title}'s private sources out (.holo/ not ignored or tracked, a file naming it, a Dockerfile or package that would take it in), what isn't pushed or is behind its remote, built music older than its song, and what its pinned engine won't play as the studio does (holo experience check). Run it before the project is pushed.`,
    args: [],
    async call() {
      const exp = experience();
      const out: string[] = [`${title}: ${creation.layout === 'private' ? 'private' : 'public'} music`];
      const { problems, notes } = privateProblems(root);
      for (const n of notes) out.push(`  ${n}`);
      for (const p of problems) out.push(`  ✗ ${p}`);
      // what its own engine says of its songs (the engine's own check, with any Node.js: it only reads)
      const file = engineFile(exp);
      const missing = unmade(exp.build, pinReads(file));
      if (missing.length) out.push(`  ✗ ${unmadeLine(title, missing)}`);
      const said = await new Promise<string>((done) =>
        execFile(
          process.execPath,
          [file, 'check', '--root', root, '--any-node'],
          { cwd: root, timeout: 120_000, maxBuffer: 4 * 1024 ** 2 },
          (_err, stdout, stderr) => done(`${stdout}${stderr}`.trim()),
        ),
      );
      if (said) out.push(said);
      if (!problems.length) out.push('  Nothing would let its sources out.');
      return { text: out.join('\n') };
    },
  });

  const build = own({
    name: 'creation_build',
    kind: 'play',
    summary: `Build ${title}'s music: its own pinned engine renders each piece whose song changed (all of them with "force"; "pieces" for some) into the folder ${title} ships (a WAV each, and its cues when the project keeps them), sample for sample as the studio plays it. It runs with the exact Node.js the engine pins, found here (nvm, fnm or volta); without it, it says how to install it, and builds with this computer's only with "any_node": true (the build records it). The first build fetches the samples the songs play. It takes a while: when it answers that it's still building, call it again to wait for it.`,
    args: [
      { name: 'pieces', type: 'array', items: 'string', describe: 'Only these pieces, e.g. ["forest_explore"]' },
      { name: 'force', type: 'boolean', describe: 'Build them even if nothing changed', default: false },
      {
        name: 'any_node',
        type: 'boolean',
        describe: "Build with this computer's Node.js when the pinned one isn't here (the result may differ)",
        default: false,
      },
    ],
    async call(call) {
      const { args } = call;
      const say = c.ticker(call);
      if (!building) {
        const exp = experience();
        const file = engineFile(exp);
        // (a pin older than what the project asks of its build would leave it out without a word)
        const missing = unmade(exp.build, pinReads(file));
        if (missing.length) throw new ToolError(unmadeLine(title, missing));
        const pieces = Array.isArray(args.pieces) ? (args.pieces as unknown[]).map(String) : [];
        for (const p of pieces) checkPiece(p);
        let node = pinnedNode(exp.engine.node);
        const extra: string[] = [];
        if (!node) {
          if (args.any_node !== true)
            throw new ToolError(
              `${title} builds with Node.js ${exp.engine.node} exactly, so a build is the same on any computer, and it isn't installed here: ${installNode(exp.engine.node)}, then build again. Or "any_node": true builds with this computer's Node.js ${process.versions.node} (the build records it; the music may differ from a build with ${exp.engine.node}).`,
            );
          node = process.execPath;
          extra.push('--any-node');
        }
        const before = filesIn(exp.out);
        const child = spawn(
          node,
          [file, 'build', ...pieces, '--root', root, ...(args.force === true ? ['--force'] : []), ...extra],
          { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        const out: string[] = [];
        const take = (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').split(/\r?\n|\r/)) {
            const l = line.trim();
            if (!l) continue;
            out.push(l);
            say(null, `build: ${l}`);
          }
        };
        child.stdout?.on('data', take);
        child.stderr?.on('data', take);
        const done = new Promise<number | null>((ok) => {
          child.on('close', (code) => ok(code));
          child.on('error', (err) => {
            out.push(err.message);
            ok(1);
          });
        });
        // (kept until a call has said how it ended)
        building = { child, lines: out, done, out: exp.out, before };
      }
      const job = building;
      const wait = c.waitMs(call);
      const code = await Promise.race([job.done, new Promise<'going'>((ok) => setTimeout(() => ok('going'), wait))]);
      if (code === 'going')
        return {
          text: `Still building ${title}'s music${job.lines.length ? ` (${job.lines.at(-1)})` : ''}. Call creation_build again to wait for it: the build carries on.`,
        };
      building = null;
      const said = job.lines.slice(-80).join('\n');
      if (code !== 0) throw new ToolError(`${title}'s build failed:\n${said || `it ended with ${code}`}`);
      // what it wrote (each piece's WAV, its cues, its layers), as the folder now has them
      const wrote = [...filesIn(job.out)]
        .filter(([f, as]) => job.before.get(f) !== as)
        .map(([f]) => f)
        .sort();
      const where = relative(root, job.out).split(sep).join('/');
      const files = wrote.length ? `\nWrote into ${where}/: ${wrote.join(', ')}.` : '';
      return { text: `${said || `${title}'s music is built.`}${files}` };
    },
  });

  const pull = own({
    name: 'creation_pull',
    kind: 'change',
    summary: `Bring in the new music of ${title}'s private repository (its remote), moving forward only: when both this computer and the remote have new music it stops and changes nothing (merge them with git in .holo/). Says which pieces changed: piece_pull brings each into the studio.`,
    args: [],
    async call() {
      if (creation.layout !== 'private')
        throw new ToolError(`${title}'s music is kept with the project: it comes with the project's own git pull`);
      const said: string[] = [];
      let code: number;
      try {
        code = pullMusic(root, lines(said));
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      const text = said
        .join('\n')
        .replace(/Open them again in the studio: holo pull \S+ PIECE/, 'piece_pull brings each into the studio.');
      if (code !== 0) throw new ToolError(text);
      return { text };
    },
  });

  // ---- its pieces ----

  const pieceArg: ArgDef = {
    name: 'piece',
    type: 'string',
    describe: 'The piece: its file\'s name in the creation, e.g. "forest_explore"',
    maxLength: 64,
  };

  const pieceNew = own({
    name: 'piece_new',
    kind: 'change',
    summary: `Make a new song for ${title}, its file written into the folder at once ("piece": its name there, from the title when left out), committed when the music is private, opened in the studio, and the tools on it from then on. It starts as the studio's New makes one: ${newSongWords()}.`,
    args: [
      { name: 'title', type: 'string', describe: 'Its title, e.g. "Forest at night"', required: true, maxLength: 200 },
      {
        ...pieceArg,
        describe: 'Its name in the creation: lower case letters, digits, - and _ (from the title when left out)',
      },
    ],
    async call({ args }) {
      const songTitle = str(args, 'title') || 'Untitled';
      const piece = await newPieceName(songTitle, str(args, 'piece'));
      // the studio's own new song, then made the creation's
      const made = await c.get<Project>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ title: songTitle }),
      });
      const doc: Project = {
        ...made,
        origin: { creation: creation.name, piece, exportedAt: new Date().toISOString() },
      };
      await c.get(`/api/projects/${made.id}`, {
        method: 'PUT',
        body: JSON.stringify({ doc, baseRevision: made.revision, author: c.author() }),
      });
      await setLink(made.id, { creationId: creation.id, base: null });
      const r = await send(made.id, piece, null, 'new');
      c.pin(made.id);
      const shown = await c.open(made.id);
      return {
        text: `Made "${made.title}" [${made.id}] for ${title}: ${r.path}${shortSha(r.commit)}. The tools work on it. ${shown ? 'It is open in the studio.' : 'No studio is open to show it: song_open opens it once one is.'}${r.note ? `\n${r.note}` : ''}`,
      };
    },
  });

  const pieceSend = own({
    name: 'piece_send',
    kind: 'change',
    summary: `Write the song into ${title}'s folder here (the tools' song, or "song"): its file and the recordings it plays, the packs it plays pinned, committed when the music is private. That file is what ${title} builds: send after each round of changes the user is happy with. If its file in ${title} changed since the song last had it, it refuses and says so ("force": true keeps this one). A song not yet ${title}'s (with --all-songs) becomes one of its pieces ("piece": its name).`,
    args: [
      {
        name: 'song',
        type: 'string',
        describe: "The song: its id or title (the tools' song when left out)",
        maxLength: 200,
      },
      { ...pieceArg, describe: `A song not yet ${title}'s: its piece's name (from the title when left out)` },
      { name: 'force', type: 'boolean', describe: `Keep this song over a changed file in ${title}`, default: false },
    ],
    async call({ args }) {
      const row = str(args, 'song') ? await c.find(str(args, 'song')) : await c.current();
      let project = await c.get<Project>(`/api/projects/${row.id}`);
      if (project.origin && !belongsTo(creation, row))
        throw new ToolError(`"${project.title}" belongs to ${project.origin.creation}, not ${title}`);
      if (!project.origin) {
        // one of your own songs, made the creation's
        const piece = await newPieceName(project.title, str(args, 'piece'));
        const doc: Project = {
          ...project,
          origin: { creation: creation.name, piece, exportedAt: new Date().toISOString() },
        };
        const saved = await c.get<{ revision: number }>(`/api/projects/${row.id}`, {
          method: 'PUT',
          body: JSON.stringify({ doc, baseRevision: project.revision, author: c.author() }),
        });
        project = { ...doc, revision: saved.revision };
        await setLink(row.id, { creationId: creation.id, base: null });
      } else if (str(args, 'piece') && str(args, 'piece') !== project.origin.piece)
        throw new ToolError(
          `"${project.title}" is ${title}'s ${project.origin.piece} already: piece_rename renames it`,
        );
      const piece = checkPiece((project.origin as { piece: string }).piece);
      const base = args.force === true ? null : (await linkOf(row.id)).base;
      const r = await send(row.id, piece, base);
      const edited = project.tracks.filter((t) => t.origin?.edited).map((t) => t.name);
      return {
        text: `Sent "${project.title}" into ${title}: ${r.path}${shortSha(r.commit)}.${edited.length ? ` Edited tracks: ${edited.join(', ')}.` : ''} creation_build builds it.${r.note ? `\n${r.note}` : ''}`,
      };
    },
  });

  const piecePull = own({
    name: 'piece_pull',
    kind: 'change',
    summary: `Bring one of ${title}'s pieces from its folder into the studio, as it is in ${title}: its song made as the file says, its recordings sent with their ids (those the song has already aren't sent again). It replaces the song the piece was open as ("mode": "new" makes another beside it), opens it in the studio, and the tools work on it. Use it after the file changed here (by hand, a pull, another studio).`,
    args: [
      { ...pieceArg, required: true },
      {
        name: 'mode',
        type: 'enum',
        values: ['replace', 'new'],
        describe: 'Replace the song it was open as, or make a new one beside it',
        default: 'replace',
      },
    ],
    async call({ args }) {
      const piece = checkPiece(str(args, 'piece'));
      const exp = experience();
      const file = pieceFile(exp.sessions, piece);
      if (!existsSync(file)) throw new ToolError(`${title} has no piece "${piece}" (creation_status lists them)`);
      const bytes = readFileSync(file);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const read = (text: string): Project => {
        let p: Project;
        try {
          p = parseProject(JSON.parse(text));
        } catch (err) {
          throw new ToolError(
            `${piece} in ${title} isn't a song HO[LO] reads (${err instanceof Error ? err.message : String(err)})`,
          );
        }
        // marked with the creation and the piece, whatever the file says
        p.origin = { ...(p.origin ?? { exportedAt: new Date().toISOString() }), creation: creation.name, piece };
        return p;
      };
      const incoming = read(bytes.toString('utf8'));
      const existing = args.mode === 'new' ? null : await songOf(piece);
      // the song it becomes: the one it was open as, or a new one
      let id: string;
      let revision: number;
      let created = incoming.created;
      if (existing) {
        const now = await c.get<Project>(`/api/projects/${existing.id}`);
        id = existing.id;
        revision = now.revision;
        created = now.created;
      } else {
        const made = await c.get<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ doc: incoming }) });
        id = made.id;
        revision = made.revision;
      }
      // its recordings, keeping their ids (those it has, by hash, aren't sent again)
      const have = (await linkOf(id)).recordings ?? {};
      const dir = audioFolder(exp.sessions, piece);
      const renamed: Record<string, string> = {};
      let sent = 0;
      for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
        const m = /^(aud_[a-z0-9]+)\.[a-z0-9]{2,5}$/.exec(f);
        if (!m?.[1]) continue;
        const take = readFileSync(join(dir, f));
        const takeSha = createHash('sha256').update(take).digest('hex');
        if (have[m[1]] === takeSha) continue;
        const up = await c.get<{ id: string }>(
          `/api/projects/${id}/files?name=${encodeURIComponent(f)}&id=${m[1]}&sha256=${takeSha}`,
          { method: 'POST', body: take, headers: { 'content-type': 'application/x-holo-audio' } } as RequestInit,
        );
        sent++;
        if (up.id !== m[1]) renamed[m[1]] = up.id;
      }
      let text = bytes.toString('utf8');
      for (const [from, to] of Object.entries(renamed)) text = text.replaceAll(`"${from}"`, `"${to}"`);
      const song = { ...read(text), id, created };
      // (the song it was open as becomes the creation's copy: a studio with it open takes that as one undo step)
      if (existing || Object.keys(renamed).length)
        await c.get(`/api/projects/${id}`, {
          method: 'PUT',
          body: JSON.stringify({
            doc: song,
            baseRevision: existing ? null : revision,
            author: c.author(),
            ...(existing ? { copy: true } : {}),
          }),
        });
      await setLink(id, { creationId: creation.id, base: sha });
      c.pin(id);
      const shown = await c.open(id);
      const recs = Object.keys(have).length + sent;
      return {
        text: `Brought ${piece} in from ${title} as "${song.title}" [${id}]${existing ? ', replacing the song it was open as' : ''}${sent ? `, with ${sent} recording${sent === 1 ? '' : 's'} sent` : recs ? ', its recordings there already' : ''}. The tools work on it. ${shown ? 'It is open in the studio.' : 'No studio is open to show it: song_open opens it once one is.'}`,
      };
    },
  });

  const pieceRename = own({
    name: 'piece_rename',
    kind: 'change',
    summary: `Rename one of ${title}'s pieces in its folder (its file, recordings and built music, committed when the music is private), and the song it's open as in HO[LO] with it, so its next piece_send goes to the new name. ${title}'s code that loads it by name changes too: say so.`,
    args: [
      { ...pieceArg, required: true },
      {
        name: 'to',
        type: 'string',
        describe: 'Its new name: lower case letters, digits, - and _',
        required: true,
        maxLength: 64,
      },
    ],
    async call({ args }) {
      const piece = checkPiece(str(args, 'piece'));
      const to = checkPiece(str(args, 'to'));
      const said: string[] = [];
      try {
        renamePiece(root, piece, to, lines(said));
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      const song = await songOf(piece);
      if (song) {
        const p = await c.get<Project>(`/api/projects/${song.id}`);
        if (p.origin)
          await c.get(`/api/projects/${song.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              doc: { ...p, origin: { ...p.origin, piece: to } },
              baseRevision: p.revision,
              author: c.author(),
            }),
          });
        said.push(`The song in HO[LO] [${song.id}] is ${to} too.`);
      }
      return { text: said.join('\n') };
    },
  });

  const pieceRemove = own({
    name: 'piece_remove',
    kind: 'change',
    summary: `Remove one of ${title}'s pieces from its folder: its file, recordings and built music (committed when the music is private, so its history keeps it). Needs "confirm": true, once the user wants it gone. Its song stays in HO[LO]: piece_send writes it back.`,
    args: [
      { ...pieceArg, required: true },
      { name: 'confirm', type: 'boolean', describe: 'true once the user wants it gone', default: false },
    ],
    async call({ args }) {
      const piece = checkPiece(str(args, 'piece'));
      if (args.confirm !== true)
        throw new ToolError(
          `Removing ${piece} takes its song, recordings and built music out of ${title}: it needs "confirm": true, once the user wants it gone`,
        );
      const said: string[] = [];
      try {
        removePiece(root, piece, lines(said));
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      const song = await songOf(piece);
      if (song) said.push(`Its song stays in HO[LO] [${song.id}]: piece_send writes it back.`);
      return { text: said.join('\n') };
    },
  });

  return {
    tools: [status, check, build, pull, pieceNew, pieceSend, piecePull, pieceRename, pieceRemove],
    manifest: () => readFileSync(creation.manifest, 'utf8'),
  };
}
