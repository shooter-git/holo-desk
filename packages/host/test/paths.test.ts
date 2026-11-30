/**
 * The runner's PATH: Windows' registry Path read whole (a folder named in any language survives), a
 * login shell's PATH without whatever its profile prints, and never held up by a profile that waits.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { decodePath, expandWindows, loginShellPath, registryPath, runnerPath } from '../src/paths.ts';

const win = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'holo-paths-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Windows’ Path', () => {
  it('expands %NAME% whatever its capitals, and leaves an unknown one', () => {
    const env = { USERPROFILE: 'C:\\Users\\Jane', SystemRoot: 'C:\\Windows' };
    expect(expandWindows('%userprofile%\\bin;%SYSTEMROOT%\\system32;%NOPE%\\x', env)).toBe(
      'C:\\Users\\Jane\\bin;C:\\Windows\\system32;%NOPE%\\x',
    );
  });

  it('reads the registry’s answer whole, a folder in any language too', () => {
    const value = 'C:\\Windows\\system32;;%USERPROFILE%\\bin; C:\\Users\\Zoë Ångström\\工具 ;';
    const out = `${Buffer.from(value, 'utf8').toString('base64')}\r\n`;
    expect(decodePath(out, { USERPROFILE: 'C:\\Users\\Zoë Ångström' })).toEqual([
      'C:\\Windows\\system32',
      'C:\\Users\\Zoë Ångström\\bin',
      'C:\\Users\\Zoë Ångström\\工具',
    ]);
    expect(decodePath('', {})).toEqual([]);
  });

  it.runIf(win)(
    'is the machine’s and the user’s, as a new sign-in sees them',
    () => {
      const path = registryPath();
      expect(path.some((d) => /\\system32$/i.test(d))).toBe(true);
    },
    30_000,
  );
});

describe('a login shell’s PATH', () => {
  const shell = (name: string, body: string) => {
    const f = join(dir, name);
    writeFileSync(f, `#!/bin/sh\n${body}\n`);
    chmodSync(f, 0o755);
    return f;
  };

  it.skipIf(win)('is what the profile sets, without what it prints', () => {
    // as a login shell would: the profile talks, sets PATH, then the command runs
    const noisy = shell(
      'noisy',
      'echo "Welcome!"; echo "warning" >&2; PATH=/from/profile:$PATH; export PATH; shift; eval "$1"',
    );
    const path = loginShellPath({ SHELL: noisy, PATH: '/usr/bin:/bin' });
    expect(path).toEqual(['/from/profile', '/usr/bin', '/bin']);
  });

  it.skipIf(win)('is nothing when the shell waits on its input or never ends, after the timeout', () => {
    const waits = shell('waits', 'read answer; sleep 30');
    const start = Date.now();
    expect(loginShellPath({ SHELL: waits, PATH: '/usr/bin:/bin' }, 500)).toEqual([]);
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it.skipIf(win)('goes in the runner’s PATH after Node’s folder, each folder once', () => {
    const noisy = shell('noisy2', 'PATH=/from/profile:/usr/bin; export PATH; shift; eval "$1"');
    const path = runnerPath('/h/node/24/bin/node', { SHELL: noisy, PATH: '/usr/bin:/bin', HOME: '/srv/jane' }, 'linux');
    expect(path).toBe('/h/node/24/bin:/from/profile:/usr/bin:/bin:/srv/jane/.local/bin');
  });
});
