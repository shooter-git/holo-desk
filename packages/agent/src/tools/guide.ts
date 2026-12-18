/**
 * The mixing and mastering guide (`measure` with `what` "guide"): where engineers usually start, the
 * targets for what `measure` reads and the steps of a mixing and a mastering pass. Its words are in
 * packages/agent/guides/mixing.md, one `## topic` a section, read when asked (as `synth_set`'s guide
 * reads the patch formats), so the guide changes without changing the tools.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The guide's topics, in its order: each is a `## topic` heading of mixing.md. */
export const GUIDE_TOPICS = [
  'levels',
  'eq',
  'dynamics',
  'color',
  'effects',
  'space',
  'width',
  'low-end',
  'vocals',
  'master',
  'delivery',
  'reference',
  'translation',
] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const FILE = new URL('../../guides/mixing.md', import.meta.url);

/** The guide's file as written, or null where it can't be read. */
export function guideText(): string | null {
  try {
    return readFileSync(fileURLToPath(FILE), 'utf8');
  } catch {
    return null;
  }
}

/** The guide's opening (no topic: what it covers and the two passes) and its topics, by name. */
export function guideSections(text: string): { opening: string; topics: Map<string, string> } {
  const parts = text.split(/^## /m);
  const opening = (parts.shift() ?? '').replace(/^# .*\n/, '').trim();
  const topics = new Map<string, string>();
  for (const part of parts) {
    const end = part.indexOf('\n');
    topics.set(part.slice(0, end).trim(), part.slice(end + 1).trim());
  }
  return { opening, topics };
}

/** What the guide says: its opening without a topic, or one topic. */
export function guide(topic?: GuideTopic): string {
  const text = guideText();
  if (text === null)
    return "The mixing and mastering guide isn't here: it is packages/agent/guides/mixing.md in HO[LO]'s source.";
  const { opening, topics } = guideSections(text);
  if (!topic) return opening;
  const body = topics.get(topic);
  return body ? `Mixing and mastering: ${topic}.\n\n${body}` : `The guide has no topic "${topic}".`;
}
