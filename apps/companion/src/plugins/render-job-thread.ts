/**
 * A render of HO[LO] Engine's own (render-job.ts), on a thread of its own so live playing goes on:
 * the song rendered offline through fresh instances of its installed plugins, with whatever else it
 * needs (instruments' samples, the song's audio, spaces) asked of the studio as it goes.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type RenderSource, renderSession } from '@holo/engine';
import type { RenderAskKind } from '@holo/engine/companion';
import type { Project } from '@holo/session';
import { loadNative } from '../native.ts';
import { type BridgeReport, PluginBridge } from './bridge.ts';
import type { ToBridge } from './hub.ts';

export interface RenderJobData {
  addon: string;
}

export interface RenderGo {
  type: 'go';
  project: Project;
  from: number;
  to: number;
  whole: boolean;
  tail: number;
  finish: boolean;
  loop: boolean;
  /** Strips whose sound before their fader comes back apart too (renderSession's taps). */
  taps?: string[];
}

export type ToRenderJob =
  | ToBridge
  | RenderGo
  | { type: 'answer'; ask: number; bytes?: Uint8Array; json?: unknown; error?: string };

export type FromRenderJob =
  | BridgeReport
  | { type: 'ask'; ask: number; kind: RenderAskKind; pack?: string; name: string }
  | { type: 'progress'; line: string }
  | {
      type: 'done';
      channels?: Float32Array[];
      sampleRate?: number;
      taps?: Record<string, Float32Array[]>;
      error?: string;
    };

const port = parentPort;
if (!port) throw new Error('A render job runs on a thread of its own');
const data = workerData as RenderJobData;
const native = loadNative(data.addon);
const say = (msg: FromRenderJob, transfer: ArrayBuffer[] = []) => port.postMessage(msg, transfer);
const bridge = new PluginBridge(native, (msg) => say(msg));
// (offline: a plugin takes as long as it takes, never a device's period)
bridge.budgetUs = 60e6;

let asks = 0;
const waiting = new Map<number, { ok: (a: { bytes?: Uint8Array; json?: unknown }) => void; no: (e: Error) => void }>();
function ask(kind: RenderAskKind, name: string, pack?: string): Promise<{ bytes?: Uint8Array; json?: unknown }> {
  const id = ++asks;
  return new Promise((ok, no) => {
    waiting.set(id, { ok, no });
    say({ type: 'ask', ask: id, kind, name, ...(pack !== undefined ? { pack } : {}) });
  });
}
const bytesOf = async (kind: RenderAskKind, name: string, pack?: string) => {
  const a = await ask(kind, name, pack);
  if (!a.bytes) throw new Error(`The studio sent nothing for ${pack ? `${pack}/` : ''}${name}`);
  return a.bytes;
};
const source: RenderSource = {
  async instrument(pack, name) {
    const a = await ask('instrument', name, pack);
    return { ...(a.json as Awaited<ReturnType<RenderSource['instrument']>>), pack };
  },
  sample: (pack, file) => bytesOf('sample', file, pack),
  audio: (file) => bytesOf('audio', file),
  impulse: (pack, name) => bytesOf('impulse', name, pack),
};

async function go(job: RenderGo): Promise<void> {
  try {
    const out = await renderSession(job.project, source, {
      sampleRate: job.project.sampleRate ?? 48000,
      from: job.from,
      to: job.to,
      whole: job.whole,
      tail: job.tail,
      finish: job.finish,
      loop: job.loop,
      hosted: bridge,
      // (every plugin the song has plays here: the studio sent only what this computer plays)
      plays: () => true,
      ...(job.taps?.length ? { taps: job.taps } : {}),
      onProgress: (line) => say({ type: 'progress', line }),
    });
    if (out.errors.length) throw new Error(`The engine stopped: ${out.errors[0]}`);
    const tapped = Object.values(out.taps ?? {}).flat();
    say(
      { type: 'done', channels: out.channels, sampleRate: out.sampleRate, ...(out.taps ? { taps: out.taps } : {}) },
      [...out.channels, ...tapped].map((c) => c.buffer as ArrayBuffer),
    );
  } catch (err) {
    say({ type: 'done', error: err instanceof Error ? err.message : String(err) });
  }
}

port.on('message', (msg: ToRenderJob) => {
  switch (msg.type) {
    case 'hostedAttach':
      bridge.attach(msg);
      break;
    case 'hostedDetach':
      bridge.detach(msg.key);
      break;
    case 'hostedHelperGone':
      bridge.helperGone(msg.shm);
      break;
    case 'hostedLatency':
      bridge.setLatency(msg.key, msg.latency);
      break;
    case 'answer': {
      const w = waiting.get(msg.ask);
      waiting.delete(msg.ask);
      if (!w) break;
      if (msg.error) w.no(new Error(msg.error));
      else w.ok({ ...(msg.bytes ? { bytes: msg.bytes } : {}), ...(msg.json !== undefined ? { json: msg.json } : {}) });
      break;
    }
    case 'go':
      void go(msg);
      break;
  }
});
