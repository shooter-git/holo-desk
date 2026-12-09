/**
 * Updating end to end, with the real supervisor in made-up installed copies and a release server on
 * this computer: a version is switched to only once its server answers, the new supervisor confirms it
 * (or puts the old one back), a version that didn't start is skipped by itself but tried again by hand,
 * a busy studio and a version that doesn't load switch nothing, and a rollback goes back. Where bin/
 * holo-host would start the supervisor again on 75, the test starts it again.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { askHost } from '../src/control.ts';
import type { Delays } from '../src/keeper.ts';
import { layout, readPointer } from '../src/layout.ts';
import { type HostStatus, runSupervisor } from '../src/supervisor.ts';
import { readState, type UpdateResult } from '../src/update.ts';
import { cleanUp, freePort, install, release, standIn } from './made-up.ts';

const fast: Delays = { backoff: [100], storm: 1000, portBusy: 1000, settled: 60_000, stopGrace: 3000, abandon: 3000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await askHost(home, 'stop');
  cleanUp();
});

async function until<T>(f: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('timed out');
}

/** A supervisor for `home`, with no looks of its own unless asked; resolves to its exit code. */
function supervise(home: string, looks: false | { first: number; every: number } = false) {
  if (!homes.includes(home)) homes.push(home);
  return runSupervisor({ home, delays: fast, updates: looks && { ...looks, wait: 4000 } });
}
const status = (home: string) => askHost(home, 'status') as Promise<HostStatus | null>;
const health = async (port: number) => {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
  } catch {
    return null;
  }
};
const answering = (port: number, version: string) => until(async () => (await health(port))?.version === version);
const update = (home: string, cmd: 'update' | 'rollback' = 'update') =>
  askHost(home, cmd, 60_000) as Promise<UpdateResult>;
const setBase = (home: string, base: string) =>
  writeFileSync(join(home, 'holo.env'), `${readFileSync(join(home, 'holo.env'), 'utf8')}HOLO_RELEASE_BASE=${base}\n`);

describe('updating an installed copy', () => {
  it('switches once the new server answers; the new supervisor confirms it; a rollback goes back', async () => {
    const port = await freePort();
    const home = install('1.0.0', port);
    const L = layout(home);
    standIn(L.version('0.9.0'), '0.9.0'); // an old version nothing names
    mkdirSync(join(home, 'node', '22'));
    const r = await release('2.0.0');
    setBase(home, r.base);
    try {
      const first = supervise(home);
      await answering(port, '1.0.0');

      const res = await update(home);
      expect(res).toMatchObject({ result: 'switching', version: '2.0.0' });
      expect(await first).toBe(75);
      expect(readPointer(L.current)).toEqual({ version: '2.0.0', node: '24' });
      expect(readPointer(L.trial)).toEqual({ version: '1.0.0', node: '24' });
      expect(readState(L.state)).toMatchObject({ trying: '2.0.0', previous: { version: '1.0.0', node: '24' } });
      expect(readFileSync(join(home, 'backups.txt'), 'utf8')).toBe('1.0.0\n'); // the database copied first

      // bin/holo-host starts the new version's supervisor: it confirms, and tidies up
      const second = supervise(home);
      await answering(port, '2.0.0');
      await until(async () => !existsSync(L.trial));
      expect(readState(L.state)).toMatchObject({ trying: null, note: 'HO[LO] 2.0.0 is running' });
      // (the tidying goes on: the versions first, then Node's, then the downloads)
      await until(async () => !existsSync(L.version('0.9.0')) && !existsSync(join(home, 'node', '22')));
      expect(existsSync(L.version('1.0.0'))).toBe(true); // the version before stays, for a rollback
      expect((await status(home))?.update.previous).toEqual({ version: '1.0.0', node: '24' });

      // rollback: back to 1.0.0, and 2.0.0 isn't gone back to by itself
      expect(await update(home, 'rollback')).toMatchObject({ result: 'switching', version: '1.0.0' });
      expect(await second).toBe(75);
      expect(readPointer(L.current)?.version).toBe('1.0.0');
      expect(readState(L.state).failed).toEqual(['2.0.0']);
      const looked = () => r.asked.filter((a) => a === 'holo-release.json').length;
      const before = looked();
      const third = supervise(home, { first: 200, every: 60_000 });
      await answering(port, '1.0.0');
      await until(async () => looked() > before && !existsSync(L.trial));
      await sleep(500);
      expect(readPointer(L.current)?.version).toBe('1.0.0'); // the look skipped 2.0.0
      // by hand, it's tried again
      expect(await update(home)).toMatchObject({ result: 'switching', version: '2.0.0' });
      expect(await third).toBe(75);
      expect(readState(L.state).failed).toEqual([]);
    } finally {
      await r.close();
    }
  }, 120_000);

  it('goes back when the new server doesn’t answer, and skips that version from then on', async () => {
    const port = await freePort();
    const home = install('1.0.0', port);
    const L = layout(home);
    const r = await release('2.0.1', { silent: true });
    setBase(home, r.base);
    try {
      const running = supervise(home, { first: 60_000, every: 60_000 });
      await answering(port, '1.0.0');
      const res = await update(home);
      expect(res).toMatchObject({ result: 'failed', version: '2.0.1' });
      expect(res.note).toMatch(/didn't answer within 4 s: back on 1\.0\.0/);
      await answering(port, '1.0.0');
      expect(readPointer(L.current)?.version).toBe('1.0.0');
      expect(existsSync(L.trial)).toBe(false);
      expect(readState(L.state).failed).toEqual(['2.0.1']);
      expect((await status(home))?.children.every((c) => c.running)).toBe(true);
      await askHost(home, 'stop');
      expect(await running).toBe(0);
    } finally {
      await r.close();
    }
  }, 60_000);

  it('switches nothing while HO[LO] is busy, or to a version that doesn’t load', async () => {
    const port = await freePort();
    const home = install('1.0.0', port);
    const L = layout(home);
    const r = await release('2.0.0');
    setBase(home, r.base);
    try {
      const running = supervise(home);
      await answering(port, '1.0.0');
      const pids = (await status(home))?.children.map((c) => c.pid);
      writeFileSync(join(home, 'busy'), '');
      expect(await update(home)).toMatchObject({ result: 'waiting', version: '2.0.0' });
      expect((await status(home))?.children.map((c) => c.pid)).toEqual(pids);
      expect(readPointer(L.current)?.version).toBe('1.0.0');
      expect(existsSync(L.version('2.0.0'))).toBe(true); // downloaded meanwhile: ready for the next look
      await askHost(home, 'stop');
      expect(await running).toBe(0);
    } finally {
      await r.close();
    }

    const broken = await release('3.0.0', { broken: true });
    writeFileSync(join(home, 'holo.env'), readFileSync(join(home, 'holo.env'), 'utf8').replace(r.base, broken.base));
    try {
      const running = supervise(home);
      await answering(port, '1.0.0');
      const pids = (await status(home))?.children.map((c) => c.pid);
      const res = await update(home);
      expect(res).toMatchObject({ result: 'failed', version: '3.0.0' });
      expect(res.note).toMatch(/doesn't load here.*this version is broken/s);
      expect((await status(home))?.children.map((c) => c.pid)).toEqual(pids);
      await askHost(home, 'stop');
      expect(await running).toBe(0);
    } finally {
      await broken.close();
    }
  }, 60_000);

  it('puts the version before back when a new one’s server doesn’t answer under its own supervisor', async () => {
    const port = await freePort();
    const home = install('2.0.1', port, { silent: true });
    const L = layout(home);
    standIn(L.version('1.0.0'), '1.0.0');
    writeFileSync(L.trial, '1.0.0 24\n');
    writeFileSync(L.state, JSON.stringify({ trying: '2.0.1', previous: { version: '1.0.0', node: '24' } }));
    expect(await supervise(home)).toBe(75);
    expect(readPointer(L.current)?.version).toBe('1.0.0');
    expect(existsSync(L.trial)).toBe(false);
    expect(readState(L.state)).toMatchObject({ trying: null, failed: ['2.0.1'] });
  }, 60_000);

  it('skips a version whose supervisor never got as far as confirming it (bin/holo-host put this one back)', async () => {
    const port = await freePort();
    const home = install('1.0.0', port);
    const L = layout(home);
    writeFileSync(L.state, JSON.stringify({ trying: '2.0.0', previous: { version: '1.0.0', node: '24' } }));
    const running = supervise(home);
    await answering(port, '1.0.0');
    expect(readState(L.state)).toMatchObject({ trying: null, failed: ['2.0.0'], previous: null });
    expect(readState(L.state).note).toMatch(/2\.0\.0 didn't start: back on 1\.0\.0/);
    await askHost(home, 'stop');
    expect(await running).toBe(0);
  }, 60_000);

  it('stops for good when asked while handing over, rather than starting the new version', async () => {
    const port = await freePort();
    // its server takes a second to stop: the stop comes while the hand-over waits for it
    const home = install('1.0.0', port, { slowStop: true });
    const L = layout(home);
    const r = await release('2.0.0', { slowStop: true });
    setBase(home, r.base);
    try {
      const first = supervise(home);
      await answering(port, '1.0.0');
      expect(await update(home)).toMatchObject({ result: 'switching', version: '2.0.0' });
      expect(await askHost(home, 'stop')).toMatchObject({ ok: true });
      expect(await first).toBe(0);
      // switched all the same: the next start checks 2.0.0
      expect(readPointer(L.current)?.version).toBe('2.0.0');
      expect(readPointer(L.trial)?.version).toBe('1.0.0');
    } finally {
      await r.close();
    }
  }, 60_000);

  it('never takes another HO[LO] answering on its port for its own server', async () => {
    const port = await freePort();
    const home = install('1.0.0', port);
    const L = layout(home);
    const r = await release('2.0.0');
    setBase(home, r.base);
    // another HO[LO] (Docker's, a checkout's) holds the port, at the version on offer
    const other = createServer((_req, res) =>
      res.end(JSON.stringify({ ok: true, version: '2.0.0', install: 'docker' })),
    );
    await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve));
    try {
      const running = supervise(home);
      await until(() => status(home));
      const res = await update(home);
      expect(res).toMatchObject({ result: 'failed', version: '2.0.0' });
      expect(readPointer(L.current)?.version).toBe('1.0.0');
      expect(existsSync(join(home, 'backups.txt'))).toBe(false); // its runner key went nowhere
      await askHost(home, 'stop');
      expect(await running).toBe(0);
    } finally {
      await new Promise((resolve) => other.close(resolve));
      await r.close();
    }
  }, 60_000);

  it('waits for a version just switched to be seen running before updating it', async () => {
    const port = await freePort();
    const home = install('2.0.0', port);
    const L = layout(home);
    standIn(L.version('1.0.0'), '1.0.0');
    writeFileSync(L.trial, '1.0.0 24\n');
    writeFileSync(L.state, JSON.stringify({ trying: '2.0.0', previous: { version: '1.0.0', node: '24' } }));
    const r = await release('3.0.0');
    setBase(home, r.base);
    try {
      const running = supervise(home);
      await until(() => status(home));
      // asked at once: it waits for 2.0.0's check, then goes from 2.0.0, which ran
      expect(await update(home)).toMatchObject({ result: 'switching', version: '3.0.0' });
      expect(await running).toBe(75);
      expect(readState(L.state)).toMatchObject({ trying: '3.0.0', previous: { version: '2.0.0', node: '24' } });
      expect(readPointer(L.trial)?.version).toBe('2.0.0');
      const log = readFileSync(join(L.logs, 'host.log'), 'utf8');
      expect(log.indexOf('HO[LO] 2.0.0 is running')).toBeGreaterThan(-1);
      expect(log.indexOf('HO[LO] 2.0.0 is running')).toBeLessThan(log.indexOf('Starting HO[LO] 3.0.0'));
    } finally {
      await r.close();
    }
  }, 60_000);
});
