/**
 * The README a private project's built music sits with, in the folder the game commits: what the
 * files are, that the code's licence doesn't cover them unless the owner says so, and the credits of
 * the sample libraries the songs play (some licences, CC BY among them, ask for credit wherever the
 * music goes). The build keeps the credits current and leaves every other line as the owner wrote it.
 * It names no tool: the folder says nothing of how the music was made.
 */
import type { PinnedPack } from './packs.ts';

export const README = 'README.md';
const START = '<!-- music credits: kept current by the build -->';
const END = '<!-- end of music credits -->';

/** The credits block: each library the songs play, its licence and its credit. */
export function creditsBlock(packs: readonly Pick<PinnedPack, 'name' | 'license' | 'credit'>[]): string {
  const lines = [...packs]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => `- **${p.name}** (${p.license || 'licence not given'})${p.credit ? `: ${p.credit}` : ''}`);
  return [START, ...(lines.length ? lines : ['- No sample libraries: the songs play synths only.']), END].join('\n');
}

/** A README for the music of `title`, or `existing` with its credits block brought up to date. */
export function musicReadme(
  title: string,
  existing: string | null,
  packs: readonly Pick<PinnedPack, 'name' | 'license' | 'credit'>[],
): string {
  const block = creditsBlock(packs);
  if (existing !== null) {
    const a = existing.indexOf(START);
    const b = existing.indexOf(END);
    // the owner's own README without a block: the credits go at its end
    if (a < 0 || b < a) return `${existing.replace(/\s*$/, '')}\n\n## Credits\n\n${block}\n`;
    return `${existing.slice(0, a)}${block}${existing.slice(b + END.length)}`;
  }
  return [
    `# The music of ${title}`,
    '',
    `These are the finished music files of ${title}: each song as a WAV, with a \`.cues.json\` beside it`,
    'saying where its tempo, bars, sections and loop fall, in seconds and in samples. They are built from',
    'sources kept outside this repository.',
    '',
    '## Licence',
    '',
    "This repository's code licence doesn't cover these files unless their owner says so here:",
    '',
    '<!-- Say how these music files may be used. -->',
    '',
    '## Credits',
    '',
    'The sample libraries the songs play, and their licences:',
    '',
    block,
    '',
  ].join('\n');
}
