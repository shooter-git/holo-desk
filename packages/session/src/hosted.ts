/**
 * Installed plugins in a song (VST3, CLAP, AU, LV2, and whatever format a module adds): a track's
 * instrument (`{type: 'plugin'}`) or an insert, a MIDI effect (`{type: 'hosted', hosted}`), played by
 * HO[LO] Engine on the computer that has the plugin (its host).
 *
 * What a song keeps of one:
 * - **who it is**: the format and the format's own identity (a VST3 class id, a CLAP id, an AU's
 *   type:subtype:manufacturer, an LV2 URI), and its name, vendor and version to show and to find it by
 *   when the identity isn't there;
 * - **its sound**: the plugin's own saved state, in a file kept with the song (`pst_…`, as recordings
 *   are): every save a new file, so an undo is the state before;
 * - **where it plays**: the host's id and name (a song opened elsewhere says where its plugins are);
 * - the names of the parameters HO[LO] has lanes on, so a lane is named where the plugin isn't.
 *
 * Where it can't play (no Engine, another computer), a track plays its frozen render instead, and an
 * insert is left out: `performed()` (form.ts).
 */
import type { Bus, Plugin, Project, Track } from './types.ts';

export interface PluginIdentity {
  /** vst3, clap, au, lv2, or a format module's own. */
  format: string;
  /** The format's own identity of the plugin. */
  uid: string;
  name: string;
  vendor: string;
  version: string;
  /** instrument, effect or midi. */
  kind: string;
}

export interface PluginStateRef {
  /** The song's file the state is in (`pst_…`). */
  file: string;
  /** The plugin's own bytes' sha256 (not the file's): what the Engine compares with what it has. */
  sha256: string;
  bytes: number;
}

export interface HostedPlugin {
  plugin: PluginIdentity;
  /** Absent: the plugin as it starts. */
  state?: PluginStateRef;
  /** The computer that plays it: a host's id (`hst_…`), and its name to say so where it isn't. */
  host: string;
  hostName: string;
  /** Names of the parameters with lanes, by their place in the plugin's list. */
  params?: Record<string, string>;
  /** A multi-output instrument's other stereo outputs, each into a bus (pair 1: its second pair). */
  outputs?: { pair: number; bus: string }[];
  /** Anything a format keeps besides (a plugin profile's choices). */
  extra?: Record<string, string>;
}

export interface PluginInstrument extends HostedPlugin {
  type: 'plugin';
  /** The MIDI channel it hears the track's notes on (1-16; absent: 1). */
  channel?: number;
}

/** A track that plays another track's plugin, on a channel of its own (a multi-timbral instrument's part). */
export interface PluginOfInstrument {
  type: 'plugin-of';
  track: string;
  channel: number;
}

/** A state file's own id. */
export const STATE_ID = /^pst_[a-z0-9]+$/;
const FORMAT = /^[a-z0-9-]{1,16}$/;

// ---- reading what a song says ----

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function text(v: unknown, max = 500): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

export function hostedPlugin(v: unknown): HostedPlugin | null {
  if (!isObj(v) || !isObj(v.plugin)) return null;
  const p = v.plugin;
  const format = text(p.format, 16);
  const uid = text(p.uid, 1000);
  if (!FORMAT.test(format) || !uid) return null;
  const out: HostedPlugin = {
    plugin: {
      format,
      uid,
      name: text(p.name) || uid,
      vendor: text(p.vendor),
      version: text(p.version, 64),
      kind: text(p.kind, 32) || 'effect',
    },
    host: text(v.host, 64),
    hostName: text(v.hostName, 200),
  };
  if (isObj(v.state)) {
    const s = v.state;
    const file = text(s.file, 64);
    const sha256 = text(s.sha256, 64);
    if (STATE_ID.test(file) && /^[0-9a-f]{64}$/.test(sha256))
      out.state = { file, sha256, bytes: typeof s.bytes === 'number' && s.bytes >= 0 ? Math.round(s.bytes) : 0 };
  }
  if (isObj(v.params)) {
    const params: Record<string, string> = {};
    for (const [k, x] of Object.entries(v.params))
      if (/^\d{1,6}$/.test(k) && typeof x === 'string') params[k] = x.slice(0, 200);
    if (Object.keys(params).length) out.params = params;
  }
  if (Array.isArray(v.outputs)) {
    const outputs = v.outputs
      .filter(isObj)
      .map((o) => ({ pair: Math.round(Number(o.pair)), bus: text(o.bus, 64) }))
      .filter((o) => o.pair >= 1 && o.pair < 32 && o.bus);
    if (outputs.length) out.outputs = outputs;
  }
  if (isObj(v.extra)) {
    const extra: Record<string, string> = {};
    for (const [k, x] of Object.entries(v.extra)) if (typeof x === 'string') extra[k] = x.slice(0, 4096);
    if (Object.keys(extra).length) out.extra = extra;
  }
  return out;
}

export function pluginInstrument(v: Record<string, unknown>): PluginInstrument | null {
  const h = hostedPlugin(v);
  if (!h) return null;
  const out: PluginInstrument = { type: 'plugin', ...h };
  const ch = Number(v.channel);
  if (Number.isInteger(ch) && ch >= 2 && ch <= 16) out.channel = ch;
  return out;
}

export function pluginOfInstrument(v: Record<string, unknown>): PluginOfInstrument | null {
  const track = text(v.track, 64);
  const channel = Math.round(Number(v.channel));
  if (!track || !(channel >= 1 && channel <= 16)) return null;
  return { type: 'plugin-of', track, channel };
}

// ---- where one is ----

/** The key HO[LO] Engine knows an instance by: a track's instrument, or an insert or MIDI effect by its id. */
export function instrumentKey(trackId: string): string {
  return `t:${trackId}`;
}

/** Every installed plugin in the song, with its Engine key and where it is. */
export function hostedPlugins(
  project: Project,
): { key: string; hosted: HostedPlugin; owner: string; slot: 'instrument' | 'insert' | 'midiFx' }[] {
  const out: { key: string; hosted: HostedPlugin; owner: string; slot: 'instrument' | 'insert' | 'midiFx' }[] = [];
  const strip = (owner: string, inserts: Plugin[]) => {
    for (const p of inserts)
      if (p.type === 'hosted' && p.hosted) out.push({ key: p.id, hosted: p.hosted, owner, slot: 'insert' });
  };
  for (const t of project.tracks) {
    if (t.instrument.type === 'plugin')
      out.push({ key: instrumentKey(t.id), hosted: t.instrument, owner: t.id, slot: 'instrument' });
    for (const p of t.midiFx)
      if (p.type === 'hosted' && p.hosted) out.push({ key: p.id, hosted: p.hosted, owner: t.id, slot: 'midiFx' });
    strip(t.id, t.channel.inserts);
  }
  for (const b of project.buses) strip(b.id, b.channel.inserts);
  strip('master', project.master.inserts);
  return out;
}

/** Whether a track plays an installed plugin anywhere in it (its instrument, a MIDI effect, an insert). */
export function trackHosted(t: Track): boolean {
  return (
    t.instrument.type === 'plugin' ||
    t.instrument.type === 'plugin-of' ||
    t.midiFx.some((p) => p.type === 'hosted') ||
    t.channel.inserts.some((p) => p.type === 'hosted')
  );
}

export function busHosted(b: Bus): boolean {
  return b.channel.inserts.some((p) => p.type === 'hosted');
}

/** Every state file the song names (they go with it: an export, the host's sweep). */
export function stateFiles(project: Project): string[] {
  const out = new Set<string>();
  for (const h of hostedPlugins(project)) if (h.hosted.state) out.add(h.hosted.state.file);
  return [...out];
}

/** What of an installed plugin makes its sound (a freeze key's): not where it plays, nor its version. */
export function hostedSound(h: HostedPlugin): unknown {
  return {
    format: h.plugin.format,
    uid: h.plugin.uid,
    state: h.state?.sha256 ?? null,
    outputs: h.outputs ?? null,
  };
}

// ---- a state file ----

/**
 * A state as kept with the song (`pst_….hpst`): "HPST", a version, a small JSON header (who it's of,
 * when, and the parameters' values when it was saved: those a plugin's state leaves out are set again
 * from them), then the plugin's own bytes, as it gave them.
 */
export interface StateHeader {
  format: string;
  uid: string;
  name: string;
  /** ISO time. */
  saved: string;
  /** [index, value]… normalized. */
  params?: number[];
}

const MAGIC = [0x48, 0x50, 0x53, 0x54];

export function encodeState(header: StateHeader, state: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(12 + json.length + state.length);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 1, true);
  view.setUint32(8, json.length, true);
  out.set(json, 12);
  out.set(state, 12 + json.length);
  return out;
}

export function decodeState(file: Uint8Array): { header: StateHeader; state: Uint8Array } | null {
  if (file.length < 12 || MAGIC.some((b, i) => file[i] !== b)) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (view.getUint32(4, true) !== 1) return null;
  const n = view.getUint32(8, true);
  if (12 + n > file.length) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(file.subarray(12, 12 + n))) as StateHeader;
    return { header, state: file.subarray(12 + n) };
  } catch {
    return null;
  }
}
