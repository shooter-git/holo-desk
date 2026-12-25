import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { biggestFirst, jobsAsked, SONG_MEMORY, Stopped, sideBySide, songsAtOnce } from '../src/side-by-side.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-side-by-side-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const soon = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe('how many songs at once', () => {
  it('is one for each core but one, as far as there is memory for them, and always one', () => {
    const plenty = 100 * SONG_MEMORY;
    expect(songsAtOnce(30, undefined, { cores: 8, memory: plenty })).toBe(7);
    expect(songsAtOnce(3, undefined, { cores: 8, memory: plenty })).toBe(3);
    expect(songsAtOnce(30, undefined, { cores: 8, memory: 2.5 * SONG_MEMORY })).toBe(2);
    expect(songsAtOnce(30, undefined, { cores: 8, memory: 0 })).toBe(1);
    expect(songsAtOnce(30, undefined, { cores: 1, memory: plenty })).toBe(1);
    expect(songsAtOnce(500, undefined, { cores: 256, memory: plenty })).toBeLessThanOrEqual(12);
    // this computer, whatever it is
    expect(songsAtOnce(30)).toBeGreaterThanOrEqual(1);
  });

  it('is what it was told, never more than there are songs', () => {
    expect(songsAtOnce(30, 20, { cores: 2, memory: 0 })).toBe(20);
    expect(songsAtOnce(4, 20)).toBe(4);
    expect(songsAtOnce(30, 1, { cores: 16, memory: 100 * SONG_MEMORY })).toBe(1);
    expect(songsAtOnce(0)).toBe(1);
  });

  it('reads --jobs, and says what it wants of one that isn’t a number', () => {
    expect(jobsAsked(undefined)).toBeUndefined();
    expect(jobsAsked('4')).toBe(4);
    for (const bad of [true, '', '0', '-2', '1.5', 'many'] as const) expect(() => jobsAsked(bad)).toThrow(/--jobs N/);
  });
});

describe('side by side', () => {
  it('works on as many as it’s told, begun in order, and no more', async () => {
    const begun: number[] = [];
    let now = 0;
    let most = 0;
    await sideBySide([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      begun.push(n);
      most = Math.max(most, ++now);
      await soon(8 - n);
      now--;
    });
    expect(begun).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(most).toBe(3);
    await sideBySide([], 3, async () => expect.unreachable());
  });

  it('begins no more once one fails, lets those under way finish, then says why', async () => {
    const done: number[] = [];
    await expect(
      sideBySide([1, 2, 3, 4, 5], 2, async (n) => {
        await soon(n === 1 ? 1 : 15);
        if (n === 1) throw new Error('one broke');
        done.push(n);
      }),
    ).rejects.toThrow('one broke');
    expect(done).toEqual([2]);
  });

  it('does one again by itself when it was stopped from outside, and gives up when that is too', async () => {
    const tries: [number, boolean][] = [];
    await sideBySide([1, 2, 3], 3, async (n, alone) => {
      tries.push([n, alone]);
      await soon(1);
      if (n === 2 && !alone) throw new Stopped('out of memory');
    });
    expect(tries).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [2, true],
    ]);
    await expect(
      sideBySide([1, 2], 2, async () => {
        throw new Stopped('out of memory');
      }),
    ).rejects.toThrow('out of memory');
  });

  it('takes the biggest songs first', () => {
    const songs = [10, 500, 90].map((n) => {
      const file = join(work, `${n}.holo.json`);
      writeFileSync(file, 'x'.repeat(n));
      return { file };
    });
    expect(biggestFirst(songs)).toEqual([songs[1], songs[2], songs[0]]);
  });
});

describe('a song’s process', () => {
  it.each([
    ['is stopped, busy as it is', 0],
    ['was gone before it looked', 3000],
  ])(
    'ends when the one that started it %s',
    async (_, late) => {
      // one that starts another, which works away without a pause (and would for a minute)
      const at = JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/side-by-side.ts')).href);
      const busy = join(work, 'busy.mjs');
      writeFileSync(
        busy,
        `import { writeSync } from 'node:fs';
      import { quitWithParent } from ${at};
      writeSync(1, 'busy ' + process.pid + ' ');
      for (const until = Date.now() + ${late}; Date.now() < until; );
      quitWithParent(Number(process.argv[2]));
      for (const until = Date.now() + 60_000; Date.now() < until; );`,
      );
      const starts = `require('node:child_process').spawn(process.execPath, [${JSON.stringify(busy)}, String(process.pid)], { stdio: 'inherit' })`;
      const parent = spawn(process.execPath, ['-e', starts], { stdio: ['ignore', 'pipe', 'ignore'] });
      const pid = await new Promise<number>((heard) => {
        let said = '';
        parent.stdout.on('data', (d: Buffer) => {
          said += d.toString('utf8');
          const m = /busy (\d+) /.exec(said);
          if (m) heard(Number(m[1]));
        });
      });
      const there = () => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      await soon(1000);
      expect(there()).toBe(true);
      parent.kill('SIGKILL');
      for (let i = 0; i < 100 && there(); i++) await soon(100);
      expect(there()).toBe(false);
    },
    30_000,
  );
});
