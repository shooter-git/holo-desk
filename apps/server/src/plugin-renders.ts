/**
 * Freezes through a plugin host: a track whose installed plugins play on a computer linked here as a
 * plugin host (HO[LO] Engine --serve) is rendered there, by fresh instances of its plugins, offline.
 * Only a plugin host loads a plugin; the host's own renders play frozen renders.
 *
 * In the host's queue (host-bounce.ts) such a freeze runs like any other, its "rendering process"
 * standing in for the plugin host: the song's freeze copy (freezeCopy, with the plugins that host
 * plays) goes to it as a `plugin-render` request, with a ticket of its own; the host fetches what the
 * render needs from here (packs, the song's audio and plugin states, by their usual addresses), renders
 * it, and uploads the WAV with the ticket (PUT /api/plugin-renders/:ticket), straight to where the
 * queue expects the render. Then the track is frozen to it, as with any freeze.
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { freezeCopy } from '@holo/agent/edits';
import { freezeHosted, type HostedPlugin, newId, type Project } from '@holo/session';
import type { FastifyInstance } from 'fastify';
import type { ChildLike } from './agent/measure/runner.ts';
import type { BounceAsk } from './host-bounce.ts';
import type { Live } from './live.ts';

/** How long a plugin host may take over one render (ms). */
const RENDER_MS = 60 * 60 * 1000;
/** The most a render's WAV may be (bytes): an hour of 32-bit stereo at 96 kHz, with room. */
const MAX_BYTES = 2 ** 31 - 1;

interface Ticket {
  path: string;
  done: (ok: boolean) => void;
}

export class PluginRenders {
  private readonly live: Live;
  private readonly tickets = new Map<string, Ticket>();

  constructor(live: Live) {
    this.live = live;
  }

  /** Whether a song's installed plugin plays on a plugin host linked here and connected. */
  readonly reachable = (h: HostedPlugin): boolean => this.live.pluginHostLink(h.host) !== null;

  /**
   * The stand-in for a freeze's rendering process, when its plugins play on one plugin host linked
   * here (null: the host renders it itself).
   */
  delegate(ask: BounceAsk): ChildLike | null {
    if (!ask.freeze) return null;
    const hosts = new Set(freezeHosted(ask.song, ask.freeze.track).map((h) => h.host));
    if (hosts.size !== 1) return null;
    const host = [...hosts][0] as string;
    if (!this.live.pluginHostLink(host)) return null;
    return new RemoteRender(this, host, ask.song);
  }

  /** A ticket to upload one render to `path`; told when it's there (or not). */
  ticket(path: string, done: (ok: boolean) => void): string {
    const t = randomBytes(24).toString('base64url');
    this.tickets.set(t, { path, done });
    return t;
  }

  forget(ticket: string): void {
    this.tickets.delete(ticket);
  }

  take(ticket: string): Ticket | null {
    const t = this.tickets.get(ticket) ?? null;
    this.tickets.delete(ticket);
    return t;
  }

  /** Asks the plugin host to render, and waits for its answer. */
  ask(host: string, msg: Record<string, unknown>) {
    const link = this.live.pluginHostLink(host);
    if (!link) return Promise.resolve({ ok: false, error: 'The plugin host went away' });
    return this.live.request(link, msg, RENDER_MS, true);
  }
}

/** A freeze's rendering process, played by a plugin host: it says what a host-bounce-child says. */
class RemoteRender extends EventEmitter implements ChildLike {
  readonly pid = undefined;
  private ended = false;
  private ticketId = '';
  /** Its plugin's other outputs' tickets and where each lands (the song's audio folder, a file of its own). */
  private outs: { pair: number; bus: string; id: string; path: string; ticket: string }[] = [];
  /** Done, its files said: they're the queue's now (stopped before, what arrived of them goes). */
  private delivered = false;
  private readonly renders: PluginRenders;
  private readonly host: string;
  private readonly song: Project;

  constructor(renders: PluginRenders, host: string, song: Project) {
    super();
    this.renders = renders;
    this.host = host;
    this.song = song;
  }

  send(raw: unknown): boolean {
    const msg = raw as { type?: string; id?: string; input?: { part?: string; freeze?: { track?: string } } };
    if (msg.type !== 'run' || !msg.id || !msg.input?.part || !msg.input.freeze?.track) return false;
    void this.run(msg.id, msg.input.part, msg.input.freeze.track);
    return true;
  }

  private async run(id: string, part: string, track: string): Promise<void> {
    const say = (m: Record<string, unknown>) => {
      if (!this.ended) this.emit('message', { id, ...m });
    };
    try {
      // (the freeze copy as the host makes it, with the plugins that plugin host plays)
      const job = freezeCopy(this.song, track, (h) => h.host === this.host);
      mkdirSync(dirname(part), { recursive: true });
      let uploaded: (ok: boolean) => void = () => {};
      const landed = new Promise<boolean>((r) => {
        uploaded = r;
      });
      this.ticketId = this.renders.ticket(part, uploaded);
      // (its plugin's other outputs, each into a bus of its own: a file each, beside the render, by a ticket of its own)
      const arrived: Promise<boolean>[] = [];
      this.outs = (job.outputs ?? []).map((o) => {
        const id = newId('aud');
        const path = join(dirname(part), `${id}.wav`);
        let got: (ok: boolean) => void = () => {};
        arrived.push(
          new Promise<boolean>((r) => {
            got = r;
          }),
        );
        return { ...o, id, path, ticket: this.renders.ticket(path, (ok) => got(ok)) };
      });
      say({ type: 'progress', line: 'Rendering on the plugin host' });
      const answer = (await this.renders.ask(this.host, {
        type: 'plugin-render',
        project: this.song.id,
        song: job.song,
        to: job.to,
        tail: job.tail,
        ticket: this.ticketId,
        ...(this.outs.length
          ? { outputs: this.outs.map((o) => ({ pair: o.pair, bus: o.bus, ticket: o.ticket })) }
          : {}),
      })) as {
        ok: boolean;
        error?: string;
        seconds?: number;
        rate?: number;
        channels?: number;
        outputs?: { pair?: number; seconds?: number; channels?: number }[];
      };
      if (!answer.ok) throw new Error(answer.error ?? 'The plugin host couldn’t render it');
      if (!(await landed)) throw new Error('The plugin host’s render didn’t arrive');
      // (a plugin host from before outputs were rendered says nothing of them: it renders its first alone)
      const said = new Map((answer.outputs ?? []).map((o) => [o.pair, o]));
      if (this.outs.some((o) => !said.has(o.pair)))
        throw new Error(
          'The plugin host’s HO[LO] Engine renders a plugin’s first output alone: update it (it updates itself when it’s quiet) to freeze its other outputs too',
        );
      if (!(await Promise.all(arrived)).every(Boolean)) throw new Error('The plugin host’s renders didn’t all arrive');
      this.delivered = true;
      say({
        type: 'done',
        seconds: answer.seconds ?? 0,
        rate: answer.rate ?? 48000,
        channels: answer.channels ?? 2,
        ...(this.outs.length
          ? {
              outputs: this.outs.map((o) => ({
                pair: o.pair,
                id: o.id,
                seconds: said.get(o.pair)?.seconds ?? 0,
                channels: said.get(o.pair)?.channels === 1 ? 1 : 2,
              })),
            }
          : {}),
      });
    } catch (err) {
      for (const o of this.outs) rmSync(o.path, { force: true });
      say({ type: 'failed', error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.renders.forget(this.ticketId);
      for (const o of this.outs) this.renders.forget(o.ticket);
    }
  }

  kill(): boolean {
    if (this.ended) return false;
    this.ended = true;
    this.renders.forget(this.ticketId);
    for (const o of this.outs) this.renders.forget(o.ticket);
    if (!this.delivered) for (const o of this.outs) rmSync(o.path, { force: true });
    this.emit('exit');
    return true;
  }
}

/** Where a plugin host uploads a render it was asked for, by its ticket (good once). */
export function pluginRenderRoutes(app: FastifyInstance, renders: PluginRenders): void {
  app.addContentTypeParser('application/x-holo-render', (_req, payload, done) => done(null, payload));
  app.put<{ Params: { ticket: string } }>(
    '/api/plugin-renders/:ticket',
    { bodyLimit: MAX_BYTES },
    async (req, reply) => {
      const t = renders.take(req.params.ticket);
      if (!t) return reply.code(404).send({ error: 'No such render asked for' });
      try {
        await pipeline(req.body as NodeJS.ReadableStream, createWriteStream(t.path));
        t.done(true);
        return { ok: true };
      } catch (err) {
        rmSync(t.path, { force: true });
        t.done(false);
        return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );
}
