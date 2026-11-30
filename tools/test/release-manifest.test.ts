/**
 * What a release offers an installed copy (tools/release-manifest.mjs): Node's file and checksum for each
 * computer, from Node's own SHASUMS256.txt; the bundle and HO[LO] Engine's downloads named where the
 * release's own files are; and a description an installed copy reads (packages/host/src/manifest.ts).
 */
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../packages/host/src/manifest.ts';
import { describeRelease, ENGINE_FILES, NODE_FILES, parseShasums } from '../release-manifest.mjs';

const sum = (n: number) => n.toString(16).padStart(64, '0');
const shasums = Object.values(NODE_FILES)
  .map((name, i) => `${sum(i + 1)}  ${name('24.22.3')}`)
  .concat([`${sum(99)}  node-v24.22.3-linux-x64.tar.xz`, `${sum(98)}  node-v24.22.3.tar.gz`])
  .join('\n');
const release = { version: '0.13.0', commit: 'abc123', node: '24.22.3' };

describe('a release’s description', () => {
  it('reads Node’s SHASUMS256.txt', () => {
    const s = parseShasums(`${shasums}\n\nnot a line\n`);
    expect(s['node-v24.22.3-win-x64.zip']).toBe(sum(1));
    expect(s['node-v24.22.3-linux-x64.tar.xz']).toBe(sum(99));
  });

  it('names Node’s file for each computer (Windows’ zip, a tar.gz elsewhere, never .xz)', () => {
    const m = describeRelease({
      release,
      bundle: 'holo-desk-0.13.0.tar.gz',
      bundleSha: sum(7),
      bundleSize: 10,
      shasums: parseShasums(shasums),
      nodeBase: 'https://nodejs.org/dist/',
    });
    expect(Object.keys(m.node.files).sort()).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-arm64',
      'win32-x64',
    ]);
    expect(m.node.files['win32-x64']).toEqual({
      url: 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip',
      sha256: sum(1),
    });
    expect(m.node.files['linux-x64']?.url).toMatch(/linux-x64\.tar\.gz$/);
    expect(m).toMatchObject({ format: 'holo-release', version: '0.13.0', commit: 'abc123' });
    expect(m.engine).toBeUndefined();
    // read back as an installed copy reads it
    const read = parseManifest(JSON.stringify(m), 'https://example.com/r/latest/download/');
    expect(read.bundle.url).toBe('https://example.com/r/latest/download/holo-desk-0.13.0.tar.gz');
  });

  it('names the release’s own files where that release keeps them, when asked', () => {
    const assetBase = 'https://github.com/o/r/releases/download/v0.13.0/';
    const m = describeRelease({
      release,
      bundle: 'holo-desk-0.13.0.tar.gz',
      bundleSha: sum(7),
      bundleSize: 10,
      shasums: parseShasums(shasums),
      nodeBase: 'https://nodejs.org/dist/',
      engine: { 'win32-x64': { url: ENGINE_FILES['win32-x64'], sha256: sum(5) } },
      assetBase,
    });
    expect(m.bundle.url).toBe(`${assetBase}holo-desk-0.13.0.tar.gz`);
    expect(m.engine?.files['win32-x64']).toEqual({ url: `${assetBase}holo-engine-windows-x64.exe`, sha256: sum(5) });
  });

  it('refuses a Node that has no file for one of the computers', () => {
    const partial = parseShasums(shasums.split('\n').slice(1).join('\n'));
    expect(() =>
      describeRelease({ release, bundle: 'b', bundleSha: sum(1), bundleSize: 1, shasums: partial, nodeBase: 'x/' }),
    ).toThrow(/has no node-v24\.22\.3-win-x64\.zip/);
  });
});
