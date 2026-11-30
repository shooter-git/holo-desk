/**
 * The supervisor of an installed copy of HO[LO] (`holo host run`, started at sign-in by bin/holo-host):
 * it runs the current version's server and runner, starts each again if it ends, keeps their logs, and
 * answers `holo host status | stop | restart` on its control channel. One per user: a second one finds
 * the first answering and leaves. It imports only Node's own modules and its own files, so it starts
 * whatever else in a version is broken.
 */
import { fork } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Command, controlPath, type HostFile, listen, newToken, readHostFile } from './control.ts';
import { type ChildLike, type Delays, Keeper, type KeeperStatus } from './keeper.ts';
import { layout, readEnvFile, readPointer, writeAtomic } from './layout.ts';
import { RotatingLog } from './logs.ts';
import { loaderFlags } from './node-flags.ts';
import { runnerPath } from './paths.ts';

export type ChildName = 'server' | 'runner';

export interface ChildSpec {
  name: ChildName;
  script: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface SupervisorOptions {
  home: string;
  /** Start a child: forks it with this Node and the loader, unless a test gives its own. */
  start?: (spec: ChildSpec) => ChildLike;
  delays?: Delays;
  platform?: NodeJS.Platform;
  /** Called once it listens and its children are started (tests). */
  ready?: () => void;
}

export interface HostStatus {
  pid: number;
  started: number;
  version: string;
  node: string;
  home: string;
  children: KeeperStatus[];
}

/** Fork one of HO[LO]'s processes with this Node, the loader, and a channel to stop it by. */
export function forkChild(spec: ChildSpec): ChildLike {
  return fork(spec.script, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    execArgv: [...loaderFlags(), '--disable-warning=ExperimentalWarning'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
}

/** Run until stopped (`holo host stop`, a signal): resolves to the exit code. */
export async function runSupervisor(o: SupervisorOptions): Promise<number> {
  const L = layout(o.home);
  const platform = o.platform ?? process.platform;
  const say = new RotatingLog(join(L.logs, 'host.log'));
  const pointer = readPointer(L.current);
  if (!pointer || !existsSync(L.version(pointer.version))) {
    say.line(`No version to run (${L.current} names ${pointer ? pointer.version : 'none'}): reinstall HO[LO]`);
    say.close();
    return 1;
  }
  const dir = L.version(pointer.version);
  const token = newToken();
  const control = controlPath(o.home, platform);
  const started = Date.now();
  const keepers: Keeper[] = [];
  const logs: RotatingLog[] = [];
  const signals = new Map<NodeJS.Signals, () => void>();
  let finish: (code: number) => void = () => undefined;
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  const status = (): HostStatus => ({
    pid: process.pid,
    started,
    version: pointer.version,
    node: pointer.node,
    home: o.home,
    children: keepers.map((k) => k.status()),
  });
  let stopping: Promise<void> | null = null;
  const stop = (code: number) => {
    stopping ??= (async () => {
      try {
        say.line('Stopping HO[LO]');
        await Promise.all(keepers.map((k) => k.stop()));
        server?.close();
        // host.json goes only if it's still this supervisor's
        if (readHostFile(L.host)?.token === token) rmSync(L.host, { force: true });
        say.line('Stopped');
      } catch (err) {
        say.line(`While stopping: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        for (const [signal, f] of signals) process.off(signal, f);
        for (const log of logs) log.close();
        say.close();
        finish(code);
      }
    })();
    return stopping;
  };
  const handle = async (cmd: Command): Promise<unknown> => {
    if (cmd === 'status') return status();
    if (cmd === 'stop') {
      // answered first, then stopped
      setImmediate(() => void stop(0));
      return { ok: true, stopping: true };
    }
    if (stopping) return { error: 'HO[LO] is stopping' };
    if (cmd === 'restart') {
      say.line('Restarting the server and the runner');
      await Promise.all(keepers.map((k) => k.restart()));
      return { ok: true, ...status() };
    }
    return { error: 'Updates arrive with the updater' };
  };

  const server = await listen(control, token, handle);
  if (!server) {
    say.line('HO[LO] is already running for this user: this one leaves it be');
    say.close();
    return 0;
  }
  // a stop that ended an earlier supervisor by force is over (bin/holo-host reads this marker)
  rmSync(L.stopping, { force: true });
  const host: HostFile = { pid: process.pid, started, control, token, version: pointer.version, node: pointer.node };
  writeAtomic(L.host, `${JSON.stringify(host, null, 2)}\n`, 0o600);
  say.line(`HO[LO] ${pointer.version} on Node ${pointer.node}, from ${dir}`);

  // holo.env as `node --env-file` reads it (bin/holo): a variable already set in the environment wins
  const env: NodeJS.ProcessEnv = { ...readEnvFile(L.env), ...process.env, HOLO_HOME: o.home };
  const start = o.start ?? forkChild;
  const specs: ChildSpec[] = [
    { name: 'server', script: join(dir, 'apps', 'server', 'src', 'main.ts'), args: [], cwd: dir, env },
    {
      name: 'runner',
      script: join(dir, 'packages', 'cli', 'src', 'main.ts'),
      args: ['runner'],
      cwd: dir,
      env: { ...env, PATH: runnerPath(process.execPath, env, platform) },
    },
  ];
  for (const spec of specs) {
    const log = new RotatingLog(join(L.logs, `${spec.name}.log`));
    logs.push(log);
    keepers.push(
      new Keeper(spec.name, { start: () => start(spec), log, say: (line) => say.line(line), delays: o.delays }),
    );
  }
  for (const k of keepers) k.start();

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const f = () => void stop(0);
    signals.set(signal, f);
    process.once(signal, f);
  }
  o.ready?.();
  return done;
}
