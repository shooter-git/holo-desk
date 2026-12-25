import { describe, expect, it } from 'vitest';
import { toJsonSchema } from '../src/args.ts';
import { ANTIGRAVITY_TOOL_BYTES } from '../src/harness/workspace.ts';
import {
  type ListedTool,
  lead,
  listTools,
  TOOL_DETAILS_HEADING,
  toolBytes,
  withToolDetails,
} from '../src/tool-list.ts';
import { describeTool, type Tool } from '../src/tools/common.ts';
import { TOOLS } from '../src/tools/index.ts';

const sum = (list: ListedTool[]) => list.reduce((n, t) => n + toolBytes(t), 0);

/** Listed tools as names, descriptions and schemas alone. */
const words = (list: ListedTool[]): ListedTool[] =>
  list.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

describe('a description’s lead', () => {
  it('is its first sentence, and the next while it says little', () => {
    expect(lead('Add an instrument track to the song, at the bottom. "instrument" is a synth.')).toBe(
      'Add an instrument track to the song, at the bottom. "instrument" is a synth.',
    );
    expect(lead('Write notes on a track from a position, in the compact notation. The notation: C4:2.')).toBe(
      'Write notes on a track from a position, in the compact notation.',
    );
    expect(lead('HO[LO] Packs. Without "available": the installed packs, each with its instruments count.')).toBe(
      'HO[LO] Packs. Without "available": the installed packs, each with its instruments count.',
    );
  });

  it('isn’t ended by "e.g.", "i.e." or a dot that stands for something', () => {
    expect(lead('A drum track as a grid of steps, a row for each piece (x hit, o soft, . none). Then more.')).toBe(
      'A drum track as a grid of steps, a row for each piece (x hit, o soft, . none).',
    );
    expect(lead('Mastering of bounces and renders, e.g. -16 LUFS for streaming, i.e. quieter. Then more.')).toBe(
      'Mastering of bounces and renders, e.g. -16 LUFS for streaming, i.e. quieter.',
    );
  });

  it('is cut at a word past its most, with "…", and is all of a description with no sentence end', () => {
    const long = `${'word '.repeat(100)}end. Next.`;
    const cut = lead(long);
    expect(cut.length).toBeLessThanOrEqual(301);
    expect(cut.endsWith('word…')).toBe(true);
    expect(lead('Remove the notes in a span')).toBe('Remove the notes in a span');
    expect(lead('One line\nover two.')).toBe('One line over two.');
  });
});

describe('the tool list', () => {
  it('is every tool’s own description and schema without a limit, as every other harness gets it', () => {
    for (const middleC of ['C3', 'C4'] as const) {
      const { listed, details } = listTools(TOOLS, middleC);
      expect(details).toBeNull();
      expect(listed).toEqual(
        TOOLS.map((t) => ({
          name: t.name,
          description: describeTool(t, middleC),
          inputSchema: toJsonSchema(t.args),
          ...(t.kind === 'see' ? { annotations: { readOnlyHint: true, openWorldHint: false } } : {}),
          ...(t.name === 'score_show' ? { _meta: { 'anthropic/maxResultSizeChars': 200_000 } } : {}),
        })),
      );
    }
  });

  it('says which tools only read, so a harness may run them side by side, and nothing of the others', () => {
    const { listed } = listTools(TOOLS, 'C4');
    // (one that writes, plays or asks must never be here: it would run beside others, unasked)
    expect(listed.filter((t) => t.annotations).map((t) => t.name)).toEqual([
      'song_status',
      'song_show',
      'notes_show',
      'instruments',
      'plugins',
      'score_show',
      'score_parts',
      'packs',
      'analyze_played',
      'measure',
      'scan_show',
      'attachment_get',
    ]);
  });

  it('has no description longer than Claude Code reads of one (it cuts the rest, and the model never knows)', () => {
    for (const middleC of ['C3', 'C4'] as const)
      for (const t of listTools(TOOLS, middleC).listed) expect(t.description.length, t.name).toBeLessThanOrEqual(4096);
  });

  it('fits Antigravity’s limit with every tool in it, finish among them, and says in full what it cut', () => {
    for (const middleC of ['C3', 'C4'] as const) {
      const full = words(listTools(TOOLS, middleC).listed);
      const { listed, details } = listTools(TOOLS, middleC, ANTIGRAVITY_TOOL_BYTES);
      // (should this fail, HO[LO]'s tools have outgrown what Antigravity keeps of a list, cuts and all:
      // its model would lose the largest of them, finish perhaps. Make tools' descriptions or argument
      // notes shorter, or measure Antigravity's budget again and change ANTIGRAVITY_TOOL_BYTES)
      expect(sum(listed)).toBeLessThanOrEqual(ANTIGRAVITY_TOOL_BYTES);
      // names, words and arguments only: what else a list may say would cost it more of its words
      expect(listed).toEqual(words(listed));
      expect(listed.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
      expect(listed.some((t) => t.name === 'finish')).toBe(true);
      expect(details?.startsWith(`## ${TOOL_DETAILS_HEADING}\n\n`)).toBe(true);
      listed.forEach((t, i) => {
        const own = full[i];
        if (!own) throw new Error(`no tool ${i}`);
        // the same arguments, of the same types
        expect(Object.keys(t.inputSchema.properties as object)).toEqual(
          Object.keys(own.inputSchema.properties as object),
        );
        expect(t.inputSchema.required).toEqual(own.inputSchema.required);
        if (t.description === own.description && JSON.stringify(t) === JSON.stringify(own)) {
          // one left as it is isn't in the section
          expect(details).not.toContain(`\n### ${t.name}\n`);
          return;
        }
        // one cut short points to the section, which has its own description whole
        expect(t.description.length).toBeLessThan(own.description.length);
        expect(t.description).toContain(`“${TOOL_DETAILS_HEADING}”`);
        expect(details).toContain(`\n### ${t.name}\n${own.description}`);
      });
    }
  });

  it('cuts the descriptions that save the most first, then argument notes, and is the same each time', () => {
    const tool = (name: string, words: number, notes: number): Tool => ({
      name,
      kind: 'see',
      summary: `${name} does one thing. ${'and more '.repeat(words)}to the song.`,
      args: [
        { name: 'what', type: 'string', describe: `What to do: ${'this or that '.repeat(notes)}` },
        { name: 'bar', type: 'integer', describe: 'The bar', required: true },
      ],
      run: async () => ({ text: '' }),
    });
    const tools = [tool('small', 2, 0), tool('long', 60, 0), tool('longer', 120, 2), tool('noted', 10, 80)];
    const full = words(listTools(tools, 'C4').listed);
    const kept = (list: typeof full) => list.map((t, i) => t.description === full[i]?.description);
    // a byte too many: the description that saves the most is cut, and only it
    const one = listTools(tools, 'C4', sum(full) - 1);
    expect(kept(one.listed)).toEqual([true, true, false, true]);
    // a byte fewer than that: the next one too
    const two = listTools(tools, 'C4', sum(one.listed) - 1);
    expect(kept(two.listed)).toEqual([true, false, false, true]);
    expect(sum(two.listed)).toBeLessThanOrEqual(sum(one.listed) - 1);
    expect(two.details).toContain('\n### long\n');
    expect(two.details).toContain('\n### longer\n');
    expect(two.details).not.toContain('Its arguments:');
    expect(listTools(tools, 'C4', sum(one.listed) - 1)).toEqual(two);
    // too little room for descriptions alone: argument notes go too (types, values and required stay),
    // said under the tool in the section
    const tight = listTools(tools, 'C4', 900);
    const noted = tight.listed[3];
    if (!noted) throw new Error('no tool 3');
    expect((noted.inputSchema.properties as Record<string, Record<string, unknown>>).what).toEqual({
      type: 'string',
    });
    expect(noted.inputSchema.required).toEqual(['bar']);
    expect(tight.details).toContain('### noted\nnoted does one thing.');
    expect(tight.details).toContain('Its arguments:\n- "what": What to do: this or that');
    expect(tight.details).toContain('- "bar": The bar');
  });

  it('puts the section after the instructions, or after a line of its own when there are none', () => {
    expect(withToolDetails('# Rules\nWork on the song.\n', '## Tools in detail\n\nx')).toBe(
      '# Rules\nWork on the song.\n\n## Tools in detail\n\nx\n',
    );
    expect(withToolDetails(null, '## Tools in detail\n\nx')).toBe(
      "Work on the open song with HO[LO]'s tools.\n\n## Tools in detail\n\nx\n",
    );
    expect(withToolDetails('# Rules', null)).toBe('# Rules');
    expect(withToolDetails(null, null)).toBeNull();
  });
});
