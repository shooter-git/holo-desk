import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS, toolNamed } from '@holo/agent';
import { MIDI_NOTE_EDITS } from '@holo/agent/edits';
import { missingNoteEdits, missingNoteExtras, NOTE_EDITS, NOTE_EXTRAS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { COMMANDS, TOOL_HELP } from '../src/commands.ts';
import { STUDIO_ONLY, TERMINAL_ONLY, TOOL_PARITY } from '../src/parity.ts';
import { notesHelp, terminalWords, toolArgs } from '../src/tool-commands.ts';

const main = readFileSync(join(import.meta.dirname, '../src/main.ts'), 'utf8');

describe('the terminal has what the in-app agent has', () => {
  it("answers every call of the agent's API with a route, or says why it has none (never by default)", () => {
    // (the terminal's API answers a call it has no entry for as "no route for it here": a tool that
    // needs a new call reaches the terminal only once terminal-api.ts has it)
    const api = readFileSync(join(import.meta.dirname, '../../agent/src/api.ts'), 'utf8');
    const block = api.slice(api.indexOf('export interface JobApi {'));
    const methods = [...block.slice(0, block.indexOf('\n}\n')).matchAll(/^ {2}([a-zA-Z]+)\(/gm)].map(
      (m) => m[1] as string,
    );
    expect(methods.length).toBeGreaterThan(20);
    const terminal = readFileSync(join(import.meta.dirname, '../src/terminal-api.ts'), 'utf8');
    const missing = methods.filter((m) => !new RegExp(`^\\s+(async )?${m}(:|\\()`, 'm').test(terminal));
    expect(missing, 'calls of the agent API with no entry in terminal-api.ts').toEqual([]);
  });

  it('lists the commands the dispatcher takes, in its order', () => {
    const cases = [...main.matchAll(/^ {4}case '([^']+)':/gm)].map((m) => m[1]);
    expect(cases).toEqual([...COMMANDS]);
  });

  it('maps every tool of the agent to the holo commands that do the same, or says why it has none', () => {
    const missing: string[] = [];
    for (const tool of TOOLS) {
      const p = TOOL_PARITY[tool.name];
      if (!p) {
        missing.push(tool.name);
        continue;
      }
      if ('commands' in p) {
        expect(p.commands.length, tool.name).toBeGreaterThan(0);
        for (const c of p.commands) expect(COMMANDS as readonly string[], `${tool.name}: holo ${c}`).toContain(c);
        // (holo tool runs any of them, but it's no command of a tool's own)
        expect(p.commands, tool.name).not.toContain('tool');
      } else {
        expect(p.conversation.length, tool.name).toBeGreaterThan(20);
        // a tool that only sees or plays isn't the conversation's (a version is only for a reply's buttons)
        expect(tool.kind === 'ask' || ['compare', 'attachment_get', 'version'].includes(tool.name), tool.name).toBe(
          true,
        );
      }
    }
    expect(missing, 'tools with neither a holo command nor a reason (add their line to src/parity.ts)').toEqual([]);
  });

  it("says why each of the studio's own (a performance, a device's settings) has no tool or command", () => {
    expect(Object.keys(STUDIO_ONLY).length).toBeGreaterThan(0);
    for (const why of Object.values(STUDIO_ONLY)) expect(why.length).toBeGreaterThan(40);
  });

  it('says why each of the terminal’s own (the user’s presets) has no tool of the agent’s', () => {
    for (const [command, why] of Object.entries(TERMINAL_ONLY)) {
      expect(COMMANDS, command).toContain(command);
      expect(why.length, command).toBeGreaterThan(40);
    }
  });

  it('has no line for a tool the agent no longer has', () => {
    const stale = Object.keys(TOOL_PARITY).filter((name) => !toolNamed(name));
    expect(stale).toEqual([]);
  });

  it('bounces and exports stems in the formats the agent can ask the studio for', () => {
    const values = toolNamed('ask_permission')?.args.find((a) => a.name === 'format')?.values;
    expect(values).toEqual(['wav', 'flac']);
    expect(main).toContain('holo bounce [--format wav|flac]');
    expect(main).toContain('holo stems [--whole] [--by stacks] [--format wav|flac]');
    expect(main).toContain('[--format float|24|flac]');
    // (--format takes a value: never one of the switches)
    const switches = main.slice(main.indexOf('const SWITCHES'), main.indexOf(']);', main.indexOf('const SWITCHES')));
    expect(switches).not.toContain("'format'");
  });

  it('keeps the asking tools to the conversation', () => {
    for (const tool of TOOLS.filter((t) => t.kind === 'ask'))
      expect('conversation' in (TOOL_PARITY[tool.name] ?? {}), tool.name).toBe(true);
  });
});

describe('a recording’s notes: every edit in the studio, the agent and holo notes', () => {
  const tool = toolNamed('audio_notes');
  if (!tool) throw new Error('the agent lacks its audio_notes tool');

  it('runs the agent’s audio_notes, which takes every note edit as an action', () => {
    expect(TOOL_PARITY.audio_notes).toEqual({ commands: ['notes'] });
    expect(missingNoteEdits(tool.args.find((a) => a.name === 'action')?.values ?? [])).toEqual([]);
  });

  it('has what’s beside the edits too (midi), by the same name, as an action and a command', () => {
    const actions = tool.args.find((a) => a.name === 'action')?.values ?? [];
    expect(NOTE_EXTRAS).toEqual(['midi']);
    expect(missingNoteExtras(actions)).toEqual([]);
    const help = notesHelp(undefined);
    expect(missingNoteExtras(NOTE_EXTRAS.filter((n) => new RegExp(`^  ${n}\\b`, 'm').test(help)))).toEqual([]);
    // (among holo help's list of actions: a word of its own, after a comma)
    expect(missingNoteExtras(NOTE_EXTRAS.filter((n) => new RegExp(`, ${n}(?:,|$)`, 'm').test(TOOL_HELP)))).toEqual([]);
    for (const n of NOTE_EXTRAS) expect(notesHelp(n)).toMatch(new RegExp(`^holo notes ${n}: \\w`));
    // (a name missing from a list is said)
    expect(missingNoteExtras(actions.filter((a) => a !== 'midi'))).toEqual(['midi']);
  });

  it('lists every edit in its help and holo help, and says each one’s flags from the list', () => {
    const help = notesHelp(undefined);
    expect(
      missingNoteEdits(NOTE_EDITS.map((e) => e.name).filter((n) => new RegExp(`^  ${n}\\b`, 'm').test(help))),
    ).toEqual([]);
    expect(missingNoteEdits(NOTE_EDITS.map((e) => e.name).filter((n) => TOOL_HELP.includes(n)))).toEqual([]);
    for (const e of NOTE_EDITS) {
      const one = notesHelp(e.name);
      expect(one, e.name).toContain(`holo notes ${e.name}: ${e.summary}`);
      for (const a of e.args) expect(one, `${e.name} --${a.name}`).toContain(`--${a.name} `);
      expect(one.includes('--notes SELECT (required)'), e.name).toBe(e.selection);
    }
  });

  it('reads an edit’s arguments from flags, and says the list’s refusals in flags', () => {
    const how = { command: 'holo notes', positional: { field: 'action', say: 'ACTION' } };
    expect(
      toolArgs(
        tool,
        new Map([
          ['notes', '5'],
          ['semitones', '2'],
          ['track', 'Vocal'],
        ]),
        how,
        ['wait'],
      ),
    ).toEqual({ notes: '5', semitones: '2', track: 'Vocal' });
    expect(terminalWords('Say "keep": 100 as sung, 0 none, 200 twice as wide (0 to 200 %)', tool, how)).toBe(
      'Say --keep: 100 as sung, 0 none, 200 twice as wide (0 to 200 %)',
    );
    expect(terminalWords('Say which "notes": "all", "selected"', tool, how)).toBe(
      'Say which --notes: "all", "selected"',
    );
    expect(terminalWords('call audio_notes again with the same arguments', null, null, false)).toBe(
      'call holo notes again with the same arguments',
    );
  });
});

describe('the agent’s tools, said in the command line’s words', () => {
  const regions = toolNamed('regions');
  const measure = toolNamed('measure');
  if (!regions || !measure) throw new Error('the agent lacks its regions or measure tool');
  const how = { command: 'holo regions', positional: { field: 'action', say: 'ACTION' } };

  it('says fields as flags, and confirm as --confirm', () => {
    expect(terminalWords('Deleting a region needs "confirm": true, once the user wants it gone', regions, how)).toBe(
      'Deleting a region needs --confirm, once the user wants it gone',
    );
    expect(terminalWords('Say "fade_in" and/or "fade_out" (seconds)', regions, how)).toBe(
      'Say --fade-in and/or --fade-out (seconds)',
    );
    expect(terminalWords('Say where to split: "at", e.g. "17" or "17 21 25"', regions, how)).toBe(
      'Say where to split: --at, e.g. "17" or "17 21 25"',
    );
    expect(
      terminalWords('No region "Verse". {"action": "show", "track": …} lists a track’s regions.', regions, how),
    ).toBe('No region "Verse". holo regions show --track … lists a track’s regions.');
  });

  it('leaves a list of values as it is, and names the positional word', () => {
    expect(
      terminalWords('"what" must be one of "take", "mix", "tracks", "plugin"', measure, {
        command: 'holo measure',
        positional: { field: 'what', say: 'WHAT' },
      }),
    ).toBe('WHAT must be one of "take", "mix", "tracks", "plugin"');
  });

  it('names the agent’s other tools as holo commands, in what a tool says it did too', () => {
    expect(terminalWords('give them instruments that fit with track_set.', null, null, false)).toBe(
      'give them instruments that fit with holo track set.',
    );
    expect(terminalWords('or bar 0 has nowhere to go: score_meta {"pickup": 1.5}.', null, null, false)).toBe(
      'or bar 0 has nowhere to go: holo score pickup 1.5.',
    );
    expect(terminalWords('The instruments tool lists them; the packs tool too', null, null, false)).toBe(
      'holo instruments lists them; holo packs too',
    );
  });

  it('reads a tool’s fields from flags, hyphens or underscores', () => {
    const flags = new Map<string, string | true>([
      ['to-track', 'Bass'],
      ['fade_out', '1.5'],
      ['confirm', true],
      ['song', 'prj_x'],
    ]);
    expect(toolArgs(regions, flags, how)).toEqual({ to_track: 'Bass', fade_out: '1.5', confirm: true });
    expect(() => toolArgs(regions, new Map([['colour', 'red']]), how)).toThrow(/holo regions has no --colour/);
    expect(() => toolArgs(regions, new Map([['action', 'show']]), how)).toThrow(/no --action/);
    expect(() => toolArgs(regions, new Map([['at', true]]), how)).toThrow(/--at takes a value/);
    const imp = toolNamed('import');
    if (!imp) throw new Error('no import tool');
    expect(toolArgs(imp, new Map([['parts', 'Violin I, Cello,3']]), { command: 'holo import' })).toEqual({
      parts: ['Violin I', 'Cello', 3],
    });
  });
});

describe('the Piano Roll’s note tools and articulations: the studio, the agent and holo', () => {
  const regions = toolNamed('regions');
  if (!regions) throw new Error('the agent lacks its regions tool');

  it('runs every note tool as the regions tool’s shape, and as holo shape', () => {
    const shapes = regions.args.find((a) => a.name === 'shape')?.values ?? [];
    expect(shapes).toEqual(MIDI_NOTE_EDITS.map((s) => s.id));
    expect(TOOL_PARITY.regions).toEqual({ commands: ['regions', 'articulations', 'shape', 'match'] });
    for (const s of MIDI_NOTE_EDITS) expect(TOOL_HELP, s.id).toContain(s.id);
  });

  it('has the articulations as actions, and as holo articulations', () => {
    const actions = regions.args.find((a) => a.name === 'action')?.values ?? [];
    for (const a of ['articulations', 'articulation', 'shape']) expect(actions).toContain(a);
    expect(COMMANDS).toContain('articulations');
    expect(TOOL_HELP).toMatch(/holo articulations \[KIND\]/);
  });
});

describe('Turn into notes: the studio, the agent and holo', () => {
  it('is the fx tool’s to_notes, and holo fx to-notes', () => {
    const fx = toolNamed('fx');
    expect(fx?.args.find((a) => a.name === 'action')?.values).toContain('to_notes');
    expect(main).toContain("'to-notes'");
    expect(main).toMatch(/holo fx to-notes T/);
  });
});
