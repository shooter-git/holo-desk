/**
 * `holo import-song` says a song file is too big before it sends it (the host would stop taking it
 * part-way, and all the command could say then is that the connection broke).
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'holo-song-cmd-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const main = resolve(import.meta.dirname, '../src/main.ts');
// a port nothing answers on: a command that tried to send would say the connection failed
const run = (...args: string[]) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOLO_URL: 'http://127.0.0.1:9' },
  });

describe('holo import-song', () => {
  // (a sparse file: 4 GB said, nothing written; Windows would write it all)
  it.skipIf(process.platform === 'win32')(
    'refuses a file bigger than the host takes, before sending it',
    () => {
      const big = join(dir, 'Big.holo');
      closeSync(openSync(big, 'w'));
      truncateSync(big, 4 * 1024 ** 3 + 1);
      const r = run('import-song', big);
      expect(r.status).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`).toMatch(/bigger than HO\[LO\] takes \(4 GB\)/);
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/fetch failed|ECONNREFUSED/);
    },
    30_000,
  );

  it('says what it brought: its tracks, audio files and packs of your own', async () => {
    // a host that takes any song file: the one the command sends is read through, and answered
    const host = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(201, { 'content-type': 'application/json', 'holo-own-packs': '1' });
        res.end(
          JSON.stringify({ id: 'prj_new', title: 'Own', tracks: [{}], files: [{ id: 'aud_a' }, { id: 'aud_b' }] }),
        );
      });
    });
    await new Promise<void>((ok) => host.listen(0, '127.0.0.1', ok));
    const song = join(dir, 'Own.holo');
    writeFileSync(song, 'PK');
    try {
      const port = (host.address() as { port: number }).port;
      const out = await new Promise<string>((ok) => {
        const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'import-song', song], {
          env: { ...process.env, HOLO_URL: `http://127.0.0.1:${port}` },
        });
        let text = '';
        child.stdout.on('data', (b: Buffer) => {
          text += b.toString();
        });
        child.stderr.on('data', (b: Buffer) => {
          text += b.toString();
        });
        child.on('close', () => ok(text));
      });
      expect(out).toMatch(/Imported "Own" \[prj_new\]: 1 track, 2 audio files, 1 pack of your own/);
    } finally {
      host.close();
    }
  }, 30_000);

  it('asks for a .holo file', () => {
    const notSong = join(dir, 'song.txt');
    writeFileSync(notSong, 'hello');
    const r = run('import-song', notSong);
    expect(`${r.stdout}${r.stderr}`).toMatch(/holo import-song FILE\.holo/);
  }, 30_000);
});
