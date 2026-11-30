/**
 * What installing HO[LO] on a computer does the same everywhere (`holo host install`, which the one-line
 * installer runs once it has put Node and a version in place): the version made current, the bin/
 * wrappers, holo.env, the folders songs live in, and the icon. Each system's own part (starting at
 * sign-in, the menu, the list of installed apps, PATH) is in its own file. Only Node's own modules here.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { layout, type Pointer, readPointer, writeAtomic, writePointer } from '../layout.ts';
import { readState, writeState } from '../update.ts';
import { wrappers } from '../wrappers.ts';

/** HO[LO]'s usual port, and where an installed copy looks for another when that's taken. */
export const PORT = 47800;
const SPARE_PORTS = { from: 47810, to: 47899 };

/** Whether nothing listens on `port` on this computer just now. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/**
 * The port an installed copy uses: the one its holo.env names already, else 47800, else (another HO[LO],
 * Docker's or a checkout's, has it) the first free one from 47810.
 */
export async function choosePort(existing: string | undefined, free = portFree): Promise<number> {
  const named = Number(existing);
  if (Number.isInteger(named) && named > 0 && named < 65536) return named;
  if (await free(PORT)) return PORT;
  for (let p = SPARE_PORTS.from; p <= SPARE_PORTS.to; p++) if (await free(p)) return p;
  return PORT;
}

/** holo.env's KEY=value lines as they are, and the keys they set. */
function envKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m?.[1]) keys.add(m[1]);
  }
  return keys;
}

/** holo.env with `wanted`'s settings added where it doesn't set them yet: what someone changed stays. */
export function mergeEnv(text: string, wanted: Record<string, string>): string {
  const have = envKeys(text);
  const add = Object.entries(wanted)
    .filter(([k]) => !have.has(k))
    .map(([k, v]) => `${k}=${v}`);
  if (add.length === 0) return text;
  const head = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`;
  return `${head}${add.join('\n')}\n`;
}

/** The value a holo.env line gives `key`, as written, or undefined. */
export function envValue(text: string, key: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] === key) return m[2]?.replace(/^(['"])(.*)\1$/, '$2');
  }
  return undefined;
}

/**
 * The version an install puts in place made current. Over an earlier version (the installer run again,
 * to update or repair), that one is kept on trial: the new version's supervisor checks it answers, and
 * puts the earlier one back if it doesn't.
 */
export function makeCurrent(home: string, target: Pointer): 'new' | 'same' | 'switched' {
  const L = layout(home);
  const current = readPointer(L.current);
  if (current?.version === target.version && current.node === target.node) return 'same';
  if (current && existsSync(L.version(current.version))) {
    const s = readState(L.state);
    writeState(L.state, {
      trying: target.version,
      previous: current,
      failed: s.failed.filter((v) => v !== target.version),
    });
    writePointer(L.trial, current);
    writePointer(L.current, target);
    return 'switched';
  }
  writePointer(L.current, target);
  return 'new';
}

/** The bin/ wrappers, written for this system (never while HO[LO] runs: Windows reads a .cmd as it goes). */
export function writeWrappers(home: string, platform: NodeJS.Platform = process.platform): void {
  const L = layout(home);
  mkdirSync(L.bin, { recursive: true });
  for (const [name, text] of Object.entries(wrappers(platform))) {
    writeAtomic(join(L.bin, name), text, platform === 'win32' ? undefined : 0o755);
  }
}

/** holo.env for an installed copy: its folders, its port; what's there already stays. The port. */
export async function writeEnv(home: string, free = portFree): Promise<number> {
  const L = layout(home);
  const text = existsSync(L.env) ? readFileSync(L.env, 'utf8') : '';
  const port = await choosePort(envValue(text, 'HOLO_PORT'), free);
  writeAtomic(
    L.env,
    mergeEnv(text, {
      HOLO_INSTALL: 'installer',
      HOLO_DATA_DIR: L.data,
      HOLO_CREATIONS_DIR: L.creations,
      HOLO_PORT: String(port),
    }),
  );
  for (const dir of [L.data, L.creations, L.logs]) mkdirSync(dir, { recursive: true });
  return port;
}

/**
 * An .ico made of PNG images (Windows reads those since Vista): what a shortcut and the list of installed
 * apps show. Each PNG's size is read from its header.
 */
export function icoFromPngs(pngs: Buffer[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * pngs.length;
  for (const png of pngs) {
    if (png.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('Not a PNG');
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    const e = Buffer.alloc(16);
    e.writeUInt8(w >= 256 ? 0 : w, 0);
    e.writeUInt8(h >= 256 ? 0 : h, 1);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs]);
}

/** holo.ico in HO[LO]'s folder, from the studio's own icons in `version`. Its path, or null. */
export function writeIcon(home: string, version: string): string | null {
  const icons = join(layout(home).version(version), 'apps', 'web', 'dist', 'icons');
  const pngs = ['favicon.png', 'icon-192.png']
    .map((f) => join(icons, f))
    .filter((f) => existsSync(f))
    .map((f) => readFileSync(f));
  if (pngs.length === 0) return null;
  const file = join(home, 'holo.ico');
  writeFileSync(file, icoFromPngs(pngs));
  return file;
}

/** How much room a folder takes (bytes), roughly: what the list of installed apps shows. */
export function folderSize(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(d, n);
      try {
        const s = statSync(p);
        if (s.isDirectory()) walk(p);
        else total += s.size;
      } catch {
        // gone meanwhile
      }
    }
  };
  walk(dir);
  return total;
}
