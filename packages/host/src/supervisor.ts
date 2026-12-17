/**
 * The supervisor of an installed copy of HO[LO] (`holo host run`, started at sign-in by bin/holo-host):
 * it runs the current version's server and runner, starts each again if it ends, keeps their logs, keeps
 * HO[LO] up to date, and answers `holo host status | stop | restart | update | rollback` on its control
 * channel. One per user: a second one finds the first answering and leaves. It imports only Node's own
 * modules and its own files, so it starts whatever else in a version is broken.
 *
 * Updating (every 15 minutes, or `holo host update`), with the Docker updater's rules:
 *  1. the release on offer is looked at; the one running, an older one, or one that didn't start here
 *     before (unless asked by hand) changes nothing;
 *  2. its Node and bundle are downloaded, checked against the release's checksums and unpacked beside
 *     what runs; nothing waits on this;
 *  3. it's loaded once with its own Node: its supervisor, server and runner (a version that doesn't load
 *     is never switched to);
 *  4. while HO[LO] is busy (playing, recording, a bounce, the agent at work) it waits for the next look;
 *  5. the songs' database is copied;
 *  6. the new server and runner are started from here, and must answer as the new version within a few
 *     minutes: if they don't, the old ones start again and that version is skipped from then on;
 *  7. they do: `current` names the new version and `trial` the old one, and this supervisor exits 75, so
 *     bin/holo-host starts the new version's own. That one waits for its server to answer before it
 *     clears `trial` (and removes the versions nothing names any more); if it doesn't, or the new
 *     supervisor crashes, the old version is put back.
 * One update (a look, a rollback, a new version's check) at a time. The servers it checks are its own:
 * each supervisor gives its children an id their /api/health says back, so another HO[LO] answering on
 * the same port (Docker's, a checkout's) never passes for it.
 */
import { fork } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Command, controlPath, type HostFile, listen, newToken, readHostFile } from './control.ts';
import { refreshIcon } from './install/common.ts';
import { refreshPngIcons } from './install/linux.ts';
import { refreshUninstallEntry } from './install/windows.ts';
import { type ChildLike, DELAYS, type Delays, Keeper, type KeeperStatus } from './keeper.ts';
import { launchOf } from './launch.ts';
import { layout, type Pointer, readEnvFile, readPointer, writeAtomic, writePointer } from './layout.ts';
import { RotatingLog } from './logs.ts';
import { compareVersions, type Manifest, releaseBase } from './manifest.ts';
import { runnerPath } from './paths.ts';
import {
  answersAs,
  cleanup,
  copyFirst,
  fetchManifest,
  health,
  hereOf,
  preflight,
  prepare,
  readState,
  type UpdateResult,
  type UpdateState,
  withFailed,
  writeState,
} from './update.ts';
import { RESTART_CODE } from './wrappers.ts';

export type ChildName = 'server' | 'runner';

export interface ChildSpec {
  name: ChildName;
  script: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The Node it runs on, its version's loader, and the Node flags its version asks for. */
  node: string;
  loader: string;
  nodeFlags: string[];
}

export interface UpdateOptions {
  /** The first look this long after starting, then one every `every` (ms). */
  first?: number;
  every?: number;
  /** How long a version that was just started has to answer (ms; else HOLO_UPDATE_WAIT_S, 180 s). */
  wait?: number;
}

export interface SupervisorOptions {
  home: string;
  /** Start a child: forks it with its Node and loader, unless a test gives its own. */
  start?: (spec: ChildSpec) => ChildLike;
  delays?: Delays;
  platform?: NodeJS.Platform;
  /** How it keeps up to date; false: it doesn't look by itself (`holo host update` still works). */
  updates?: UpdateOptions | false;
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
  update: Pick<UpdateState, 'checked' | 'latest' | 'note' | 'previous'> & { updating: boolean };
}

/** Fork one of HO[LO]'s processes with its Node, its version's loader, and a channel to stop it by. */
export function forkChild(spec: ChildSpec): ChildLike {
  return fork(spec.script, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    execPath: spec.node,
    execArgv: ['--require', spec.loader, ...spec.nodeFlags],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
}

/** HOLO_UPDATE turns the automatic looks off with off, 0, false or no. */
export const looksOff = (value: string | undefined) => /^(off|0|false|no)$/i.test(value?.trim() ?? '');

const BUSY = 'HO[LO] is busy (a studio playing or recording, a bounce, or the agent at work on a request)';
const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Run until stopped (`holo host stop`, a signal) or handed over to a new version (75): the exit code. */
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
  const token = newToken();
  // what this supervisor's children say back in /api/health
  const id = newToken().slice(0, 16);
  const control = controlPath(o.home, platform);
  const started = Date.now();
  let keepers: Keeper[] = [];
  const logs = new Map<ChildName, RotatingLog>();
  const signals = new Map<NodeJS.Signals, () => void>();
  let timer: NodeJS.Timeout | null = null;
  let updating: Promise<UpdateResult> | null = null;
  let finish: (code: number) => void = () => undefined;
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  // holo.env as `node --env-file` reads it (bin/holo): a variable already set in the environment wins
  const env: NodeJS.ProcessEnv = { ...readEnvFile(L.env), ...process.env, HOLO_HOME: o.home, HOLO_HOST_ID: id };
  const here = hereOf(env, id);
  const dataDir = env.HOLO_DATA_DIR || L.data;
  const looks = o.updates === false || looksOff(env.HOLO_UPDATE) ? null : (o.updates ?? {});
  const waitS = Number(env.HOLO_UPDATE_WAIT_S);
  const waitMs = (o.updates || undefined)?.wait ?? (Number.isFinite(waitS) && waitS > 0 ? waitS : 180) * 1000;
  const start = o.start ?? forkChild;

  const status = (): HostStatus => {
    const s = readState(L.state);
    return {
      pid: process.pid,
      started,
      version: pointer.version,
      node: pointer.node,
      home: o.home,
      children: keepers.map((k) => k.status()),
      update: { checked: s.checked, latest: s.latest, note: s.note, previous: s.previous, updating: !!updating },
    };
  };
  /** Said in host.log, and kept as the update's last word (holo host status shows it). Never throws. */
  const note = (line: string) => {
    say.line(line);
    try {
      writeState(L.state, { note: line });
    } catch {
      // state.json can't be written now (a full disk): host.log has it
    }
    return line;
  };

  /** A version's server and runner, as its release.json says to start them. */
  const specsFor = (p: Pointer): ChildSpec[] => {
    const dir = L.version(p.version);
    const node = L.node(p.node, platform);
    const launch = launchOf(dir);
    const loader = join(dir, launch.loader);
    const [server = '', ...serverArgs] = launch.server;
    const [runner = '', ...runnerArgs] = launch.runner;
    const common = { cwd: dir, node, loader, nodeFlags: launch.node };
    return [
      { name: 'server', script: join(dir, server), args: serverArgs, env, ...common },
      {
        name: 'runner',
        script: join(dir, runner),
        args: runnerArgs,
        env: { ...env, PATH: runnerPath(node, env, platform) },
        ...common,
      },
    ];
  };
  const logFor = (name: ChildName) => {
    let log = logs.get(name);
    if (!log) {
      log = new RotatingLog(join(L.logs, `${name}.log`));
      logs.set(name, log);
    }
    return log;
  };
  /** Start a version's server and runner (never once stopping). */
  const run = (p: Pointer) => {
    if (stopping) return;
    keepers = specsFor(p).map(
      (spec) =>
        new Keeper(spec.name, {
          start: () => start(spec),
          log: logFor(spec.name),
          say: (line) => say.line(line),
          delays: o.delays,
        }),
    );
    for (const k of keepers) k.start();
  };
  const halt = () => Promise.all(keepers.map((k) => k.stop()));

  let stopping: Promise<void> | null = null;
  let exitCode = 0;
  /**
   * Stop, and exit with `code`. A stop asked for while handing over (75) still stops: the code goes to 0,
   * so bin/holo-host ends rather than starting the new version (which the next start then checks).
   */
  const stop = (code: number) => {
    if (stopping) {
      if (code === 0) exitCode = 0;
      return stopping;
    }
    exitCode = code;
    stopping = (async () => {
      try {
        if (timer) clearTimeout(timer);
        say.line(code === RESTART_CODE ? 'Handing over to the new version' : 'Stopping HO[LO]');
        await halt();
        server?.close();
        // host.json goes only if it's still this supervisor's
        if (readHostFile(L.host)?.token === token) rmSync(L.host, { force: true });
        say.line('Stopped');
      } catch (err) {
        say.line(`While stopping: ${said(err)}`);
      } finally {
        for (const [signal, f] of signals) process.off(signal, f);
        for (const log of logs.values()) log.close();
        say.close();
        finish(exitCode);
      }
    })();
    return stopping;
  };

  /**
   * Switch to `target` (steps 4 to 7 above). `rollback`: the version running now is marked as one not to
   * go back to by itself.
   */
  const switchTo = async (target: Pointer, rollback = false): Promise<UpdateResult> => {
    const busy = async () => (await health(here))?.busy === true;
    const waiting = (): UpdateResult => ({
      result: 'waiting',
      version: target.version,
      note: note(
        rollback
          ? `${BUSY}: the rollback to ${target.version} waits; run holo host rollback again once it isn't`
          : looks
            ? `${BUSY}: HO[LO] ${target.version} is ready, and starts at a look once it isn't`
            : `${BUSY}: HO[LO] ${target.version} is ready; run holo host update again once it isn't`,
      ),
    });
    if (await busy()) return waiting();
    const copy = await copyFirst(here, dataDir, env);
    if (copy) say.line(copy);
    if (await busy()) return waiting();
    if (stopping) return { result: 'failed', note: 'HO[LO] is stopping' };
    say.line(`Starting HO[LO] ${target.version}: it has ${Math.round(waitMs / 1000)} s to answer`);
    await halt();
    run(target);
    if (await answersAs(here, target.version, waitMs)) {
      if (stopping) return { result: 'failed', note: 'HO[LO] is stopping' };
      const s = readState(L.state);
      writeState(L.state, {
        trying: target.version,
        previous: pointer,
        failed: rollback ? withFailed(s, pointer.version) : s.failed.filter((v) => v !== target.version),
      });
      writePointer(L.trial, pointer);
      writePointer(L.current, target);
      const line = note(`HO[LO] ${target.version} answers: its own supervisor takes over from ${pointer.version}`);
      // handed over now (bin/holo-host starts the new version's supervisor on 75); this answer still goes
      void stop(RESTART_CODE);
      return { result: 'switching', version: target.version, note: line };
    }
    await halt();
    writeState(L.state, { failed: withFailed(readState(L.state), target.version) });
    const line = note(
      `HO[LO] ${target.version} didn't answer within ${Math.round(waitMs / 1000)} s: back on ${pointer.version}, and ${target.version} is skipped from now on (holo host update tries it again)`,
    );
    run(pointer);
    return { result: 'failed', version: target.version, note: line };
  };

  /** One look for a newer release (steps 1 to 3), then the switch. `byHand`: `holo host update`. */
  const look = async (byHand: boolean): Promise<UpdateResult> => {
    let m: Manifest;
    try {
      m = await fetchManifest(releaseBase(env));
    } catch (err) {
      return { result: 'failed', note: note(`No look at the latest release: ${said(err)}`) };
    }
    const s = writeState(L.state, { checked: new Date().toISOString(), latest: m.version });
    if (m.version === pointer.version) {
      return { result: 'up to date', version: m.version, note: `HO[LO] ${m.version} is the latest` };
    }
    if (!byHand && compareVersions(m.version, pointer.version) < 0) {
      return {
        result: 'skipped',
        version: m.version,
        note: `The latest release (${m.version}) is older than this one`,
      };
    }
    if (!byHand && s.failed.includes(m.version)) {
      return {
        result: 'skipped',
        version: m.version,
        note: `HO[LO] ${m.version} didn't start here before: waiting for a newer one (holo host update tries it again)`,
      };
    }
    if (!byHand && (await health(here))?.busy === true) {
      return { result: 'waiting', version: m.version, note: `${BUSY}: the update waits for the next look` };
    }
    let target: Pointer;
    try {
      target = await prepare(o.home, m, { platform, say: (line) => say.line(line) });
    } catch (err) {
      return {
        result: 'failed',
        version: m.version,
        note: note(`HO[LO] ${m.version} couldn't be downloaded: ${said(err)}`),
      };
    }
    const loaded = await preflight(o.home, target, env, platform);
    if (!loaded.ok) {
      if (loaded.broken) writeState(L.state, { failed: withFailed(readState(L.state), m.version) });
      return {
        result: 'failed',
        version: m.version,
        note: note(
          loaded.broken
            ? `HO[LO] ${m.version} doesn't load here, so it isn't started: ${loaded.why}`
            : `HO[LO] ${m.version} couldn't be checked this time (${loaded.why}): it's tried again at the next look`,
        ),
      };
    }
    // asked for by hand: it's no longer skipped, so a look starts it if this switch has to wait
    if (byHand) writeState(L.state, { failed: readState(L.state).failed.filter((v) => v !== m.version) });
    return switchTo(target);
  };

  /** One update at a time: one asked for meanwhile waits for the one under way. Never throws. */
  const update = async (f: () => Promise<UpdateResult>): Promise<UpdateResult> => {
    while (updating) await updating.catch(() => undefined);
    if (stopping) return { result: 'failed', note: 'HO[LO] is stopping' };
    const p = f();
    updating = p;
    try {
      return await p;
    } catch (err) {
      return { result: 'failed', note: note(`The update stopped: ${said(err)}`) };
    } finally {
      if (updating === p) updating = null;
    }
  };

  const rollback = async (): Promise<UpdateResult> => {
    const prev = readState(L.state).previous;
    if (!prev || !existsSync(L.version(prev.version)) || !existsSync(L.node(prev.node, platform))) {
      return { result: 'failed', note: 'There’s no earlier version here to go back to' };
    }
    if (prev.version === pointer.version) return { result: 'up to date', note: `HO[LO] ${prev.version} is running` };
    say.line(`Going back to HO[LO] ${prev.version}, as asked`);
    return switchTo(prev, true);
  };

  /**
   * Just switched to (on trial): this version's server must answer, or the version before is put back
   * (step 7). Run as an update, so nothing else switches meanwhile.
   */
  const confirm = async (trial: Pointer): Promise<UpdateResult> => {
    say.line(`HO[LO] ${pointer.version} is new here: waiting for its server to answer`);
    const ok = await answersAs(here, pointer.version, waitMs);
    if (stopping) return { result: 'failed', note: 'HO[LO] is stopping' };
    if (ok) {
      // said before trial goes: what holo host update waits for
      const s = writeState(L.state, { trying: null });
      note(`HO[LO] ${pointer.version} is running`);
      rmSync(L.trial, { force: true });

      const gone = await cleanup(o.home, [pointer, ...(s.previous ? [s.previous] : [])]);
      if (gone.length) say.line(`Removed what nothing needs any more: ${gone.join(', ')}`);
      return { result: 'up to date', version: pointer.version, note: `HO[LO] ${pointer.version} is running` };
    }
    writeState(L.state, { trying: null, failed: withFailed(readState(L.state), pointer.version), previous: null });
    writePointer(L.current, trial);
    rmSync(L.trial, { force: true });
    const line = note(
      `HO[LO] ${pointer.version} didn't answer within ${Math.round(waitMs / 1000)} s: going back to ${trial.version}`,
    );
    void stop(RESTART_CODE);
    return { result: 'failed', version: pointer.version, note: line };
  };

  const handle = async (cmd: Command): Promise<unknown> => {
    if (cmd === 'status') return status();
    if (cmd === 'stop') {
      // answered first, then stopped
      setImmediate(() => void stop(0));
      return { ok: true, stopping: true };
    }
    if (stopping) return { error: 'HO[LO] is stopping' };
    if (cmd === 'update') return update(() => look(true));
    if (cmd === 'rollback') return update(rollback);
    if (updating) return { error: 'HO[LO] is updating: try again once it’s done' };
    say.line('Restarting the server and the runner');
    await Promise.all(keepers.map((k) => k.restart()));
    return { ok: true, ...status() };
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
  say.line(`HO[LO] ${pointer.version} on Node ${pointer.node}, from ${L.version(pointer.version)}`);

  // the version tried last ended before its supervisor saw it running: bin/holo-host put this one back
  const before = readState(L.state);
  if (before.trying && before.trying !== pointer.version) {
    try {
      writeState(L.state, { trying: null, failed: withFailed(before, before.trying), previous: null });
    } catch {
      // can't be written now: said in host.log, and checked again at the next start
    }
    note(
      `HO[LO] ${before.trying} didn't start: back on ${pointer.version}, and ${before.trying} is skipped from now on`,
    );
  }
  run(pointer);
  // Settings > Apps' entry is the copy running (its version, put back too, and its commands): when it's this copy's
  if (platform === 'win32') refreshUninstallEntry(o.home, pointer.version);
  // and the menu's icons (the Start menu's, the apps menu's): an install keeps the ones it was given otherwise
  try {
    if (platform === 'win32') refreshIcon(o.home, pointer.version);
    else if (platform === 'linux') refreshPngIcons(o.home, pointer.version);
  } catch {
    // the ones it has stay: tried again at the next start
  }

  const trial = readPointer(L.trial);
  if (trial && trial.version !== pointer.version) {
    void update(() => confirm(trial));
  } else if (trial) {
    try {
      rmSync(L.trial, { force: true });
    } catch {
      // next start
    }
  }

  const schedule = (ms: number) => {
    if (!looks || stopping) return;
    timer = setTimeout(() => {
      timer = null;
      void update(() => look(false))
        .then((r) => {
          if (r.result !== 'up to date') say.line(r.note);
        })
        .catch(() => undefined)
        .finally(() => schedule(looks.every ?? 15 * 60_000));
    }, ms);
  };
  schedule(looks?.first ?? 2 * 60_000);

  // running a while: bin/holo-host's count of crashes in a row starts over
  const settled = setTimeout(
    () => {
      try {
        writeAtomic(L.settled, `${new Date().toISOString()}\n`);
      } catch {
        // next time
      }
    },
    (o.delays ?? DELAYS).settled,
  );
  settled.unref();

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const f = () => void stop(0);
    signals.set(signal, f);
    process.once(signal, f);
  }
  o.ready?.();
  return done;
}
