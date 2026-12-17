/**
 * What a release offers an installed copy: `holo-release.json`, beside the release's other files.
 *
 *   {
 *     "format": "holo-release",
 *     "version": "0.13.0",
 *     "commit": "<the commit it was built from>",
 *     "bundle": { "url": "holo-desk-0.13.0.tar.gz", "sha256": "…", "size": 23000000 },
 *     "node": {
 *       "version": "24.22.3",
 *       "files": { "win32-x64": { "url": "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip", "sha256": "…" }, … }
 *     },
 *     "engine": { "files": { "win32-x64": { "url": "holo-engine-windows-x64.exe", "sha256": "…" }, … } }
 *   }
 *
 * (`engine`, HO[LO] Engine's downloads, is there when the release carries them: the installers and HO[LO]
 * Engine updating itself read it.)
 *
 * A url may be relative: to where the manifest was found. Every file is checked against its sha256 before
 * it's used. Only Node's own modules here (the supervisor imports this). A version (HO[LO]'s, Node's)
 * is a folder's name too, so it's held to layout's NAME: nothing that could climb out of a folder.
 */
import { NAME } from './layout.ts';

export interface Download {
  url: string;
  sha256: string;
  size?: number;
}

export interface Manifest {
  format: 'holo-release';
  version: string;
  commit: string;
  bundle: Download;
  node: { version: string; files: Record<string, Download> };
  /** HO[LO] Engine's download for each computer, by platformKey (absent from releases without them). */
  engine?: { files: Record<string, Download> };
}

/** This computer, as the manifest names Node's files: win32-x64, linux-arm64, darwin-arm64, … */
export const platformKey = (platform: NodeJS.Platform = process.platform, arch: string = process.arch): string =>
  `${platform}-${arch}`;

/** Where releases are looked for: HOLO_RELEASE_BASE, else the public repository's latest release. */
export const DEFAULT_RELEASE_BASE = 'https://github.com/shooter-git/holo-desk/releases/latest/download/';

export function releaseBase(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.HOLO_RELEASE_BASE?.trim() || DEFAULT_RELEASE_BASE;
  return base.endsWith('/') ? base : `${base}/`;
}

/** Only https, except from this computer itself (a test, or releases served from a folder here). */
export function allowed(url: URL): boolean {
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

function download(value: unknown, base: string, what: string): Download {
  const d = value as Partial<Download> | null;
  if (!d || typeof d.url !== 'string' || typeof d.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(d.sha256)) {
    throw new Error(`The release's ${what} isn't described properly`);
  }
  const url = new URL(d.url, base);
  if (!allowed(url)) throw new Error(`The release's ${what} isn't on https: ${url.href}`);
  return {
    url: url.href,
    sha256: d.sha256.toLowerCase(),
    ...(typeof d.size === 'number' && d.size > 0 ? { size: d.size } : {}),
  };
}

/** A manifest read and checked, its urls made whole (against `base`, where it was found). */
export function parseManifest(text: string, base: string): Manifest {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("The release's description isn't readable");
  }
  if (raw?.format !== 'holo-release') throw new Error("That isn't a HO[LO] release's description");
  const version = raw.version;
  if (typeof version !== 'string' || !NAME.test(version)) throw new Error("The release's version isn't one");
  const node = raw.node as { version?: unknown; files?: unknown } | undefined;
  if (!node || typeof node.version !== 'string' || !NAME.test(node.version) || typeof node.files !== 'object') {
    throw new Error("The release doesn't say which Node it runs on");
  }
  const files: Record<string, Download> = {};
  for (const [key, d] of Object.entries(node.files as Record<string, unknown>)) {
    files[key] = download(d, base, `Node for ${key}`);
  }
  const engine = raw.engine as { files?: unknown } | undefined;
  const engineFiles: Record<string, Download> = {};
  if (engine?.files && typeof engine.files === 'object') {
    for (const [key, d] of Object.entries(engine.files as Record<string, unknown>)) {
      engineFiles[key] = download(d, base, `HO[LO] Engine for ${key}`);
    }
  }
  return {
    format: 'holo-release',
    version,
    commit: typeof raw.commit === 'string' ? raw.commit : '',
    bundle: download(raw.bundle, base, 'bundle'),
    node: { version: node.version, files },
    ...(Object.keys(engineFiles).length ? { engine: { files: engineFiles } } : {}),
  };
}

/**
 * Which of two versions is newer: below 0 when `a` is older, 0 the same, above 0 newer. Numbers compare as
 * numbers (0.13.0 after 0.9.40); a pre-release comes before its release (0.13.0-rc.1 before 0.13.0).
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    // (+build metadata never orders versions)
    const [main = '', pre] = v.replace(/^v/, '').replace(/\+.*$/s, '').split(/-(.*)/s);
    return { main: main.split('.'), pre };
  };
  const part = (x: string | undefined, y: string | undefined): number => {
    const nx = Number(x ?? 0);
    const ny = Number(y ?? 0);
    if (Number.isFinite(nx) && Number.isFinite(ny) && /^\d*$/.test(x ?? '') && /^\d*$/.test(y ?? '')) return nx - ny;
    return (x ?? '').localeCompare(y ?? '');
  };
  const A = split(a);
  const B = split(b);
  for (let i = 0; i < Math.max(A.main.length, B.main.length); i++) {
    const d = part(A.main[i], B.main[i]);
    if (d !== 0) return d;
  }
  if (A.pre === undefined || B.pre === undefined) return (A.pre === undefined ? 1 : 0) - (B.pre === undefined ? 1 : 0);
  const pa = A.pre.split('.');
  const pb = B.pre.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const d = part(pa[i], pb[i]);
    if (d !== 0) return d;
  }
  return 0;
}
