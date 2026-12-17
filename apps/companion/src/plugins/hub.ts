/**
 * HO[LO] Engine's installed plugins, on its main thread: which instances the song wants here (the
 * studio says, by key), which helper process each runs in, their state, their windows, and what
 * happens when one crashes or hangs.
 *
 * - **Placing.** By default each plugin runs in a helper of its own (a crash takes one plugin with
 *   it); `vendor` puts a vendor's together, `together` all of them in one. No setting adds a buffer.
 * - **State.** A plugin's saved state is applied once when it loads (and again when the song's
 *   changes: an undo); parameters its state leaves out are set again after. When the plugin says its
 *   state changed (an edit in its window, a sound picked), it's read 2 s after the last change and
 *   sent to the studio to keep with the song.
 * - **Crashing.** A helper that ends by itself, or that the render thread finds hung, is a crash: its
 *   plugins go silent, and come back once by themselves with their newest state; a second crash within
 *   a minute waits for Restart.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  CatalogEntry,
  FromCompanion,
  HostedInstanceSpec,
  HostedOp,
  HostedParam,
  PluginHostInfo,
} from '@holo/engine/companion';
import type { BridgeReport, HostedAttach } from './bridge.ts';
import type { CatalogPlugin, PluginCatalog } from './catalog.ts';
import { type Answer, Helper } from './helper.ts';
import { HP } from './layout.ts';

export type Isolation = 'each' | 'vendor' | 'together';

/** What the hub tells the render thread. */
export type ToBridge =
  | HostedAttach
  | { type: 'hostedDetach'; key: string }
  | { type: 'hostedHelperGone'; shm: string }
  | { type: 'hostedLatency'; key: string; latency: number };

interface Instance {
  spec: HostedInstanceSpec;
  entry: CatalogPlugin | null;
  helper: Helper | null;
  slot: number;
  status: 'loading' | 'ready' | 'crashed' | 'missing' | 'error';
  /** The state it has now, as last read or applied, and its sha256. */
  state: Uint8Array | null;
  sha: string;
  crashes: number[];
  saveTimer: NodeJS.Timeout | null;
  edits: number[];
  editTimer: NodeJS.Timeout | null;
  latency: number;
  /** A load or restart under way (the next waits for it). */
  busy: Promise<void> | null;
  gone: boolean;
  /** Whether it has a window of its own, and whether that's open (told again to a studio that comes back). */
  editor?: boolean;
  window?: boolean;
}

export interface HubOptions {
  exe: string;
  catalog: PluginCatalog;
  host: PluginHostInfo;
  post: (msg: FromCompanion, transfer?: ArrayBuffer[]) => void;
  toBridge: (msg: ToBridge) => void;
  log: (line: string) => void;
  isolation?: Isolation;
  /** Where windows' places are remembered (null: this run only). */
  settingsDir?: string | null;
  /** Plugins this computer can open windows for (a display, a desktop). */
  windows?: boolean;
  formats?: string[];
  env?: NodeJS.ProcessEnv;
  /** How long a plugin's state settles before it's read and kept, ms. */
  saveAfterMs?: number;
  /**
   * A render's plugins (render-job.ts): loaded for rendering offline, and nothing they change is
   * kept (their state is the song's, as it was given).
   */
  offline?: boolean;
}

const GROUP_SLOTS = 16;

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** This computer as a plugin host: an id kept in the Engine's settings folder, and its name. */
export function hostInfo(settingsDir: string | null, name?: string): PluginHostInfo {
  const file = settingsDir ? join(settingsDir, 'host.json') : null;
  let id = '';
  let kept = '';
  if (file && existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof j.id === 'string' && /^hst_[a-z0-9]{8,}$/.test(j.id)) id = j.id;
      if (typeof j.name === 'string') kept = j.name;
    } catch {
      // made again below
    }
  }
  if (!id) id = `hst_${randomBytes(8).toString('hex')}`;
  const chosen = name || kept || hostname();
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ id, name: name || kept || '' }, null, 2)}\n`);
  }
  return { id, name: chosen, platform: process.platform };
}

/** A catalog entry as the studio sees it: never where it is on this computer. */
export function publicEntry(p: CatalogPlugin): CatalogEntry {
  return {
    format: p.format,
    uid: p.uid,
    name: p.name,
    vendor: p.vendor,
    version: p.version,
    kind: p.kind,
    ...(p.category ? { category: p.category } : {}),
    caps: p.caps,
  };
}

function channels(buses: { channels: number }[] | undefined): number {
  return (buses ?? []).reduce((a, b) => a + Math.max(0, b.channels), 0);
}

export class PluginHub {
  private readonly o: HubOptions;
  private readonly instances = new Map<string, Instance>();
  private readonly helpers = new Map<string, Helper>();
  private readonly frames = new Map<string, { x: number; y: number; pin?: boolean }>();
  rate = 48000;
  isolation: Isolation;
  private closing = false;

  constructor(o: HubOptions) {
    this.o = o;
    this.isolation = o.isolation ?? 'each';
    const f = this.framesFile();
    if (f && existsSync(f)) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(readFileSync(f, 'utf8'))))
          this.frames.set(k, v as { x: number; y: number; pin?: boolean });
      } catch {
        // forgotten
      }
    }
  }

  private framesFile(): string | null {
    return this.o.settingsDir ? join(this.o.settingsDir, 'plugin-windows.json') : null;
  }

  // ---- the catalog ----

  catalogMessage(): FromCompanion {
    const c = this.o.catalog;
    return {
      type: 'catalog',
      host: this.o.host,
      plugins: c.plugins().map(publicEntry),
      blocked: c.blocked().map((b) => ({
        format: b.format,
        file: b.path.split(/[\\/]/).pop() ?? b.path,
        reason: b.reason,
        when: b.when,
      })),
      scanning: c.scanning,
      formats: this.o.formats ?? [],
      windows: this.o.windows ?? false,
      folders: c.added(),
    };
  }

  async scan(opts: { all?: boolean; retry?: string[] } = {}): Promise<void> {
    const c = this.o.catalog;
    const was = c.scanning;
    const going = c.scan({ ...opts, retry: opts.retry ? this.retryPaths(opts.retry) : undefined });
    if (!was) this.o.post(this.catalogMessage());
    await going;
    this.o.post(this.catalogMessage());
    // plugins that were missing may be here now
    for (const inst of this.instances.values()) if (inst.status === 'missing') void this.load(inst);
  }

  /** Files set aside, named by the studio by their file name only. */
  private retryPaths(files: string[]): string[] {
    const blocked = this.o.catalog.blocked();
    return blocked
      .filter((b) => files.includes(b.path.split(/[\\/]/).pop() ?? '') || files.includes(b.path))
      .map((b) => b.path);
  }

  setFolders(format: string, dirs: string[]): void {
    this.o.catalog.setFolders(format, dirs);
    void this.scan();
  }

  // ---- what the song wants ----

  /** The instances the song plays here: loaded, kept or let go of to match. */
  sync(specs: HostedInstanceSpec[]): void {
    const keys = new Set(specs.map((s) => s.key));
    for (const [key, inst] of [...this.instances]) if (!keys.has(key)) void this.drop(inst);
    for (const spec of specs) {
      const inst = this.instances.get(spec.key);
      if (!inst) {
        const fresh: Instance = {
          spec,
          entry: null,
          helper: null,
          slot: -1,
          status: 'loading',
          state: spec.state ?? null,
          // (a state is the plugin's once its bytes are here: a sha256 alone sets nothing)
          sha: spec.state ? (spec.sha256 ?? '') : '',
          crashes: [],
          saveTimer: null,
          edits: [],
          editTimer: null,
          latency: 0,
          busy: null,
          gone: false,
        };
        this.instances.set(spec.key, fresh);
        void this.load(fresh);
        continue;
      }
      const samePlugin = inst.spec.format === spec.format && inst.spec.uid === spec.uid;
      const outsChanged = (inst.spec.outs ?? 1) !== (spec.outs ?? 1);
      const prev = inst.spec;
      inst.spec = spec;
      if (!samePlugin) {
        inst.state = spec.state ?? null;
        inst.sha = spec.sha256 ?? '';
        void this.reload(inst);
      } else if (spec.sha256 && spec.sha256 !== inst.sha && spec.state) {
        // the song's state isn't the plugin's (an undo, a state chosen): it takes it
        inst.state = spec.state;
        inst.sha = spec.sha256;
        void this.applyState(inst);
      } else if (outsChanged && inst.status === 'ready') this.attach(inst);
      void prev;
      // (a studio back after a reload, or a new one on a plugin host: how a plugin kept for it is,
      // all of it, as when it loaded)
      if (samePlugin && inst.status === 'ready')
        void this.params(inst)
          .catch(() => undefined)
          .then((params) =>
            this.post(inst, {
              ...(inst.editor !== undefined ? { editor: inst.editor } : {}),
              ...(inst.window !== undefined ? { window: inst.window } : {}),
              ...(params ? { params } : {}),
            }),
          );
      else if (samePlugin) this.post(inst);
    }
  }

  /** The studio went away: its plugins are kept a while (a reload finds them still loaded). */
  private dropTimer: NodeJS.Timeout | null = null;
  studioGone(graceMs = 120000): void {
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.dropTimer = setTimeout(() => {
      this.dropTimer = null;
      for (const inst of [...this.instances.values()]) void this.drop(inst);
    }, graceMs);
  }
  studioBack(): void {
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.dropTimer = null;
  }

  private groupOf(entry: CatalogPlugin, key: string): string {
    // (a format module's plugins are in its own helpers)
    const arch = `${this.helperArch(entry)}${entry.exe ? `|${entry.exe}` : ''}`;
    if (this.isolation === 'together') return `all|${arch}`;
    if (this.isolation === 'vendor') return `vendor:${entry.vendor || entry.name}|${arch}`;
    return `own:${key}|${arch}`;
  }

  /** On Apple silicon, an Intel-only plugin runs in the helper under Rosetta. */
  private helperArch(entry: CatalogPlugin): string {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return '';
    const archs = entry.archs.join(',');
    return archs.includes('arm64') || !archs ? '' : 'x86_64';
  }

  private async helperFor(
    group: string,
    arch: string,
    entry?: CatalogPlugin,
  ): Promise<{ helper: Helper; slot: number }> {
    let h = this.helpers.get(group);
    const slots = group.startsWith('own:') ? 1 : GROUP_SLOTS;
    if (h?.alive) {
      const used = new Set([...this.instances.values()].filter((i) => i.helper === h).map((i) => i.slot));
      for (let s = 0; s < h.slots; s++) if (!used.has(s)) return { helper: h, slot: s };
      throw new Error('Too many plugins in one helper');
    }
    h = await Helper.start({
      exe: entry?.exe ?? this.o.exe,
      ...(entry?.args ? { args: entry.args } : {}),
      prefix: arch ? ['arch', `-${arch}`] : undefined,
      slots,
      env: this.o.env,
      log: this.o.log,
    });
    this.helpers.set(group, h);
    const helper = h;
    helper.on('event', (ev: Answer) => this.heard(helper, ev));
    helper.on('exit', (code: number | null, signal: string | null) => this.ended(helper, group, code, signal));
    return { helper, slot: 0 };
  }

  private post(inst: Instance, extra: Partial<Extract<FromCompanion, { type: 'hostedStatus' }>> = {}): void {
    this.o.post({
      type: 'hostedStatus',
      key: inst.spec.key,
      status: inst.status,
      latency: inst.latency,
      ...extra,
    });
  }

  private attach(inst: Instance): void {
    if (!inst.helper || !inst.entry) return;
    const caps = inst.entry.caps;
    const outs = Math.min(HP.MAX_OUT, Math.max(2, channels(caps.outs)));
    const ins = Math.min(HP.MAX_IN, channels(caps.ins));
    this.o.toBridge({
      type: 'hostedAttach',
      key: inst.spec.key,
      shm: inst.helper.shm,
      slots: inst.helper.slots,
      slot: inst.slot,
      ins,
      outs,
      latency: inst.latency,
      ...(this.o.offline ? { offline: true } : {}),
    });
  }

  /** Every instance as it stands once what's under way has finished (a render waits for this). */
  async settled(): Promise<{ key: string; name: string; status: Instance['status'] }[]> {
    await Promise.all([...this.instances.values()].map((i) => i.busy?.catch(() => {})));
    return [...this.instances.values()].map((i) => ({ key: i.spec.key, name: i.spec.name, status: i.status }));
  }

  private load(inst: Instance): Promise<void> {
    const run = async () => {
      const spec = inst.spec;
      const entry = this.o.catalog.find(spec.format, spec.uid, spec.name, spec.vendor);
      inst.entry = entry;
      if (!entry) {
        inst.status = 'missing';
        this.post(inst, { error: `${spec.name} isn’t installed on this computer` });
        return;
      }
      inst.status = 'loading';
      this.post(inst);
      try {
        const { helper, slot } = await this.helperFor(this.groupOf(entry, spec.key), this.helperArch(entry), entry);
        inst.helper = helper;
        inst.slot = slot;
        const loaded = await helper.call(
          'load',
          {
            slot,
            format: entry.format,
            path: entry.path,
            uid: entry.uid,
            rate: this.rate,
            block: HP.BLOCK,
            ...(this.o.offline && !entry.caps.realtimeOnly && !spec.realtime ? { offline: true } : {}),
          },
          120000,
        );
        if (inst.gone) {
          await helper.call('unload', { slot }).catch(() => {});
          return;
        }
        inst.latency = Number(loaded.latency) || 0;
        if (inst.state) await this.setState(inst, inst.state);
        inst.status = 'ready';
        this.o.log(`${spec.name} (${entry.format}) is playing${inst.state ? ', its sound as the song keeps it' : ''}`);
        this.attach(inst);
        const params = await this.params(inst);
        inst.editor = loaded.editor === true;
        inst.window = false;
        this.post(inst, { editor: inst.editor, params });
      } catch (err) {
        inst.status = 'error';
        this.post(inst, { error: err instanceof Error ? err.message : String(err) });
      }
    };
    inst.busy = (inst.busy ?? Promise.resolve()).then(run, run);
    return inst.busy;
  }

  private async reload(inst: Instance): Promise<void> {
    await this.unloadFromHelper(inst);
    await this.load(inst);
  }

  private async unloadFromHelper(inst: Instance): Promise<void> {
    this.o.toBridge({ type: 'hostedDetach', key: inst.spec.key });
    const h = inst.helper;
    inst.helper = null;
    const slot = inst.slot;
    inst.slot = -1;
    if (!h?.alive) return;
    await h.call('unload', { slot }).catch(() => {});
    // a helper with nothing left in it goes
    if (![...this.instances.values()].some((i) => i.helper === h)) {
      for (const [g, x] of this.helpers) if (x === h) this.helpers.delete(g);
      await h.quit();
    }
  }

  private async drop(inst: Instance): Promise<void> {
    inst.gone = true;
    this.instances.delete(inst.spec.key);
    if (inst.saveTimer) clearTimeout(inst.saveTimer);
    if (inst.editTimer) clearTimeout(inst.editTimer);
    await inst.busy?.catch(() => {});
    await this.unloadFromHelper(inst);
  }

  /** The plugin takes a state, then any parameters its state left elsewhere are set again. */
  private async setState(inst: Instance, state: Uint8Array): Promise<void> {
    const h = inst.helper;
    if (!h) return;
    await h.call('state-set', { slot: inst.slot, state: Buffer.from(state).toString('base64') }, 120000);
    const want = inst.spec.params ?? [];
    if (!want.length) return;
    // (some plugins take a moment, or a processed block, before what they report is what they play)
    await new Promise((r) => setTimeout(r, 150));
    for (let i = 0; i + 1 < want.length; i += 2) {
      const index = want[i] as number;
      const value = want[i + 1] as number;
      const got = await h.call('param-get', { slot: inst.slot, index }).catch(() => null);
      if (got && Math.abs(Number(got.value) - value) > 1e-4)
        await h.call('param-set', { slot: inst.slot, index, value });
    }
  }

  private async applyState(inst: Instance): Promise<void> {
    const run = async () => {
      if (!inst.helper || !inst.state) return;
      try {
        await this.setState(inst, inst.state);
        this.o.log(`${inst.spec.name}: its sound set as the song has it`);
        this.post(inst, { params: await this.params(inst) });
      } catch (err) {
        this.post(inst, { error: `Its state couldn’t be set: ${err instanceof Error ? err.message : String(err)}` });
      }
    };
    inst.busy = (inst.busy ?? Promise.resolve()).then(run, run);
    return inst.busy;
  }

  private async params(inst: Instance): Promise<HostedParam[]> {
    if (!inst.helper) return [];
    const r = await inst.helper.call('params', { slot: inst.slot });
    return (r.params ?? []) as HostedParam[];
  }

  // ---- what plugins say ----

  private byHelper(h: Helper, slot: number): Instance | null {
    for (const i of this.instances.values()) if (i.helper === h && i.slot === slot) return i;
    return null;
  }

  private heard(h: Helper, ev: Answer): void {
    const inst = this.byHelper(h, Number(ev.slot));
    if (!inst) return;
    switch (ev.ev) {
      case 'dirty':
        this.saveSoon(inst);
        break;
      case 'latency':
      case 'restarted':
        inst.latency = Number(ev.latency) || 0;
        this.o.toBridge({ type: 'hostedLatency', key: inst.spec.key, latency: inst.latency });
        this.post(inst);
        break;
      case 'params-changed':
        void this.params(inst).then((params) => this.post(inst, { params }));
        break;
      case 'param':
        this.edited(inst, [Number(ev.index), Number(ev.value)]);
        this.saveSoon(inst);
        break;
      case 'editor-closed':
        void this.save(inst);
        inst.window = false;
        this.post(inst, { window: false });
        break;
      case 'editor-resized':
        break;
    }
  }

  /** Parameters moved by hand in a plugin's window: told to the studio a few times a second. */
  private edited(inst: Instance, edits: number[]): void {
    inst.edits.push(...edits);
    if (inst.editTimer) return;
    inst.editTimer = setTimeout(() => {
      inst.editTimer = null;
      const e = inst.edits;
      inst.edits = [];
      if (e.length) this.o.post({ type: 'hostedEdits', key: inst.spec.key, edits: e });
    }, 50);
  }

  /** Edits from the render thread (a plugin's own changes while it played). */
  fromBridge(msg: BridgeReport): void {
    const inst = this.instances.get(msg.key);
    if (!inst) return;
    if (msg.type === 'hostedEdits') {
      this.edited(inst, msg.edits);
      return;
    }
    // hung: as good as crashed
    this.o.log(`${inst.spec.name} stopped answering: ending its helper`);
    inst.helper?.kill();
    if (inst.helper) inst.helper.intended = false;
  }

  private saveSoon(inst: Instance): void {
    if (this.o.offline) return;
    if (inst.saveTimer) clearTimeout(inst.saveTimer);
    inst.saveTimer = setTimeout(() => {
      inst.saveTimer = null;
      void this.save(inst);
    }, this.o.saveAfterMs ?? 2000);
  }

  /** Reads the plugin's state and sends it to be kept, when it's changed. */
  async save(inst: Instance): Promise<string | null> {
    if (inst.saveTimer) {
      clearTimeout(inst.saveTimer);
      inst.saveTimer = null;
    }
    const h = inst.helper;
    if (!h?.alive || inst.status !== 'ready' || this.o.offline) return null;
    try {
      const r = await h.call('state-get', { slot: inst.slot });
      const bytes = new Uint8Array(Buffer.from(String(r.state), 'base64'));
      const sha = sha256(bytes);
      const list = await this.params(inst);
      const params = list.flatMap((p) => [p.index, p.value]);
      if (sha !== inst.sha) {
        // (what the plugin moved itself, a preset's settings, shows in HO[LO]'s window too)
        this.post(inst, { params: list });
        this.o.log(`${inst.spec.name}: its sound changed, kept with the song`);
        inst.sha = sha;
        inst.state = bytes;
        this.o.post({ type: 'hostedState', key: inst.spec.key, state: bytes, sha256: sha, params }, [
          bytes.buffer as ArrayBuffer,
        ]);
        // (the bytes went with the message: keep a copy of our own)
        inst.state = new Uint8Array(Buffer.from(String(r.state), 'base64'));
      }
      return sha;
    } catch (err) {
      this.o.log(`${inst.spec.name}: its state couldn’t be read: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  // ---- crashes ----

  private ended(h: Helper, group: string, code: number | null, signal: string | null): void {
    if (this.helpers.get(group) === h) this.helpers.delete(group);
    this.o.toBridge({ type: 'hostedHelperGone', shm: h.shm });
    if (this.closing) return;
    const hit = [...this.instances.values()].filter((i) => i.helper === h);
    if (h.intended && !hit.length) return;
    for (const inst of hit) {
      inst.helper = null;
      inst.slot = -1;
      if (h.intended && inst.status !== 'ready') continue;
      if (this.o.offline) {
        // (a render's plugin isn't started again: what it would play from there on isn't the song's)
        inst.status = 'crashed';
        this.post(inst, { error: `${inst.spec.name} crashed while rendering` });
        continue;
      }
      const now = Date.now();
      inst.crashes = inst.crashes.filter((t) => now - t < 60000);
      inst.crashes.push(now);
      inst.status = 'crashed';
      const why = signal ? `crashed (${signal})` : `ended (${code})`;
      this.o.log(`${inst.spec.name} ${why}`);
      if (inst.crashes.length <= 1) {
        this.post(inst, { error: `${inst.spec.name} ${why}: starting it again` });
        void this.load(inst).then(() => {
          if (inst.status === 'ready') this.post(inst, { restarted: true });
        });
      } else this.post(inst, { error: `${inst.spec.name} ${why} again: press Restart to bring it back` });
    }
  }

  // ---- what the studio asks ----

  async command(id: number, key: string, op: HostedOp, args: Record<string, unknown> = {}): Promise<void> {
    const reply = (ok: boolean, result?: Record<string, unknown>, error?: string) =>
      this.o.post({ type: 'hostedReply', id, ok, ...(result ? { result } : {}), ...(error ? { error } : {}) });
    const inst = this.instances.get(key);
    if (!inst) return reply(false, undefined, 'That plugin isn’t loaded here');
    if (op === 'restart') {
      inst.crashes = [];
      await this.reload(inst);
      return reply(inst.status === 'ready');
    }
    await inst.busy?.catch(() => {});
    const h = inst.helper;
    if (!h?.alive || inst.status !== 'ready')
      return reply(
        false,
        undefined,
        inst.status === 'missing' ? 'It isn’t installed on this computer' : 'It isn’t playing',
      );
    const slot = inst.slot;
    const where = `${inst.spec.format}:${inst.spec.uid}`;
    try {
      switch (op) {
        case 'open': {
          const place = this.frames.get(where);
          const r = await h.call('editor-open', {
            slot,
            title: String(args.title ?? inst.spec.name),
            ...(place ? { x: place.x, y: place.y } : {}),
            pin: typeof args.pin === 'boolean' ? args.pin : (place?.pin ?? false),
          });
          inst.window = true;
          this.post(inst, { window: true });
          return reply(true, { x: r.x, y: r.y, width: r.width, height: r.height });
        }
        case 'close': {
          const f = await h.call('editor-frame', { slot }).catch(() => null);
          if (f) this.remember(where, { x: f.x, y: f.y, pin: this.frames.get(where)?.pin });
          await h.call('editor-close', { slot });
          void this.save(inst);
          inst.window = false;
          this.post(inst, { window: false });
          return reply(true);
        }
        case 'front':
          await h.call('editor-front', { slot });
          return reply(true);
        case 'pin':
          await h.call('editor-pin', { slot, on: args.on === true });
          this.remember(where, { ...(this.frames.get(where) ?? { x: 0, y: 0 }), pin: args.on === true });
          return reply(true);
        case 'frame': {
          const r = await h.call('editor-frame', { slot });
          return reply(true, { x: r.x, y: r.y, width: r.width, height: r.height });
        }
        case 'params':
          return reply(true, { params: await this.params(inst) });
        case 'set': {
          const index = Number(args.index);
          const value = Math.max(0, Math.min(1, Number(args.value)));
          await h.call('param-set', { slot, index, value });
          this.saveSoon(inst);
          const t = await h.call('param-text', { slot, index, value });
          return reply(true, { value, text: t.text });
        }
        case 'text': {
          const t = await h.call('param-text', { slot, index: Number(args.index), value: Number(args.value) });
          return reply(true, { text: t.text });
        }
        case 'state': {
          const sha = await this.save(inst);
          return reply(sha !== null, { sha256: inst.sha });
        }
        case 'restore': {
          const s = args.state;
          if (!(s instanceof Uint8Array)) return reply(false, undefined, 'No state given');
          inst.state = s;
          inst.sha = sha256(s);
          await this.applyState(inst);
          return reply(true, { sha256: inst.sha });
        }
        case 'look': {
          const r = await h.call('look', { slot, quality: Number(args.quality ?? 85) });
          // (a window of the plugin's own in front of it, a dialog or a menu: that's the picture)
          const dialog = typeof r.dialog === 'string' && r.dialog ? { dialog: r.dialog } : {};
          return reply(true, { width: r.width, height: r.height, jpeg: r.jpeg, ...dialog });
        }
        case 'input': {
          const r = await h.call('input', { slot, ...args });
          const said = {
            ...(r.front === false ? { front: false } : {}),
            ...(typeof r.dialog === 'string' && r.dialog ? { dialog: r.dialog } : {}),
          };
          return reply(true, Object.keys(said).length ? said : undefined);
        }
        default:
          return reply(false, undefined, `Unknown: ${op}`);
      }
    } catch (err) {
      return reply(false, undefined, err instanceof Error ? err.message : String(err));
    }
  }

  private remember(where: string, place: { x: number; y: number; pin?: boolean }): void {
    this.frames.set(where, place);
    const f = this.framesFile();
    if (!f) return;
    try {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, JSON.stringify(Object.fromEntries(this.frames)));
    } catch {
      // not kept
    }
  }

  /** The device opened at another rate: every plugin starts again at it. */
  async setRate(rate: number): Promise<void> {
    if (!(rate > 0) || rate === this.rate) return;
    this.rate = rate;
    for (const inst of this.instances.values()) {
      const h = inst.helper;
      if (!h?.alive || inst.status !== 'ready') continue;
      try {
        const r = await h.call('activate', { slot: inst.slot, rate, block: HP.BLOCK });
        inst.latency = Number(r.latency) || 0;
        this.o.toBridge({ type: 'hostedLatency', key: inst.spec.key, latency: inst.latency });
        this.post(inst);
      } catch (err) {
        inst.status = 'error';
        this.post(inst, { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  keys(): string[] {
    return [...this.instances.keys()];
  }

  status(key: string): string | null {
    return this.instances.get(key)?.status ?? null;
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.dropTimer) clearTimeout(this.dropTimer);
    for (const inst of this.instances.values()) {
      if (inst.saveTimer) clearTimeout(inst.saveTimer);
      if (inst.editTimer) clearTimeout(inst.editTimer);
    }
    await Promise.all([...this.helpers.values()].map((h) => h.quit()));
    this.helpers.clear();
  }
}
