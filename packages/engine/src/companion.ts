/**
 * HO[LO] Engine, the companion app: what the studio and it say to each other over a WebSocket on
 * this device (127.0.0.1). The studio sends the same messages it sends its own audio thread
 * (ToWorklet) and hears the same answers (FromWorklet), plus a few of the companion's own: its sound
 * device, its MIDI devices and the notes played on them, and a round trip measured natively.
 *
 * Messages travel as one binary frame each: a JSON header, then every typed array's bytes, so samples
 * and sequences arrive exactly as they were (NaN, the infinities and -0 included).
 */
import type { FromWorklet, ToWorklet } from './protocol.ts';

/** The port HO[LO] Engine listens on, on 127.0.0.1 only. */
export const COMPANION_PORT = 47830;

/**
 * How deep the device's buffer is, as a multiple of its shortest period: 1 (the lowest latency), 2
 * or 4. The companion chooses it from how the device behaves and remembers it; the studio's latency
 * setting puts a floor under it (Lowest 1, Balanced 2, Safe 4).
 */
export type Depth = 1 | 2 | 4;

/** The companion's sound device, as it opened it. */
export interface CompanionDevice {
  /** The device's own rate: the studio compiles the song (and decodes its samples) at it. */
  rate: number;
  /** Frames the device asks for at a time, and the frames it holds before they're heard. */
  period: number;
  buffer: number;
  /** The period as a multiple of the device's shortest: deeper after trouble (see Depth). */
  depth: Depth;
  /** 'exclusive': WASAPI exclusive mode; 'shared': the OS mixer (in its low-latency mode where it has one). */
  mode: 'exclusive' | 'shared';
  /** miniaudio's name for the audio API: WASAPI, Core Audio, ALSA, PulseAudio, JACK, Null. */
  backend: string;
  name: string;
  /** Why it isn't in the mode asked for (another app holds the device in exclusive mode, say). */
  note?: string;
}

export interface CompanionPort {
  /** Stable while the device stays plugged in: notes from it name it. */
  slot: number;
  name: string;
  /** Open and playing; false when another app holds it (Windows lets one app at a time open most MIDI devices). */
  open: boolean;
}

/** How the companion is doing, a couple of times a second. */
export interface CompanionStats {
  /** From the cable to the speakers, ms: the last notes played (median, worst, how many). */
  notes: { median: number; worst: number; count: number } | null;
  /** Times the sound device found nothing ready (the companion then keeps a block or more in hand). */
  underruns: number;
  /** Frames rendered ahead of the device: 0 while it keeps up, more after underruns. */
  cushion: number;
  /** How it's buffering and why, in words ("deepened after the device ran short"). */
  why: string;
  /** The floor the studio's latency setting puts under the depth. */
  floor: Depth;
  /**
   * Rendering ahead on its own worker threads: each one's share of a block's time (smoothed), and
   * the blocks the render thread waited for them (played as silence) since it started.
   */
  ahead?: { loads: number[]; stalls: number };
}

/** An installed plugin the song plays here, under the studio's key for it. */
export interface HostedInstanceSpec {
  key: string;
  format: string;
  uid: string;
  name: string;
  vendor: string;
  version?: string;
  kind: string;
  /**
   * Its saved state (the plugin's own bytes) and their sha256: absent, the plugin as it starts. The
   * Engine applies it once (a spec again with the same sha256 changes nothing).
   */
  state?: Uint8Array;
  sha256?: string;
  /** Parameters to set again after the state ([index, value]…): those a plugin's state leaves out. */
  params?: number[];
  /** Stereo pairs of output the song uses (a multi-output instrument's: 1 is its main pair only). */
  outs?: number;
  /** A render plays it in real time, never offline (its profile says it must). */
  realtime?: boolean;
  /** It plays on a networked plugin host (its id), live, through a connection made with netHost. */
  remote?: string;
}

/** A parameter of an installed plugin, as its window would show it (values normalized 0-1). */
export interface HostedParam {
  index: number;
  id: number;
  key: string;
  name: string;
  unit?: string;
  group?: string;
  min: number;
  max: number;
  default: number;
  steps?: number;
  automatable?: boolean;
  hidden?: boolean;
  readonly?: boolean;
  bypass?: boolean;
  value: number;
  text: string;
}

/** What can be asked of one installed plugin (hostedCmd). */
export type HostedOp =
  | 'open'
  | 'close'
  | 'front'
  | 'pin'
  | 'frame'
  | 'params'
  | 'set'
  | 'text'
  | 'state'
  | 'restore'
  | 'look'
  | 'input'
  | 'restart';

/** A plugin found on this computer, as the studio sees it (never where it is). */
export interface CatalogEntry {
  format: string;
  uid: string;
  name: string;
  vendor: string;
  version: string;
  kind: string;
  category?: string;
  caps: {
    ins: { name: string; channels: number; main?: boolean }[];
    outs: { name: string; channels: number; main?: boolean }[];
    midiIn: boolean;
    midiOut: boolean;
    editor: boolean;
    offline: boolean;
    noteExpression: boolean;
    realtimeOnly?: boolean;
  };
}

/** The computer a plugin plays on: every HO[LO] Engine is one, by a stable id and its computer's name. */
export interface PluginHostInfo {
  id: string;
  name: string;
  platform: string;
}

/**
 * HO[LO] Engine keeping itself and its add-ons up to date (apps/companion/src/update.ts), as it tells the
 * studio: `ready` is downloaded and checked, and moved to when nothing plays through it (or when asked).
 */
export interface EngineUpdate {
  state: 'off' | 'current' | 'checking' | 'downloading' | 'ready' | 'failed' | 'cannot';
  /** The version it's moving to (downloading, ready, failed), when the Engine itself is. */
  version?: string;
  /** Add-ons moving with it (their names and new versions). */
  addons?: { name: string; version: string }[];
  /** Why the last try failed (tried again later), or why it can't update itself where it is. */
  error?: string;
  /** What it waits for before moving (ready): what's playing through it. */
  waiting?: string;
}

export type ToCompanion =
  | ToWorklet
  /** Move to the update that's ready now, restarting (the studio's Restart). */
  | { type: 'engineRestart' }
  /** The installed plugins the song plays here: the Engine loads, keeps and lets go of them to match. */
  | { type: 'hosted'; instances: HostedInstanceSpec[] }
  /** One thing for one installed plugin, answered by a hostedReply with the same id. */
  | { type: 'hostedCmd'; id: number; key: string; op: HostedOp; args?: Record<string, unknown> }
  /** Look for plugins again: what's new (or everything: `all`), and files set aside (`retry`). */
  | { type: 'pluginScan'; all?: boolean; retry?: string[] }
  /** Folders of a format to look in besides its usual ones. */
  | { type: 'pluginFolders'; format: string; dirs: string[] }
  /**
   * Render a song here, offline, through its installed plugins (fresh instances of them, from the
   * states given): a freeze or a bounce of a song whose plugins play on this computer. What the render
   * needs besides is asked of the studio as it goes (renderAsk); the result comes back as renderDone.
   */
  | {
      type: 'render';
      id: string;
      project: unknown;
      instances: HostedInstanceSpec[];
      from: number;
      to: number;
      /** The whole song: `to` is its written end (RenderOptions.whole). */
      whole?: boolean;
      tail: number;
      finish?: boolean;
      loop?: boolean;
      /** Strips whose sound before their fader comes back apart too (a freeze's plugin's other outputs, renderSession's taps). */
      taps?: string[];
    }
  /** What a render asked for: a pack's instrument (its map, as JSON), a sample, a song's file or a space. */
  | { type: 'renderAnswer'; id: string; ask: number; bytes?: Uint8Array; json?: unknown; error?: string }
  | { type: 'renderStop'; id: string }
  /** Play plugins on a networked plugin host live: where to reach it, and the ticket its HO[LO] gave out. */
  | { type: 'netHost'; host: string; urls: string[]; ticket: string }
  /**
   * Open the sound and the MIDI devices (the studio that sends it takes the companion over). `floor`
   * is the studio's latency setting as a depth; `manual` marks the user's own choice of mode, which
   * stands over what failed before.
   */
  | { type: 'open'; exclusive: boolean; floor?: Depth; manual?: boolean }
  /** Where live MIDI goes: the same rule the studio follows with the browser's own MIDI. */
  | { type: 'routes'; routes: LiveRoutes }
  /** The round trip, measured natively: clicks out of the speakers, heard by the default microphone. */
  | { type: 'measure'; seconds: number };

export type FromCompanion =
  | FromWorklet
  /**
   * Who it is: its version, its computer's platform, and the fingerprint of the engine it carries
   * (liveSource: absent from Engines older than the fingerprint); a studio whose own differs says so.
   */
  | {
      type: 'hello';
      version: string;
      platform: string;
      arch?: string;
      engine?: string;
      /** This computer as a plugin host (Engines before installed plugins send none). */
      host?: PluginHostInfo;
      /** What it can do beyond the engine itself. */
      caps?: { plugins?: boolean };
    }
  | { type: 'device'; device: CompanionDevice }
  | { type: 'deviceError'; message: string }
  | { type: 'midiPorts'; ports: CompanionPort[] }
  /**
   * Notes and controllers played on the companion's MIDI devices, already playing: [slot, status,
   * d1, d2, frame] each, where frame is the engine frame being heard when it was played.
   */
  | { type: 'midi'; events: number[] }
  | { type: 'measured'; roundTrip: number | null; heard: number; input: number | null; error?: string }
  | { type: 'stats'; stats: CompanionStats }
  /** Another studio took the companion over. */
  | { type: 'replaced' }
  /** The plugins on this computer, the ones set aside and why, and whether it's still looking. */
  | {
      type: 'catalog';
      host: PluginHostInfo;
      plugins: CatalogEntry[];
      blocked: { format: string; file: string; reason: string; when: number }[];
      scanning: boolean;
      formats: string[];
      /** Whether plugins can open their windows here (a desktop, a display). */
      windows: boolean;
      /** Folders added for each format. */
      folders: Record<string, string[]>;
    }
  /** How an installed plugin is doing; its parameters once it's loaded. */
  | {
      type: 'hostedStatus';
      key: string;
      status: 'loading' | 'ready' | 'crashed' | 'missing' | 'error';
      error?: string;
      latency?: number;
      editor?: boolean;
      params?: HostedParam[];
      /** It came back by itself after crashing. */
      restarted?: boolean;
      /** Its own window opened (true) or closed (false). */
      window?: boolean;
    }
  /** An installed plugin's state changed (an edit in its window, a sound picked): keep it. */
  | { type: 'hostedState'; key: string; state: Uint8Array; sha256: string; params: number[] }
  /** Parameters moved by hand in a plugin's own window ([index, value]…), for lanes being written. */
  | { type: 'hostedEdits'; key: string; edits: number[] }
  | { type: 'hostedReply'; id: number; ok: boolean; error?: string; result?: Record<string, unknown> }
  /** A render needs something of the studio's (answered with a renderAnswer). */
  | { type: 'renderAsk'; id: string; ask: number; kind: RenderAskKind; pack?: string; name: string }
  | { type: 'renderProgress'; id: string; line: string }
  /** A render's end: its channels (at the song's rate), or why it couldn't be made. */
  | {
      type: 'renderDone';
      id: string;
      channels?: Float32Array[];
      sampleRate?: number;
      /** Each tapped strip's channels, by id (those it was asked for). */
      taps?: Record<string, Float32Array[]>;
      error?: string;
    }
  /** A networked plugin host, as this Engine reaches it: connected (and how far ahead it plays), or not. */
  | { type: 'netStatus'; host: string; connected: boolean; leadMs: number; error?: string }
  /** How keeping itself up to date goes (sent after hello, and when it changes). */
  | { type: 'engineUpdate'; update: EngineUpdate };

export type RenderAskKind = 'instrument' | 'sample' | 'audio' | 'impulse';

/**
 * Whether a host is this computer, the local network or a tailnet (where HO[LO] runs): a studio
 * served from one finds the companion by itself (browsers ask first only for public sites), and the
 * companion lets it in without being told.
 */
export function privateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/\.(ts\.net|local|lan|home\.arpa|internal)$/.test(host)) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b < 128)
    );
  }
  return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}

// ---- live routing ----

export interface LiveRoute {
  num: number;
  /** A MIDI device's name, or '*' for any. */
  port: string;
  /** 1–16, or 0 for any. */
  channel: number;
}

/** Live MIDI goes to the armed tracks whose input matches; with none armed, to the selected track. */
export interface LiveRoutes {
  armed: LiveRoute[];
  selected: LiveRoute | null;
  /**
   * Messages a mapped control uses up (MIDI learn), played on no track: a device's name or '*', a
   * channel 1–16 or 0 for any, the kind (0xb0 a control change, 0x90 a note on or off, 0xe0 the
   * pitch bend) and its number (a control's, a note's key; the bend's is 0). An engine from before
   * it plays them.
   */
  taken?: { port: string; channel: number; kind: number; number: number }[];
}

/** Whether a mapped control uses this message up (LiveRoutes' `taken`). */
export function takenBy(routes: LiveRoutes, port: string, status: number, d1: number): boolean {
  const taken = routes.taken;
  if (!taken?.length) return false;
  const kind = status & 0xf0;
  const as = kind === 0x80 ? 0x90 : kind;
  const channel = (status & 0x0f) + 1;
  for (const t of taken)
    if (
      t.kind === as &&
      (t.port === '*' || t.port === port) &&
      (t.channel === 0 || t.channel === channel) &&
      (as === 0xe0 || t.number === d1)
    )
      return true;
  return false;
}

function matches(r: LiveRoute, port: string, channel: number): boolean {
  return (r.port === '*' || r.port === port) && (r.channel === 0 || r.channel === channel);
}

/** The track numbers live MIDI from a port and channel (1–16) plays. */
export function routeLive(routes: LiveRoutes, port: string, channel: number): number[] {
  const armed = routes.armed.filter((r) => matches(r, port, channel)).map((r) => r.num);
  if (armed.length) return armed;
  const s = routes.selected;
  return s && matches(s, port, channel) ? [s.num] : [];
}

// ---- the wire ----

const VIEWS = {
  f32: Float32Array,
  f64: Float64Array,
  i8: Int8Array,
  u8: Uint8Array,
  c8: Uint8ClampedArray,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
} as const;
type ViewKind = keyof typeof VIEWS;
type View = InstanceType<(typeof VIEWS)[ViewKind]>;

function kindOf(v: ArrayBufferView): ViewKind | null {
  for (const [k, C] of Object.entries(VIEWS) as [ViewKind, (typeof VIEWS)[ViewKind]][]) {
    if (v instanceof C) return k;
  }
  return null;
}

/** A marker key no message uses: what stands in the header for a typed array or a number JSON can't hold. */
const TAG = '\u0000';

const align8 = (n: number) => (n + 7) & ~7;

/**
 * One message as one binary frame: the header's length and the number of arrays (two u32), the
 * header (JSON), each array's offset and byte length (two u32 each), then the arrays, 8-aligned so
 * the other side reads them in place.
 */
export function encodeMessage(msg: unknown): ArrayBuffer {
  const blobs: ArrayBufferView[] = [];
  const header = JSON.stringify(msg, function (this: unknown, key: string, value: unknown) {
    // the replacer sees typed arrays and numbers as they are, before JSON turns them into something else
    const raw = (this as Record<string, unknown>)[key];
    if (ArrayBuffer.isView(raw) && !(raw instanceof DataView)) {
      const kind = kindOf(raw);
      if (!kind) throw new Error('A BigInt array can’t go to HO[LO] Engine');
      blobs.push(raw);
      return { [TAG]: kind, i: blobs.length - 1 };
    }
    if (typeof raw === 'number' && (!Number.isFinite(raw) || Object.is(raw, -0)))
      return { [TAG]: 'n', v: Object.is(raw, -0) ? '-0' : String(raw) };
    if (raw === undefined && key !== '') return { [TAG]: 'u' };
    return value;
  });
  const text = new TextEncoder().encode(header);
  const table = align8(8 + text.length);
  let size = align8(table + blobs.length * 8);
  const offsets = blobs.map((b) => {
    const at = size;
    size = align8(size + b.byteLength);
    return at;
  });
  const out = new ArrayBuffer(size);
  const bytes = new Uint8Array(out);
  const view = new DataView(out);
  view.setUint32(0, text.length, true);
  view.setUint32(4, blobs.length, true);
  bytes.set(text, 8);
  blobs.forEach((b, i) => {
    const at = offsets[i] as number;
    view.setUint32(table + i * 8, at, true);
    view.setUint32(table + i * 8 + 4, b.byteLength, true);
    bytes.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), at);
  });
  return out;
}

/** A frame back into its message. Its typed arrays are views of the frame: transfer the frame to move them. */
export function decodeMessage(frame: ArrayBuffer): unknown {
  const view = new DataView(frame);
  const textLength = view.getUint32(0, true);
  const count = view.getUint32(4, true);
  const header = new TextDecoder().decode(new Uint8Array(frame, 8, textLength));
  const table = align8(8 + textLength);
  return JSON.parse(header, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || !(TAG in value)) return value;
    const marker = value as { [TAG]: string; v?: string; i?: number };
    const tag = marker[TAG];
    if (tag === 'n') return Number(marker.v);
    if (tag === 'u') return undefined;
    const i = marker.i ?? -1;
    if (!(i >= 0 && i < count)) throw new Error('A message to or from HO[LO] Engine is cut short');
    const C = VIEWS[tag as ViewKind];
    const at = view.getUint32(table + i * 8, true);
    const bytes = view.getUint32(table + i * 8 + 4, true);
    return new C(frame, at, bytes / C.BYTES_PER_ELEMENT) as View;
  }) as unknown;
}
