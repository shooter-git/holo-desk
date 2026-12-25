/**
 * HO[LO]'s tools as its MCP server lists them (`tools/list`), and, for a harness that keeps only so much
 * of a list, the list made to fit and the rest said in full where it reads its instructions.
 *
 * Antigravity is such a harness: its tools' definitions share a budget, and past it it sets the largest
 * aside to be found on demand, which an agent with none of its built-in tools can't do. They're gone for
 * the model, `finish` with them (docs/agent-harnesses.md, "Antigravity"). Its list is made to fit: the
 * descriptions that save the most are cut to their first sentence (`lead`), then, if that isn't enough, the
 * argument notes that save the most go; what was cut is said in full in "Tools in detail", which the runner
 * puts after the instructions in the agent's own file (instructions don't count against that budget).
 * Without a limit the list is the tools' own, as every other harness gets it.
 */
import type { MiddleC } from '@holo/session';
import { toJsonSchema } from './args.ts';
import { describeTool, type Tool } from './tools/common.ts';

/** One tool as `tools/list` gives it. */
export interface ListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Said of the tools that only read (`READS`). */
  annotations?: { readOnlyHint: boolean; openWorldHint: boolean };
  /** What one client reads beside the protocol: Claude Code, how long a result may be (`Tool.resultChars`). */
  _meta?: Record<string, unknown>;
}

/**
 * What the list says of a tool that only reads (kind `see`): Claude Code runs a call beside the others
 * only when they all say so, and other apps tell reading from changing by it. The rest say nothing, which
 * the protocol takes as the careful answer.
 */
const READS: ListedTool['annotations'] = { readOnlyHint: true, openWorldHint: false };

/** The heading of the section that says in full what the list cut short. */
export const TOOL_DETAILS_HEADING = 'Tools in detail';

/** What a description cut short ends with: where the rest is. */
const POINTER = ` (In full under “${TOOL_DETAILS_HEADING}” in your instructions.)`;

/**
 * The start of a description, on one line: its first sentence, and the next while it's shorter than `min`
 * characters ("HO[LO] Packs." says little alone), at most `max` (cut at a word, with "…"). A sentence ends
 * at ".", "!" or "?" before a capital, a quote or a bracket, or at the end: not in "e.g." or "i.e.", nor
 * at a "." that stands for something (a rest in a step grid: "g ghost, . rest").
 */
export function lead(text: string, min = 60, max = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  let end = flat.length;
  for (const m of flat.matchAll(/(?<!\be\.g|\bi\.e)[.!?](?= [A-Z"“‘'([{]|$)/g)) {
    if (m.index + 1 >= min) {
      end = m.index + 1;
      break;
    }
  }
  const found = flat.slice(0, end);
  return found.length <= max ? found : `${found.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

/** A listed tool's size as the harness is given it: its JSON, compact, in bytes. */
export const toolBytes = (t: ListedTool): number => Buffer.byteLength(JSON.stringify(t));

type Properties = Record<string, Record<string, unknown>>;
const propertiesOf = (t: ListedTool): Properties => (t.inputSchema.properties ?? {}) as Properties;

/** The tool with no argument notes in its schema (its types, values, limits and defaults stay). */
function withoutNotes(t: ListedTool): ListedTool {
  const properties = Object.fromEntries(
    Object.entries(propertiesOf(t)).map(([name, p]) => {
      const { description: _, ...rest } = p;
      return [name, rest];
    }),
  );
  return { ...t, inputSchema: { ...t.inputSchema, properties } };
}

/**
 * The tools as `tools/list` gives them; with `limit` (bytes, `toolBytes` summed), made to fit it as far as
 * cutting descriptions and argument notes can, and `details`: what was cut, in full, as a section to put
 * after the instructions (null when nothing was). The same tools, middle C and limit give the same list
 * and section, so the server's list and the runner's section agree.
 */
export function listTools(
  tools: readonly Tool[],
  middleC: MiddleC,
  limit?: number,
): { listed: ListedTool[]; details: string | null } {
  const full: ListedTool[] = tools.map((t) => ({
    name: t.name,
    description: describeTool(t, middleC),
    inputSchema: toJsonSchema(t.args),
  }));
  // (made to fit, there's no room to spare for what only other harnesses read)
  if (!limit) {
    const listed = tools.map((t, i) => ({
      ...(full[i] as ListedTool),
      ...(t.kind === 'see' ? { annotations: READS } : {}),
      ...(t.resultChars ? { _meta: { 'anthropic/maxResultSizeChars': t.resultChars } } : {}),
    }));
    return { listed, details: null };
  }
  const listed = full.map((t) => ({ ...t }));
  let total = listed.reduce((n, t) => n + toolBytes(t), 0);
  /** Cut what `change` does to each tool it would save the most on, until the list fits. */
  const cut = (change: (t: ListedTool) => ListedTool): Set<number> => {
    const done = new Set<number>();
    const savings = listed
      .map((t, i) => ({ i, saves: toolBytes(t) - toolBytes(change(t)) }))
      .filter((s) => s.saves > 0)
      .sort((a, b) => b.saves - a.saves || a.i - b.i);
    for (const { i, saves } of savings) {
      if (total <= limit) break;
      listed[i] = change(listed[i] as ListedTool);
      total -= saves;
      done.add(i);
    }
    return done;
  };
  const shortened = cut((t) => ({ ...t, description: `${lead(t.description)}${POINTER}` }));
  const unnoted = cut(withoutNotes);
  if (!shortened.size && !unnoted.size) return { listed, details: null };
  const entries: string[] = [];
  full.forEach((t, i) => {
    if (!shortened.has(i) && !unnoted.has(i)) return;
    const lines = [`### ${t.name}`, t.description];
    if (unnoted.has(i)) {
      const notes = Object.entries(propertiesOf(t))
        .filter(([, p]) => typeof p.description === 'string' && p.description)
        .map(([name, p]) => `- "${name}": ${p.description as string}`);
      if (notes.length) lines.push('', 'Its arguments:', ...notes);
    }
    entries.push(lines.join('\n'));
  });
  const details = [
    `## ${TOOL_DETAILS_HEADING}`,
    'Some of your tools are listed with only a sentence, to keep the list short. Here they are in full: read a tool’s entry before you first call it.',
    ...entries,
  ].join('\n\n');
  return { listed, details };
}

/** The instructions with the section `listTools` said, after them (as they were when there's none). */
export function withToolDetails(instructions: string | null, details: string | null): string | null {
  if (!details) return instructions;
  const own = instructions?.trim() || "Work on the open song with HO[LO]'s tools.";
  return `${own}\n\n${details}\n`;
}
