import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  formatChecksums,
  formatLock,
  manifestOf,
  type PackLock,
  type PackManifest,
  PackMaps,
  packSha256,
  pinPack,
  sha256,
} from '@holo/music';
import { pinEngine } from '@holo/music/pin';
import { newProject, newRegion, newTrack, PPQ } from '@holo/session';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { init, updateEngine } from '../src/experience.ts';
import { pinnerFor, pinShipped, readShipped, SHIPPED_DIR, shipEngine } from '../src/shipped.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const work = mkdtempSync(join(tmpdir(), 'holo-shipped-test-'));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(work, { recursive: true, force: true });
});
// where both copies keep packs' maps (HO[LO]'s data folder)
vi.stubEnv('HOLO_DATA_DIR', join(work, 'data'));

// two packs of a packs repository at one commit: the drums require the tones
const map = (id: string, requires?: string[]): PackManifest => ({
  format: 'holo-pack',
  version: 1,
  id,
  name: id,
  license: 'CC0-1.0',
  credit: 'test',
  source: { kind: 'local' },
  root: 'samples',
  ...(requires ? { requires } : {}),
  instruments: [
    {
      name: 'hit',
      release: 0.2,
      attack: 0,
      oneShot: false,
      velocityRange: 12,
      zones: [
        {
          file: 'hit.wav',
          root: 60,
          lo: 0,
          hi: 127,
          lovel: 1,
          hivel: 127,
          gain: 0,
          start: 0,
          end: 0,
          loopStart: 0,
          loopEnd: 0,
          rate: 44100,
          rr: 1,
        },
      ],
    },
  ],
});
const tones = pinPack(map('tones'), { 'hit.wav': 'a'.repeat(64) });
const drums = pinPack(map('drums', ['tones']), { 'hit.wav': 'b'.repeat(64) });
const LOCK: PackLock = {
  format: 'holo-packs-lock',
  version: 1,
  repo: 'test/packs',
  commit: 'c'.repeat(40),
  packs: { drums: packSha256(drums), tones: packSha256(tones) },
};
const served = new Map<string, string>();
for (const p of [tones, drums]) {
  served.set(`packs/${p.id}/pack.json`, JSON.stringify(manifestOf(p), null, 1));
  served.set(`packs/${p.id}/files.sha256`, formatChecksums(p.files));
}
const fetcher = async (url: string) => {
  const text = served.get(url.replace(`https://raw.githubusercontent.com/${LOCK.repo}/${LOCK.commit}/`, ''));
  return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' };
};
const maps = () => new PackMaps(LOCK, null, fetcher);

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }).trim();

/** HO[LO]'s engine as HEAD has it, in a repository of its own, its lock pinning the two packs above. */
function engineRepo(name: string): string {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const tar = join(work, `${name}.tar`);
  const paths = ['packages/engine/src', 'packages/session/src', 'packages/music/src', 'packages/engine/package.json'];
  execFileSync('git', [
    '-C',
    REPO,
    'archive',
    '--format=tar',
    '-o',
    tar,
    'HEAD',
    '--',
    ...paths,
    'LICENSE',
    'CREDITS.md',
  ]);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  rmSync(tar);
  writeFileSync(join(dir, 'packs.lock.json'), formatLock(LOCK));
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'engine');
  return dir;
}

/** A copy of a checkout as an installed copy has it: its files and the engine shipped, no git. */
function installed(repo: string, name: string): string {
  const dir = join(work, name);
  cpSync(repo, dir, { recursive: true, filter: (src) => !src.split(/[\\/]/).includes('.git') });
  return dir;
}

/** Every file under a folder, relative to it, with the sha256 of its bytes. */
function tree(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, tree(dir, path));
    else out[path] = sha256(readFileSync(join(dir, path)));
  }
  return out;
}

const playing = (pack: string) => {
  const p = newProject('Played');
  p.tracks = [newTrack('Kit', { type: 'sampler', pack, name: 'hit' }, '#fff')];
  return p;
};

const synthSong = () => {
  const p = newProject('One bar');
  const t = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff');
  t.regions = [{ ...newRegion(0, PPQ * 4, ''), notes: [{ t: 0, d: PPQ * 2, p: 57, v: 90 }] }];
  p.tracks = [t];
  return p;
};

describe('the engine a release ships for experiences', () => {
  const repo = engineRepo('holo');
  const silent = () => undefined;

  it('pins a project exactly as a checkout pins it: the same files, byte for byte', async () => {
    const shipped = await shipEngine({ repo, dir: join(repo, SHIPPED_DIR) });
    expect(shipped.commit).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(shipped.catalog).toEqual(LOCK.packs);
    expect(readdirSync(join(repo, SHIPPED_DIR)).sort()).toEqual([
      'LICENSE',
      'NOTICE.md',
      'README.md',
      'engine.json',
      'holo-music.mjs',
    ]);
    for (const node of ['24.0.0', process.versions.node]) {
      const a = await pinEngine({ repo, dir: join(work, `a-${node}`), packs: ['drums'], maps: maps(), node });
      const b = await pinShipped({ repo, dir: join(work, `b-${node}`), packs: ['drums'], maps: maps(), node });
      // what the project's manifest records, in the same order
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(b.pinned).toEqual(['drums', 'tones']);
      expect(tree(join(work, `b-${node}`))).toEqual(tree(join(work, `a-${node}`)));
      expect(readFileSync(join(work, `b-${node}`, 'README.md'), 'utf8')).toContain(`Node.js ${node} (`);
    }
    // the shipped engine is the commit's, not a renderer of its own
    const said = JSON.parse(
      execFileSync(process.execPath, [join(repo, SHIPPED_DIR, 'holo-music.mjs'), 'version', '--json'], {
        encoding: 'utf8',
      }),
    );
    expect(said.source).toBe(shipped.engine.source);
    expect(said.catalog).toEqual(LOCK.packs);
  }, 60_000);

  it('sets up the same project from an installed copy as from a checkout', async () => {
    const copy = installed(repo, 'installed');
    // the packs' maps where HO[LO]'s data folder keeps them (fetched once, by their hash)
    const kept = join(work, 'data', 'pack-maps');
    mkdirSync(kept, { recursive: true });
    for (const p of [tones, drums]) writeFileSync(join(kept, `${packSha256(p)}.json`), JSON.stringify(p));
    const beat = JSON.stringify(playing('drums'));
    const made: Record<string, Record<string, string>> = {};
    for (const [from, holo] of [
      ['checkout', repo],
      ['installed', copy],
    ] as const) {
      const root = join(work, `from-${from}`, 'game');
      mkdirSync(join(root, 'music/sessions'), { recursive: true });
      writeFileSync(join(root, 'music/sessions/beat.holo.json'), beat);
      await init(holo, root, { title: 'Game', public: true }, silent);
      made[from] = tree(root);
    }
    expect(Object.keys(made.installed ?? {})).toContain('music/holo/holo-music.mjs');
    expect(made.installed).toEqual(made.checkout);
    const engine = JSON.parse(readFileSync(join(work, 'from-installed/game/holo.creation.json'), 'utf8')).engine;
    expect(engine.pinned).toEqual(['drums', 'tones']);
    expect(engine.node).toBe(process.versions.node);
  }, 60_000);

  it('pins the same engine into a private project from an installed copy as from a checkout', async () => {
    const copy = installed(repo, 'installed-private');
    const engines: Record<string, Record<string, string>> = {};
    for (const [from, holo] of [
      ['checkout', repo],
      ['installed', copy],
    ] as const) {
      const root = join(work, `private-from-${from}`, 'game');
      mkdirSync(root, { recursive: true });
      git(root, 'init', '-q');
      await init(holo, root, { title: 'Game', author: 'Test Writer <test@example.com>', noLfs: true }, silent);
      expect(existsSync(join(root, 'music'))).toBe(false);
      engines[from] = tree(join(root, '.holo/engine'));
    }
    expect(Object.keys(engines.installed ?? {})).toContain('holo-music.mjs');
    expect(engines.installed).toEqual(engines.checkout);
    const manifest = JSON.parse(
      readFileSync(join(work, 'private-from-installed/game/.holo/holo.creation.json'), 'utf8'),
    );
    expect(manifest.layout).toBe('private');
    expect(manifest.engine.file).toBe('.holo/engine/holo-music.mjs');
  }, 60_000);

  it('moves a project to the installed release’s engine, and says how far each song moved', async () => {
    const older = engineRepo('older');
    const game = join(work, 'older-game');
    mkdirSync(join(game, 'music/sessions'), { recursive: true });
    writeFileSync(join(game, 'music/sessions/one-bar.holo.json'), JSON.stringify(synthSong()));
    await init(older, game, { public: true }, silent);
    // a newer engine, released and installed
    writeFileSync(join(older, 'packages/music/src/zz-newer.ts'), 'export const newer = true;\n');
    git(older, 'add', '-A');
    git(older, 'commit', '-q', '-m', 'a newer engine');
    await shipEngine({ repo: older, dir: join(older, SHIPPED_DIR) });
    const copy = installed(older, 'installed-newer');
    const lines: string[] = [];
    await updateEngine(copy, game, {}, (l) => lines.push(l));
    const said = lines.join('\n');
    expect(said).toMatch(/engine 0\.\d+\.\d+\+\w{7} → 0\.\d+\.\d+\+\w{7}; 1 song/);
    expect(said).toMatch(/one-bar: identical, sample for sample/);
    const engine = JSON.parse(readFileSync(join(game, 'holo.creation.json'), 'utf8')).engine;
    expect(engine.commit).toBe(git(older, 'rev-parse', 'HEAD'));
    expect(readFileSync(join(game, 'music/holo/holo-music.mjs'))).toEqual(
      readFileSync(join(copy, SHIPPED_DIR, 'holo-music.mjs')),
    );
  }, 120_000);

  it('is the only engine an installed copy pins, and only if it is its own', async () => {
    const copy = installed(repo, 'installed-strict');
    expect(() => pinnerFor(copy, 'HEAD')).toThrow(/An installed HO\[LO\] pins its own release: --ref needs a checkout/);
    const nowhere = join(work, 'ref-game');
    await expect(init(copy, nowhere, { ref: 'v0.1.0' }, silent)).rejects.toThrow(/--ref needs a checkout/);
    expect(existsSync(nowhere)).toBe(false);
    expect(readShipped(copy).commit).toBe(git(repo, 'rev-parse', 'HEAD'));
    // a renderer changed after it was pinned
    const renderer = join(copy, SHIPPED_DIR, 'holo-music.mjs');
    const was = readFileSync(renderer);
    writeFileSync(renderer, Buffer.concat([was, Buffer.from('\n')]));
    expect(() => pinnerFor(copy)).toThrow(/holo-music.mjs changed since it was pinned/);
    writeFileSync(renderer, was);
    // an engine changed after it was pinned
    const file = join(copy, 'packages/music/src/zz-changed.ts');
    writeFileSync(file, 'export const changed = true;\n');
    expect(() => pinnerFor(copy)).toThrow(/isn't this HO\[LO\]'s own/);
    rmSync(file);
    // none shipped
    rmSync(join(copy, SHIPPED_DIR), { recursive: true });
    expect(() => pinnerFor(copy)).toThrow(/has no engine pinned for experiences/);
  });
});
