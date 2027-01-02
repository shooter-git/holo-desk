/**
 * The `holo` commands that do what the in-app agent's tools do: `holo regions`, `notes`, `timeline`,
 * `measure`, `played`, `details`, `import`, `packs`, `holo listen --analyze`, and `holo tool NAME` for
 * any of the agent's tools by name. Each runs the agent's own tool (@holo/agent) through the
 * terminal's API (terminal-api.ts), so it does exactly what the agent does and says what it says, with
 * the command line's names for things: flags (`--to-track`) where the tool says fields ("to_track"),
 * and `holo` commands where it names its other tools.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type Args,
  check,
  describeTool,
  measureMore,
  newMemory,
  noteArgText,
  TOOLS,
  type Tool,
  ToolError,
  type ToolMemory,
  type ToolResult,
  toolNamed,
} from '@holo/agent';
import { MIDI_NOTE_VELOCITY, type MiddleC, NOTE_EDITS, type NoteArg, noteEdit, PLUGINS } from '@holo/session';
import { FREEZE_AGAIN } from './commands.ts';
import { TOOL_PARITY } from './parity.ts';
import { aboutLines, type TerminalApi, terminalApi } from './terminal-api.ts';

export interface ToolCommandContext {
  command: string;
  words: string[];
  flags: Map<string, string | true>;
  base: string;
  author: string;
  middleC: MiddleC;
  songId: () => Promise<string>;
}

/** What a tool runs with from the terminal. */
export interface ToolEnv {
  api: TerminalApi;
  middleC: MiddleC;
  memory: ToolMemory;
}

/** What `holo transpose --no-…` leaves as it is: song_set's transpose_leave. */
const TRANSPOSE_PARTS = ['notes', 'key', 'chords', 'effects'] as const;

const TRANSPOSE_USAGE =
  'holo transpose +2 | holo transpose --to "D major" [--up|--down] [--no-notes] [--no-key] [--no-chords] [--no-effects] [--lines] [--flat]';

/** `holo transpose`'s words and flags as song_set's transpose fields. */
export function transposeArgs(words: readonly string[], flags: ReadonlyMap<string, string | true>): Args {
  const by = words.join(' ').trim();
  const toFlag = flags.get('to');
  const to = typeof toFlag === 'string' ? toFlag.trim() : undefined;
  if ((!by && !to) || (by && to)) throw new Error(TRANSPOSE_USAGE);
  if (flags.has('up') && flags.has('down')) throw new Error('--up or --down, not both');
  if ((flags.has('up') || flags.has('down')) && !to)
    throw new Error('--up and --down are for --to a key: semitones say their own way (+2, -10)');
  const known = new Set(['to', 'up', 'down', 'lines', 'flat', ...TRANSPOSE_PARTS.map((k) => `no-${k}`)]);
  for (const k of flags.keys()) if (!GENERAL.has(k) && !known.has(k)) throw new Error(`--${k}? ${TRANSPOSE_USAGE}`);
  const leave = TRANSPOSE_PARTS.filter((k) => flags.has(`no-${k}`));
  return {
    transpose: to ?? by,
    ...(flags.has('up') ? { transpose_way: 'up' } : flags.has('down') ? { transpose_way: 'down' } : {}),
    ...(leave.length ? { transpose_leave: leave } : {}),
    ...(flags.has('lines') ? { transpose_lines: true } : {}),
    ...(flags.has('flat') ? { transpose_spell: 'flat' } : {}),
  };
}

/** Flags every command takes, never a tool's field. */
const GENERAL = new Set(['song', 'names']);
/** How long `holo import --as notes` waits for a recording's notes to be found (ms). */
const IMPORT_WAIT_MS = 10 * 60_000;

/** How the agent's tools name each other, as the command line names them. */
const COMMAND_FOR: Record<string, string> = {
  song_status: 'holo status',
  song_show: 'holo show',
  song_set: 'holo details',
  ops_apply: 'holo ops',
  notes_show: 'holo show --track',
  notes_write: 'holo write',
  notes_clear: 'holo clear',
  track_add: 'holo track add',
  track_set: 'holo track set',
  synth_set: 'holo synth',
  kit_set: 'holo kit',
  finish_master: 'holo finish',
  score_show: 'holo score show',
  score_parts: 'holo score parts',
  score_write: 'holo score write',
  score_part: 'holo score part',
  score_meta: 'holo score meta',
  analyze_played: 'holo played --analyze',
  scan_show: 'holo scan show',
  scan_status: 'holo scan status',
  instruments: 'holo instruments',
  packs: 'holo packs',
  plugins: 'holo plugins',
  fx: 'holo fx',
  regions: 'holo regions',
  audio_notes: 'holo notes',
  timeline: 'holo timeline',
  measure: 'holo measure',
  played: 'holo played',
  capture: 'holo capture',
  chords: 'holo chords',
  steps: 'holo steps',
  stack: 'holo stack',
  listen: 'holo listen',
  audition: 'holo audition',
};

const flagName = (field: string) => `--${field.replace(/_/g, '-')}`;

/** How a command takes a tool's fields: the one it takes as a word (its action), and what it's called. */
export interface Wording {
  /** "holo regions" */
  command: string;
  /** The field given as the command's first word ("action", "what"), and what usage calls it ("ACTION"). */
  positional?: { field: string; say: string };
}

/**
 * A tool's message as the command line says it: its fields as flags, "confirm": true as --confirm, a
 * JSON example as the command it stands for, and its other tools as `holo` commands. For what went
 * wrong (`fields`: the tool's own words about its fields); what it did is said as it is, its other
 * tools named as commands.
 */
export function terminalWords(text: string, tool: Tool | null, how: Wording | null, fields = true): string {
  let out = text;
  // the bar's asking, as a terminal does it
  out = out
    .replace(/\(ask_permission "bounce"\)/g, '(holo bounce, in the open studio)')
    .replace(/ask_permission "bounce"/g, 'holo bounce (in the open studio)')
    .replace(/ask_permission "stems-stacks"/g, 'holo stems --by stacks')
    .replace(/\(ask_permission "stems"\)/g, '(holo stems)')
    .replace(/ask_permission "stems"/g, 'holo stems')
    .replace(/ask_permission \{kind: "install-pack"\}/g, "install it from the studio's Library")
    .replace(/score_meta \{"pickup": ([\d.]+)\}/g, 'holo score pickup $1')
    .replace(
      /track_set "performance": (true|false)/g,
      (_, v) => `holo track set --performance ${v === 'true' ? 'on' : 'off'}`,
    );
  if (fields && tool && how) {
    // (a list of the values a field takes is said as it is: a value may be spelled as a field is)
    const [head, ...values] = out.split(' must be one of ');
    if (values.length)
      return `${terminalWords(head as string, tool, how, fields)} must be one of ${values.join(' must be one of ')}`;
    out = out.replace(/(?:send |needs )?"confirm": true/g, (m) =>
      m.startsWith('send ') ? 'add --confirm' : m.startsWith('needs ') ? 'needs --confirm' : '--confirm',
    );
    // {"action": "show", "track": …} → holo regions show --track …
    out = out.replace(/\{("[a-z_]+":[^{}]*)\}/g, (whole, inner: string) => {
      const pairs = [...inner.matchAll(/"([a-z_]+)":\s*("(?:[^"\\]|\\.)*"|[^,]+)/g)];
      if (!pairs.length || !pairs.every((p) => tool.args.some((d) => d.name === p[1]))) return whole;
      const bits = [how.command];
      for (const [, k, raw] of pairs) {
        const v = (raw as string).trim();
        const value = v.startsWith('"') ? (JSON.parse(v) as string) : v;
        if (k === how.positional?.field) bits.push(value);
        else if (value === 'true') bits.push(flagName(k as string));
        else bits.push(flagName(k as string), /\s/.test(value) ? `"${value}"` : value);
      }
      return bits.join(' ');
    });
    for (const d of tool.args) {
      const said = d.name === how.positional?.field ? how.positional.say : flagName(d.name);
      // ("Say "keep": …", as the note edits ask for one, is no JSON)
      out = out.replace(new RegExp(`\\b([Ss]ay (?:which )?)"${d.name}":`, 'g'), `$1${said}:`);
      out = out.replace(new RegExp(`"${d.name}"(?!:)`, 'g'), said);
    }
  }
  // the agent's other tools, as the commands that do the same
  out = out.replace(/\b[Tt]he (\w+) tool\b/g, (m, name: string) => COMMAND_FOR[name] ?? m);
  out = out.replace(/\b([a-z]+_[a-z_]+)\b/g, (m, name: string) => COMMAND_FOR[name] ?? m);
  return out;
}

/** A tool's fields from the command's flags (hyphens or underscores), checked as the agent's are. */
export function toolArgs(
  tool: Tool,
  flags: Map<string, string | true>,
  how: Wording,
  skip: readonly string[] = [],
): Args {
  const args: Args = {};
  const known = tool.args.filter((d) => d.name !== how.positional?.field);
  for (const [key, value] of flags) {
    if (GENERAL.has(key) || skip.includes(key)) continue;
    const field = key.replace(/-/g, '_');
    const def = known.find((d) => d.name === field);
    if (!def)
      throw new Error(
        `${how.command} has no --${key}. It takes ${[...known.map((d) => flagName(d.name)), ...skip.map((s) => `--${s}`)].join(', ') || 'no flags'}`,
      );
    if (value === true) {
      if (def.type !== 'boolean') throw new Error(`${flagName(field)} takes a value`);
      args[field] = true;
    } else if (def.type === 'boolean') {
      args[field] = /^(on|yes|true|1)$/i.test(value) ? true : /^(off|no|false|0)$/i.test(value) ? false : value;
    } else if (def.type === 'array' && !value.trim().startsWith('[')) {
      // a list by commas: "Violin I,Cello" or "1,3"
      args[field] = value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
    } else args[field] = value;
  }
  return args;
}

/** The ids of the Piano Roll's note tools, as `holo shape` takes them. */
const SHAPE_IDS = (toolNamed('regions')?.args.find((d) => d.name === 'shape')?.values ?? []) as readonly string[];

/**
 * The regions tool's fields for an action on notes, from flags: --track, --region, --bars 9-12 (or
 * --start and --end), and the tool's own (--amount, --seed, --refresh…).
 */
function noteArgs(tool: Tool, flags: Map<string, string | true>, how: Wording): Args {
  const rest = new Map(flags);
  const bars = rest.get('bars');
  rest.delete('bars');
  const args = toolArgs(tool, rest, how);
  if (typeof bars === 'string') {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(bars.trim());
    if (!m) throw new Error('--bars takes a bar or bars: --bars 9 or --bars 9-12');
    args.start = m[1] as string;
    args.end = String(Number(m[2] ?? m[1]) + 1);
  }
  return args;
}

/** Runs one of the agent's tools, its fields checked as the agent's are, its mistakes said in flags. */
/** One of the agent's tools as a terminal runs it: `measure` with the whole mix's check, the map of its parts and the playbook, always. */
export const terminalTool = (name: string): Tool | undefined => (name === 'measure' ? measureMore : toolNamed(name));

export async function runTool(env: ToolEnv, name: string, given: Args, how: Wording): Promise<ToolResult> {
  const tool = terminalTool(name);
  if (!tool) throw new Error(`The agent has no tool "${name}"`);
  const checked = check(tool.args, given);
  if (!checked.ok) throw new Error(checked.errors.map((e) => terminalWords(e, tool, how)).join('\n'));
  try {
    // (what a change took out of date, said after, as the command that freezes it again)
    const notes: string[] = [];
    const result = await tool.run(
      { api: env.api, middleC: env.middleC, memory: env.memory, notes, freezeHow: FREEZE_AGAIN },
      checked.args,
    );
    const text = [terminalWords(result.text, tool, how, false), ...new Set(notes)].join('\n');
    return { ...result, text };
  } catch (err) {
    if (err instanceof ToolError) throw new Error(terminalWords(err.message, tool, how));
    throw err;
  }
}

/** Where its changes went, after what a tool says it did. */
function withChanges(text: string, api: TerminalApi): string {
  const last = api.changes.at(-1);
  if (!last) return text;
  const where = `${last.via === 'studio' ? 'In the open studio' : 'Saved'}${last.revision ? `, revision ${last.revision}` : ''}.`;
  // (on a line of its own after several)
  if (text.includes('\n')) return `${text}\n${where}`;
  return `${text}${/[.!?)]$/.test(text) ? '' : '.'} ${where}`;
}

/** "Still measuring the mix: 35% done…", as the tool says it, then what to do about it from here. */
function stillText(toolText: string): string {
  return [
    toolText.split('\n')[0],
    'It goes on in HO[LO]: run the same command again to get the result (each run waits up to 40 s), or add --wait SECONDS to wait for it here.',
  ].join('\n');
}

/** `holo tool`: the tools it runs, and each one's fields. */
function toolList(middleC: MiddleC): string {
  const lines = ['The in-app agent’s tools, as `holo tool NAME --FIELD VALUE…` runs them:'];
  for (const t of TOOLS) {
    const p = TOOL_PARITY[t.name];
    if (!p || !('commands' in p) || p.asTool === false) continue;
    const summary = terminalWords(describeTool(t, middleC), t, null, false).split(/(?<=\.)\s/)[0] ?? '';
    lines.push(`  ${t.name.padEnd(15)} ${summary}`);
  }
  lines.push('holo tool NAME --help shows its fields.');
  return lines.join('\n');
}

function toolHelp(t: Tool, middleC: MiddleC): string {
  const how: Wording = { command: `holo tool ${t.name}` };
  const lines = [`holo tool ${t.name}: ${terminalWords(describeTool(t, middleC), t, how)}`];
  for (const d of t.args) {
    const type = d.type === 'enum' ? (d.values ?? []).join('|') : d.type === 'boolean' ? 'on|off' : d.type;
    lines.push(`  ${flagName(d.name)} ${type}${d.required ? ' (required)' : ''}: ${d.describe}`);
  }
  return lines.join('\n');
}

// ---- holo notes ----

const NOTES_SELECT = 'all, selected, note numbers (1-12,15), "bars 9-13" or "pitch E4"';
const NOTES_REGION =
  '--track T, --region R: the recording, a region by id, name or "selected" on an audio track (when left out: the only audio track\'s only recording)';
const NOTES_LINKED =
  '--linked: the same edit in every other region playing this recording too, on the same notes where each plays them (one undo step)';
const NOTES_FROM_REGION =
  "--from-region R: the region --from is numbered in, when it isn't this one (another region of the same recording)";

/** What `holo notes midi` does, in a line and in full. */
const MIDI_SUMMARY = 'Add a MIDI track playing the notes as they play, velocities from their levels.';
const MIDI_HELP = `add a MIDI track playing the recording's notes as they play (named after the track, just below it): each where its beat plays, at the nearest semitone of its pitch, its velocity from its level as recorded (${MIDI_NOTE_VELOCITY} when that can't be measured); breaths and muted notes left out, and the recording's notes stay as they are. One undo step.`;

/** What a note edit's flag takes, said shortly: N, PITCH, a list of values. */
function flagValue(a: NoteArg): string {
  if (a.values) return a.values.join('|');
  if (a.kind === 'pitch') return 'PITCH';
  if (a.kind === 'boolean') return 'on|off';
  return 'N';
}

/** `holo notes help`, or one action's flags (`holo notes ACTION --help`), from the list of note edits. */
export function notesHelp(action: string | undefined): string {
  const edit = action ? noteEdit(action) : undefined;
  if (edit) {
    const lines = [`holo notes ${edit.name}: ${edit.summary}`];
    if (edit.modes.length < 3)
      lines.push(
        `  (for ${edit.modes.map((m) => (m === 'mono' ? "a line's notes" : m === 'poly' ? "chords' notes" : 'hits')).join(' and ')} only)`,
      );
    if (edit.selection)
      lines.push(`  --notes SELECT (required): which notes: ${NOTES_SELECT}; or the words after ${edit.name}`);
    for (const a of edit.args) lines.push(`  --${a.name} ${flagValue(a)}: ${noteArgText(a)}`);
    if (edit.source) lines.push(`  ${NOTES_FROM_REGION}`);
    lines.push(`  ${NOTES_REGION}`);
    lines.push(`  ${NOTES_LINKED}`);
    return lines.join('\n');
  }
  if (action === 'show')
    return [
      "holo notes show: a recording's notes, 40 a page: each one's number, where it is, its pitch found with its cents → where it's moved, its length, its vibrato and drift as sung, and its edits (holo notes alone shows them)",
      `  --notes SELECT: only those: ${NOTES_SELECT}`,
      '  --page N: which page',
      `  ${NOTES_REGION}`,
    ].join('\n');
  if (action === 'detect')
    return [
      "holo notes detect: find a recording's notes, as the studio's Notes view finds them; nothing is kept in the song until the first edit, which keeps them with it, as one undo step",
      `  ${NOTES_REGION}`,
    ].join('\n');
  if (action === 'midi') return [`holo notes midi: ${MIDI_HELP}`, `  ${NOTES_REGION}`].join('\n');
  const lines = [
    "holo notes ACTION [--track T] [--region R] [--notes SELECT] [--ARG value…]: a recording's notes, edited one by one as the Audio Editor edits them (the in-app agent's audio_notes)",
    `  --notes SELECT: which notes: ${NOTES_SELECT} (or the words after ACTION)`,
    `  ${NOTES_REGION}`,
    'Actions:',
    '  show [--page N]   the notes, 40 a page (holo notes alone)',
    '  detect            find them; nothing is kept in the song until the first edit',
  ];
  for (const e of NOTE_EDITS) {
    const flags = e.args.map((a) => (a.required ? `--${a.name} ${flagValue(a)}` : `[--${a.name} ${flagValue(a)}]`));
    lines.push(`  ${[e.name, ...flags].join(' ')}`);
    lines.push(`        ${e.summary}`);
  }
  lines.push('  midi', `        ${MIDI_SUMMARY}`);
  lines.push(
    'holo notes ACTION --help shows its flags. Every edit is one undo step; the recording itself never changes.',
  );
  lines.push(`Every edit also takes ${NOTES_LINKED}.`);
  return lines.join('\n');
}

/** The notes `holo listen` heard, analyzed as the agent's analyze_played does. */
export async function analyzeNotes(
  ctx: Pick<ToolCommandContext, 'base' | 'author' | 'middleC' | 'songId'>,
  notes: { tick: number | null; time: number; pitch: number; velocity: number; length: number | null }[],
): Promise<string> {
  const song = await ctx.songId().catch(() => '');
  const env: ToolEnv = {
    api: terminalApi({ base: ctx.base, song, author: ctx.author }),
    middleC: ctx.middleC,
    memory: newMemory(),
  };
  const given = notes.map((n) => ({
    pitch: n.pitch,
    time: n.time,
    velocity: n.velocity,
    length: n.length,
    ...(n.tick !== null ? { tick: n.tick } : {}),
  }));
  return (await runTool(env, 'analyze_played', { notes: given }, { command: 'holo listen --analyze' })).text;
}

export async function toolCommand(ctx: ToolCommandContext): Promise<void> {
  const { command, words, flags } = ctx;
  const flag = (k: string) => {
    const v = flags.get(k);
    return v === true ? '' : v;
  };
  if (command === 'tool' && (!words[0] || words[0] === 'help')) {
    console.log(toolList(ctx.middleC));
    return;
  }
  if (command === 'notes' && (flags.has('help') || words[0] === 'help')) {
    console.log(notesHelp(words[0] === 'help' ? words[1] : words[0]));
    return;
  }
  if (command === 'measure' && words[0] === 'guide') {
    // the mixing and mastering guide reads no song, so it answers with HO[LO] not running too
    const how: Wording = { command: 'holo measure guide', positional: { field: 'what', say: 'WHAT' } };
    const args = toolArgs(terminalTool('measure') as Tool, flags, how, ['json']);
    const topic = args.topic ?? words.slice(1).join(' ').trim();
    const offline = new Proxy({} as ToolEnv['api'], {
      get: () => {
        throw new Error('The guide reads nothing from HO[LO]');
      },
    });
    const r = await runTool(
      { api: offline, middleC: ctx.middleC, memory: newMemory() },
      'measure',
      { what: 'guide', ...(topic ? { topic } : {}) },
      how,
    );
    console.log(flags.has('json') ? JSON.stringify({ text: r.text }, null, 2) : r.text);
    return;
  }
  if (command === 'plugins') {
    // the stock plugins as the agent's plugins tool tells them (each one's parameters, ranges, presets,
    // side chain and readings): one (--type, or its name), or every one in turn. It reads no song; the
    // installed packs' impulse responses (a Convolution Reverb's or Shimmer's files) are asked of HO[LO].
    const host = terminalApi({ base: ctx.base, song: '', author: ctx.author });
    const offline = new Proxy({} as ToolEnv['api'], {
      get: (_t, key) => {
        if (key === 'packs') return () => host.packs();
        throw new Error('The plugins list reads nothing from HO[LO]');
      },
    });
    const env: ToolEnv = { api: offline, middleC: ctx.middleC, memory: newMemory() };
    const type = (flag('type') || words.join(' ')).trim();
    const texts: string[] = [];
    for (const t of type ? [type] : PLUGINS.map((p) => p.type))
      texts.push((await runTool(env, 'plugins', { type: t }, { command: 'holo plugins' })).text);
    console.log(texts.join('\n'));
    return;
  }
  const song = await ctx.songId();
  const api = terminalApi({ base: ctx.base, song, author: ctx.author });
  const env: ToolEnv = { api, middleC: ctx.middleC, memory: newMemory() };
  const say = (r: ToolResult) => console.log(withChanges(r.text, api));

  switch (command) {
    case 'regions': {
      const how: Wording = { command: 'holo regions', positional: { field: 'action', say: 'ACTION' } };
      const tool = toolNamed('regions') as Tool;
      const args = toolArgs(tool, flags, how);
      const actions = tool.args.find((d) => d.name === 'action')?.values ?? [];
      // a first word that isn't an action is the region to show: holo regions Verse
      const action = actions.includes(words[0] ?? '') ? (words.shift() as string) : 'show';
      const region = words.join(' ').trim();
      if (region && args.region === undefined) args.region = region;
      say(await runTool(env, 'regions', { ...args, action }, how));
      return;
    }

    case 'articulations': {
      // a track's articulations (what its pack offers, what its notes are on), or notes put on one:
      // holo articulations --track Violins; holo articulations pizz --track Violins --bars 9-12
      const how: Wording = { command: 'holo articulations', positional: { field: 'articulation', say: 'KIND' } };
      const args = noteArgs(toolNamed('regions') as Tool, flags, how);
      const kind = words.join(' ').trim();
      if (kind) args.articulation = kind;
      say(await runTool(env, 'regions', { ...args, action: kind ? 'articulation' : 'articulations' }, how));
      return;
    }

    case 'shape': {
      // a Piano Roll tool on notes: holo shape slur --track Violins --bars 9-12; holo shape slur --region selected
      const how: Wording = { command: 'holo shape', positional: { field: 'shape', say: 'ACTION' } };
      const args = noteArgs(toolNamed('regions') as Tool, flags, how);
      const shape = words.join(' ').trim();
      if (!shape) throw new Error(`Say what to do: holo shape ACTION, one of ${SHAPE_IDS.join(', ')}`);
      say(await runTool(env, 'regions', { ...args, shape, action: 'shape' }, how));
      return;
    }

    case 'notes': {
      const how: Wording = { command: 'holo notes', positional: { field: 'action', say: 'ACTION' } };
      const tool = toolNamed('audio_notes') as Tool;
      const args = toolArgs(tool, flags, how, ['wait']);
      const actions = tool.args.find((d) => d.name === 'action')?.values ?? [];
      // the words after the action choose the notes: holo notes shift 5 --semitones 2
      const action = actions.includes(words[0] ?? '') ? (words.shift() as string) : 'show';
      const chosen = words.join(' ').trim();
      if (chosen && args.notes === undefined) args.notes = chosen;
      const wait = Number(flag('wait') ?? 0);
      if (!Number.isFinite(wait) || wait < 0) throw new Error('--wait takes seconds');
      const until = Date.now() + wait * 1000;
      const finding = (r: ToolResult) => !!api.measured && !api.measured.done && /^Still finding/.test(r.text);
      let r = await runTool(env, 'audio_notes', { ...args, action }, how);
      // asked to wait: the same question again joins the finding of the notes (each call waits up to 40 s)
      while (finding(r) && Date.now() < until) r = await runTool(env, 'audio_notes', { ...args, action }, how);
      say(finding(r) ? { text: stillText(r.text) } : r);
      return;
    }

    case 'timeline': {
      const how: Wording = { command: 'holo timeline', positional: { field: 'action', say: 'ACTION' } };
      const args = toolArgs(toolNamed('timeline') as Tool, flags, how);
      if (!words[0])
        throw new Error('holo timeline sections|insert|delete|copy|move|repeat …: say what to do (holo help)');
      say(await runTool(env, 'timeline', { ...args, action: words[0] }, how));
      return;
    }

    case 'match': {
      // the song set to a recording's tempo and key, its bars lined up: the agent's regions match
      const how: Wording = { command: 'holo match' };
      const usage =
        'holo match REGION|--track T [--bpm N|--no-tempo] [--key "A minor"|--no-key] [--no-line-up|--line-up]';
      const known = new Set(['track', 'region', 'bpm', 'key', 'no-tempo', 'no-key', 'no-line-up', 'line-up']);
      for (const k of flags.keys()) if (!GENERAL.has(k) && !known.has(k)) throw new Error(`--${k}? ${usage}`);
      const region = words.join(' ').trim() || flag('region');
      const bpm = flag('bpm');
      if (bpm !== undefined && !(Number(bpm) >= 20 && Number(bpm) <= 400)) throw new Error(`--bpm 20 to 400: ${usage}`);
      const args: Args = {
        action: 'match',
        ...(region ? { region } : {}),
        ...(flag('track') ? { track: flag('track') } : {}),
        ...(flags.has('no-tempo') ? { bpm: 0 } : bpm !== undefined ? { bpm: Number(bpm) } : {}),
        ...(flags.has('no-key') ? { key: 'keep' } : flag('key') ? { key: flag('key') } : {}),
        ...(flags.has('no-line-up') ? { line_up: false } : flags.has('line-up') ? { line_up: true } : {}),
      };
      let r = await runTool(env, 'regions', args, how);
      // (a long recording: asked again until it's read, a few minutes at most)
      for (let n = 0; api.measured && !api.measured.done && n < 10; n++) r = await runTool(env, 'regions', args, how);
      say(r);
      return;
    }

    case 'measure': {
      const how: Wording = { command: 'holo measure', positional: { field: 'what', say: 'WHAT' } };
      const args = toolArgs(terminalTool('measure') as Tool, flags, how, ['file', 'json', 'wait']);
      if (args.attachment !== undefined) throw new Error('holo measure takes a recording as --file PATH');
      const what = words.shift();
      if (!what)
        throw new Error(
          'holo measure take|mix|tracks|plugin|meters|file|tempo|depth|check|parts|levels|guide …: say what to measure (holo help)',
        );
      const path = flag('file') || (what === 'file' ? words.join(' ').trim() : '');
      if (path) {
        const file = resolve(path);
        if (!existsSync(file)) throw new Error(`No file ${path}`);
        args.attachment = api.attach(file);
      }
      const wait = Number(flag('wait') ?? 0);
      if (!Number.isFinite(wait) || wait < 0) throw new Error('--wait takes seconds');
      const until = Date.now() + wait * 1000;
      let r = await runTool(env, 'measure', { ...args, what }, how);
      if (what === 'levels') {
        // (measured in the background, a song at a time: asked to wait, looked at again until all have landed)
        while (/still to measure: /.test(r.text) && Date.now() < until) {
          await new Promise((done) => setTimeout(done, 5000));
          r = await runTool(env, 'measure', { ...args, what }, how);
        }
        console.log(r.text);
        return;
      }
      // asked to wait: the same question again joins the measurement (each call waits up to 40 s)
      while (api.measured && !api.measured.done && Date.now() < until)
        r = await runTool(env, 'measure', { ...args, what }, how);
      if (flags.has('json')) {
        console.log(JSON.stringify(api.measured, null, 2));
        return;
      }
      const a = api.measured;
      console.log(a && !a.done ? stillText(r.text) : r.text);
      return;
    }

    case 'sampler': {
      // a Sampler track, through the agent's own tools: made as a track's instrument (track_add,
      // track_set), its settings and its slices through kit_set
      const how: Wording = { command: 'holo sampler' };
      const action = ['show', 'make', 'set', 'slice'].includes(words[0] ?? '') ? (words.shift() as string) : 'show';
      if (action === 'make') {
        const from = flag('region') ?? flag('file');
        if (!from) throw new Error('holo sampler make NAME --file RECORDING | --region REGION [--track T]');
        const instrument = `sample:${from}`;
        const onto = flag('track');
        if (onto) say(await runTool(env, 'track_set', { track: onto, instrument }, how));
        else say(await runTool(env, 'track_add', { name: words.join(' ') || `${from} Sampler`, instrument }, how));
        return;
      }
      const track = words.shift() ?? '';
      if (!track) throw new Error('Which track? holo sampler T');
      if (action === 'show') {
        say(await runTool(env, 'kit_set', { track }, how));
        return;
      }
      if (action === 'set') {
        const knobs: Record<string, string> = {};
        for (const w of words) {
          const eq = w.indexOf('=');
          if (eq <= 0) throw new Error(`"${w}": settings are knob=value`);
          knobs[w.slice(0, eq)] = w.slice(eq + 1);
        }
        say(await runTool(env, 'kit_set', { track, knobs }, how));
        return;
      }
      const way = words.shift() ?? '';
      const slice: Record<string, unknown> = { how: way };
      if (way === 'even') slice.count = Number(words[0]);
      if (way === 'at') slice.at = words.map(Number);
      if (way === 'hits' && flag('sensitivity')) slice.sensitivity = Number(flag('sensitivity'));
      say(await runTool(env, 'kit_set', { track, slice }, how));
      return;
    }

    case 'synth': {
      // (holo synth T --guide: every key of a whole patch; holo synth T [KEY=VALUE…] on a pack
      // instrument played through Prism: its macros and patch, as the agent's synth_set sets them)
      const how: Wording = { command: 'holo synth' };
      if (flags.has('guide')) {
        say(await runTool(env, 'synth_set', { track: words.join(' '), guide: true }, how));
        return;
      }
      const [track = '', ...pairs] = words;
      const knobs: Record<string, string> = {};
      for (const pair of pairs) {
        const at = pair.indexOf('=');
        if (at < 1) throw new Error(`"${pair}" isn't KEY=VALUE (holo synth T m1=0.3 amp:level=2)`);
        knobs[pair.slice(0, at)] = pair.slice(at + 1);
      }
      say(await runTool(env, 'synth_set', { track, ...(pairs.length ? { knobs } : {}) }, how));
      return;
    }

    case 'fx': {
      // what the agent's fx tool does beyond add, set and remove: a chain shown, a preset, a side
      // chain, a plugin moved or bypassed (and add with a preset or a side chain)
      const how: Wording = { command: 'holo fx' };
      const action = words.shift() ?? '';
      const target = words.shift() ?? flag('track') ?? flag('from') ?? '';
      if (!target) throw new Error('Which track, bus or "master"? holo fx show T');
      if (action === 'show') {
        say(await runTool(env, 'fx', { action: 'show', target }, how));
        return;
      }
      if (action === 'to-notes') {
        // (what a MIDI effect plays, as notes: holo fx to-notes Drums [drummer|ID] [--from 9 --to 17])
        const plugin = words.shift() || flag('plugin') || '';
        if (!plugin) throw new Error('Which MIDI effect? holo fx to-notes T TYPE|ID (e.g. drummer, arpeggiator)');
        const span: Args = {};
        if (flag('from')) span.from = flag('from');
        if (flag('to')) span.to = flag('to');
        say(await runTool(env, 'fx', { action: 'to_notes', target, plugin, ...span }, how));
        return;
      }
      if (action === 'copy') {
        // (a plugin or a whole chain onto another track or bus: holo fx copy Vocal compressor --to "Backing
        // Vocals" [--over eq|all] [--index 2] [--automation]; holo fx copy Vocal --chain [audio|midi] --to Backing)
        const usage =
          'holo fx copy T TYPE|ID --to T2 [--over X|all] [--index N] [--automation] | holo fx copy T --chain [audio|midi] --to T2';
        const plugin = words.join(' ') || flag('plugin') || '';
        const into = flag('to') || flag('into');
        const chain = flags.has('chain') ? flag('chain') || 'audio' : undefined;
        if (!into || (!plugin && !chain) || (plugin && chain)) throw new Error(usage);
        if (chain && chain !== 'audio' && chain !== 'midi') throw new Error(`--chain audio or midi: ${usage}`);
        const index = flag('index');
        const over = flag('over');
        say(
          await runTool(
            env,
            'fx',
            {
              action: 'copy',
              target,
              into,
              ...(chain ? { copy_chain: chain } : { plugin }),
              ...(over ? { over } : {}),
              ...(index ? { index: Number(index) } : {}),
              ...(flags.has('automation') ? { automation: true } : {}),
            },
            how,
          ),
        );
        return;
      }
      if (action === 'sound') {
        // (an installed plugin's named sounds: holo fx sound T instrument|NAME list | save NAME | use NAME)
        const verbs = ['list', 'save', 'use'];
        const at = words.findIndex((w) => verbs.includes(w));
        const plugin = (at > 0 ? words.slice(0, at) : words).join(' ') || 'instrument';
        const verb = at >= 0 ? (words[at] as string) : 'list';
        const name = at >= 0 ? words.slice(at + 1).join(' ') : '';
        say(await runTool(env, 'fx', { action: 'sound', target, plugin, sound: verb, ...(name ? { name } : {}) }, how));
        return;
      }
      if (action === 'params') {
        // (an installed plugin's parameters by name: holo fx params T instrument|NAME|ID [--search words])
        const plugin = words.join(' ') || flag('plugin') || 'instrument';
        const search = flag('search');
        say(await runTool(env, 'fx', { action: 'params', target, plugin, ...(search ? { search } : {}) }, how));
        return;
      }
      if (action === 'window') {
        // (an installed plugin's own window: holo fx window T instrument|NAME|ID look|open|close|click|scroll|type|key
        // [--x N --y N] [--text T] [--amount N] [--clicks 2] [--out picture.jpg])
        const what = ['look', 'open', 'close', 'click', 'scroll', 'type', 'key'];
        const verb = words.length && what.includes(words.at(-1) as string) ? (words.pop() as string) : 'look';
        const plugin = words.join(' ') || flag('plugin') || 'instrument';
        const given: Args = { action: 'window', target, plugin, window: verb };
        for (const k of ['x', 'y', 'amount', 'clicks']) if (flag(k)) given[k] = Number(flag(k));
        if (flag('text')) given.text = flag('text');
        const r = await runTool(env, 'fx', given, how);
        const out = flag('out');
        const image = r.images?.[0];
        if (image && out) {
          writeFileSync(resolve(out), Buffer.from(image.data, 'base64'));
          say({ ...r, text: `${r.text} Written to ${out}.` });
        } else say(image ? { ...r, text: `${r.text} (--out FILE.jpg writes the picture)` } : r);
        return;
      }
      if (action === 'hits') {
        // (a Drum Replacer's Hits to MIDI: holo fx hits Drums [replacer|ID])
        say(await runTool(env, 'fx', { action: 'hits', target, plugin: words.shift() || 'replacer' }, how));
        return;
      }
      const plugin = words.shift() ?? '';
      if (!plugin) throw new Error(`Which plugin? holo fx ${action} ${target} TYPE|ID …`);
      const given: Args = { target, plugin };
      if (action === 'add') {
        const params: Record<string, string> = {};
        for (const w of words) {
          const eq = w.indexOf('=');
          if (eq <= 0) throw new Error(`"${w}": params are param=value`);
          params[w.slice(0, eq)] = w.slice(eq + 1);
        }
        if (Object.keys(params).length) given.params = params;
        if (flag('preset')) given.preset = flag('preset');
        if (flag('sidechain')) given.sidechain = flag('sidechain');
        say(await runTool(env, 'fx', { ...given, action: 'add' }, how));
        return;
      }
      if (action === 'set') {
        // (an installed plugin's parameters, by name: "Cutoff=0.4")
        const params: Record<string, number> = {};
        for (const w of words) {
          const eq = w.lastIndexOf('=');
          if (eq <= 0) throw new Error(`"${w}": params are NAME=value (0 to 1)`);
          params[w.slice(0, eq)] = Number(w.slice(eq + 1));
        }
        given.params = params;
      } else if (action === 'preset') given.preset = words.join(' ');
      else if (action === 'sidechain') given.sidechain = words.join(' ') || 'none';
      else if (action === 'bypass') given.bypass = !/^(off|no|false|0)$/i.test(words[0] ?? 'on');
      else if (action === 'move') {
        if (flag('before')) given.before = flag('before');
        if (flag('after')) given.after = flag('after');
        if (flag('index')) given.index = Number(flag('index'));
      } else throw new Error('holo fx show|add|set|remove|preset|sidechain|bypass|move|params|window …');
      say(await runTool(env, 'fx', { ...given, action: action === 'move' ? 'move' : 'set' }, how));
      return;
    }

    case 'stack': {
      const how: Wording = { command: 'holo stack', positional: { field: 'action', say: 'ACTION' } };
      const tool = toolNamed('stack') as Tool;
      // (holo stack duplicate S --empty: its tracks' sound alone, as holo track duplicate --empty)
      const rest = new Map(flags);
      rest.delete('empty');
      const args = toolArgs(tool, rest, how);
      if (flags.has('empty')) args.with_parts = false;
      const actions = tool.args.find((d) => d.name === 'action')?.values ?? [];
      // a first word that isn't an action is the stack to show: holo stack Strings
      const action = actions.includes(words[0] ?? '') ? (words.shift() as string) : 'show';
      const named = words.join(' ').trim();
      // (the word after "make" is the new stack's name; after any other action, the stack it's about)
      if (named && action === 'make' && args.name === undefined) args.name = named;
      else if (named && args.stack === undefined) args.stack = named;
      say(await runTool(env, 'stack', { ...args, action }, how));
      return;
    }

    case 'steps': {
      const how: Wording = { command: 'holo steps', positional: { field: 'action', say: 'ACTION' } };
      const tool = toolNamed('steps') as Tool;
      const args = toolArgs(tool, flags, how);
      const actions = tool.args.find((d) => d.name === 'action')?.values ?? [];
      // a first word that isn't an action is the track to show: holo steps Drums
      const action = actions.includes(words[0] ?? '') ? (words.shift() as string) : 'show';
      const track = words.join(' ').trim();
      if (track && args.track === undefined) args.track = track;
      say(await runTool(env, 'steps', { ...args, action }, how));
      return;
    }

    case 'chords': {
      const how: Wording = { command: 'holo chords' };
      say(await runTool(env, 'chords', toolArgs(toolNamed('chords') as Tool, flags, how), how));
      return;
    }

    case 'track': {
      // an installed plugin as a track's instrument ("plugin:NAME", "plugin:NAME@COMPUTER"): found by
      // name on the computers an open studio reaches, as the agent's track_add and track_set find it
      const how: Wording = { command: 'holo track' };
      const sub = words.shift();
      const instrument = flag('instrument') ?? '';
      const name = words.join(' ').trim();
      if (sub === 'duplicate') {
        // the agent's track_add copy_of: holo track duplicate Violins [--empty] [--name "Violins II"]
        if (!name) throw new Error('holo track duplicate TRACK [--empty] [--name "New name"]');
        const as = flag('name')?.trim();
        say(
          await runTool(
            env,
            'track_add',
            { copy_of: name, ...(flags.has('empty') ? { with_parts: false } : {}), ...(as ? { name: as } : {}) },
            how,
          ),
        );
      } else if (sub === 'add') say(await runTool(env, 'track_add', { name: name || 'New Track', instrument }, how));
      else if (sub === 'set')
        say(await runTool(env, 'track_set', { track: name || flag('track') || '', instrument }, how));
      else
        throw new Error(
          'holo track add NAME --instrument "plugin:NAME" | holo track set T --instrument "plugin:NAME" | holo track duplicate T [--empty]',
        );
      return;
    }

    case 'freeze': {
      // a track frozen (rendered on the host) or unfrozen, or a stack's tracks: the agent's own tools
      const how: Wording = { command: 'holo freeze' };
      for (const k of flags.keys())
        if (!GENERAL.has(k) && k !== 'stack' && k !== 'off')
          throw new Error(`holo freeze has no --${k}. It takes TRACK or --stack S, and --off`);
      const off = flags.has('off');
      const stack = flag('stack');
      const track = words.join(' ').trim();
      if (stack === '' || (stack === undefined) === !track)
        throw new Error(
          'Say a track (holo freeze "Strings") or a stack (holo freeze --stack Strings), with --off to unfreeze',
        );
      say(
        stack
          ? await runTool(env, 'stack', { action: off ? 'unfreeze' : 'freeze', stack }, how)
          : await runTool(env, 'track_set', { track, freeze: !off }, how),
      );
      return;
    }

    case 'capture': {
      for (const k of flags.keys())
        if (!GENERAL.has(k)) throw new Error(`holo capture has no --${k}: it takes nothing`);
      say(await runTool(env, 'capture', {}, { command: 'holo capture' }));
      return;
    }

    case 'played': {
      const how: Wording = { command: 'holo played' };
      const seconds = flag('seconds');
      const args: Args = seconds ? { seconds } : {};
      for (const k of flags.keys())
        if (!GENERAL.has(k) && k !== 'seconds' && k !== 'analyze')
          throw new Error(`holo played has no --${k}. It takes --seconds, --analyze`);
      say(await runTool(env, flags.has('analyze') ? 'analyze_played' : 'played', args, how));
      return;
    }

    case 'transpose': {
      say(await runTool(env, 'song_set', transposeArgs(words, flags), { command: 'holo transpose' }));
      return;
    }

    case 'details': {
      const how: Wording = { command: 'holo details' };
      const fields = ['title', 'artist', 'album', 'comment'];
      for (const k of flags.keys())
        if (!GENERAL.has(k) && !fields.includes(k))
          throw new Error(
            'holo details takes --title, --artist, --album ("none" clears the artist or album) and --comment ("" clears it)',
          );
      const given = Object.fromEntries(fields.filter((f) => flags.has(f)).map((f) => [f, flag(f) ?? '']));
      if (!Object.keys(given).length) {
        const [project, rows] = await Promise.all([
          api.song(),
          (await fetch(`${ctx.base}/api/projects`)).json() as Promise<
            {
              id: string;
              artist?: string | null;
              album?: string | null;
              creation?: string | null;
              piece?: string | null;
            }[]
          >,
        ]);
        console.log(`"${project.title}" [${project.id}]`);
        for (const line of aboutLines(rows.find((r) => r.id === song) ?? null)) console.log(`  ${line}`);
        // (the song's comments, as they're written)
        const comments = project.notes?.trim();
        if (comments) console.log(`  Comments:\n${comments.replace(/^/gm, '    ')}`);
        return;
      }
      say(await runTool(env, 'song_set', given, how));
      return;
    }

    case 'import': {
      const how: Wording = { command: 'holo import' };
      const args = toolArgs(toolNamed('import') as Tool, flags, how);
      if (args.attachment !== undefined) throw new Error('holo import FILE: the file comes first');
      const path = words.join(' ').trim();
      if (!path) throw new Error('holo import FILE.mid|.musicxml|.mxl|.wav|.flac|.aiff [--at 5] [--track T] …');
      const file = resolve(path);
      if (!existsSync(file)) throw new Error(`No file ${path}`);
      const given = { ...args, attachment: api.attach(file) };
      // a recording read as notes: the same call again joins the finding of its notes (each waits up to 40 s)
      const until = Date.now() + IMPORT_WAIT_MS;
      const finding = (r: ToolResult) => /^Still finding the notes/.test(r.text);
      let r = await runTool(env, 'import', given, how);
      while (finding(r) && Date.now() < until) r = await runTool(env, 'import', given, how);
      say(
        finding(r)
          ? { text: `${r.text.split('\n')[0]}\nIt goes on in HO[LO]: run the same command again to get the result.` }
          : r,
      );
      return;
    }

    case 'packs': {
      const how: Wording = { command: 'holo packs' };
      say(await runTool(env, 'packs', toolArgs(toolNamed('packs') as Tool, flags, how), how));
      return;
    }

    case 'tool': {
      const name = words.shift() as string;
      const tool = terminalTool(name);
      const p = TOOL_PARITY[name];
      if (!tool) throw new Error(`The agent has no tool "${name}": holo tool lists them`);
      if (!p || !('commands' in p))
        throw new Error(`${name} belongs to a request in the studio's bar${p ? `: it ${p.conversation}` : ''}`);
      if (p.asTool === false)
        throw new Error(
          `From a terminal, ${p.commands.map((c) => `holo ${c}`).join(' or ')} does what ${name} does, and more`,
        );
      if (flags.has('help')) {
        console.log(toolHelp(tool, ctx.middleC));
        return;
      }
      const how: Wording = { command: `holo tool ${name}` };
      const args = toolArgs(tool, flags, how);
      if (typeof args.attachment === 'string') {
        const file = resolve(args.attachment);
        if (!existsSync(file)) throw new Error(`No file ${args.attachment}`);
        args.attachment = api.attach(file);
      }
      const r = await runTool(env, name, args, how);
      say(api.measured && !api.measured.done ? { text: stillText(r.text) } : r);
      return;
    }

    default:
      throw new Error(`Unknown command "${command}"`);
  }
}
