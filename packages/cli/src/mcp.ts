/**
 * `holo mcp`: HO[LO]'s tools for any app that speaks the Model Context Protocol (a coding agent, a chat
 * app), over stdio, started by that app. The protocol is the in-app agent's own (@holo/agent's
 * mcp-protocol.ts) and so are the tools, from the same registry, run through the terminal's `JobApi`
 * (terminal-api.ts) as `holo tool NAME` runs them, plus the terminal's own: songs_list, song_use,
 * song_open, song_new and stems. Which tools (mcp-tools.ts):
 *
 * - `--tools compose|mix|score|creation` serves a group, for an app that takes only so many;
 * - `--read-only` serves only the tools that change nothing.
 *
 * Which song: `--song`, else the one open in the studio, else the newest, as `holo` chooses; song_use,
 * song_open and song_new choose another, for every call after. With `--creation DIR` (an experience's
 * folder), every tool reaches only that experience's songs, and files only inside DIR: a coding agent
 * that also reads the web can't reach your other songs or files through HO[LO]. `--all-songs` lets it.
 *
 * It adds no network listener, and writes no file outside the creation's folder (a client's own
 * configuration least of all: `--print-config` prints what to add, mcp-config.ts). The in-app agent
 * never has any of this: its server is packages/agent/src/mcp.ts, sealed to its job.
 */
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  ApiError,
  type ArgDef,
  type Args,
  type ClientHello,
  claimStdout,
  describeTool,
  measureMore,
  newMemory,
  type Resources,
  type ServerOptions,
  serveStdio,
  TOOLS,
  type Tool,
  type ToolCall,
  type ToolContext,
  ToolError,
  type ToolResult,
} from '@holo/agent';
import { PRESET_KINDS, type PresetKind } from '@holo/agent/edits';
import { flushCompiled } from '@holo/host/node-flags';
import type { MiddleC, Project } from '@holo/session';
import { CLIENTS, type Client, holoOnPath, printConfig } from './mcp-config.ts';
import {
  belongsTo,
  type Creation,
  creationAt,
  creationTools,
  newSongWords,
  type OwnTool,
  own,
  type SongRow,
} from './mcp-creation.ts';
import { chosen, groupsOf, TOOL_CHOICES, type ToolChoice } from './mcp-tools.ts';
import { type PresetsAsk, presetsCommand } from './presets-cli.ts';
import { announce, followStems, startStems } from './stems.ts';
import { type TerminalApi, terminalApi } from './terminal-api.ts';

// (an experience's folder, and the songs the host lists: mcp-creation.ts)
export { type Creation, creationAt, type SongRow };

export interface McpOptions {
  /** Where HO[LO] answers (HOLO_URL). */
  base: string;
  /** `--song`: the song the tools start on. */
  song?: string;
  /** `--creation`: the experience whose songs (and folder) are all the tools reach. */
  creation?: Creation | null;
  /** `--all-songs`: every song, even with a creation. */
  allSongs?: boolean;
  tools?: ToolChoice;
  readOnly?: boolean;
  middleC?: MiddleC;
  /** HOLO_AUTHOR, when it's set: who the changes are by, whatever the client is. */
  author?: string;
  /** Where a file's path is from when it's relative (the creation's folder when there is one). */
  cwd?: string;
  log?: (line: string) => void;
  /** How long a call whose client follows its progress waits for a long job (ms). */
  waitMs?: number;
  /** How long one whose client doesn't waits, before saying how to wait on (ms). */
  shortWaitMs?: number;
  /** How often a job is asked how it's going (ms; a test asks at once). */
  every?: number;
}

/**
 * A long call followed for up to 3 minutes when the client is told its progress: within the 240 s that
 * `--print-config` gives Codex (a call again joins the same job).
 */
const LONG_WAIT_MS = 3 * 60_000;
/** Without progress, as long as a measuring call waits: some apps end a call at 60 s. */
const SHORT_WAIT_MS = 40_000;

/** Tools that play the open studio's song: the studio must have the tools' song open. */
const STUDIO_TOOLS = new Set(['transport', 'audition']);
/** Tools that read no song (what's installed, the plugins, the mixing guide): they answer with none. */
const SONG_FREE = new Set(['instruments', 'plugins', 'packs']);

/** Who made a change, from what the client says of itself: its title, else a name it's known by. */
export function clientName(hello: ClientHello | undefined): string | null {
  const info = hello?.clientInfo;
  // (a label: no control characters, one line, short)
  const clean = (v: unknown) =>
    typeof v === 'string'
      ? [...v]
          .map((c) => (c < ' ' || c === '\u007f' ? ' ' : c))
          .join('')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40)
      : '';
  const title = clean(info?.title);
  if (title) return title;
  const name = clean(info?.name);
  if (!name) return null;
  if (name === 'claude-code') return 'Claude Code';
  if (/^codex/i.test(name)) return 'Codex';
  if (/^cursor/i.test(name)) return 'Cursor';
  if (/^antigravity/i.test(name)) return 'Antigravity';
  if (name === 'claude-ai') return 'Claude';
  return name;
}

/**
 * The agent's words, as an app outside the bar reads them: what it would ask the user's click for in the
 * bar is done here by a tool of its own, or by the user in the studio, and an attachment is a file.
 * Measuring's refusals, worded for the command line (the server's TERMINAL_WORDS), name the tool's
 * arguments and tools rather than holo's flags and commands.
 */
export function mcpWords(text: string): string {
  return text
    .replace(/\(ask_permission "bounce"\)/g, '(holo bounce, with the studio open)')
    .replace(/ask_permission "bounce"/g, 'holo bounce (with the studio open)')
    .replace(/ask_permission "stems-stacks"/g, 'the stems tool with "by": "stacks"')
    .replace(/ask_permission "stems"/g, 'the stems tool')
    .replace(/\(ask_permission with kind "install-pack"\)/g, "(they install it from the studio's Library)")
    .replace(/ask_permission \{kind: "install-pack"\}/g, "ask the user to install it from the studio's Library")
    .replace(/ask_permission with "microphone" lets them record it/g, 'they can record it in the studio')
    .replace(
      /Bring an attachment into the song \(its id is in the request's list\)/g,
      'Bring a file on this computer into the song ("attachment": its path)',
    )
    .replace(/ \(every part when left out; attachment_get lists them\)/g, ' (every part when left out)')
    .replace(
      / A recording only a browser can decode \(MP3, Ogg, M4A\) is converted by the studio: if this answers that it's still converting, call it again with the same arguments\./g,
      ' Only a browser decodes MP3, Ogg and M4A: here a recording is a WAV, FLAC or AIFF file.',
    )
    .replace(/a dropped file or a microphone take/g, 'a mix, a stem or a take')
    .replace(/a recording the user attached \("attachment"/g, 'a recording ("attachment", its path')
    .replace(/an attached recording, by id \(att_…\)/g, 'a recording on this computer, by its path')
    .replace(/A recording the user attached \(its id, att_…\)/g, 'A recording on this computer, by its path')
    .replace(/The attachment's id \(att_…\)/g, 'A file on this computer, by its path')
    .replace(/an attached recording/g, 'a recording on this computer')
    .replace(/\bscan_show\b/g, 'holo scan show')
    .replace(/\(--from and --to\)/g, '("from" and "to")')
    .replace(/leave out --from and --to/g, 'leave out "from" and "to"')
    .replace(/\(--track\)/g, '("track")')
    .replace(/\(--source bounce\)/g, '("source": "bounce")')
    .replace(/leave --source out/g, 'leave "source" out')
    .replace(/--source finished/g, '"source": "finished"')
    .replace(/--through effects/g, '"through": "effects"')
    .replace(/\(holo finish\)/g, '(finish_master)')
    .replace(/\(holo bounce\)/g, '(holo bounce, with the studio open)');
}

/** A song tool's `song_set` has no new song from a request: song_new makes one. */
const NOT_HERE: Readonly<Record<string, readonly string[]>> = { song_set: ['new', 'request', 'in_song'] };

/** One of the agent's tools as `holo mcp` lists it: its words for here, a file's path for an attachment. */
function forHere(t: Tool): Tool {
  const dropped = NOT_HERE[t.name] ?? [];
  const args: ArgDef[] = t.args
    .filter((a) => !dropped.includes(a.name))
    .map((a) => ({ ...a, describe: mcpWords(a.describe), ...(a.name === 'attachment' ? { maxLength: 1024 } : {}) }));
  return {
    ...t,
    args,
    // (an app here can open the file it puts a long answer in, so it needn't take it all at once)
    resultChars: undefined,
    summary: ({ middleC }) => {
      let text = mcpWords(describeTool(t, middleC));
      if (t.name === 'song_set')
        text = text.replace(
          / Asked to start a new song: [\s\S]*?opens in their studio\. Asked by name[\s\S]*?its own undo\./,
          ' song_new makes a new song.',
        );
      return text;
    },
  };
}

/** Whether `holo mcp --read-only` serves a tool: those that only read, and switching which song they read. */
export const readsOnly = (t: Pick<Tool, 'name' | 'kind'>) => t.kind === 'see' || t.name === 'song_use';

/** What `holo mcp` gives the protocol: its tools, how a call runs, its resources, what it says of itself. */
export interface HoloMcp extends ServerOptions {
  /** Who the changes are by now. */
  author(): string;
  /** The song the tools are on now (its row), or why there's none. */
  current(): Promise<SongRow>;
}

export function holoMcp(o: McpOptions): HoloMcp {
  const base = o.base.replace(/\/$/, '');
  const creation = o.allSongs ? null : (o.creation ?? null);
  const middleC: MiddleC = o.middleC ?? 'C4';
  const cwd = o.creation?.root ?? o.cwd ?? process.cwd();
  const log = o.log ?? (() => undefined);
  const memory = newMemory();
  let who: string | null = null;
  const author = () => o.author ?? who ?? 'AI';
  /** The song song_use, song_open or song_new chose (or --song): null follows the studio. */
  let pinned: string | null = o.song ?? null;
  /** Stems under way on the host, by song and asking: a call again waits for the same ZIP. */
  const stemJobs = new Map<string, string>();

  async function get<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        ...init,
        headers: init?.headers ?? (init?.body ? { 'content-type': 'application/json' } : {}),
      });
    } catch {
      throw new ApiError(503, `HO[LO] isn't answering at ${base}`);
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // plain text
      }
      throw new ApiError(res.status, msg || `${res.status} ${res.statusText}`);
    }
    return JSON.parse(text) as T;
  }

  const whose = creation ? `${creation.title}'s songs` : 'the songs';
  // (a creation's songs by its id; one from before ids, the host knowing none for it, by its name)
  const reaches = (r: SongRow) => !creation || belongsTo(creation, r);
  /** The songs the tools reach, newest first. */
  const rows = async () => (await get<SongRow[]>('/api/projects')).filter(reaches);
  const openSong = async (): Promise<string | null> =>
    (await get<{ state: { project: string | null } | null }>('/api/live/state').catch(() => null))?.state?.project ??
    null;

  /** A song the tools reach, by id or title (a title's start, when only one song's starts so). */
  async function find(ref: string): Promise<SongRow> {
    const list = await rows();
    const text = ref.trim();
    const lower = text.toLowerCase();
    const byId = list.find((r) => r.id === text);
    if (byId) return byId;
    const named = list.filter((r) => r.title.toLowerCase() === lower);
    const starts = named.length ? named : list.filter((r) => r.title.toLowerCase().startsWith(lower));
    if (starts.length === 1) return starts[0] as SongRow;
    if (starts.length > 1)
      throw new ToolError(
        `"${text}" could be ${starts.map((r) => `"${r.title}" [${r.id}]`).join(' or ')}: say which by its id`,
      );
    throw new ToolError(`No song "${text}" among ${whose}: songs_list lists them`);
  }

  async function current(): Promise<SongRow> {
    if (pinned) return find(pinned);
    const list = await rows();
    const open = await openSong();
    const row = list.find((r) => r.id === open) ?? list[0];
    if (!row)
      throw new ToolError(
        creation
          ? `${creation.title} has no songs yet: piece_new makes one`
          : 'There are no songs yet: song_new makes one',
      );
    return row;
  }

  /** The terminal's API on a song; the other songs it reads are those the tools reach, whatever they ask. */
  const apiFor = (song: string): TerminalApi => {
    const api = terminalApi({ base, song, author: author() });
    if (!creation) return api;
    const reached = async () => {
      const ids = new Set((await rows()).map((r) => r.id));
      return (id: string) => ids.has(id);
    };
    const only = async (ids: string[]) => ids.filter(await reached());
    const { songs, other, levels, measureLevels } = api;
    api.songs = async () => {
      const may = await reached();
      return (await songs()).filter((s) => may(s.id));
    };
    api.levels = async (ids) => levels(await only(ids));
    api.measureLevels = async (ids) => measureLevels(await only(ids));
    api.other = (id) => {
      const there = other(id);
      /** A call on that song, once it's known to be one of them. */
      const may = async <T>(ask: () => Promise<T>): Promise<T> => {
        if (!(await reached())(id)) throw new ApiError(403, `That song isn't one of ${whose}`);
        return ask();
      };
      return {
        song: () => may(() => there.song()),
        describe: () => may(() => there.describe()),
        measure: (body) => may(() => there.measure(body)),
        measureTask: (task) => may(() => there.measureTask(task)),
      };
    };
    return api;
  };

  /** A file's path as given, where it really is; refused outside the creation's folder, when there is one. */
  function filePath(path: string, writing = false): string {
    const file = resolve(cwd, path);
    if (!o.creation) return file;
    const root = o.creation.root;
    const outside = (p: string) => {
      const rel = relative(root, p);
      return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
    };
    const refuse = () =>
      new ToolError(`${path} is outside ${o.creation?.title}'s folder: holo mcp reads and writes files only in it`);
    if (outside(file)) throw refuse();
    // a link inside the folder may lead out of it: where it really goes must be inside too
    if (writing) {
      if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw refuse();
      const folder = dirname(file);
      if (!existsSync(folder)) throw new ToolError(`No folder ${relative(root, folder) || '.'} in ${o.creation.title}`);
      if (outside(realpathSync(folder))) throw refuse();
      return file;
    }
    if (!existsSync(file)) throw new ToolError(`No file ${path}`);
    if (outside(realpathSync(file))) throw refuse();
    return file;
  }

  /** A change's reply ends with where it went, as `holo tool` says it. */
  function withChanges(text: string, api: TerminalApi): string {
    const last = api.changes.at(-1);
    if (!last) return text;
    const where = `${last.via === 'studio' ? 'In the open studio' : 'Saved'}${last.revision ? `, revision ${last.revision}` : ''}.`;
    if (text.includes('\n')) return `${text}\n${where}`;
    return `${text}${/[.!?)]$/.test(text) ? '' : '.'} ${where}`;
  }

  /** How far a long job has got, when the last call left one going on in HO[LO]; null when none is. */
  function pending(api: TerminalApi): { done: number | null; line: string } | null {
    const m = api.measured;
    if (m && !m.done) return { done: m.progress, line: m.stage };
    const going = api.froze?.freezes.filter((f) => f.state === 'waiting' || f.state === 'rendering') ?? [];
    if (going.length) {
      const all = api.froze?.freezes.length ?? going.length;
      return { done: (all - going.length) / all, line: going.map((f) => f.line || f.state).join(', ') };
    }
    return null;
  }

  /**
   * Progress as the app is told it: a share of 100 when how far it got is known (growing a little with
   * each look while it waits), else a count of the looks.
   */
  function ticker(call: ToolCall) {
    let at = 0;
    return (done: number | null, line: string) => {
      if (!call.progress) return;
      if (done === null) {
        at += 1;
        call.progress(at, undefined, line);
        return;
      }
      at = Math.min(Math.max(Math.round(done * 1000) / 10, Math.round((at + 0.1) * 10) / 10), 99.9);
      call.progress(at, 100, line);
    };
  }

  /** One of the agent's tools on the tools' song: its files read here, a long job waited out. */
  async function agentCall(call: ToolCall): Promise<ToolResult> {
    const { tool } = call;
    const free = SONG_FREE.has(tool.name) || (tool.name === 'measure' && call.args.what === 'guide');
    const row = await current().catch((err: unknown) => {
      if (free) return null;
      throw err;
    });
    const api = apiFor(row?.id ?? '');
    if (row && STUDIO_TOOLS.has(tool.name)) {
      const open = await openSong();
      if (open && open !== row.id)
        throw new ToolError(
          `The studio has another song open, and ${tool.name} plays the one it has: song_open opens "${row.title}" there first`,
        );
    }
    const args: Args = { ...call.args };
    if (typeof args.attachment === 'string') {
      const file = filePath(args.attachment);
      if (!existsSync(file) || !statSync(file).isFile()) throw new ToolError(`No file ${args.attachment}`);
      args.attachment = api.attach(file);
    }
    const ctx: ToolContext = { ...call.ctx, api };
    const say = ticker(call);
    const until = Date.now() + (call.progress ? (o.waitMs ?? LONG_WAIT_MS) : 0);
    const once = async () => {
      api.measured = null;
      api.froze = null;
      try {
        return await tool.run(ctx, args);
      } catch (err) {
        if (err instanceof ToolError) throw new ToolError(mcpWords(err.message));
        // (HO[LO]'s refusal, worded for the command line: measuring's, say)
        if (err instanceof ApiError) throw new ApiError(err.status, mcpWords(err.message));
        throw err;
      }
    };
    let result = await once();
    // still going on in HO[LO]: the same call again joins it, as the tool says, until it's done
    for (let p = pending(api); p && Date.now() < until; p = pending(api)) {
      say(p.done, `${tool.name}: ${p.line}`);
      result = await once();
    }
    return { ...result, text: withChanges(mcpWords(result.text), api) };
  }

  // ---- the terminal's own tools ----

  const songArg: ArgDef = {
    name: 'song',
    type: 'string',
    describe: 'The song: its id (prj_…) or its title, as songs_list lists them',
    maxLength: 200,
  };

  const songsList = own({
    name: 'songs_list',
    kind: 'see',
    summary: `The songs these tools reach, newest first: each one's id, title, its creation and piece if it belongs to one, and when it last changed; which one the tools work on, and which is open in the studio. "search" narrows the list by words in the title.`,
    args: [{ name: 'search', type: 'string', describe: 'Words in the title, e.g. "forest"', maxLength: 100 }],
    async call({ args }) {
      const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
      const [list, open, on] = await Promise.all([rows(), openSong(), current().catch(() => null)]);
      const found = search ? list.filter((r) => r.title.toLowerCase().includes(search)) : list;
      const head = creation
        ? `The songs of ${creation.title}, the only ones these tools reach (newest first):`
        : 'The songs (newest first):';
      if (!found.length)
        return {
          text: search
            ? `No song's title has "${args.search}" in it.`
            : creation
              ? `${creation.title} has no songs yet: piece_new makes one.`
              : 'There are no songs yet: song_new makes one.',
        };
      const most = 100;
      const lines = found.slice(0, most).map((r) => {
        const marks = [r.id === on?.id ? "the tools' song" : '', r.id === open ? 'open in the studio' : ''].filter(
          Boolean,
        );
        return `  ${r.id}  "${r.title}"${r.creation ? `  (${r.creation}/${r.piece})` : ''}  ${r.modified}${marks.length ? `  ← ${marks.join(', ')}` : ''}`;
      });
      if (found.length > most) lines.push(`  … and ${found.length - most} more: "search" narrows the list`);
      return { text: [head, ...lines].join('\n') };
    },
  });

  const songUse = own({
    name: 'song_use',
    kind: 'change',
    summary:
      "Work on another song: every tool's call after this one is on it (until song_use, song_open or song_new chooses another). It doesn't open it in the studio: song_open does, for the user to hear it.",
    args: [{ ...songArg, required: true }],
    async call({ args }) {
      const row = await find(String(args.song));
      pinned = row.id;
      const open = await openSong();
      return {
        text: `The tools work on "${row.title}" [${row.id}] now.${open === row.id ? ' It is open in the studio.' : ' It is not open in the studio: song_open opens it there.'}`,
      };
    },
  });

  /** A song opened in the studio, and the tools on it. */
  async function opened(row: SongRow): Promise<boolean> {
    await get('/api/live/open', { method: 'POST', body: JSON.stringify({ project: row.id }) });
    pinned = row.id;
    return true;
  }

  const songOpen = own({
    name: 'song_open',
    kind: 'play',
    summary:
      "Open a song in the studio, for the user to hear and see it on their screen or phone (you can't hear it: measure, then open it and ask them to listen). The tools' song when \"song\" is left out; another song is the tools' song from then on.",
    args: [songArg],
    async call({ args }) {
      const row = typeof args.song === 'string' && args.song.trim() ? await find(args.song) : await current();
      try {
        await opened(row);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409)
          throw new ToolError(`No studio is open in a browser: ask the user to open HO[LO] (${base}), then try again`);
        throw err;
      }
      return { text: `Opened "${row.title}" [${row.id}] in the studio; the tools work on it.` };
    },
  });

  // (a plain song: with --creation, piece_new makes the creation's)
  const songNew = own({
    name: 'song_new',
    kind: 'change',
    summary: `Make a new song (its title), open it in the studio, and work on it with the tools from then on. It starts as the studio's New makes one: ${newSongWords()}.`,
    args: [
      { name: 'title', type: 'string', describe: 'Its title, e.g. "Forest at night"', required: true, maxLength: 200 },
    ],
    async call({ args }) {
      const title = String(args.title).trim() || 'Untitled';
      const made = await get<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ title }) });
      pinned = made.id;
      const shown = await opened({ id: made.id, title: made.title, modified: '', creation: null, piece: null }).catch(
        () => false,
      );
      return {
        text: `Made "${made.title}" [${made.id}]; the tools work on it. ${shown ? 'It is open in the studio.' : 'No studio is open to show it: song_open opens it once one is.'}`,
      };
    },
  });

  const stems = own({
    name: 'stems',
    kind: 'play',
    summary: `The song's stems: a 24-bit WAV for each track the mix is made of ("by": "stacks": one for each stack, its tracks together, and each track in none; "format": "flac" for FLACs, the same samples in about half the room, only when the user asks), in one ZIP the host makes and keeps with the song's bounces (the cycle when it's on, unless "whole"). Rendered on the host, without the song's finish; no studio need be open.${o.creation ? ` "out" saves the ZIP in ${o.creation.title}'s folder too (a path ending .zip, inside it).` : ''} It takes a while: when it answers that it's still going, call it again with the same arguments.`,
    args: [
      {
        name: 'by',
        type: 'enum',
        values: ['tracks', 'stacks'],
        describe: 'A file a track, or a stack',
        default: 'tracks',
      },
      { name: 'whole', type: 'boolean', describe: 'The whole song, even while the cycle is on', default: false },
      {
        name: 'format',
        type: 'enum',
        values: ['wav', 'flac'],
        describe: 'Each stem a 24-bit WAV, or a FLAC of the same samples',
        default: 'wav',
      },
      ...(o.creation
        ? [{ name: 'out', type: 'string' as const, describe: 'Where to save the ZIP too, e.g. "music/stems.zip"' }]
        : []),
    ],
    async call(call) {
      const { args } = call;
      const by = args.by === 'stacks' ? 'stacks' : 'tracks';
      const format = args.format === 'flac' ? 'flac' : 'wav';
      let out: string | undefined;
      if (typeof args.out === 'string' && args.out.trim()) {
        if (!/\.zip$/i.test(args.out)) throw new ToolError('"out" is a file ending .zip');
        out = filePath(args.out.trim(), true);
      }
      const row = await current();
      const project = await apiFor(row.id).song();
      const lines: string[] = [];
      const say = ticker(call);
      const asked = {
        base,
        call: get,
        project,
        whole: args.whole === true,
        by: by as 'tracks' | 'stacks',
        format: format as 'wav' | 'flac',
        ...(out !== undefined ? { out } : {}),
        log: (line: string) => lines.push(line),
        progress: (line: string) => {
          if (line) say(null, `stems: ${line}`);
        },
        ...(o.every !== undefined ? { every: o.every } : {}),
      };
      try {
        announce(project, (line) => lines.push(line), by, format);
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      const key = JSON.stringify([row.id, project.revision, by, asked.whole, format]);
      let job = stemJobs.get(key);
      if (!job) {
        job = await startStems(asked);
        stemJobs.set(key, job);
      }
      const wait = call.progress ? (o.waitMs ?? LONG_WAIT_MS) : (o.shortWaitMs ?? SHORT_WAIT_MS);
      let done: Awaited<ReturnType<typeof followStems>>;
      try {
        done = await followStems(asked, job, Date.now() + wait);
      } catch (err) {
        stemJobs.delete(key);
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      if (!done)
        return {
          text: `${lines.join('\n')}\nStill making them on the host: call stems again with the same arguments to wait for them (the host carries on).`,
        };
      stemJobs.delete(key);
      return { text: lines.join('\n') };
    },
  });

  // the creation's own tools, with --creation (even with --all-songs: they work on its songs alone)
  const made = o.creation
    ? creationTools({
        base,
        creation: o.creation,
        get,
        all: () => get<SongRow[]>('/api/projects'),
        current,
        find,
        pin: (id) => {
          pinned = id;
        },
        open: async (id) => {
          try {
            // (open there already: opening it again would cost the studio its undo history, the creation's
            // copy a pull just brought in as one step of it included)
            if ((await openSong()) === id) return true;
            await get('/api/live/open', { method: 'POST', body: JSON.stringify({ project: id }) });
            return true;
          } catch {
            return false;
          }
        },
        author,
        ticker,
        waitMs: (call) => (call.progress ? (o.waitMs ?? LONG_WAIT_MS) : (o.shortWaitMs ?? SHORT_WAIT_MS)),
        log,
      })
    : null;
  // the user's own presets: an app this serves works for the user in their terminal, so it may keep them too
  const presets = own({
    name: 'presets',
    kind: 'change',
    summary:
      'The user\'s own presets, kept on their HO[LO] for every song and device: "list" them (by "kind"); "save" one from the song: an effect ("track" and "plugin", by type or id), a chain ("track" and "chain": "audio" or "midi"), an instrument\'s sound ("kind": "sound", "track") or a whole track as a sound ("kind": "track", "track": its instrument, effects, room, level and pan, in the Library\'s Your sounds); "rename" ("name", "to") or "delete" ("name") one; "export" gives them all as JSON, "import" brings a list of them in (a name taken gets " 2"). Use them with fx "preset" (an effect\'s, by name), fx add "plugin": "chain:NAME", and track_add "sound": "Your sounds/NAME". Save, rename or delete only when the user asks.',
    args: [
      {
        name: 'action',
        type: 'enum',
        values: ['list', 'save', 'rename', 'delete', 'export', 'import'],
        describe: 'What to do',
        default: 'list',
      },
      { name: 'kind', type: 'enum', values: [...PRESET_KINDS], describe: 'effect, sound, chain or track' },
      { name: 'track', type: 'string', describe: 'save: the track (or bus, or "master") it comes from', maxLength: 80 },
      { name: 'plugin', type: 'string', describe: 'save an effect: the plugin, by type ("compressor", "eq#2") or id' },
      { name: 'chain', type: 'enum', values: ['audio', 'midi'], describe: 'save a chain: its audio or MIDI effects' },
      { name: 'name', type: 'string', describe: 'Its name (rename, delete: the one it has)', maxLength: 80 },
      { name: 'to', type: 'string', describe: 'rename: the new name', maxLength: 80 },
      { name: 'presets', type: 'array', items: 'object', describe: 'import: the presets, as export gives them' },
    ],
    async call({ args }) {
      const action = (typeof args.action === 'string' ? args.action : 'list') as PresetsAsk['action'];
      const project = action === 'save' ? await apiFor((await current()).id).song() : null;
      const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined);
      const r = await presetsCommand(get, project, {
        action,
        ...(str('kind') ? { kind: str('kind') as PresetKind } : {}),
        ...(str('track') ? { track: str('track') } : {}),
        ...(str('plugin') ? { plugin: str('plugin') } : {}),
        ...(str('chain') ? { chain: str('chain') as 'audio' | 'midi' } : {}),
        ...(str('name') ? { name: str('name') } : {}),
        ...(str('to') ? { to: str('to') } : {}),
        ...(args.presets !== undefined ? { presets: args.presets } : {}),
      });
      return { text: r.presets ? `${r.text}\n${JSON.stringify(r.presets)}` : r.text };
    },
  });
  const terminal: OwnTool[] = [songsList, songUse, songOpen, ...(made ? made.tools : [songNew]), stems, presets];
  const choice = o.tools ?? 'all';
  const tools: Tool[] = [
    ...TOOLS.map((t) => (t.name === 'measure' ? measureMore : t))
      .filter((t) => groupsOf(t.name) !== null)
      .map(forHere),
    ...terminal,
  ].filter((t) => chosen(t.name, choice) && (!o.readOnly || readsOnly(t)));
  const ownByName = new Map<string, OwnTool>(terminal.map((t) => [t.name, t]));

  // ---- resources: what a song is, read without a tool call ----

  const RESOURCE = /^holo:\/\/song\/([^/]+)\/(summary|score)$/;
  const MANIFEST_URI = 'holo://creation/manifest';
  const resources: Resources = {
    templates: [
      {
        uriTemplate: 'holo://song/{id}/summary',
        name: 'song-summary',
        title: 'A song, summarized',
        description: 'Its tempo, key and meter, markers, tracks and their instruments and plugins, and the mix',
        mimeType: 'text/plain',
      },
      {
        uriTemplate: 'holo://song/{id}/score',
        name: 'song-score',
        title: 'A song as a score',
        description: 'Every part bar by bar, in the score text score_write takes',
        mimeType: 'text/plain',
      },
    ],
    async list() {
      // a creation's songs, all of them; otherwise the tools' song (the rest: by their ids, the templates)
      const list = creation ? await rows() : [await current().catch(() => null)].filter((r) => r !== null);
      return [
        ...(o.creation
          ? [{ uri: MANIFEST_URI, name: `${o.creation.title}: its manifest`, mimeType: 'application/json' }]
          : []),
        ...list.flatMap((r) => [
          { uri: `holo://song/${r.id}/summary`, name: `${r.title}: summary`, mimeType: 'text/plain' },
          { uri: `holo://song/${r.id}/score`, name: `${r.title}: score`, mimeType: 'text/plain' },
        ]),
      ];
    },
    async read(uri) {
      // the creation's holo.creation.json: its id, its engine, its build's settings
      if (uri === MANIFEST_URI) return made ? { text: made.manifest(), mimeType: 'application/json' } : null;
      const m = RESOURCE.exec(uri);
      if (!m) return null;
      const id = decodeURIComponent(m[1] as string);
      const row = (await rows()).find((r) => r.id === id);
      if (!row) return null;
      const api = apiFor(row.id);
      if (m[2] === 'summary') return { text: (await api.describe()).text, mimeType: 'text/plain' };
      const score = TOOLS.find((t) => t.name === 'score_show') as Tool;
      const r = await score.run({ api, middleC, memory: newMemory() }, {});
      return { text: r.text, mimeType: 'text/plain' };
    },
  };

  const instructions = [
    "HO[LO] Desk's tools, for its songs: write, arrange, score, mix and measure them.",
    `The tools work on one song: the one song_use, song_open or ${o.creation ? 'piece_new' : 'song_new'} chose, else the one open in the studio, else the newest (songs_list lists them; song_status says which). Each change is one undo step in the open studio, or saved to the song when no studio has it open.`,
    "You can't hear: measure what you made, then song_open it for the user to listen, on their screen or phone.",
    creation ? `Only the songs of ${creation.title} are reachable here, and files only in its folder.` : '',
    o.creation
      ? `${o.creation.title}'s folder here is the real copy of its music: piece_new makes its songs, piece_send writes a song into the folder when the user is happy with it, creation_build builds what it ships, and creation_status says how each piece stands.`
      : '',
    `In the tools' note names, middle C (MIDI 60) is ${middleC}.`,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    tools,
    ctx: {
      // (each call is given its song's api: this one only hears what a change says it did, as the terminal's does)
      api: apiFor(''),
      middleC,
      memory,
    },
    log,
    resources,
    instructions,
    onInitialize(hello) {
      who = clientName(hello);
    },
    run(call) {
      const mine = ownByName.get(call.tool.name);
      return mine ? mine.call(call) : agentCall(call);
    },
    author,
    current,
  };
}

// ---- the command ----

/** What `holo mcp` takes. */
const FLAGS = ['song', 'creation', 'all-songs', 'tools', 'read-only', 'names', 'print-config', 'shared'];

export interface McpCommand {
  flags: Map<string, string | true>;
  words: string[];
  middleC: MiddleC;
  env?: NodeJS.ProcessEnv;
}

/** `holo mcp …`: the server, until the app that started it closes its input; or `--print-config`. */
export async function mcpCommand(c: McpCommand): Promise<void> {
  const env = c.env ?? process.env;
  const flag = (k: string) => {
    const v = c.flags.get(k);
    return v === true ? '' : v;
  };
  for (const k of c.flags.keys())
    if (!FLAGS.includes(k))
      throw new Error(
        `holo mcp has no --${k}. It takes ${FLAGS.filter((f) => f !== 'shared' && f !== 'print-config')
          .map((f) => `--${f}`)
          .join(', ')}, or --print-config CLIENT [--shared]`,
      );
  if (c.words.length) throw new Error(`holo mcp takes flags only, not "${c.words.join(' ')}"`);
  const tools = flag('tools');
  if (tools !== undefined && !(TOOL_CHOICES as readonly string[]).includes(tools))
    throw new Error(`--tools takes ${TOOL_CHOICES.join(', ')}`);
  const creationDir = flag('creation');
  if (creationDir === '') throw new Error('--creation takes the experience’s folder, e.g. --creation .');
  const song = flag('song') || undefined;

  if (c.flags.has('print-config')) {
    const client = flag('print-config');
    if (!client || !(CLIENTS as readonly string[]).includes(client))
      throw new Error(`--print-config takes ${CLIENTS.join(', ')}`);
    // (the folder must be an experience: the config would start a server that refuses it)
    if (creationDir !== undefined) creationAt(creationDir);
    console.log(
      printConfig({
        client: client as Client,
        ...(creationDir !== undefined ? { creation: creationDir } : {}),
        shared: c.flags.has('shared'),
        ...(tools ? { tools: tools as ToolChoice } : {}),
        readOnly: c.flags.has('read-only'),
        allSongs: c.flags.has('all-songs'),
        ...(song ? { song } : {}),
        ...(env.HOLO_URL ? { url: env.HOLO_URL } : {}),
        holo: holoOnPath(env),
      }),
    );
    return;
  }
  if (c.flags.has('shared')) throw new Error('--shared goes with --print-config');

  const creation = creationDir !== undefined ? creationAt(creationDir) : null;
  // (an app's config may hand on an empty HOLO_URL: HO[LO] on this computer, as with none)
  const base = env.HOLO_URL || `http://127.0.0.1:${env.HOLO_PORT || 47800}`;
  const err = (line: string) => process.stderr.write(`[holo mcp] ${line}\n`);
  // stdout is the protocol: whatever else is printed goes to stderr, where the app keeps it as a log
  const protocol = claimStdout();
  process.on('unhandledRejection', (e) => err(`unhandled: ${e instanceof Error ? e.message : String(e)}`));
  const server = holoMcp({
    base,
    ...(song ? { song } : {}),
    creation,
    allSongs: c.flags.has('all-songs'),
    tools: (tools as ToolChoice | undefined) ?? 'all',
    readOnly: c.flags.has('read-only'),
    middleC: c.middleC,
    ...(env.HOLO_AUTHOR ? { author: env.HOLO_AUTHOR } : {}),
    log: err,
  });
  // (kept before it serves: an app may end it with a signal)
  flushCompiled();
  await serveStdio({ ...server, log: err, write: (t) => void protocol(t) });
  protocol('', () => process.exit(0));
}
