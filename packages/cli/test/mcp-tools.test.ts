import { listTools, TOOLS, toolNamed } from '@holo/agent';
import { describe, expect, it } from 'vitest';
import { type Creation, holoMcp, readsOnly } from '../src/mcp.ts';
import { CREATION_TOOLS } from '../src/mcp-creation.ts';
import {
  AGENT_TOOL_GROUPS,
  GROUP_MOST,
  MCP_GROUPS,
  TERMINAL_TOOL_GROUPS,
  TOOL_CHOICES,
  type ToolChoice,
  terminalLeavesOut,
} from '../src/mcp-tools.ts';

/** An experience's folder, as `--creation` reads it (listing its tools reads nothing more of it). */
const forest: Creation = {
  root: '/work/forest',
  manifest: '/work/forest/.holo/holo.creation.json',
  id: 'exp_forest',
  name: 'forest',
  title: 'Forest',
  layout: 'private',
};

/** The tools `holo mcp` serves, by name, for a choice of `--tools` (and `--read-only`, and `--creation`). */
const served = (tools: ToolChoice, readOnly = false, creation: Creation | null = null) =>
  holoMcp({ base: 'http://127.0.0.1:9', tools, readOnly, creation }).tools.map((t) => t.name);

describe('the tools holo mcp serves', () => {
  it("has a line for every one of the agent's tools: its groups, or why it's left out", () => {
    const missing = TOOLS.map((t) => t.name).filter((name) => !(name in AGENT_TOOL_GROUPS));
    expect(missing, "tools with no line in src/mcp-tools.ts (say which groups they're in)").toEqual([]);
    const stale = Object.keys(AGENT_TOOL_GROUPS).filter((name) => !toolNamed(name));
    expect(stale).toEqual([]);
  });

  it('leaves out what the terminal leaves out (the conversation’s tools, and those its commands do better)', () => {
    for (const t of TOOLS) {
      const line = AGENT_TOOL_GROUPS[t.name];
      expect(Array.isArray(line), t.name).toBe(!terminalLeavesOut(t.name));
      if (!Array.isArray(line)) expect((line as { left: string }).left.length, t.name).toBeGreaterThan(10);
    }
    // (the ones that ask the user, end a turn or reach the bar's own routes, by name)
    for (const name of ['compare', 'listen', 'scan_show', 'attachment_get', 'look', 'ask_permission', 'hand_off'])
      expect(served('all'), name).not.toContain(name);
    for (const name of ['version', 'finish']) expect(served('all'), name).not.toContain(name);
    // and nothing that asks
    for (const t of TOOLS.filter((t) => t.kind === 'ask')) expect(served('all')).not.toContain(t.name);
  });

  it("adds the terminal's own tools, which the agent never has", () => {
    const own = Object.keys(TERMINAL_TOOL_GROUPS);
    const songs = ['songs_list', 'song_use', 'song_open'];
    expect(own).toEqual([...songs, 'song_new', 'stems', 'presets', ...CREATION_TOOLS]);
    for (const name of own) expect(toolNamed(name), name).toBeUndefined();
    const agent = TOOLS.filter((t) => !terminalLeavesOut(t.name)).map((t) => t.name);
    const all = served('all');
    expect(all).toEqual([...agent, ...songs, 'song_new', 'stems', 'presets']);
    expect(all.length).toBeGreaterThan(40);
    // with a creation: its own tools, and piece_new in song_new's place
    expect(served('all', false, forest)).toEqual([...agent, ...songs, ...CREATION_TOOLS, 'stems', 'presets']);
  });

  it(`keeps each group under 40 tools (at most ${GROUP_MOST}), each within all, with a creation or none`, () => {
    for (const creation of [null, forest]) {
      const all = new Set(served('all', false, creation));
      for (const g of MCP_GROUPS) {
        const tools = served(g, false, creation);
        expect(tools.length, g).toBeLessThanOrEqual(GROUP_MOST);
        expect(tools.length, g).toBeGreaterThan(0);
        for (const name of tools) expect(all.has(name), `${g}: ${name}`).toBe(true);
        // the songs are reached the same way in each, and a creation's sent and seen
        const each = creation ? ['creation_status', 'piece_send'] : ['song_new'];
        for (const name of ['songs_list', 'song_use', 'song_open', 'song_status', 'song_show', ...each])
          expect(tools, `${g}: ${name}`).toContain(name);
      }
    }
    expect(served('creation', false, forest)).toEqual(
      expect.arrayContaining([...CREATION_TOOLS, 'songs_list', 'song_use', 'song_open']),
    );
    expect(served('compose', false, forest)).toEqual(
      expect.arrayContaining(['piece_new', 'piece_send', 'piece_pull', 'creation_build', 'looping', 'measure']),
    );
    expect(served('compose')).toEqual(expect.arrayContaining(['notes_write', 'track_add', 'chords', 'timeline']));
    expect(served('mix')).toEqual(expect.arrayContaining(['fx', 'automate', 'finish_master', 'measure', 'stems']));
    expect(served('score')).toEqual(expect.arrayContaining(['score_show', 'score_write', 'score_part']));
    expect(TOOL_CHOICES).toEqual(['all', 'compose', 'mix', 'score', 'creation']);
  });

  it('serves only what changes nothing with --read-only (and switching which song it reads)', () => {
    for (const choice of TOOL_CHOICES) {
      const tools = holoMcp({ base: 'http://127.0.0.1:9', tools: choice, readOnly: true }).tools;
      for (const t of tools) expect(readsOnly(t), `${choice}: ${t.name}`).toBe(true);
      expect(tools.map((t) => t.name)).toEqual(served(choice).filter((n) => served(choice, true).includes(n)));
    }
    const ro = served('all', true);
    expect(ro).toEqual(expect.arrayContaining(['song_show', 'notes_show', 'measure', 'songs_list', 'song_use']));
    for (const name of ['notes_write', 'track_set', 'ops_apply', 'transport', 'song_open', 'song_new', 'stems'])
      expect(ro, name).not.toContain(name);
    // a creation's: what it is and how it stands, never what writes its folder or its history
    const forestRo = served('all', true, forest);
    expect(forestRo).toEqual(expect.arrayContaining(['creation_status', 'creation_check']));
    for (const name of ['creation_build', 'creation_pull', 'piece_new', 'piece_send', 'piece_pull', 'piece_rename'])
      expect(forestRo, name).not.toContain(name);
  });

  it('says which tools only read, so an app may run them side by side: not song_use, which moves the rest', () => {
    const { tools } = holoMcp({ base: 'http://127.0.0.1:9', creation: forest });
    const reads = listTools(tools, 'C4')
      .listed.filter((t) => t.annotations?.readOnlyHint)
      .map((t) => t.name);
    expect(reads).toEqual(
      tools.filter((t) => served('all', true, forest).includes(t.name) && t.name !== 'song_use').map((t) => t.name),
    );
    expect(reads).toEqual(expect.arrayContaining(['measure', 'songs_list', 'creation_status', 'creation_check']));
  });

  it('has no description longer than Claude Code reads of one: an app’s own settings can’t be set from here', () => {
    for (const creation of [null, forest])
      for (const middleC of ['C3', 'C4'] as const) {
        const { tools } = holoMcp({ base: 'http://127.0.0.1:9', middleC, creation });
        for (const t of listTools(tools, middleC).listed)
          expect(t.description.length, t.name).toBeLessThanOrEqual(4096);
      }
  });

  it('asks for no long result whole, as the sealed agent’s list does: an app here can open the file it goes to', () => {
    const { tools } = holoMcp({ base: 'http://127.0.0.1:9' });
    expect(listTools(TOOLS, 'C4').listed.filter((t) => t._meta).length).toBeGreaterThan(0);
    expect(listTools(tools, 'C4').listed.filter((t) => t._meta)).toEqual([]);
  });

  it('says its tools in words for an app outside the bar: no attachment ids, no asking in the bar', () => {
    const { tools } = holoMcp({ base: 'http://127.0.0.1:9' });
    const listed = listTools(tools, 'C4').listed;
    for (const t of listed) {
      const all = `${t.description} ${JSON.stringify(t.inputSchema)}`;
      for (const word of ['ask_permission', 'attachment_get', 'hand_off', 'scan_show', 'att_', "request's"])
        expect(all, `${t.name}: ${word}`).not.toContain(word);
    }
    const songSet = listed.find((t) => t.name === 'song_set');
    expect(Object.keys((songSet?.inputSchema.properties ?? {}) as object)).not.toContain('new');
    expect(songSet?.description).toContain('song_new makes a new song.');
    for (const name of ['import', 'measure', 'analyze_played']) {
      const properties = (listed.find((t) => t.name === name)?.inputSchema.properties ?? {}) as Record<
        string,
        Record<string, unknown>
      >;
      const attachment = properties.attachment;
      expect(attachment?.description, name).toMatch(/path/);
      expect(attachment?.maxLength ?? 1024, name).toBe(1024);
    }
    expect(listed.find((t) => t.name === 'import')?.description).toMatch(
      /^Bring a file on this computer into the song/,
    );
  });
});
