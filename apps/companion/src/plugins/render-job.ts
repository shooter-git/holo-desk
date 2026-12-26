/**
 * HO[LO] Engine's own renders: a song (a track's freeze, a bounce) rendered here, offline, because
 * installed plugins it plays are on this computer. Only a plugin host ever loads a plugin; every other
 * render plays frozen renders.
 *
 * Each render has fresh instances of its plugins, loaded from the states the studio sends (which
 * proves those states are whole), in helpers of their own, in offline mode where the plugin has one:
 * what plays live meanwhile goes on as it was. The render itself runs on a thread of its own
 * (render-job-thread.ts); what it needs besides is asked of the studio as it goes.
 */
import type { Worker } from 'node:worker_threads';
import type { FromCompanion, HostedInstanceSpec, ToCompanion } from '@holo/engine/companion';
import type { Project } from '@holo/session';
import type { PluginCatalog } from './catalog.ts';
import { type HubOptions, PluginHub } from './hub.ts';
import type { FromRenderJob, RenderJobData, ToRenderJob } from './render-job-thread.ts';

type RenderMsg = Extract<ToCompanion, { type: 'render' }>;

export interface RenderJobsOptions {
  addon: string;
  exe: string;
  catalog: PluginCatalog;
  host: HubOptions['host'];
  /** A render's thread (render-job-thread.ts, or its bundled copy). */
  thread(data: RenderJobData): Worker;
  post: (msg: FromCompanion, transfer?: ArrayBuffer[]) => void;
  log: (line: string) => void;
  env?: NodeJS.ProcessEnv;
}

interface Job {
  id: string;
  worker: Worker;
  hub: PluginHub;
  stopped: boolean;
}

export class RenderJobs {
  private readonly o: RenderJobsOptions;
  private readonly jobs = new Map<string, Job>();

  constructor(o: RenderJobsOptions) {
    this.o = o;
  }

  get busy(): number {
    return this.jobs.size;
  }

  start(msg: RenderMsg): void {
    if (this.jobs.has(msg.id)) return;
    const project = msg.project as Project;
    const worker = this.o.thread({ addon: this.o.addon });
    const done = (m: {
      channels?: Float32Array[];
      sampleRate?: number;
      taps?: Record<string, Float32Array[]>;
      error?: string;
    }) => {
      if (!this.jobs.has(msg.id)) return;
      this.jobs.delete(msg.id);
      const transfer = [...(m.channels ?? []), ...Object.values(m.taps ?? {}).flat()].map(
        (c) => c.buffer as ArrayBuffer,
      );
      this.o.post(
        {
          type: 'renderDone',
          id: msg.id,
          ...(m.channels ? { channels: m.channels, sampleRate: m.sampleRate } : {}),
          ...(m.taps ? { taps: m.taps } : {}),
          ...(m.error ? { error: m.error } : {}),
        },
        transfer,
      );
      void job.hub.close().finally(() => worker.terminate());
    };
    const hub = new PluginHub({
      exe: this.o.exe,
      catalog: this.o.catalog,
      host: this.o.host,
      // (what its plugins say: a crash ends the render)
      post: (m) => {
        if (m.type === 'hostedStatus' && m.status === 'crashed') done({ error: m.error ?? 'A plugin crashed' });
      },
      toBridge: (m) => worker.postMessage(m satisfies ToRenderJob),
      log: this.o.log,
      isolation: 'each',
      settingsDir: null,
      windows: false,
      offline: true,
      ...(this.o.env ? { env: this.o.env } : {}),
    });
    hub.rate = project.sampleRate ?? 48000;
    const job: Job = { id: msg.id, worker, hub, stopped: false };
    this.jobs.set(msg.id, job);
    worker.on('message', (m: FromRenderJob) => {
      if (m.type === 'ask') this.o.post({ type: 'renderAsk', id: msg.id, ...withoutType(m) });
      else if (m.type === 'progress') this.o.post({ type: 'renderProgress', id: msg.id, line: m.line });
      else if (m.type === 'done') done(m);
      else hub.fromBridge(m);
    });
    worker.on('error', (err) => done({ error: `The render stopped: ${err.message}` }));
    worker.on('exit', () => done({ error: 'The render stopped' }));
    void this.load(job, msg.instances).then((why) => {
      if (job.stopped || !this.jobs.has(msg.id)) return;
      if (why) return done({ error: why });
      this.o.log(`Rendering ${msg.instances.length} installed plugin${msg.instances.length === 1 ? '' : 's'} offline`);
      worker.postMessage({
        type: 'go',
        project,
        from: msg.from,
        to: msg.to,
        whole: msg.whole === true,
        tail: msg.tail,
        finish: msg.finish ?? true,
        loop: msg.loop ?? true,
        ...(msg.taps?.length ? { taps: msg.taps } : {}),
      } satisfies ToRenderJob);
    });
  }

  /** Its plugins loaded, with the song's states: why not, when one couldn't be. */
  private async load(job: Job, instances: HostedInstanceSpec[]): Promise<string | null> {
    this.o.post({ type: 'renderProgress', id: job.id, line: 'Loading its plugins' });
    job.hub.sync(instances);
    const states = await job.hub.settled();
    const bad = states.find((s) => s.status !== 'ready');
    if (!bad) return null;
    return bad.status === 'missing'
      ? `${bad.name} isn’t installed on this computer`
      : `${bad.name} couldn’t be loaded to render it`;
  }

  answer(msg: Extract<ToCompanion, { type: 'renderAnswer' }>): void {
    const job = this.jobs.get(msg.id);
    if (!job) return;
    const { type: _t, id: _id, ...rest } = msg;
    // (the bytes are a view of the studio's frame: copied, so the frame can go)
    const bytes = rest.bytes ? rest.bytes.slice() : undefined;
    job.worker.postMessage(
      { type: 'answer', ...rest, ...(bytes ? { bytes } : {}) } satisfies ToRenderJob,
      bytes ? [bytes.buffer as ArrayBuffer] : [],
    );
  }

  stop(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.stopped = true;
    this.jobs.delete(id);
    this.o.post({ type: 'renderDone', id, error: 'Stopped' });
    void job.hub.close().finally(() => job.worker.terminate());
  }

  /** The studio went: its renders go with it. */
  stopAll(): void {
    for (const id of [...this.jobs.keys()]) this.stop(id);
  }

  async close(): Promise<void> {
    const all = [...this.jobs.values()];
    this.jobs.clear();
    await Promise.all(all.map((j) => j.hub.close().finally(() => j.worker.terminate())));
  }
}

function withoutType<T extends { type: string }>(m: T): Omit<T, 'type'> {
  const { type: _t, ...rest } = m;
  return rest;
}
