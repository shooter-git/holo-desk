import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { holoHome, layout, readEnvFile, readPointer, writePointer } from '../src/layout.ts';
import { RotatingLog } from '../src/logs.ts';

const dir = mkdtempSync(join(tmpdir(), 'holo-layout-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
