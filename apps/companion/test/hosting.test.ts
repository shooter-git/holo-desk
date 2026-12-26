/**
 * Installed plugins, for real: HO[LO] Engine's native piece, its plugin helper and HO[LO]'s own test
 * plugins (CLAP and VST3 everywhere, LV2 on Linux), built by `pnpm engine:build --test-plugins`.
 * Skipped where they aren't built; CI builds them on Windows, macOS and Linux and runs this.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { EV_BEND, EV_OFF, EV_ON } from '@holo/engine';
import type { FromCompanion } from '@holo/engine/companion';
import { EventList } from '@holo/engine/midifx';
import { newBus, newProject, newRegion, PPQ, type Track } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { loadNative, nativeName } from '../src/native.ts';
import { PluginBridge } from '../src/plugins/bridge.ts';
import { PluginCatalog } from '../src/plugins/catalog.ts';
import { Helper } from '../src/plugins/helper.ts';
import { PluginHub, type ToBridge } from '../src/plugins/hub.ts';
import { LAYOUT } from '../src/plugins/layout.ts';
import { findModules } from '../src/plugins/modules.ts';
import { RenderJobs } from '../src/plugins/render-job.ts';

const here = fileURLToPath(new URL('..', import.meta.url));
const target = `${process.platform}-${process.arch}`;
const addon = join(here, 'native', 'build', nativeName());
const helperExe = join(here, 'native', 'build', `holo-plugins-${target}${process.platform === 'win32' ? '.exe' : ''}`);
const plugins = join(here, 'native', 'build', 'test-plugins', target);
const built = existsSync(addon) && existsSync(helperExe) && existsSync(plugins);

const RATE = 48000;
const BLOCK = 128;

/** The test synth's sine for a key, from the note's start, `gain` loud, `detune` cents. */
function sine(key: number, frames: number, gain = 0.5, detune = 0): Float32Array {
  const out = new Float32Array(frames);
  const f = 440 * 2 ** ((key - 69) / 12) * 2 ** (detune / 1200);
  let phase = 0;
  for (let i = 0; i < frames; i++) {
    out[i] = Math.sin(phase) * gain;
    phase += (2 * Math.PI * f) / RATE;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
  }
  return out;
}

function maxDiff(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) d = Math.max(d, Math.abs((a[i] as number) - (b[i] as number)));
  return d;
}

const TRANSPORT = {
  playing: false,
  recording: false,
  frame: 0,
  tempo: 120,
  ppq: 0,
  barPpq: 0,
  num: 4,
  den: 4,
  cycle: false,
  cycleStart: 0,
  cycleEnd: 0,
};

/**
 * How long a test waits for a helper's block: these tests are of what plugins play, not how fast, and
 * a machine running every test at once can be slow (the round trip is timed by its own test).
 */
const TEST_BUDGET_US = 1e6;

describe.skipIf(!built)('installed plugins (native)', () => {
  const native = built ? loadNative(addon) : (null as never);
  const testBridge = () => {
    const b = new PluginBridge(native, () => {});
    b.budgetUs = TEST_BUDGET_US;
    return b;
  };
  const helpers: Helper[] = [];
  afterAll(async () => {
    // (each goes within a second or two; all together)
    await Promise.all(helpers.map((h) => h.quit()));
  }, 30000);

  async function start(slots = 1, env?: NodeJS.ProcessEnv): Promise<Helper> {
    const h = await Helper.start({ exe: helperExe, slots, env: env ? { ...process.env, ...env } : undefined });
    helpers.push(h);
    return h;
  }

  /** Plays `blocks` blocks of an instrument with these events in the first, and returns the left channel. */
  function play(bridge: PluginBridge, key: string, blocks: number, first: [number, number, number, number][]) {
    const left = new Float32Array(blocks * BLOCK);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const ev = new EventList();
    for (let b = 0; b < blocks; b++) {
      ev.clear();
      if (b === 0) for (const [off, kind, a, v] of first) ev.push(off, kind, a, v);
      bridge.setTransport({ ...TRANSPORT, frame: b * BLOCK });
      l.fill(0);
      r.fill(0);
      expect(bridge.start(key, BLOCK, ev, 0, null, null, b === 0)).toBe(true);
      expect(bridge.finish(key, [l, r], BLOCK, true)).toBe(true);
      left.set(l, b * BLOCK);
    }
    return left;
  }

  it('lays the shared memory out as the helper does', () => {
    const real = JSON.parse(execFileSync(helperExe, ['layout'], { encoding: 'utf8' }));
    for (const [k, v] of Object.entries(LAYOUT)) expect([k, real[k]]).toEqual([k, v]);
  });

  it('scans the test plugins: CLAP and VST3, with their ports and windows', () => {
    const clap = execFileSync(helperExe, ['scan', '--format', 'clap', '--path', join(plugins, 'holo-test.clap')], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const found = clap.filter((m) => m.plugin).map((m) => m.plugin);
    expect(found.map((p) => p.uid)).toEqual([
      'org.holo-desk.test.synth',
      'org.holo-desk.test.fx',
      'org.holo-desk.test.caps',
    ]);
    expect(found[0]).toMatchObject({
      kind: 'instrument',
      caps: { midiIn: true, outs: [{ channels: 2 }, { channels: 2 }] },
    });
    expect(found[1]).toMatchObject({ kind: 'effect', caps: { ins: [{ channels: 2 }, { channels: 2 }] } });
    const vst3 = execFileSync(helperExe, ['scan', '--format', 'vst3', '--path', join(plugins, 'holo-test.vst3')], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((m) => m.plugin)
      .map((m) => m.plugin);
    expect(vst3.map((p) => p.name)).toEqual(['HO[LO] Test Synth', 'HO[LO] Test FX']);
    expect(vst3[0]).toMatchObject({ kind: 'instrument', caps: { midiIn: true } });
  });

  it('a plugin that crashes while it is scanned ends only its scanner', () => {
    let failed = false;
    try {
      execFileSync(helperExe, ['scan', '--format', 'clap', '--path', join(plugins, 'holo-test-crash.clap')], {
        env: { ...process.env, HOLO_TEST_CRASH: 'scan' },
        stdio: 'pipe',
      });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });

  for (const format of ['clap', 'vst3'] as const) {
    const path = () => join(plugins, format === 'clap' ? 'holo-test.clap' : 'holo-test.vst3');
    const uid = format === 'clap' ? 'org.holo-desk.test.synth' : '484F4C4F5445535453594E5448000001';

    it(`${format}: a note plays the plugin's own sound, in the block it's played in`, async () => {
      const h = await start();
      const loaded = await h.call('load', { slot: 0, format, path: path(), uid, rate: RATE, block: BLOCK });
      expect(loaded.plugin.name).toBe('HO[LO] Test Synth');
      const bridge = testBridge();
      bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
      const left = play(bridge, 'k', 8, [[0, EV_ON, 69, 100]]);
      expect(maxDiff(left, sine(69, left.length))).toBeLessThan(2e-6);
      bridge.detach('k');
    });

    it(`${format}: its state comes back whole in a fresh instance`, async () => {
      const h = await start();
      await h.call('load', { slot: 0, format, path: path(), uid, rate: RATE, block: BLOCK });
      const { params } = await h.call('params', { slot: 0 });
      const preset = params.find((p: { name: string }) => p.name === 'Preset');
      // the third preset: gain 0.5, detune +50 cents
      await h.call('param-set', { slot: 0, index: preset.index, value: 2 / 3 });
      const bridge = testBridge();
      bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
      play(bridge, 'k', 2, []);
      const { state } = await h.call('state-get', { slot: 0 });
      bridge.detach('k');
      const h2 = await start();
      await h2.call('load', { slot: 0, format, path: path(), uid, rate: RATE, block: BLOCK });
      await h2.call('state-set', { slot: 0, state });
      const b2 = testBridge();
      b2.attach({ type: 'hostedAttach', key: 'k', shm: h2.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
      const left = play(b2, 'k', 4, [[0, EV_ON, 60, 100]]);
      expect(maxDiff(left, sine(60, left.length, 0.5, 50))).toBeLessThan(2e-6);
      b2.detach('k');
    });
  }

  it('vst3: pitch bend moves the parameter the plugin maps it to', async () => {
    const h = await start();
    await h.call('load', {
      slot: 0,
      format: 'vst3',
      path: join(plugins, 'holo-test.vst3'),
      uid: '484F4C4F5445535453594E5448000001',
      rate: RATE,
      block: BLOCK,
    });
    const bridge = testBridge();
    bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
    // full bend up: Detune +100 cents (the test synth maps pitch bend there)
    const left = play(bridge, 'k', 4, [
      [0, EV_BEND, 8191, 0],
      [0, EV_ON, 69, 100],
    ]);
    expect(maxDiff(left, sine(69, left.length, 0.5, (8191 / 8192) * 100))).toBeLessThan(1e-4);
    bridge.detach('k');
  });

  it('a note off ends the note', async () => {
    const h = await start();
    await h.call('load', {
      slot: 0,
      format: 'clap',
      path: join(plugins, 'holo-test.clap'),
      uid: 'org.holo-desk.test.synth',
      rate: RATE,
      block: BLOCK,
    });
    const bridge = testBridge();
    bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
    const left = play(bridge, 'k', 2, [
      [0, EV_ON, 69, 100],
      [64, EV_OFF, 69, 0],
    ]);
    expect(Math.max(...left.subarray(65).map(Math.abs))).toBe(0);
    bridge.detach('k');
  });

  it.skipIf(process.platform !== 'linux')(
    'plays its first block however late its audio thread gets going',
    async () => {
      // (a busy computer's: the thread is held up as it asks for its priority, before it waits for blocks)
      const dir = mkdtempSync(join(tmpdir(), 'holo-late-'));
      writeFileSync(
        join(dir, 'late.c'),
        `#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <unistd.h>
int pthread_setschedparam(pthread_t t, int policy, const struct sched_param *p) {
  usleep(300000);
  int (*real)(pthread_t, int, const struct sched_param *) = dlsym(RTLD_NEXT, "pthread_setschedparam");
  return real ? real(t, policy, p) : 0;
}
`,
      );
      const late = join(dir, 'late.so');
      execFileSync('cc', ['-shared', '-fPIC', '-o', late, join(dir, 'late.c'), '-ldl']);
      const h = await start(1, { LD_PRELOAD: late });
      await h.call('load', {
        slot: 0,
        format: 'clap',
        path: join(plugins, 'holo-test.clap'),
        uid: 'org.holo-desk.test.synth',
        rate: RATE,
        block: BLOCK,
      });
      const bridge = testBridge();
      bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
      const left = play(bridge, 'k', 2, [[0, EV_ON, 69, 100]]);
      expect(Math.max(...left.map(Math.abs))).toBeGreaterThan(0.1);
      bridge.detach('k');
    },
  );

  it.skipIf(process.platform !== 'linux')('lv2: a note plays the plugin', async () => {
    // (the system's lilv can't read a bundle whose path has a space in it: a copy where there's none)
    const dir = mkdtempSync(join(tmpdir(), 'holo-lv2-'));
    cpSync(join(plugins, 'holo-test.lv2'), join(dir, 'holo-test.lv2'), { recursive: true });
    const h = await start();
    try {
      await h.call('load', {
        slot: 0,
        format: 'lv2',
        path: join(dir, 'holo-test.lv2'),
        uid: 'urn:holo-desk:test:synth',
        rate: RATE,
        block: BLOCK,
      });
    } catch (err) {
      // no lilv on this computer: LV2 isn't offered, which is what the helper says
      expect(String(err)).toMatch(/lilv/);
      return;
    }
    const bridge = testBridge();
    bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
    const left = play(bridge, 'k', 4, [[0, EV_ON, 69, 100]]);
    expect(maxDiff(left, sine(69, left.length))).toBeLessThan(2e-6);
    bridge.detach('k');
  });

  it("opens a plugin's window, takes clicks in it, follows its resize, and shows it", async () => {
    const h = await start();
    const hello = await h.call('hello');
    if (!hello.windows) return; // no display here (CI gives Linux a virtual one)
    await h.call('load', {
      slot: 0,
      format: 'clap',
      path: join(plugins, 'holo-test.clap'),
      uid: 'org.holo-desk.test.synth',
      rate: RATE,
      block: BLOCK,
    });
    await h.call('editor-open', { slot: 0, title: 'Test' });
    const settle = () => new Promise((r) => setTimeout(r, 300));
    await settle();
    const first = await h.call('look', { slot: 0 });
    expect([first.width, first.height]).toEqual([320, 200]);
    expect(Buffer.from(first.jpeg, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    // the second preset button, clicked as the agent clicks: the plugin's own state moves
    await h.call('input', { slot: 0, kind: 'down', x: 110, y: 40, button: 0 });
    await h.call('input', { slot: 0, kind: 'up', x: 110, y: 40, button: 0 });
    let preset = 0;
    for (let i = 0; i < 40 && preset === 0; i++) {
      await settle();
      const { params } = await h.call('params', { slot: 0 });
      preset = params.find((p: { name: string }) => p.name === 'Preset').value;
    }
    expect(preset).toBeCloseTo(1 / 3, 5);
    // "Load", clicked whole (as the agent's clicks go): the plugin asks for a bigger window (as an
    // instrument does when a patch opens), and gets it
    const clicked = await h.call('input', { slot: 0, kind: 'click', x: 60, y: 110, button: 0, clicks: 1 });
    expect(typeof clicked.front).toBe('boolean');
    let size = [0, 0];
    for (let i = 0; i < 40 && size[0] !== 480; i++) {
      await settle();
      const look = await h.call('look', { slot: 0 });
      size = [look.width, look.height];
    }
    expect(size).toEqual([480, 300]);
    await h.call('editor-close', { slot: 0 });
  });

  it.skipIf(process.platform !== 'darwin')(
    "au: Apple's own units are found, an effect passes sound, an instrument plays",
    async () => {
      const lines = execFileSync(helperExe, ['scan', '--format', 'au', '--path', '*'], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .filter((m) => m.plugin)
        .map((m) => m.plugin);
      expect(lines.some((p) => p.uid === 'aufx:dely:appl')).toBe(true);
      expect(lines.some((p) => p.uid === 'aumu:dls :appl')).toBe(true);
      const h = await start();
      await h.call('load', { slot: 0, format: 'au', path: '*', uid: 'aumu:dls :appl', rate: RATE, block: BLOCK });
      const bridge = testBridge();
      bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
      const left = play(bridge, 'k', 64, [[0, EV_ON, 60, 120]]);
      expect(Math.max(...left.map(Math.abs))).toBeGreaterThan(1e-3);
      bridge.detach('k');
    },
  );

  /** A hub with the test plugins in its catalog, a bridge it places them through, and what it posts. */
  async function hubWith(env: NodeJS.ProcessEnv = {}) {
    const catalog = new PluginCatalog({
      exe: helperExe,
      file: null,
      formats: () => [{ format: 'clap', ext: '.clap', dirs: [plugins] }],
    });
    await catalog.scan();
    const posted: FromCompanion[] = [];
    let bridge: PluginBridge | null = null;
    const toBridge = (m: ToBridge) => {
      if (!bridge) return;
      if (m.type === 'hostedAttach') bridge.attach(m);
      else if (m.type === 'hostedDetach') bridge.detach(m.key);
      else if (m.type === 'hostedHelperGone') bridge.helperGone(m.shm);
      else bridge.setLatency(m.key, m.latency);
    };
    const hub = new PluginHub({
      exe: helperExe,
      catalog,
      host: { id: 'hst_test', name: 'Test', platform: process.platform },
      post: (m) => posted.push(m),
      toBridge,
      log: () => {},
      saveAfterMs: 100,
      env: { ...process.env, ...env },
    });
    bridge = new PluginBridge(native, (m) => hub.fromBridge(m));
    bridge.budgetUs = TEST_BUDGET_US;
    const until = async (pred: () => boolean, ms = 15000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error('waited too long');
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    const statuses = (key: string) =>
      posted.filter(
        (m): m is Extract<FromCompanion, { type: 'hostedStatus' }> => m.type === 'hostedStatus' && m.key === key,
      );
    const last = (key: string) => statuses(key).at(-1);
    const blocks = async (key: string, n: number) => {
      const l = new Float32Array(BLOCK);
      const r = new Float32Array(BLOCK);
      const ev = new EventList();
      for (let i = 0; i < n; i++) {
        bridge?.setTransport({ ...TRANSPORT, frame: i * BLOCK });
        if (bridge?.start(key, BLOCK, ev, 0, null, null, false)) bridge.finish(key, [l, r], BLOCK, true);
        await new Promise((res) => setTimeout(res, 2));
      }
    };
    /** Blocks played all along, as HO[LO] Engine plays them while a studio is open. */
    const playing = (key: string) => {
      const l = new Float32Array(BLOCK);
      const r = new Float32Array(BLOCK);
      const ev = new EventList();
      const timer = setInterval(() => {
        const b = bridge;
        if (b?.start(key, BLOCK, ev, 0, null, null, false)) b.finish(key, [l, r], BLOCK, true);
      }, 3);
      return () => clearInterval(timer);
    };
    return { hub, posted, until, last, statuses, blocks, playing, bridge: () => bridge as PluginBridge };
  }

  const SYNTH = {
    key: 't:trk_a',
    format: 'clap',
    uid: 'org.holo-desk.test.synth',
    name: 'HO[LO] Test Synth',
    vendor: 'HO[LO] Desk',
    kind: 'instrument',
  };

  it("the hub keeps a plugin's sound with the song, and an undo gives it back the sound before", async () => {
    const { hub, posted, until, last, playing } = await hubWith();
    let stop = () => {};
    try {
      hub.sync([SYNTH]);
      await until(() => last(SYNTH.key)?.status === 'ready');
      stop = playing(SYNTH.key);
      const params = last(SYNTH.key)?.params ?? [];
      const preset = params.find((p) => p.name === 'Preset');
      expect(preset).toBeTruthy();
      // a hand moves Preset: the plugin's state changes, and is sent to be kept
      await hub.command(1, SYNTH.key, 'set', { index: preset?.index, value: 2 / 3 });
      await until(() => posted.some((m) => m.type === 'hostedState'));
      const kept = posted.find((m) => m.type === 'hostedState') as Extract<FromCompanion, { type: 'hostedState' }>;
      expect(kept.state.length).toBeGreaterThan(0);
      // then the song's state is that one, and a later edit's: undone, the plugin takes the one before
      const first = new Uint8Array(kept.state);
      await hub.command(2, SYNTH.key, 'set', { index: preset?.index, value: 0 });
      await until(() => posted.filter((m) => m.type === 'hostedState').length >= 2);
      hub.sync([{ ...SYNTH, state: first, sha256: kept.sha256 }]);
      await until(() => {
        const p = last(SYNTH.key)?.params?.find((x) => x.name === 'Preset');
        return !!p && Math.abs(p.value - 2 / 3) < 1e-6;
      });
    } finally {
      stop();
      await hub.close();
    }
  }, 30000);

  it('the hub tells a studio that comes back how the plugins it kept are', async () => {
    const { hub, posted, until, last } = await hubWith();
    try {
      hub.sync([SYNTH]);
      await until(() => last(SYNTH.key)?.status === 'ready');
      // the studio reloads: its plugins are kept, and the song's are asked for again
      hub.studioGone();
      hub.studioBack();
      posted.length = 0;
      hub.sync([SYNTH]);
      // all of it, as when it loaded: its parameters, and that it has a window of its own
      await until(() => last(SYNTH.key)?.status === 'ready');
      expect(last(SYNTH.key)?.params?.some((p) => p.name === 'Preset')).toBe(true);
      expect(last(SYNTH.key)?.editor).toBe(true);
    } finally {
      await hub.close();
    }
  }, 30000);

  it('the hub brings a plugin that crashed back once, by itself, and waits for Restart after a second', async () => {
    const crash = { ...SYNTH, key: 't:crash', uid: 'org.holo-desk.test.crash', name: 'HO[LO] Test Crash' };
    const { hub, until, last, statuses, blocks } = await hubWith({
      HOLO_TEST_CRASH: 'process',
      HOLO_TEST_CRASH_AFTER: '20',
    });
    try {
      hub.sync([crash]);
      await until(() => last(crash.key)?.status === 'ready');
      await blocks(crash.key, 40);
      await until(() => statuses(crash.key).some((m) => m.status === 'crashed'));
      await until(() => statuses(crash.key).some((m) => m.restarted));
      expect(last(crash.key)?.status).toBe('ready');
      // again within the minute: it stays down until Restart
      await blocks(crash.key, 40);
      await until(() => statuses(crash.key).filter((m) => m.status === 'crashed').length >= 2);
      await new Promise((r) => setTimeout(r, 500));
      expect(last(crash.key)?.status).toBe('crashed');
      expect(last(crash.key)?.error).toMatch(/Restart/);
    } finally {
      await hub.close();
    }
  }, 30000);

  it("renders a song through its installed plugin offline, on a thread of its own: the plugin's own sound", async () => {
    const catalog = new PluginCatalog({
      exe: helperExe,
      file: null,
      formats: () => [{ format: 'clap', ext: '.clap', dirs: [plugins] }],
    });
    await catalog.scan();
    const posted: FromCompanion[] = [];
    const jobs = new RenderJobs({
      addon,
      exe: helperExe,
      catalog,
      host: { id: 'hst_test', name: 'Test', platform: process.platform },
      thread: (workerData) =>
        new Worker(new URL('../src/plugins/render-job-thread.ts', import.meta.url), { workerData }),
      post: (m) => {
        posted.push(m);
        if (process.env.DEBUG_RENDER) console.log('posted', JSON.stringify(m).slice(0, 200));
      },
      log: (l) => process.env.DEBUG_RENDER && console.log(l),
    });
    // (MIDI open on this thread, as the render thread has it: a render's thread ending leaves it open)
    native.midiOpen();
    const song = newProject('Render');
    song.buses = [];
    song.master.inserts = [];
    const track = song.tracks[0] as Track;
    track.channel.sends = [];
    track.instrument = {
      type: 'plugin',
      plugin: {
        format: 'clap',
        uid: SYNTH.uid,
        name: SYNTH.name,
        vendor: SYNTH.vendor,
        version: '1.0.0',
        kind: 'instrument',
      },
      host: 'hst_test',
      hostName: 'Test',
    };
    const region = newRegion(0, PPQ * 4);
    region.notes.push({ t: 0, d: PPQ, p: 69, v: 100 });
    track.regions.push(region);
    try {
      jobs.start({
        type: 'render',
        id: 'r1',
        project: song,
        instances: [{ ...SYNTH, key: `t:${track.id}` }],
        from: 0,
        to: PPQ * 4,
        tail: 0,
        finish: false,
        loop: false,
      });
      const end = Date.now() + 60000;
      let done: Extract<FromCompanion, { type: 'renderDone' }> | undefined;
      while (!done && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 50));
        done = posted.find(
          (m): m is Extract<FromCompanion, { type: 'renderDone' }> => m.type === 'renderDone' && m.id === 'r1',
        );
      }
      expect(done?.error).toBeUndefined();
      const left = done?.channels?.[0] as Float32Array;
      expect(done?.sampleRate).toBe(RATE);
      expect(left.length).toBeGreaterThanOrEqual(RATE * 2 - BLOCK);
      // the plugin's sine, as loud as the mixer makes it, while the note is held (half a second)
      const want = sine(69, RATE * 0.4);
      let peak = 0;
      for (let i = 1; i < want.length; i++) if (Math.abs(want[i] as number) > Math.abs(want[peak] as number)) peak = i;
      const g = (left[peak] as number) / (want[peak] as number);
      expect(g).toBeGreaterThan(0.2);
      expect(
        maxDiff(
          left.subarray(0, want.length),
          want.map((x) => x * g),
        ),
      ).toBeLessThan(1e-4);
      // and nothing once it's let go of and rung out
      expect(Math.max(...left.subarray(RATE, RATE * 2 - BLOCK).map(Math.abs))).toBeLessThan(1e-6);
      // its thread gone, what another thread opened is still open
      await new Promise((r) => setTimeout(r, 1500));
      expect(() => native.midiScan()).not.toThrow();
      // its second pair (half of the first) into a bus of its own: the mix is half as loud again
      const bus = newBus('Aux');
      bus.channel.inserts = [];
      song.buses = [bus];
      if (track.instrument.type === 'plugin') track.instrument.outputs = [{ pair: 1, bus: bus.id }];
      jobs.start({
        type: 'render',
        id: 'r2',
        project: song,
        instances: [{ ...SYNTH, key: `t:${track.id}`, outs: 2 }],
        from: 0,
        to: PPQ * 4,
        tail: 0,
        finish: false,
        loop: false,
      });
      const end2 = Date.now() + 60000;
      let both: Extract<FromCompanion, { type: 'renderDone' }> | undefined;
      while (!both && Date.now() < end2) {
        await new Promise((r) => setTimeout(r, 50));
        both = posted.find(
          (m): m is Extract<FromCompanion, { type: 'renderDone' }> => m.type === 'renderDone' && m.id === 'r2',
        );
      }
      expect(both?.error).toBeUndefined();
      const mixed = both?.channels?.[0] as Float32Array;
      expect(
        maxDiff(
          mixed.subarray(0, want.length),
          want.map((x) => x * g * 1.5),
        ),
      ).toBeLessThan(1e-4);
      // a freeze of it: that bus muted and tapped, its second pair comes back apart, in the same pass
      bus.channel.mute = true;
      jobs.start({
        type: 'render',
        id: 'r3',
        project: song,
        instances: [{ ...SYNTH, key: `t:${track.id}`, outs: 2 }],
        from: 0,
        to: PPQ * 4,
        tail: 0,
        finish: false,
        loop: false,
        taps: [bus.id],
      });
      const end3 = Date.now() + 60000;
      let apart: Extract<FromCompanion, { type: 'renderDone' }> | undefined;
      while (!apart && Date.now() < end3) {
        await new Promise((r) => setTimeout(r, 50));
        apart = posted.find(
          (m): m is Extract<FromCompanion, { type: 'renderDone' }> => m.type === 'renderDone' && m.id === 'r3',
        );
      }
      expect(apart?.error).toBeUndefined();
      const first = apart?.channels?.[0] as Float32Array;
      expect(
        maxDiff(
          first.subarray(0, want.length),
          want.map((x) => x * g),
        ),
      ).toBeLessThan(1e-4);
      const second = apart?.taps?.[bus.id]?.[0] as Float32Array;
      expect(second.length).toBe(first.length);
      expect(
        maxDiff(
          second.subarray(0, want.length),
          want.map((x) => x * g * 0.5),
        ),
      ).toBeLessThan(1e-4);
    } finally {
      await jobs.close();
      native.midiClose();
    }
  }, 60000);

  it('takes a format module from its module.json, and plays its plugins through it; refuses one it can’t use', async () => {
    const root = mkdtempSync(join(tmpdir(), 'holo-addons-'));
    const module = (name: string, m: Record<string, unknown>) => {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, 'module.json'), JSON.stringify(m));
    };
    // (the helper itself, as a module hosting the test plugins under a format of its own)
    const good = {
      name: 'HO[LO] Test Format',
      protocol: 1,
      exe: helperExe,
      args: ['--as', 'holotest=clap'],
      ext: ['.clap'],
      folders: [plugins],
    };
    module('a-good', { format: 'holotest', ...good });
    module('b-newer', { ...good, format: 'newer', protocol: 2 });
    module('c-taken', { ...good, format: 'clap' });
    module('d-nothing', { ...good, format: 'gone', exe: 'not-there' });
    const said: string[] = [];
    const found = findModules([root], ['clap', 'vst3'], (l) => said.push(l));
    expect(found.map((m) => m.format)).toEqual(['holotest']);
    expect(said.join('\n')).toMatch(/b-newer isn’t used: it speaks the helper protocol 2/);
    expect(said.join('\n')).toMatch(/c-taken isn’t used: clap is hosted already/);
    expect(said.join('\n')).toMatch(/d-nothing isn’t used: its program "not-there" isn't there/);
    const catalog = new PluginCatalog({ exe: helperExe, file: null, formats: () => found });
    await catalog.scan();
    const synth = catalog.plugins().find((p) => p.uid === SYNTH.uid);
    expect(synth?.format).toBe('holotest');
    const posted: FromCompanion[] = [];
    let bridge: PluginBridge | null = null;
    const hub = new PluginHub({
      exe: helperExe,
      catalog,
      host: { id: 'hst_test', name: 'Test', platform: process.platform },
      post: (m) => posted.push(m),
      toBridge: (m) => {
        if (m.type === 'hostedAttach') bridge?.attach(m);
      },
      log: () => {},
    });
    bridge = new PluginBridge(native, () => {});
    bridge.budgetUs = TEST_BUDGET_US;
    try {
      hub.sync([{ ...SYNTH, format: 'holotest' }]);
      const end = Date.now() + 15000;
      while (!posted.some((m) => m.type === 'hostedStatus' && m.status === 'ready') && Date.now() < end)
        await new Promise((r) => setTimeout(r, 25));
      expect(JSON.stringify(posted.filter((m) => m.type === 'hostedStatus').at(-1))).toMatch(/"ready"/);
      const left = play(bridge, SYNTH.key, 8, [[0, EV_ON, 69, 100]]);
      expect(maxDiff(left, sine(69, left.length))).toBeLessThan(2e-6);
    } finally {
      await hub.close();
    }
  }, 30000);

  it('times the round trip of a block', async () => {
    const h = await start();
    await h.call('load', {
      slot: 0,
      format: 'clap',
      path: join(plugins, 'holo-test.clap'),
      uid: 'org.holo-desk.test.synth',
      rate: RATE,
      block: BLOCK,
    });
    const bridge = testBridge();
    bridge.attach({ type: 'hostedAttach', key: 'k', shm: h.shm, slots: 1, slot: 0, ins: 0, outs: 2, latency: 0 });
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const ev = new EventList();
    const times: number[] = [];
    for (let b = 0; b < 2000; b++) {
      const t0 = performance.now();
      bridge.start('k', BLOCK, ev, 0, null, null, false);
      bridge.finish('k', [l, r], BLOCK, true);
      times.push((performance.now() - t0) * 1000);
    }
    times.sort((a, b) => a - b);
    const p50 = times[1000] as number;
    const p99 = times[1980] as number;
    console.log(`plugin round trip: median ${p50.toFixed(1)} µs, 99th percentile ${p99.toFixed(1)} µs`);
    // generous: a shared CI machine (the target on a quiet one is under 50 µs at the 99th percentile)
    expect(p50).toBeLessThan(1000);
    bridge.detach('k');
  });
});
