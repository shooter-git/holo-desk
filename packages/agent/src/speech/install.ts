/**
 * Speech to text set up on HO[LO]'s computer (docs/agent.md, "Speech to text"): the engine and model in
 * pins.ts downloaded into HO[LO]'s own folder, `<HO[LO] home>/speech/`, when the user asks (Settings ›
 * Agent › Voice, or `holo speech install`), and removed the same way. Nothing is downloaded otherwise.
 *
 *   speech/engine-<version>/bin/…      the program (on Windows, ONNX Runtime's DLL beside it)
 *   speech/engine-<version>/lib/…      ONNX Runtime (Linux, macOS)
 *   speech/<model id>/…                the model's files and the voice detector
 *   speech/ready.json                  written last: what's installed (no ready.json, nothing is)
 *   speech/.download/                  the engine's wheels while they download
 *   speech/.installing                 while an install runs: its process id (one at a time)
 *
 * Each file is checked against its pin (size and SHA-256) before it's used, and a stopped install carries
 * on where it stopped. Once it's all there the program is run once (`--help`): a computer that can't run
 * it (a Linux without glibc, as Alpine's) says so then, not on the first request.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { arch as osArch, totalmem } from 'node:os';
import { join } from 'node:path';
import { holoHome } from '@holo/host/layout';
import { unzipOne } from '@holo/host/unzip';
import { DownloadError, download } from './download.ts';
import { PINS } from './pins.ts';
import type { SpeechPins, SpeechPlatform, SpeechState } from './types.ts';

/** Speech's own folder in HO[LO]'s home. */
export function speechDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return join(holoHome(env, platform), 'speech');
}

/** What's said of this computer: its platform, architecture, and whether its C library is glibc (Linux). */
export interface Machine {
  platform: NodeJS.Platform;
  arch: string;
  /** Linux only: the glibc version Node runs on, or null for another C library (musl, as Alpine's). */
  glibc: string | null;
}

export function thisMachine(): Machine {
  const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return { platform: process.platform, arch: osArch(), glibc: report?.header?.glibcVersionRuntime ?? null };
}

/** The engine build for a computer, or why there's none. */
export function speechPlatform(m: Machine): { platform: SpeechPlatform } | { why: string } {
  const key = `${m.platform}-${m.arch}`;
  const known: SpeechPlatform[] = [
    'linux-x64',
    'linux-arm64',
    'darwin-x64',
    'darwin-arm64',
    'win32-x64',
    'win32-arm64',
  ];
  if (!(known as string[]).includes(key))
    return { why: `The speech engine has no build for this computer (${m.platform} on ${m.arch})` };
  if (m.platform === 'linux' && !m.glibc)
    return {
      why: 'The speech engine needs a Linux with glibc: this one has another C library (as Alpine’s, in Docker). Run the runner on a Linux like Ubuntu or Debian, or use a key',
    };
  return { platform: key as SpeechPlatform };
}

/** The program's file name in its engine's folder. */
const programOf = (pins: SpeechPins, platform: SpeechPlatform) =>
  join('bin', platform.startsWith('win32') ? `${pins.engine.command}.exe` : pins.engine.command);

/** What's installed (ready.json), as written last. */
interface Ready {
  engine: string;
  platform: SpeechPlatform;
  model: string;
}

/** The files a ready install runs: the program, and the model's and the voice detector's files by name. */
export interface SpeechFiles {
  program: string;
  model: Record<string, string>;
}

/** The engine and model in `dir`, when they're the ones pinned for this computer and all there; else null. */
export function speechFiles(dir: string, pins: SpeechPins = PINS, m: Machine = thisMachine()): SpeechFiles | null {
  const p = speechPlatform(m);
  if (!('platform' in p)) return null;
  let ready: Ready;
  try {
    ready = JSON.parse(readFileSync(join(dir, 'ready.json'), 'utf8')) as Ready;
  } catch {
    return null;
  }
  if (ready.engine !== pins.engine.version || ready.platform !== p.platform || ready.model !== pins.model.id)
    return null;
  const engine = join(dir, `engine-${pins.engine.version}`);
  const program = join(engine, programOf(pins, p.platform));
  const takes = pins.engine.platforms[p.platform].flatMap((w) => w.take.map((t) => join(engine, t.to)));
  const model = Object.fromEntries(pins.model.files.map((f) => [f.to, join(dir, pins.model.id, f.to)]));
  const sizes = pins.model.files.every(
    (f) => existsSync(join(dir, pins.model.id, f.to)) && statSync(join(dir, pins.model.id, f.to)).size === f.size,
  );
  if (!takes.every((f) => existsSync(f)) || !sizes) return null;
  return { program, model };
}

/** How many bytes are under a folder. */
function bytesUnder(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((n, name) => n + bytesUnder(join(path, name)), 0);
}

/** How much it downloads, and how much it keeps on disk once installed (about). */
export function speechSizes(pins: SpeechPins = PINS, m: Machine = thisMachine()): { download: number; disk: number } {
  const p = speechPlatform(m);
  const wheels = 'platform' in p ? pins.engine.platforms[p.platform].reduce((n, w) => n + w.size, 0) : 0;
  const model = pins.model.files.reduce((n, f) => n + f.size, 0);
  // (what's taken out of the wheels: about their size again, the runtime library being most of them)
  return { download: wheels + model, disk: model + wheels };
}

/** The install under way in `dir`, if any: its process id, when that process is still alive. */
function installing(dir: string): number | null {
  try {
    const pid = Number(JSON.parse(readFileSync(join(dir, '.installing'), 'utf8')).pid);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

/** Where speech to text stands in `dir`. */
export function speechState(dir: string, pins: SpeechPins = PINS, m: Machine = thisMachine()): SpeechState {
  const p = speechPlatform(m);
  if (!('platform' in p)) return { state: 'unsupported', why: p.why };
  if (speechFiles(dir, pins, m)) return { state: 'ready', bytes: bytesUnder(dir) };
  return { state: 'absent', bytes: bytesUnder(dir) };
}

/** Speech set up, refused or failed, said so it can be put right. */
export type SpeechErrorReason = 'unsupported' | 'busy' | 'disk' | 'download' | 'broken' | 'not-installed' | 'failed';

export class SpeechError extends Error {
  readonly reason: SpeechErrorReason;
  constructor(message: string, reason: SpeechErrorReason) {
    super(message);
    this.reason = reason;
  }
}

export interface InstallOptions {
  signal?: AbortSignal;
  /** How it's going: bytes done of all to download, and what it's doing. */
  onProgress?: (done: number, total: number, line: string) => void;
  pins?: SpeechPins;
  machine?: Machine;
  fetch?: typeof fetch;
  /** Free bytes where it goes (tests stand in for the disk). */
  free?: (dir: string) => number;
  /** How the program is tried once it's in place (tests stand in for it). */
  tryProgram?: (program: string) => { ok: boolean; said: string };
}

/** Sizes as download pages give them: a megabyte a million bytes. */
const MB = 1_000_000;
const mb = (n: number) => `${Math.round(n / MB)} MB`;

/** Bytes free on the disk `dir` is on (its nearest folder that exists). */
function freeBytes(dir: string): number {
  let at = dir;
  while (!existsSync(at)) {
    const up = join(at, '..');
    if (up === at) break;
    at = up;
  }
  const s = statfsSync(at);
  return s.bavail * s.bsize;
}

/** The program run once with `--help`: it prints how it's used when it can run here. */
function tryProgram(program: string): { ok: boolean; said: string } {
  const r = spawnSync(program, ['--help'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  const said = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error) return { ok: false, said: r.error.message };
  return { ok: /Usage:/.test(said), said: said.split('\n').filter(Boolean).slice(-3).join(' ') };
}

/**
 * The engine and model downloaded into `dir`, checked, and tried once. What's there already (a stopped
 * install, an older version's model) is kept where it's still what's pinned; anything else goes once the
 * new one is ready. Throws a SpeechError when it can't be done.
 */
export async function installSpeech(dir: string, o: InstallOptions = {}): Promise<SpeechFiles> {
  const pins = o.pins ?? PINS;
  const m = o.machine ?? thisMachine();
  const p = speechPlatform(m);
  if (!('platform' in p)) throw new SpeechError(p.why, 'unsupported');
  mkdirSync(dir, { recursive: true });
  const other = installing(dir);
  if (other && other !== process.pid) throw new SpeechError('Speech to text is being installed already', 'busy');
  writeFileSync(join(dir, '.installing'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  try {
    const engineDir = join(dir, `engine-${pins.engine.version}`);
    const modelDir = join(dir, pins.model.id);
    const downloads = join(dir, '.download');
    const wheels = pins.engine.platforms[p.platform];
    // what's left to download: an engine already taken out needs none of its wheels
    const engineThere = wheels.every((w) => w.take.every((t) => existsSync(join(engineDir, t.to))));
    const kept = (f: { size: number }, path: string) => {
      if (existsSync(path) && statSync(path).size === f.size) return f.size;
      return existsSync(`${path}.part`) ? Math.min(f.size, statSync(`${path}.part`).size) : 0;
    };
    const wheelPath = (w: { sha256: string }) => join(downloads, `${w.sha256.slice(0, 16)}.whl`);
    const all = [
      ...(engineThere ? [] : wheels.map((w) => ({ f: w, path: wheelPath(w) }))),
      ...pins.model.files.map((f) => ({ f, path: join(modelDir, f.to) })),
    ];
    const total = all.reduce((n, x) => n + x.f.size, 0);
    let done = all.reduce((n, x) => n + kept(x.f, x.path), 0);
    // room for what's left to come, the engine taken out of its wheels, and a little over
    const need = total - done + (engineThere ? 0 : wheels.reduce((n, w) => n + w.size, 0)) + 200 * MB;
    const free = (o.free ?? freeBytes)(dir);
    if (free < need)
      throw new SpeechError(
        `Speech to text needs about ${mb(need)} free on this computer’s disk, and has ${mb(free)}: make some room, then try again`,
        'disk',
      );
    const say = (line: string) => o.onProgress?.(done, total, line);
    const fetchOne = async (f: (typeof all)[number]['f'], path: string, what: string) => {
      say(what);
      try {
        await download(f, path, {
          ...(o.signal ? { signal: o.signal } : {}),
          ...(o.fetch ? { fetch: o.fetch } : {}),
          onBytes: (n) => {
            done += n;
            say(what);
          },
        });
      } catch (err) {
        if (o.signal?.aborted)
          throw new SpeechError('The install was stopped: it carries on from there next time', 'failed');
        if (err instanceof DownloadError) throw new SpeechError(err.message, 'download');
        throw err;
      }
    };

    if (!engineThere) {
      mkdirSync(downloads, { recursive: true });
      const size = wheels.reduce((n, w) => n + w.size, 0);
      for (const w of wheels) await fetchOne(w, wheelPath(w), `Downloading the speech engine (${mb(size)})`);
      // taken out into a folder of its own, then moved into place whole
      const fresh = `${engineDir}.new`;
      rmSync(fresh, { recursive: true, force: true });
      for (const w of wheels) {
        const zip = readFileSync(wheelPath(w));
        for (const t of w.take) {
          let data: Buffer;
          try {
            data = unzipOne(zip, (n) => n === t.from).data;
          } catch (err) {
            throw new SpeechError(
              `The speech engine’s download has no ${t.from} (${err instanceof Error ? err.message : err})`,
              'broken',
            );
          }
          const to = join(fresh, t.to);
          mkdirSync(join(to, '..'), { recursive: true });
          writeFileSync(to, data);
          if (m.platform !== 'win32') chmodSync(to, 0o755);
        }
      }
      rmSync(engineDir, { recursive: true, force: true });
      renameSync(fresh, engineDir);
    }
    mkdirSync(modelDir, { recursive: true });
    const modelSize = pins.model.files.reduce((n, f) => n + f.size, 0);
    for (const f of pins.model.files)
      await fetchOne(f, join(modelDir, f.to), `Downloading the speech model, ${pins.model.name} (${mb(modelSize)})`);

    say('Trying the speech engine');
    const program = join(engineDir, programOf(pins, p.platform));
    const tried = (o.tryProgram ?? tryProgram)(program);
    if (!tried.ok)
      throw new SpeechError(
        `The speech engine won’t run on this computer: ${tried.said || 'it said nothing'}`,
        'broken',
      );
    const ready: Ready = { engine: pins.engine.version, platform: p.platform, model: pins.model.id };
    writeFileSync(join(dir, 'ready.json'), JSON.stringify({ ...ready, at: new Date().toISOString() }));
    // what's no longer used: the wheels, and any other version's engine or model
    rmSync(downloads, { recursive: true, force: true });
    for (const name of readdirSync(dir))
      if (
        name !== `engine-${pins.engine.version}` &&
        name !== pins.model.id &&
        name !== 'ready.json' &&
        name !== '.installing'
      )
        rmSync(join(dir, name), { recursive: true, force: true });
    say('Speech to text is ready');
    const files = speechFiles(dir, pins, m);
    if (!files) throw new SpeechError('Speech to text was installed but isn’t all there: try again', 'broken');
    return files;
  } finally {
    rmSync(join(dir, '.installing'), { force: true });
  }
}

/** Speech to text removed from `dir` (refused while an install runs: stop it first). */
export function removeSpeech(dir: string): void {
  const other = installing(dir);
  if (other && other !== process.pid)
    throw new SpeechError('Speech to text is being installed: stop that first', 'busy');
  rmSync(dir, { recursive: true, force: true });
}

/** This computer's memory, for what's said of it (the engine holds about 1 GB while it listens). */
export const memoryOf = (): number => totalmem();
