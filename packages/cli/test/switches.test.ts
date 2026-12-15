import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const main = resolve(import.meta.dirname, '../src/main.ts');
const work = mkdtempSync(join(tmpdir(), 'holo-switches-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const holo = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, ...args], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, HOLO_DATA_DIR: join(work, 'data'), HOLO_URL: 'http://127.0.0.1:9' },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

describe('a switch before the folder', () => {
  it("doesn't take the folder as its value", () => {
    // folders set up already: holo init names the one it was given, and stops there
    const open = join(work, 'open-app');
    mkdirSync(open, { recursive: true });
    writeFileSync(join(open, 'holo.creation.json'), '{}');
    const hidden = join(work, 'hidden-film');
    mkdirSync(join(hidden, '.holo'), { recursive: true });
    writeFileSync(join(hidden, '.holo/holo.creation.json'), '{}');
    for (const [args, dir] of [
      [['init', '--public', open], open],
      [['init', '--private', hidden], hidden],
      [['init', '--no-lfs', '--no-trace', hidden], hidden],
    ] as const) {
      const r = holo(...args);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(`${dir} is set up already`);
    }
    // a folder with no project: holo update-engine looks in the one it was given
    const empty = join(work, 'empty');
    mkdirSync(empty);
    const r = holo('update-engine', '--older', empty);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(empty);
    // a song's id after --from-experience is the song, not the switch's value (no studio answers here)
    const bin = holo('bin', '--from-experience', 'prj_nosuchsong', '--confirm');
    expect(bin.code, bin.out).toBe(1);
    expect(bin.out).not.toContain('holo bin SONG');
  }, 60_000);
});
