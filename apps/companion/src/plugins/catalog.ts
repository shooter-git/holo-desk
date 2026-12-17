/**
 * The plugins installed on this computer, as HO[LO] Engine knows them: found in each format's usual
 * folders (and any added), each file scanned once in a process of its own (a plugin that crashes or
 * hangs while it's looked at is set aside with why, never taking the Engine with it), and remembered
 * in the Engine's settings folder by the file's size and time, so the next start scans only what's new.
 *
 * The Engine only ever loads plugins found here: a studio names a plugin by format and identity, never
 * a path.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface PluginBus {
  name: string;
  channels: number;
  main?: boolean;
}

export interface CatalogPlugin {
  format: string;
  uid: string;
  name: string;
  vendor: string;
  version: string;
  kind: string;
  /** Where it is on this computer (never sent out of the Engine). */
  path: string;
  category?: string;
  caps: {
    ins: PluginBus[];
    outs: PluginBus[];
    midiIn: boolean;
    midiOut: boolean;
    editor: boolean;
    offline: boolean;
    noteExpression: boolean;
    realtimeOnly?: boolean;
  };
  archs: string[];
  extra?: Record<string, unknown>;
  /** A format module's: its executable and the arguments before its own (modules.ts). */
  exe?: string;
  args?: string[];
}

export interface Blocked {
  format: string;
  path: string;
  /** Why: it crashed, it hung, it said so. */
  reason: string;
  /** ms */
  when: number;
}

interface FileEntry {
  format: string;
  path: string;
  size: number;
  mtime: number;
  plugins: CatalogPlugin[];
  error?: string;
  blocked?: { reason: string; when: number };
}

interface Stored {
  version: 1;
  files: Record<string, FileEntry>;
  folders: Record<string, string[]>;
}

/** A format a helper hosts, where its plugins live, and how a plugin file of it is told apart. */
export interface FormatFolders {
  format: string;
  dirs: string[];
  /** A plugin is a file or folder whose name ends so (a bundle is never looked inside). */
  ext: string;
  /** The helper that scans and hosts it (a format module's own executable, else holo-plugins). */
  exe?: string;
  /** Arguments it takes before its own (a format module's). */
  args?: string[];
}

function envList(v: string | undefined, sep: string): string[] {
  return (v ?? '').split(sep).filter(Boolean);
}

/** The usual folders of each format on this system. */
export function standardFolders(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): FormatFolders[] {
  const sep = platform === 'win32' ? ';' : ':';
  if (platform === 'win32') {
    const common = env.CommonProgramFiles ?? 'C:\\Program Files\\Common Files';
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    return [
      { format: 'vst3', ext: '.vst3', dirs: [join(common, 'VST3'), join(local, 'Programs', 'Common', 'VST3')] },
      {
        format: 'clap',
        ext: '.clap',
        dirs: [...envList(env.CLAP_PATH, sep), join(common, 'CLAP'), join(local, 'Programs', 'Common', 'CLAP')],
      },
    ];
  }
  if (platform === 'darwin') {
    const lib = (s: string) => [join('/Library/Audio/Plug-Ins', s), join(home, 'Library/Audio/Plug-Ins', s)];
    return [
      { format: 'vst3', ext: '.vst3', dirs: lib('VST3') },
      { format: 'clap', ext: '.clap', dirs: [...envList(env.CLAP_PATH, sep), ...lib('CLAP')] },
      // Audio Units are the system's to list: one scan asks it for all of them
      { format: 'au', ext: '', dirs: ['*'] },
    ];
  }
  const lv2 = envList(env.LV2_PATH, sep);
  return [
    {
      format: 'vst3',
      ext: '.vst3',
      dirs: [join(home, '.vst3'), '/usr/lib/vst3', '/usr/local/lib/vst3', '/usr/lib64/vst3'],
    },
    {
      format: 'clap',
      ext: '.clap',
      dirs: [
        ...envList(env.CLAP_PATH, sep),
        join(home, '.clap'),
        '/usr/lib/clap',
        '/usr/local/lib/clap',
        '/usr/lib64/clap',
      ],
    },
    {
      format: 'lv2',
      ext: '.lv2',
      dirs: lv2.length ? lv2 : [join(home, '.lv2'), '/usr/local/lib/lv2', '/usr/lib/lv2', '/usr/lib64/lv2'],
    },
  ];
}

/** Every plugin file or bundle of a format under its folders. */
export function findPlugins(f: FormatFolders, depth = 6): string[] {
  if (f.dirs.length === 1 && f.dirs[0] === '*') return ['*'];
  const out: string[] = [];
  const walk = (dir: string, d: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(dir, name);
      if (name.toLowerCase().endsWith(f.ext)) {
        out.push(p);
        continue;
      }
      if (d <= 0 || name.startsWith('.')) continue;
      try {
        if (statSync(p).isDirectory()) walk(p, d - 1);
      } catch {
        // gone, or not ours to read
      }
    }
  };
  for (const dir of new Set(f.dirs)) walk(dir, depth);
  return out;
}

export interface ScanResult {
  plugins: CatalogPlugin[];
  error?: string;
  /** It crashed or hung: set aside. */
  blocked?: string;
}

/** One file scanned in a process of its own: what it holds, or why not. */
export function scanFile(
  exe: string,
  format: string,
  path: string,
  timeoutMs = 60000,
  env: NodeJS.ProcessEnv = process.env,
  prefix: string[] = [],
  args: string[] = [],
): Promise<ScanResult> {
  return new Promise((resolve) => {
    const [cmd, ...pre] = prefix.length ? [...prefix, exe] : [exe];
    const child = spawn(cmd as string, [...pre, ...args, 'scan', '--format', format, '--path', path], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      env,
    });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += d;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ plugins: [], error: err.message });
    });
    // (on close: once its output has all been read, which its exit may come before)
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const lines = out
        .split('\n')
        .filter(Boolean)
        .flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        });
      const plugins = lines.filter((m) => m.plugin).map((m) => m.plugin as CatalogPlugin);
      const error = lines.find((m) => m.error)?.error as string | undefined;
      const done = lines.some((m) => m.done);
      if (timedOut) return resolve({ plugins: [], blocked: `didn’t finish loading within ${timeoutMs / 1000} s` });
      if (!done && !error)
        return resolve({ plugins: [], blocked: `crashed while it was looked at (${signal ?? `exit ${code}`})` });
      resolve({ plugins, ...(error ? { error } : {}) });
    });
  });
}

export class PluginCatalog {
  private stored: Stored = { version: 1, files: {}, folders: {} };
  private readonly file: string | null;
  private readonly exe: string;
  private readonly log: (line: string) => void;
  private readonly formats: () => FormatFolders[];
  private scanningNow: Promise<void> | null = null;
  scanning = false;
  /** Scans running at once. */
  concurrency = 4;
  timeoutMs = 60000;
  env: NodeJS.ProcessEnv = process.env;

  constructor(opts: {
    exe: string;
    /** Where it's remembered (null: this run only). */
    file: string | null;
    log?: (line: string) => void;
    formats?: () => FormatFolders[];
  }) {
    this.exe = opts.exe;
    this.file = opts.file;
    this.log = opts.log ?? (() => {});
    this.formats = opts.formats ?? (() => standardFolders());
    if (this.file && existsSync(this.file)) {
      try {
        const s = JSON.parse(readFileSync(this.file, 'utf8')) as Stored;
        if (s.version === 1) this.stored = { version: 1, files: s.files ?? {}, folders: s.folders ?? {} };
      } catch {
        this.log('The plugin list couldn’t be read: scanning again');
      }
    }
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const part = `${this.file}.${process.pid}`;
    writeFileSync(part, JSON.stringify(this.stored));
    renameSync(part, this.file);
  }

  /** Forget what a format's files were found to hold (its add-on changed): they're looked at again next time. */
  forget(format: string): void {
    for (const [key, f] of Object.entries(this.stored.files)) if (f.format === format) delete this.stored.files[key];
    this.save();
  }

  /** The folders scanned: each format's usual ones and the ones added. */
  folders(): FormatFolders[] {
    return this.formats().map((f) => ({ ...f, dirs: [...f.dirs, ...(this.stored.folders[f.format] ?? [])] }));
  }

  added(): Record<string, string[]> {
    return structuredClone(this.stored.folders);
  }

  setFolders(format: string, dirs: string[]): void {
    this.stored.folders[format] = [...new Set(dirs.filter(Boolean))];
    this.save();
  }

  plugins(): CatalogPlugin[] {
    return Object.values(this.stored.files).flatMap((f) => f.plugins);
  }

  blocked(): Blocked[] {
    return Object.values(this.stored.files)
      .filter((f) => f.blocked)
      .map((f) => ({ format: f.format, path: f.path, reason: f.blocked?.reason ?? '', when: f.blocked?.when ?? 0 }));
  }

  /** A plugin by its identity, else by name and vendor in the same format. */
  find(format: string, uid: string, name?: string, vendor?: string): CatalogPlugin | null {
    const all = this.plugins().filter((p) => p.format === format);
    return (
      all.find((p) => p.uid === uid) ??
      (name ? (all.find((p) => p.name === name && (!vendor || p.vendor === vendor)) ?? null) : null)
    );
  }

  /** Scans what's new or changed (`all`: everything again; `retry`: those set aside too). */
  scan(opts: { all?: boolean; retry?: string[] } = {}): Promise<void> {
    if (this.scanningNow) return this.scanningNow;
    this.scanningNow = this.run(opts).finally(() => {
      this.scanningNow = null;
      this.scanning = false;
    });
    return this.scanningNow;
  }

  private async run(opts: { all?: boolean; retry?: string[] }): Promise<void> {
    this.scanning = true;
    const todo: {
      format: string;
      path: string;
      exe: string;
      args?: string[];
      module: boolean;
      size: number;
      mtime: number;
    }[] = [];
    const seen = new Set<string>();
    for (const f of this.folders()) {
      for (const path of findPlugins(f)) {
        const key = `${f.format}|${path}`;
        seen.add(key);
        let size = 0;
        let mtime = 0;
        if (path !== '*') {
          try {
            const st = statSync(path);
            size = st.size;
            mtime = Math.round(st.mtimeMs);
          } catch {
            continue;
          }
        }
        const old = this.stored.files[key];
        const retry = opts.retry?.includes(path);
        const same = old && old.size === size && old.mtime === mtime && path !== '*';
        if (same && !opts.all && !(old?.blocked && retry)) continue;
        todo.push({
          format: f.format,
          path,
          exe: f.exe ?? this.exe,
          ...(f.args ? { args: f.args } : {}),
          module: f.exe !== undefined,
          size,
          mtime,
        });
      }
    }
    // files gone since
    for (const key of Object.keys(this.stored.files)) if (!seen.has(key)) delete this.stored.files[key];
    if (todo.length) this.log(`Looking at ${todo.length} plugin file${todo.length === 1 ? '' : 's'}`);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const job = todo[next++];
        if (!job) return;
        const r = await scanFile(job.exe, job.format, job.path, this.timeoutMs, this.env, [], job.args ?? []);
        // (a format module's plugins load in it, as they were found)
        const module = job.module;
        const entry: FileEntry = {
          format: job.format,
          path: job.path,
          size: job.size,
          mtime: job.mtime,
          plugins: module
            ? r.plugins.map((p) => ({ ...p, exe: job.exe, ...(job.args ? { args: job.args } : {}) }))
            : r.plugins,
        };
        if (r.error) entry.error = r.error;
        if (r.blocked) {
          entry.blocked = { reason: r.blocked, when: Date.now() };
          this.log(`Set aside ${job.path}: it ${r.blocked}`);
        }
        this.stored.files[`${job.format}|${job.path}`] = entry;
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, this.concurrency) }, worker));
    this.save();
  }
}

/** Where the Engine keeps its plugin list: beside what it remembers of each sound device. */
export function catalogPath(settingsDir: string): string {
  return join(settingsDir, 'plugins.json');
}
