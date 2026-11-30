// `node tools/release-manifest.mjs --bundle FILE --out DIR [--engine DIR] [--asset-base URL] [--extra FILE]…`: what a
// release offers an installed copy, written beside its files for the release workflow to attach:
//
//   holo-release.json   the version and commit, the bundle and its sha256, the Node it runs on (each
//                       computer's file on nodejs.org and its sha256, from Node's own SHASUMS256.txt), and
//                       HO[LO] Engine's downloads with theirs (when --engine names a folder of them)
//   SHA256SUMS          every file's sha256, for anyone checking by hand (--extra files too: the
//                       installers, deploy/installer/install.ps1 and install.sh, copied beside them)
//
// The version, commit and Node come from the bundle's own release.json, so the description can't name
// anything else. --asset-base names where the release's own files are downloaded from (the release
// workflow: https://github.com/<repo>/releases/download/<tag>/, so a copy that read the description
// from latest/ gets that release's files even if a newer one is out by then); without it they're named
// relative to the description. Its format is packages/host/src/manifest.ts's, which reads it (and checks it, here too).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseManifest } from '../packages/host/src/manifest.ts';

/** Node's file for each computer an installed copy runs on: Windows' zips, everyone else's tar.gz. */
export const NODE_FILES = {
  'win32-x64': (v) => `node-v${v}-win-x64.zip`,
  'win32-arm64': (v) => `node-v${v}-win-arm64.zip`,
  'linux-x64': (v) => `node-v${v}-linux-x64.tar.gz`,
  'linux-arm64': (v) => `node-v${v}-linux-arm64.tar.gz`,
  'darwin-x64': (v) => `node-v${v}-darwin-x64.tar.gz`,
  'darwin-arm64': (v) => `node-v${v}-darwin-arm64.tar.gz`,
};

/** HO[LO] Engine's download for each computer, as engine.yml names them (apps/server/src/app.ts too). */
export const ENGINE_FILES = {
  'win32-x64': 'holo-engine-windows-x64.exe',
  'win32-arm64': 'holo-engine-windows-arm64.exe',
  'linux-x64': 'holo-engine-linux-x64.zip',
  'darwin-arm64': 'holo-engine-macos-arm64.zip',
  'darwin-x64': 'holo-engine-macos-x64.zip',
};

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Node's SHASUMS256.txt, as file name → sha256. */
export function parseShasums(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim());
    if (m) out[m[2]] = m[1];
  }
  return out;
}

/** The description of a release, from its parts (a pure function: the tests build one with it). */
export function describeRelease({
  release,
  bundle,
  bundleSha,
  bundleSize,
  shasums,
  nodeBase,
  engine = {},
  assetBase = '',
}) {
  const files = {};
  for (const [key, name] of Object.entries(NODE_FILES)) {
    const file = name(release.node);
    const sum = shasums[file];
    if (!sum) throw new Error(`Node ${release.node} has no ${file} on nodejs.org`);
    files[key] = { url: `${nodeBase}v${release.node}/${file}`, sha256: sum };
  }
  return {
    format: 'holo-release',
    version: release.version,
    commit: release.commit,
    bundle: { url: `${assetBase}${bundle}`, sha256: bundleSha, size: bundleSize },
    node: { version: release.node, files },
    ...(Object.keys(engine).length
      ? {
          engine: {
            files: Object.fromEntries(
              Object.entries(engine).map(([key, d]) => [key, { ...d, url: `${assetBase}${d.url}` }]),
            ),
          },
        }
      : {}),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      bundle: { type: 'string' },
      out: { type: 'string' },
      engine: { type: 'string' },
      'node-base': { type: 'string', default: 'https://nodejs.org/dist/' },
      'asset-base': { type: 'string', default: '' },
      extra: { type: 'string', multiple: true, default: [] },
    },
  });
  if (!values.bundle || !values.out) {
    console.error('Usage: node tools/release-manifest.mjs --bundle FILE --out DIR [--engine DIR] [--asset-base URL]');
    process.exit(2);
  }
  const out = values.out;
  mkdirSync(out, { recursive: true });
  const bundle = join(out, basename(values.bundle));
  if (!existsSync(bundle)) copyFileSync(values.bundle, bundle);
  // the bundle's own word on what it is (no top folder: ./release.json)
  const release = JSON.parse(execFileSync('tar', ['-xzOf', bundle, './release.json'], { encoding: 'utf8' }));
  const nodeBase = values['node-base'].endsWith('/') ? values['node-base'] : `${values['node-base']}/`;
  const res = await fetch(`${nodeBase}v${release.node}/SHASUMS256.txt`);
  if (!res.ok) throw new Error(`Node ${release.node}'s SHASUMS256.txt: ${res.status}`);
  const shasums = parseShasums(await res.text());

  const engine = {};
  const attached = [basename(bundle)];
  if (values.engine) {
    const here = new Set(readdirSync(values.engine));
    for (const [key, name] of Object.entries(ENGINE_FILES)) {
      if (!here.has(name)) continue;
      copyFileSync(join(values.engine, name), join(out, name));
      engine[key] = { url: name, sha256: sha256(join(out, name)) };
      attached.push(name);
    }
  }
  const m = describeRelease({
    release,
    bundle: basename(bundle),
    bundleSha: sha256(bundle),
    bundleSize: readFileSync(bundle).length,
    shasums,
    nodeBase,
    engine,
    assetBase:
      values['asset-base'] && !values['asset-base'].endsWith('/') ? `${values['asset-base']}/` : values['asset-base'],
  });
  const text = `${JSON.stringify(m, null, 2)}\n`;
  // read back as an installed copy will: a description it can't read is never published
  parseManifest(text, 'https://example.com/releases/latest/download/');
  writeFileSync(join(out, 'holo-release.json'), text);
  attached.push('holo-release.json');
  for (const file of values.extra) {
    copyFileSync(file, join(out, basename(file)));
    attached.push(basename(file));
  }
  writeFileSync(join(out, 'SHA256SUMS'), attached.map((f) => `${sha256(join(out, f))}  ${f}\n`).join(''));
  console.log(
    `holo-release.json: HO[LO] ${m.version} on Node ${m.node.version}, ${Object.keys(engine).length} engine downloads`,
  );
}

if (import.meta.main) await main();
