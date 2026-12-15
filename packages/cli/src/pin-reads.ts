/**
 * What a project's pinned engine builds: the build settings it reads. A pinned engine says them
 * (`version --json`'s "reads"); one pinned before that list says none, and makes cues only if it has
 * them at all. An engine leaves out what it doesn't read without a word, so `holo build` and holo mcp's
 * creation_build ask a pin for nothing it would leave out, and name `holo update-engine` instead.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { BuildSettings } from '@holo/music';

/** The build settings the pinned engine in `file` reads. */
export function pinReads(file: string): Set<string> {
  try {
    const said = JSON.parse(
      execFileSync(process.execPath, [file, 'version', '--json'], {
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    ) as { reads?: unknown } | null;
    if (said && Array.isArray(said.reads)) return new Set(said.reads.map(String));
  } catch {
    // an engine that won't say: what its file shows
  }
  const had = new Set(['out', 'format', 'rate', 'tail']);
  // (cues came with their own format's name, which the engine writes into each cues file)
  if (readFileSync(file, 'utf8').includes('holo-cues')) for (const s of ['state', 'cues', 'loopPoints']) had.add(s);
  return had;
}

/** What a project's build settings ask that its pinned engine doesn't make, in words; [] when nothing. */
export function unmade(build: BuildSettings | undefined, reads: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (build?.stems && !reads.has('stems')) out.push('layers ("stems")');
  if (build?.cues && !reads.has('cues')) out.push('cues');
  if (build?.loopPoints && !reads.has('loopPoints')) out.push('loop points');
  // (an engine from before FLAC builds refuses one: said here first, with what to do)
  if (build?.format === 'flac24' && !reads.has('flac24')) out.push('FLAC ("flac24")');
  return out;
}

/** Why it won't build, and what to do. */
export const unmadeLine = (title: string, what: readonly string[]) =>
  `${title}'s build asks for ${what.join(' and ')}, which its pinned engine doesn't make (it's older than they are). holo update-engine pins one that does: it changes what the project builds, so it's the user's choice.`;
