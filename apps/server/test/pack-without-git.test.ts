/**
 * A pack fetched with git, on a computer with no git (a musician's Windows computer usually has none):
 * one on GitHub comes from its raw files at the pinned commit, each checked, as an experience's build
 * fetches it; one on another host says plainly that it needs Git. Where git is, it still comes first.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatChecksums, type PackLock, type PackManifest, PackMaps, packSha256, pinPack, sha256 } from '@holo/music';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPack, packFiles, useShippedMaps } from '../src/pack-install.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-pack-git-'));
  dirs.push(d);
  return d;
};
const gitBefore = process.env.HOLO_GIT;
beforeEach(() => {
  // a git that isn't there
  process.env.HOLO_GIT = join(tmpdir(), 'no-such-folder', 'git');
});
afterEach(() => {
  useShippedMaps(undefined);
  vi.unstubAllGlobals();
  if (gitBefore === undefined) delete process.env.HOLO_GIT;
  else process.env.HOLO_GIT = gitBefore;
});

const COMMIT = 'd'.repeat(40);
const SAMPLES: Record<string, string> = { 'kick/kick_v1.wav': 'the kick', 'snare/snare_v1.wav': 'the snare' };

/** A small kit fetched with git from `url`, as the packs repository maps it. */
function kit(url: string): PackManifest {
  const zone = (file: string, key: number) => ({
    file,
    root: key,
    lo: key,
    hi: key,
    lovel: 1,
    hivel: 127,
    gain: 0,
    start: 0,
    end: 100,
    loopStart: 0,
    loopEnd: 0,
    rate: 48000,
  });
  return {
    format: 'holo-pack',
    version: 1,
    id: 'git-kit',
    name: 'Git Kit',
    license: 'CC0-1.0',
    credit: 'Git Kit, for the tests',
    source: { kind: 'git', url, commit: COMMIT, branch: 'main' } as unknown as PackManifest['source'],
    root: 'samples',
    instruments: [
      {
        name: 'kit',
        title: 'Git Kit',
        category: 'Drums',
        pitched: false,
        zones: [zone('kick/kick_v1.wav', 36), zone('snare/snare_v1.wav', 38)],
      } as unknown as PackManifest['instruments'][number],
    ],
  };
}

/** The packs repository pinning `m`, with its samples' real checksums. */
function pinned(m: PackManifest): PackMaps {
  const sums = Object.fromEntries(packFiles(m as never).map((f) => [f, sha256(Buffer.from(SAMPLES[f] ?? ''))]));
  const files = new Map<string, string>([
    [`packs/${m.id}/pack.json`, `${JSON.stringify(m, null, 1)}\n`],
    [`packs/${m.id}/files.sha256`, formatChecksums(sums)],
  ]);
  const lock: PackLock = {
    format: 'holo-packs-lock',
    version: 1,
    repo: 'test/packs',
    commit: 'c'.repeat(40),
    packs: { [m.id]: packSha256(pinPack(m, sums)) },
  };
  return new PackMaps(lock, null, async (url: string) => {
    const text = files.get(url.replace(`https://raw.githubusercontent.com/test/packs/${'c'.repeat(40)}/`, ''));
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' };
  });
}

/** GitHub's raw files for owner/repo at the pinned commit: what was asked, in order. */
function github(owner: string, repo: string): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const prefix = `https://raw.githubusercontent.com/${owner}/${repo}/${COMMIT}/`;
    const path = url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : '';
    const body = SAMPLES[path];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  });
  return asked;
}

describe('a pack fetched with git, with no git here', () => {
  it('comes from GitHub’s raw files at its pinned commit, each checked', async () => {
    const m = kit('https://github.com/samples/git-kit.git');
    useShippedMaps(pinned(m));
    const asked = github('samples', 'git-kit');
    const dir = temp();
    const lines: string[] = [];
    const r = await installPack(dir, m.id, { log: (l) => lines.push(l) });
    expect(r).toMatchObject({ present: 2, total: 2, checked: true, wrong: [] });
    for (const [path, body] of Object.entries(SAMPLES)) {
      expect(readFileSync(join(dir, m.id, 'samples', path), 'utf8')).toBe(body);
    }
    expect(asked.sort()).toEqual([
      `https://raw.githubusercontent.com/samples/git-kit/${COMMIT}/kick/kick_v1.wav`,
      `https://raw.githubusercontent.com/samples/git-kit/${COMMIT}/snare/snare_v1.wav`,
    ]);
    expect(lines[0]).toMatch(/from GitHub, one by one \(git isn't on this computer\)/);
    expect(existsSync(join(dir, m.id, 'samples', '.git'))).toBe(false);
  });

  it('isn’t kept when a file isn’t the one pinned', async () => {
    const m = kit('https://github.com/samples/git-kit');
    useShippedMaps(pinned(m));
    vi.stubGlobal('fetch', async () => new Response('something else'));
    await expect(installPack(temp(), m.id)).rejects.toThrow(/isn't the file the engine was pinned with/);
  });

  it('says plainly that it needs Git when it’s on another host', async () => {
    const m = kit('https://gitlab.com/samples/git-kit.git');
    useShippedMaps(pinned(m));
    const asked = github('samples', 'git-kit');
    await expect(installPack(temp(), m.id)).rejects.toThrow(
      "Git Kit is fetched with git from gitlab.com, and git isn't on this computer: install Git (https://git-scm.com/downloads), then try again",
    );
    expect(asked).toEqual([]);
  });

  it('uses git, where it is, as before', async () => {
    const m = kit('https://github.com/samples/git-kit.git');
    useShippedMaps(pinned(m));
    const asked = github('samples', 'git-kit');
    // a git that answers, and notes what it was asked
    const bin = temp();
    const said = join(bin, 'said');
    const git = join(bin, 'git');
    writeFileSync(git, `#!/bin/sh\necho "$*" >> '${said}'\n`);
    chmodSync(git, 0o755);
    process.env.HOLO_GIT = git;
    const dir = temp();
    mkdirSync(join(dir, m.id), { recursive: true });
    await installPack(dir, m.id);
    const lines = readFileSync(said, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('--version');
    expect(lines.some((l) => l.includes(`fetch -q --depth 1 --filter=blob:none origin ${COMMIT}`))).toBe(true);
    expect(asked).toEqual([]);
  });
});
