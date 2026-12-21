/**
 * Which tools `holo mcp` serves: the in-app agent's (packages/agent/src/tools), less those that belong
 * to a request in the studio's bar or that a terminal can't run, plus the terminal's own (mcp.ts).
 * Each is in the groups `--tools` picks from, for an app that takes only so many tools: `compose`,
 * `mix`, `score` and `creation`; `all` is every one.
 *
 * The test (test/mcp-tools.test.ts) fails when one of the agent's tools has no line here, so a new tool
 * comes with its groups, or with why `holo mcp` leaves it out.
 */
import { TOOL_PARITY } from './parity.ts';

export const MCP_GROUPS = ['compose', 'mix', 'score', 'creation'] as const;
export type McpGroup = (typeof MCP_GROUPS)[number];

/** What `--tools` takes. */
export const TOOL_CHOICES = ['all', ...MCP_GROUPS] as const;
export type ToolChoice = (typeof TOOL_CHOICES)[number];

/** The most tools a group may have: some apps take only 40 in all, from every server they use. */
export const GROUP_MOST = 39;

const EVERY: readonly McpGroup[] = MCP_GROUPS;

/**
 * Each of the agent's tools: the groups it's in (none: only in `all`), or why `holo mcp` leaves it out
 * (`left`). What's left out is what the terminal leaves out (parity.ts): the conversation's tools, and
 * those whose `holo` command does all of it and more.
 */
export const AGENT_TOOL_GROUPS: Readonly<Record<string, readonly McpGroup[] | { left: string }>> = {
  // ---- the song ----
  song_status: EVERY,
  song_show: EVERY,
  song_set: ['compose', 'mix', 'score'],
  marker: ['compose', 'score'],
  chords: ['compose', 'score'],
  cycle: ['compose', 'mix'],
  looping: ['compose', 'mix'],
  ops_apply: [],
  timeline: ['compose', 'score'],

  // ---- notes and regions ----
  notes_show: ['compose', 'score'],
  notes_write: ['compose', 'score'],
  notes_clear: ['compose', 'score'],
  regions: ['compose', 'mix'],
  steps: ['compose'],
  audio_notes: ['mix'],

  // ---- tracks, sounds and the mix ----
  track_add: ['compose', 'mix', 'score'],
  track_set: ['compose', 'mix', 'score'],
  synth_set: ['compose', 'mix'],
  kit_set: ['compose', 'mix'],
  instruments: ['compose', 'mix', 'score'],
  stack: ['compose', 'mix'],
  plugins: ['mix'],
  fx: ['mix'],
  automate: ['mix'],
  finish_master: ['compose', 'mix'],

  // ---- scores and packs ----
  score_show: ['compose', 'score'],
  score_parts: ['score'],
  score_write: ['score'],
  score_part: ['score'],
  score_meta: ['score'],
  packs: ['compose', 'mix', 'score'],

  // ---- playing and listening ----
  transport: ['compose', 'mix', 'score'],
  audition: ['compose', 'score'],
  listen: { left: 'a listen in parts belongs to a request in the bar (from a terminal, holo listen)' },
  played: ['compose', 'mix'],
  capture: ['compose'],
  analyze_played: ['compose'],
  compare: { left: 'A/B against the song before a request belongs to that request' },

  // ---- measuring ----
  measure: ['compose', 'mix'],

  // ---- scans ----
  scan_show: { left: "a scan's strips are pictures for the bar (from a terminal, holo scan show)" },
  scan_status: ['score'],

  // ---- files ----
  import: ['compose', 'mix', 'score'],

  // ---- the conversation ----
  attachment_get: { left: 'reads what was dropped on the bar; here, tools take a file’s path' },
  look: { left: 'asks the user through the bar' },
  ask_permission: { left: "asks the user's click in the bar (the stems tool makes stems here)" },
  hand_off: { left: "writes a brief for the user's coding agent, which this app is" },
  version: { left: "names a version for a reply's buttons in the bar" },
  finish: { left: "ends a request's turn in the bar" },
};

/**
 * The terminal's own tools (mcp.ts, mcp-creation.ts), which the in-app agent never has: their groups.
 * The creation's (creation_… and piece_…) are served only with `--creation`, where piece_new takes
 * song_new's place.
 */
export const TERMINAL_TOOL_GROUPS: Readonly<Record<string, readonly McpGroup[]>> = {
  songs_list: EVERY,
  song_use: EVERY,
  song_open: EVERY,
  song_new: EVERY,
  stems: ['mix'],
  // (the user's own presets: kept, renamed, deleted and moved from a terminal; the in-app agent only uses them)
  presets: ['mix'],
  // ---- the creation's ----
  creation_status: EVERY,
  creation_check: ['creation'],
  creation_build: ['compose', 'mix', 'creation'],
  creation_pull: ['creation'],
  piece_new: ['compose', 'creation'],
  piece_send: EVERY,
  piece_pull: ['compose', 'creation'],
  piece_rename: ['creation'],
  piece_remove: ['creation'],
};

/** Whether `holo mcp` serves one of the agent's tools at all. */
export function served(name: string): boolean {
  const g = AGENT_TOOL_GROUPS[name];
  return Array.isArray(g);
}

/** The groups a tool is in (the agent's or the terminal's), or null when it isn't served. */
export function groupsOf(name: string): readonly McpGroup[] | null {
  const g = AGENT_TOOL_GROUPS[name] ?? TERMINAL_TOOL_GROUPS[name];
  return Array.isArray(g) ? g : null;
}

/** Whether a tool is in what `--tools` chose. */
export function chosen(name: string, choice: ToolChoice): boolean {
  const groups = groupsOf(name);
  if (!groups) return false;
  return choice === 'all' || groups.includes(choice);
}

/** Why the terminal leaves a tool out, if it does: the parity list's words (kept in step by the test). */
export function terminalLeavesOut(name: string): boolean {
  const p = TOOL_PARITY[name];
  return !p || 'conversation' in p || p.asTool === false;
}
