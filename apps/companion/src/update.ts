/**
 * HO[LO] Engine keeping itself and its add-ons up to date.
 *
 * A downloaded Engine reads the latest HO[LO] Desk release's description (holo-release.json, as the
 * installers do) a minute after it starts, every few hours after that, and when a studio connects after a
 * while. An add-on whose module.json says where its releases describe themselves (`updates`, a
 * holo-addon.json) is checked with it. Whatever is newer is downloaded beside what it replaces and checked
 * against the release's sha256; a new Engine is also run once (`--version`) and must say the release's
 * version. Nothing changes until then.
 *
 * Then, when nothing plays through it (no studio connected, no installed plugin loaded or rendering, no
 * studio elsewhere playing its plugins live), it swaps the files and starts again with the same arguments:
 * in place on macOS and Linux (the same process, terminal and log), as a new process on Windows (its own
 * window when it had one, else the same log). A studio connected meanwhile is told (engineUpdate), shows
 * what's waiting, and can have it move at once (engineRestart). An add-on's plugins are looked at again
 * after it changes.
 *
 * Off with --no-update (HOLO_ENGINE_UPDATE=0), and never from the repository (`pnpm engine`). An Engine in a
 * folder it can't write to says so and stays as it is; its add-ons still update.
 */
import { execFile, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { EngineUpdate } from '@holo/engine/companion';
import { allowed, compareVersions, type Download, platformKey, releaseBase } from '@holo/host/manifest';
import { unzipAll, unzipOne } from '@holo/host/unzip';
import { downloadFile, fetchManifest } from '@holo/host/update';
import { HP } from './plugins/layout.ts';
import type { FormatModule } from './plugins/modules.ts';

/** What an add-on's release says of itself: its holo-addon.json. */
export interface AddonRelease {
  /** The format it hosts (its module.json's `format`). */
  id: string;
  version: string;
  /** The helper protocol it speaks (its major version must be this Engine's). */
  protocol: number;
  /** Its zip for each computer, by platformKey (`darwin`: one for both kinds of Mac). */
  files: Record<string, Download>;
}

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;
const FORMAT = /^[a-z0-9-]{1,16}$/;
const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** An add-on release's description read and checked, its urls made whole (against `base`, where it was found). */
export function parseAddonRelease(text: string, base: string): AddonRelease {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("its release's description isn't readable");
  }
  if (raw?.format !== 'holo-addon') throw new Error("that isn't an add-on release's description");
  const id = raw.id;
  const version = raw.version;
  const protocol = Number(raw.protocol);
  if (typeof id !== 'string' || !FORMAT.test(id)) throw new Error("its release doesn't say which format it is");
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error("its release's version isn't one");
  if (!Number.isFinite(protocol)) throw new Error("its release doesn't say which helper protocol it speaks");
  const files: Record<string, Download> = {};
  for (const [key, v] of Object.entries((raw.files ?? {}) as Record<string, unknown>)) {
    const d = v as Partial<Download> | null;
    if (!d || typeof d.url !== 'string' || typeof d.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(d.sha256))
      throw new Error(`its release's file for ${key} isn't described properly`);
    const url = new URL(d.url, base);
    if (!allowed(url)) throw new Error(`its release's file for ${key} isn't on https: ${url.href}`);
    files[key] = { url: url.href, sha256: d.sha256.toLowerCase(), ...(d.size ? { size: d.size } : {}) };
  }
  return { id, version, protocol, files };
}

/** The Engine's file names beside it: what's downloaded (`update`) and what it moved away from (`old`). */
export function enginePaths(exe: string, platform: NodeJS.Platform = process.platform) {
  const dir = dirname(exe);
  const ext = platform === 'win32' && /\.exe$/i.test(exe) ? '.exe' : '';
  const stem = basename(exe).slice(0, basename(exe).length - ext.length);
  return {
    dir,
    stem,
    update: join(dir, `${stem}.update${ext}`),
    old: join(dir, `${stem}.old${ext}`),
    download: join(dir, `.${stem}.download`),
  };
}

/** An add-on's folder names beside it: what's unpacked (`update`) and what it moved away from (`old`). */
export function addonPaths(dir: string) {
  const parent = dirname(dir);
  const name = basename(dir);
  return {
    update: join(parent, `.${name}.update`),
    old: join(parent, `.${name}.old`),
    download: join(parent, `.${name}.download.zip`),
  };
}

/** Run a downloaded Engine once: what it says its version is. */
export function probeVersion(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      ['--version'],
      { timeout: 60_000, windowsHide: true, env: { ...process.env, HOLO_ENGINE_UPDATE: '0' } },
      (err, stdout) =>
        err ? reject(new Error(`it wouldn't run here: ${err.message}`)) : resolve(String(stdout).trim()),
    );
  });
}

/**
 * Start the Engine at `exe` in this one's place, with these arguments, and end this one. In place where
 * the system can (macOS and Linux: the same process, so the same terminal and log); on Windows a new
 * process: a window of its own when this one had a console, else into the same log.
 */
export function relaunch(exe: string, args: string[]): void {
  const env = { ...process.env, HOLO_ENGINE_RESTARTED: '1' };
  if (process.platform !== 'win32' && typeof process.execve === 'function') {
    try {
      process.execve(exe, [exe, ...args], env);
    } catch (err) {
      console.error(`HO[LO] Engine couldn't start again in place (${said(err)}): starting it beside`);
    }
  }
  if (process.platform === 'win32' && process.stdout.isTTY) {
    const quote = (a: string) => `"${a.replace(/"/g, '')}"`;
    const line = `start "HO[LO] Engine" ${[exe, ...args].map(quote).join(' ')}`;
    spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      env,
    }).unref();
  } else {
    spawn(exe, args, { detached: true, stdio: 'inherit', windowsHide: true, env }).unref();
  }
  process.exit(0);
}

/** What the Engine's server gives its updater, and asks of it. */
export interface UpdateHooks {
  /** What plays through it now, if anything (it moves only when nothing does, unless asked). */
  busy(): string | null;
  /** Stop everything (studios, plugins, servers, the sound device) before it starts again. */
  close(): Promise<void>;
  /** How it goes, for studios connected. */
  said(update: EngineUpdate): void;
  /** Its format modules (add-ons). */
  modules: FormatModule[];
  /** Forget what an add-on's plugins were found to be (it changed). */
  forget(format: string): void;
  log(line: string): void;
}

export interface UpdaterOptions extends UpdateHooks {
  /** The Engine's own file. */
  exe: string;
  version: string;
  /** Its arguments, to start again with. */
  args: string[];
  /** Where releases describe themselves (HOLO_RELEASE_BASE, else the public repository's latest). */
  base?: string;
  /** This computer, as releases name their files. */
  key?: string;
  platform?: NodeJS.Platform;
  /** The first look, after it starts; then every so often; and how often it looks for quiet while waiting. */
  firstMs?: number;
  everyMs?: number;
  quietMs?: number;
  /** Run a downloaded Engine once (tests stand in). */
  probe?: (file: string) => Promise<string>;
  /** Start again into what's in place (tests stand in). */
  relaunch?: (exe: string, args: string[]) => void;
}

interface StagedAddon {
  module: FormatModule;
  version: string;
  /** The unpacked folder holding its module.json. */
  root: string;
}

export class Updater {
  private readonly o: UpdaterOptions;
  private readonly key: string;
  private readonly platform: NodeJS.Platform;
  private readonly cannot: string | null;
  private engine: { version: string; file: string } | null = null;
  private addons: StagedAddon[] = [];
  private downloading: string | null = null;
  private failure: { version?: string; error: string } | null = null;
  private waiting: string | null = null;
  private checking: Promise<void> | null = null;
  private last = 0;
  private moving = false;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private told = '';

  constructor(o: UpdaterOptions) {
    this.o = o;
    this.platform = o.platform ?? process.platform;
    this.key = o.key ?? platformKey(this.platform);
    this.cleanUp();
    this.cannot = this.writable(enginePaths(o.exe, this.platform).dir);
    if (this.cannot) o.log(`HO[LO] Engine can't update itself where it is: ${this.cannot}`);
  }

  /** Look now and then: a minute after it starts, then every few hours. */
  start(): void {
    const first = setTimeout(() => void this.check(), this.o.firstMs ?? 60_000);
    const every = setInterval(() => void this.check(), this.o.everyMs ?? 3 * 3600_000);
    const quiet = setInterval(() => void this.whenQuiet(), this.o.quietMs ?? 30_000);
    for (const t of [first, every, quiet]) t.unref?.();
    this.timers.push(first, every, quiet);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** How it goes now. */
  status(): EngineUpdate {
    const addons = this.addons.map((a) => ({ name: a.module.name, version: a.version }));
    if (this.engine || addons.length)
      return {
        state: 'ready',
        ...(this.engine ? { version: this.engine.version } : {}),
        ...(addons.length ? { addons } : {}),
        ...(this.waiting ? { waiting: this.waiting } : {}),
      };
    if (this.downloading) return { state: 'downloading', version: this.downloading };
    if (this.checking) return { state: 'checking' };
    if (this.failure)
      return {
        state: 'failed',
        error: this.failure.error,
        ...(this.failure.version ? { version: this.failure.version } : {}),
      };
    if (this.cannot) return { state: 'cannot', error: this.cannot };
    return { state: 'current' };
  }

  /** A studio connected: look again if it's been a while (a release since, and its studio updated by now). */
  studioCame(): void {
    if (Date.now() - this.last > 15 * 60_000) void this.check();
  }

  /** Move to what's ready now, whatever plays (the studio's Restart). */
  async restartNow(): Promise<void> {
    if (this.engine || this.addons.length) await this.move();
  }

  /** One look at what's on offer, downloading and checking what's newer; moving to it if it's quiet. */
  check(): Promise<void> {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      this.last = Date.now();
      this.tell();
      const errors: { version?: string; error: string }[] = [];
      try {
        await this.checkEngine();
      } catch (err) {
        errors.push({ ...(this.downloading ? { version: this.downloading } : {}), error: said(err) });
        this.o.log(`HO[LO] Engine couldn't update itself: ${said(err)} (it tries again later)`);
      }
      this.downloading = null;
      for (const m of this.o.modules) {
        try {
          await this.checkAddon(m);
        } catch (err) {
          errors.push({ error: `${m.name}: ${said(err)}` });
          this.o.log(`The ${m.name} add-on couldn't update itself: ${said(err)} (it tries again later)`);
        }
        this.downloading = null;
      }
      this.failure = errors.length ? { ...errors[0], error: errors.map((e) => e.error).join('; ') } : null;
    })().finally(() => {
      this.checking = null;
      this.tell();
      return this.whenQuiet();
    });
    return this.checking;
  }

  private async checkEngine(): Promise<void> {
    if (this.cannot) return;
    const release = await fetchManifest(this.o.base ?? releaseBase());
    if (compareVersions(release.version, this.o.version) <= 0) return;
    if (this.engine?.version === release.version) return;
    const d = release.engine?.files[this.key];
    if (!d) return; // (no HO[LO] Engine for this computer in that release)
    this.downloading = release.version;
    this.tell();
    const p = enginePaths(this.o.exe, this.platform);
    const zipped = /\.zip$/i.test(new URL(d.url).pathname);
    const got = `${p.download}${zipped ? '.zip' : ''}`;
    await downloadFile(d, got);
    try {
      rmSync(p.update, { force: true });
      if (zipped) {
        writeFileSync(`${p.update}.part`, unzipOne(readFileSync(got)).data);
        renameSync(`${p.update}.part`, p.update);
      } else renameSync(got, p.update);
    } finally {
      rmSync(got, { force: true });
      rmSync(`${p.update}.part`, { force: true });
    }
    if (this.platform !== 'win32') chmodSync(p.update, 0o755);
    const says = await (this.o.probe ?? probeVersion)(p.update).catch((err: unknown) => {
      rmSync(p.update, { force: true });
      throw err;
    });
    if (says !== release.version) {
      rmSync(p.update, { force: true });
      throw new Error(`the HO[LO] Engine downloaded says it's ${says || 'no version'}, not ${release.version}`);
    }
    this.engine = { version: release.version, file: p.update };
    this.o.log(
      `HO[LO] Engine ${release.version} is downloaded and checked: it moves to it when nothing plays through it`,
    );
  }

  private async checkAddon(m: FormatModule): Promise<void> {
    if (!m.updates || !m.version) return;
    const res = await fetch(m.updates, { signal: AbortSignal.timeout(60_000), redirect: 'follow' });
    if (!res.ok) throw new Error(`${m.updates} answered ${res.status}`);
    const text = await res.text();
    if (text.length > 256 * 1024) throw new Error("its release's description is far too long");
    const release = parseAddonRelease(text, res.url || m.updates);
    if (release.id !== m.format) throw new Error(`its releases are ${release.id}'s, not ${m.format}'s`);
    if (compareVersions(release.version, m.version) <= 0) return;
    if (this.addons.some((a) => a.module.format === m.format && a.version === release.version)) return;
    if (Math.floor(release.protocol) !== HP.VERSION_MAJOR)
      throw new Error(
        `${release.version} speaks the helper protocol ${release.protocol}, and this Engine ${HP.VERSION_MAJOR}`,
      );
    const d = release.files[this.key] ?? release.files[this.platform];
    if (!d) return; // (none for this computer)
    this.downloading = `${m.name} ${release.version}`;
    this.tell();
    const p = addonPaths(m.dir);
    await downloadFile(d, p.download);
    let files: { name: string; data: Buffer }[];
    try {
      files = unzipAll(readFileSync(p.download));
    } finally {
      rmSync(p.download, { force: true });
    }
    rmSync(p.update, { recursive: true, force: true });
    for (const f of files) {
      const to = join(p.update, ...f.name.split(/[\\/]/));
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, f.data);
    }
    // its module.json at the top, or in the zip's one folder
    let root = p.update;
    if (!existsSync(join(root, 'module.json'))) {
      const inside = readdirSync(root);
      const only = inside.length === 1 ? join(root, inside[0] as string) : '';
      if (!only || !existsSync(join(only, 'module.json'))) {
        rmSync(p.update, { recursive: true, force: true });
        throw new Error(`${release.version}'s zip has no module.json`);
      }
      root = only;
    }
    try {
      const mod = JSON.parse(readFileSync(join(root, 'module.json'), 'utf8')) as Record<string, unknown>;
      if (mod.format !== m.format) throw new Error(`its module.json is ${String(mod.format)}'s, not ${m.format}'s`);
      if (Math.floor(Number(mod.protocol)) !== HP.VERSION_MAJOR)
        throw new Error(`its module.json speaks the helper protocol ${String(mod.protocol)}`);
      const exe = typeof mod.exe === 'string' ? join(root, mod.exe) : '';
      if (!exe || !existsSync(exe)) throw new Error(`its program ${String(mod.exe)} isn't in the zip`);
      if (this.platform !== 'win32') chmodSync(exe, 0o755);
    } catch (err) {
      rmSync(p.update, { recursive: true, force: true });
      throw new Error(`${release.version} isn't usable: ${said(err)}`);
    }
    this.addons = [
      ...this.addons.filter((a) => a.module.format !== m.format),
      { module: m, version: release.version, root },
    ];
    this.o.log(
      `The ${m.name} add-on ${release.version} is downloaded and checked: HO[LO] Engine moves to it when nothing plays through it`,
    );
  }

  /** Move to what's ready once nothing plays through it. */
  private async whenQuiet(): Promise<void> {
    if (this.moving || this.checking || (!this.engine && !this.addons.length)) return;
    const busy = this.o.busy();
    if (busy) {
      if (busy !== this.waiting) {
        this.waiting = busy;
        this.tell();
      }
      return;
    }
    await this.move();
  }

  /** Stop everything, swap the files, start again. */
  private async move(): Promise<void> {
    if (this.moving) return;
    this.moving = true;
    this.stop();
    const what = [
      ...(this.engine ? [`HO[LO] Engine ${this.engine.version}`] : []),
      ...this.addons.map((a) => `the ${a.module.name} add-on ${a.version}`),
    ].join(' and ');
    this.o.log(`Moving to ${what}: HO[LO] Engine starts again`);
    try {
      await this.o.close();
    } catch (err) {
      this.o.log(`(stopping first: ${said(err)})`);
    }
    for (const a of this.addons) {
      const p = addonPaths(a.module.dir);
      try {
        rmSync(p.old, { recursive: true, force: true });
        renameSync(a.module.dir, p.old);
        try {
          renameSync(a.root, a.module.dir);
        } catch (err) {
          renameSync(p.old, a.module.dir);
          throw err;
        }
        rmSync(p.update, { recursive: true, force: true });
        this.o.forget(a.module.format);
      } catch (err) {
        this.o.log(`The ${a.module.name} add-on couldn't be moved to ${a.version}: ${said(err)}`);
      }
    }
    if (this.engine) {
      const p = enginePaths(this.o.exe, this.platform);
      try {
        if (this.platform === 'win32') {
          // (a running program can't be written over on Windows, but it can be moved aside)
          rmSync(p.old, { force: true });
          renameSync(this.o.exe, p.old);
          try {
            renameSync(this.engine.file, this.o.exe);
          } catch (err) {
            renameSync(p.old, this.o.exe);
            throw err;
          }
        } else renameSync(this.engine.file, this.o.exe);
      } catch (err) {
        this.o.log(`HO[LO] Engine couldn't be moved to ${this.engine.version}: ${said(err)}`);
      }
    }
    (this.o.relaunch ?? relaunch)(this.o.exe, this.o.args);
  }

  /** Tell studios when how it goes changes. */
  private tell(): void {
    const now = this.status();
    const key = JSON.stringify(now);
    if (key === this.told) return;
    this.told = key;
    this.o.said(now);
  }

  /** Why it can't write beside itself, or null. */
  private writable(dir: string): string | null {
    const probe = join(dir, `.holo-engine-write-${process.pid}`);
    try {
      writeFileSync(probe, '');
      rmSync(probe, { force: true });
      return null;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      return `${dir} isn't writable${code ? ` (${code})` : ''}`;
    }
  }

  /** What an earlier move left: the Engine it moved away from, downloads that didn't finish. */
  private cleanUp(): void {
    const p = enginePaths(this.o.exe, this.platform);
    const gone = (path: string, tries = 20) => {
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        // (the Engine moved away from may still be ending, on Windows: again in a moment)
        if (tries > 0) setTimeout(() => gone(path, tries - 1), 1500).unref?.();
      }
    };
    for (const path of [
      p.old,
      p.update,
      `${p.update}.part`,
      p.download,
      `${p.download}.zip`,
      `${p.download}.zip.part`,
      `${p.download}.part`,
    ])
      if (existsSync(path)) gone(path);
    for (const m of this.o.modules) {
      const a = addonPaths(m.dir);
      for (const path of [a.old, a.update, a.download, `${a.download}.part`]) if (existsSync(path)) gone(path);
    }
  }
}
