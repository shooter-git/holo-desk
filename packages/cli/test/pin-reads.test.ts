import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pinReads, unmade, unmadeLine } from '../src/pin-reads.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-pin-reads-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A stand-in for a pinned engine: what its `version --json` prints, and what else its file has in it. */
function engine(name: string, said: unknown, body = ''): string {
  const file = join(work, `${name}.mjs`);
  writeFileSync(
    file,
    `${body}\nif (process.argv[2] === 'version') console.log(${JSON.stringify(JSON.stringify(said))});\n`,
  );
  return file;
}

describe('what a pinned engine builds', () => {
  it('is what its version says it reads', () => {
    const now = engine('now', { version: '0.1.0', reads: ['out', 'format', 'cues', 'loopPoints', 'stems'] });
    expect([...pinReads(now)]).toEqual(['out', 'format', 'cues', 'loopPoints', 'stems']);
    expect(unmade({ out: 'x', format: 'wav', tail: 4, cues: true, stems: 'stacks' }, pinReads(now))).toEqual([]);
  });

  it('for one pinned before that list: cues if it writes them, never layers', () => {
    const cued = engine('cued', { version: '0.1.0' }, "const FORMAT = 'holo-cues';");
    const asked = { out: 'x', format: 'wav' as const, tail: 4, cues: true, loopPoints: true, stems: 'stacks' as const };
    expect(unmade(asked, pinReads(cued))).toEqual(['layers ("stems")']);
    const older = engine('older', { version: '0.1.0' });
    expect(unmade(asked, pinReads(older))).toEqual(['layers ("stems")', 'cues', 'loop points']);
    expect(unmade({ out: 'x', format: 'wav', tail: 4 }, pinReads(older))).toEqual([]);
    // a FLAC build: refused by any engine that doesn't say it writes them
    const flac = { out: 'x', format: 'flac24' as const, tail: 4 };
    expect(unmade(flac, pinReads(older))).toEqual(['FLAC ("flac24")']);
    expect(unmade(flac, pinReads(cued))).toEqual(['FLAC ("flac24")']);
    const now = engine('flac', { version: '0.1.0', reads: ['out', 'format', 'stems', 'flac24'] });
    expect(unmade(flac, pinReads(now))).toEqual([]);
    expect(
      unmade(flac, pinReads(engine('stems-only', { version: '0.1.0', reads: ['out', 'format', 'stems'] }))),
    ).toEqual(['FLAC ("flac24")']);
    expect(unmadeLine('Lantern Run', ['layers ("stems")'])).toBe(
      "Lantern Run's build asks for layers (\"stems\"), which its pinned engine doesn't make (it's older than they are). holo update-engine pins one that does: it changes what the project builds, so it's the user's choice.",
    );
  });
});
