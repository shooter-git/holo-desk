/**
 * The Performance player and its Dynamics lane from a terminal, on a real server with a pack that has
 * Performance data: `holo track add`, `holo track set --performance`, `holo automate … dynamics` and
 * what `holo show` calls it.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, PPQ, type Project, trackLane } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const BAR = PPQ * 4;

const instrument = (name: string, category: string, kind?: string) => ({
  name,
  title: name,
  category,
  pitched: true,
  release: 0.3,
  attack: 0.002,
  oneShot: false,
  velocityRange: 12,
  zones: [
    {
      file: `${name}.wav`,
      root: 60,
      lo: 0,
      hi: 127,
      lovel: 1,
      hivel: 127,
      gain: 0,
      start: 0,
      end: 1000,
      loopStart: 0,
      loopEnd: 0,
      rate: 44100,
      rr: 0,
    },
  ],
  ...(kind ? { performance: { kind, rows: [], files: [] } } : {}),
});

describe('the Performance player from a terminal', () => {
  const work = mkdtempSync(join(tmpdir(), 'holo-performance-'));
  let close: () => Promise<void> = async () => undefined;
  let base = '';
  let song = '';
  let read: () => Promise<Project> = async () => {
    throw new Error('not yet');
  };
  const holo = (words: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(
        process.execPath,
        [join(REPO, 'packages/cli/src/main.ts'), ...words, '--song', song],
        { env: { ...process.env, HOLO_URL: base, HOLO_AUTHOR: 'Terminal' }, timeout: 60_000 },
        (err, stdout, stderr) =>
          done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}`.trim() }),
      );
    });
  const track = async (name: string) => {
    const t = (await read()).tracks.find((x) => x.name === name);
    if (!t) throw new Error(`no track ${name}`);
    return t;
  };

  beforeAll(async () => {
    const pack = join(work, 'data', 'packs', 'orch');
    mkdirSync(join(pack, 'samples'), { recursive: true });
    writeFileSync(
      join(pack, 'holo-pack.json'),
      JSON.stringify({
        id: 'orch',
        name: 'Orchestra',
        license: 'CC0-1.0',
        credit: 'Nobody',
        source: { kind: 'files' },
        root: 'samples',
        instruments: [
          instrument('violins', 'Strings', 'sus'),
          instrument('horns', 'Brass', 'sus'),
          instrument('piano', 'Keys'),
        ],
      }),
    );
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: null,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: REPO,
      networkMidi: null,
    });
    close = () => app.close();
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const p = newProject('Phrases');
    p.tracks = [];
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
    song = (res.json() as { id: string }).id;
    read = async () => (await app.inject({ method: 'GET', url: `/api/projects/${song}` })).json() as Project;
  }, 60_000);

  afterAll(async () => {
    await close();
    rmSync(work, { recursive: true, force: true });
  });

  it('starts strings on it, puts others on and off it, and says so', async () => {
    const add = async (name: string, spec: string, ...more: string[]) => {
      const r = await holo(['track', 'add', name, '--instrument', spec, ...more]);
      expect(r.code, r.out).toBe(0);
      return (await track(name)).instrument.type;
    };
    expect(await add('Violins', 'orch/violins')).toBe('performance');
    expect(await add('Plain', 'orch/violins', '--performance', 'off')).toBe('sampler');
    expect(await add('Horns', 'orch/horns')).toBe('sampler');
    const on = await holo(['track', 'set', 'Horns', '--performance', 'on']);
    expect(on.out).toContain('Horns: on the Performance player');
    expect((await track('Horns')).instrument.type).toBe('performance');
    const shown = (await holo(['show'])).out;
    expect(shown).toContain('orch/horns (on the Performance player)');
    expect(shown).not.toContain('no instrument');
    // (changed for another that can be on it, it stays on)
    await holo(['track', 'set', 'Horns', '--instrument', 'orch/violins']);
    expect((await track('Horns')).instrument).toMatchObject({ type: 'performance', name: 'violins' });
    const no = await holo(['track', 'add', 'Keys', '--instrument', 'orch/piano', '--performance', 'on']);
    expect(no.code).not.toBe(0);
    expect(no.out).toContain('no Performance data');
  }, 60_000);

  it('writes its dynamics in percent, and says where there are none', async () => {
    const r = await holo(['automate', '--track', 'Violins', 'dynamics', '1=20', '5=85', '--mode', 'touch']);
    expect(r.code, r.out).toBe(0);
    expect(trackLane(await track('Violins'), 'dynamics')).toMatchObject({
      points: [
        [0, 0.2],
        [BAR * 4, 0.85],
      ],
      mode: 'touch',
    });
    expect((await holo(['automate', '--track', 'Violins', 'dynamics', '1=0.2', '5=0.9'])).out).toContain('in percent');
    expect((await holo(['automate', '--track', 'Plain', 'dynamics', '1=20'])).out).toContain('--performance on');
    expect((await holo(['automate', '--track', 'Violins', 'dynamics', 'clear'])).code).toBe(0);
    expect(trackLane(await track('Violins'), 'dynamics')).toBeUndefined();
  }, 60_000);
});
