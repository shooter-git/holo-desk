import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { holoHome, layout, readEnvFile, readPointer, writePointer } from '../src/layout.ts';
import { RotatingLog } from '../src/logs.ts';
import { removeTemp } from './made-up.ts';

const dir = mkdtempSync(join(tmpdir(), 'holo-layout-test-'));
afterAll(() => removeTemp(dir));

describe('where an installed copy lives', () => {
  it('is HOLO_HOME, else the system’s place for app data, per user', () => {
    expect(holoHome({ HOLO_HOME: '/opt/h' }, 'linux')).toBe('/opt/h');
    expect(holoHome({ LOCALAPPDATA: 'C:\\Users\\Jane\\AppData\\Local' }, 'win32')).toBe(
      join('C:\\Users\\Jane\\AppData\\Local', 'HOLO'),
    );
    expect(holoHome({ XDG_DATA_HOME: '/x/data' }, 'linux')).toBe(join('/x/data', 'holo'));
    expect(holoHome({}, 'darwin')).toMatch(/Library[/\\]Application Support[/\\]HOLO$/);
  });

  it('keeps Node and versions side by side', () => {
    const L = layout('/h');
    expect(L.version('1.2.3')).toBe(join('/h', 'versions', '1.2.3'));
    expect(L.node('24.22.3', 'win32')).toBe(join('/h', 'node', '24.22.3', 'node.exe'));
    expect(L.node('24.22.3', 'linux')).toBe(join('/h', 'node', '24.22.3', 'bin', 'node'));
  });
});

describe('pointer files and holo.env', () => {
  it('reads what it wrote, whole', () => {
    const f = join(dir, 'current');
    writePointer(f, { version: '0.13.0', node: '24.22.3' });
    expect(readFileSync(f, 'utf8')).toBe('0.13.0 24.22.3\n');
    expect(readPointer(f)).toEqual({ version: '0.13.0', node: '24.22.3' });
    expect(existsSync(`${f}.${process.pid}.tmp`)).toBe(false);
  });

  it('takes nothing that isn’t a pointer', () => {
    const f = join(dir, 'odd');
    expect(readPointer(join(dir, 'none'))).toBeNull();
    writeFileSync(f, '../../etc 24\n');
    expect(readPointer(f)).toBeNull();
    writeFileSync(f, '0.13.0\n');
    expect(readPointer(f)).toBeNull();
    expect(() => writePointer(f, { version: '../x', node: '24' })).toThrow();
  });

  it('reads KEY=value lines, comments and blanks skipped', () => {
    const f = join(dir, 'holo.env');
    writeFileSync(f, '# settings\r\nHOLO_INSTALL=installer\n\nHOLO_DATA_DIR=C:\\Users\\Jane\\HOLO\\data\nODD\n');
    expect(readEnvFile(f)).toEqual({ HOLO_INSTALL: 'installer', HOLO_DATA_DIR: 'C:\\Users\\Jane\\HOLO\\data' });
    expect(readEnvFile(join(dir, 'missing.env'))).toEqual({});
  });

  it('reads holo.env exactly as node --env-file does (bin/holo)', () => {
    const f = join(dir, 'odd.env');
    writeFileSync(
      f,
      [
        'export A=exported',
        'B="two words"',
        "C='single quoted'",
        'D=value # a comment',
        'E="line one\\nline two"',
        'F = spaced ',
        'G=C:\\Users\\Jane Doe\\HOLO',
        '',
      ].join('\n'),
    );
    const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const env = { ...process.env };
    for (const k of keys) delete env[k];
    const r = spawnSync(
      process.execPath,
      [
        `--env-file=${f}`,
        '-e',
        `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(keys)}.map((k) => [k, process.env[k]]))))`,
      ],
      { encoding: 'utf8', env },
    );
    const node = JSON.parse(r.stdout) as Record<string, string>;
    expect(readEnvFile(f)).toEqual(node);
    expect(node.G).toBe('C:\\Users\\Jane Doe\\HOLO');
  });
});

describe('a log that keeps to a size', () => {
  it('stamps each line, and keeps a partial one for the next chunk', () => {
    const file = join(dir, 'a.log');
    const log = new RotatingLog(file, 1e6, 3, () => new Date('2026-01-02T03:04:05.000Z'));
    log.chunk('first\nsec');
    log.chunk('ond\r\nthi');
    log.close();
    expect(readFileSync(file, 'utf8')).toBe(
      '2026-01-02T03:04:05.000Z first\n2026-01-02T03:04:05.000Z second\n2026-01-02T03:04:05.000Z thi\n',
    );
  });

  it('keeps each stream’s partial line apart, and writes what’s left when a stream ends', () => {
    const file = join(dir, 'streams.log');
    const log = new RotatingLog(file, 1e6, 3, () => new Date(0));
    log.chunk('out a', 'out');
    log.chunk('err b', 'err');
    log.chunk('-1\nout ', 'out');
    log.chunk('-2\n', 'err');
    log.flush('out');
    log.close();
    const stamp = new Date(0).toISOString();
    expect(readFileSync(file, 'utf8')).toBe(`${stamp} out a-1\n${stamp} err b-2\n${stamp} out \n`);
  });

  it('can be closed twice, and ignores what comes after', () => {
    const file = join(dir, 'closed.log');
    const log = new RotatingLog(file, 1e6, 3, () => new Date(0));
    log.line('before');
    log.chunk('half', 'err');
    log.close();
    log.close();
    log.line('after');
    log.chunk('more\n');
    expect(readFileSync(file, 'utf8')).toBe(`${new Date(0).toISOString()} before\n${new Date(0).toISOString()} half\n`);
  });

  it('goes on writing when it can’t be moved aside', () => {
    const file = join(dir, 'stuck.log');
    // .1 is a folder with something in it: the oldest can't be dropped, so the file can't move
    mkdirSync(`${file}.1`);
    writeFileSync(join(`${file}.1`, 'x'), 'x');
    const log = new RotatingLog(file, 50, 1, () => new Date(0));
    for (let i = 0; i < 10; i++) log.line(`line ${i}`);
    log.close();
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('line 0');
    expect(text).toContain('line 9');
  });

  it('drops lines it has nowhere to write, and doesn’t throw', () => {
    const blocker = join(dir, 'a-file');
    writeFileSync(blocker, '');
    const log = new RotatingLog(join(blocker, 'logs', 'x.log'));
    expect(() => {
      log.line('lost');
      log.close();
    }).not.toThrow();
  });

  it('moves a full file to .1, .2 …, and drops the oldest', () => {
    const file = join(dir, 'b.log');
    const log = new RotatingLog(file, 100, 2, () => new Date(0));
    for (let i = 0; i < 20; i++) log.line(`line ${i} ${'x'.repeat(20)}`);
    log.close();
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(existsSync(`${file}.2`)).toBe(true);
    expect(existsSync(`${file}.3`)).toBe(false);
    expect(readFileSync(file, 'utf8')).toContain('line 19');
    for (const f of [file, `${file}.1`, `${file}.2`]) expect(readFileSync(f).length).toBeLessThanOrEqual(100);
  });
});
