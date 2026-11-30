/**
 * The `holo` command loads as it's run, with every module it imports (an import cycle that reads a value
 * before its module has finished loading fails only like this, not in the tests that load one file).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');

describe('the holo command', () => {
  it('loads holo host, with everything it imports', () => {
    const r = spawnSync(
      process.execPath,
      [
        '--require',
        join(root, 'packages', 'host', 'src', 'loader.cjs'),
        '--disable-warning=ExperimentalWarning',
        join(root, 'packages', 'cli', 'src', 'main.ts'),
        'host',
        'help',
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('holo host install');
    expect(r.status).toBe(0);
  }, 60_000);
});
