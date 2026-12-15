/**
 * The creation runner (`pnpm runner`, or `holo runner`): runs a creation's own renderer on this
 * computer when the studio asks, so you can hear a song as the creation itself plays it (its samples,
 * its halls, its mastering) beside HO[LO]'s mix.
 *
 * HO[LO]'s server never runs commands (it may be in Docker, and anyone on your network can reach it).
 * The runner does, and only one kind: the render command a creation declares in its own
 * holo.creation.json, with the piece's name checked, the song handed over as a session file in a
 * scratch folder and the renderer told to write only into another. The WAV it makes is added to the
 * song as an audio track, soloed, as one undoable step.
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { startAgentRunner } from '@holo/agent/runner';
import { speechRunner } from '@holo/agent/speech';
import { tailnetRunner } from '@holo/host/tailnet-runner';
import { newAudioTrack, newRegion, type Op, type Project, secondsToTick } from '@holo/session';
import { creationsIn, type Found, findCreation, type MusicJob, musicRemove, musicSend } from './music-send.ts';
import { readRunnerKey, runnerKeyFile } from './runner-key.ts';
import { stopOnSignal } from './stop-on-signal.ts';

/** A render the studio asked for: a piece of a creation, as the song (`project`) is now. */
export interface RenderJob {
  id: string;
  creation: string;
  creationId?: string | null;
  piece: string;
  project: string;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const LIMIT_MS = 45 * 60 * 1000;

/** The file a render wrote: the output path, whose last part may be a pattern ("*.wav"). */
function outputFile(path: string): string | null {
  const name = basename(path);
  if (!name.includes('*')) return existsSync(path) ? path : null;
  const dir = dirname(path);
  if (!existsSync(dir)) return null;
  const re = new RegExp(
    `^${name
      .split('*')
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  );
  const hits = readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return hits[0] ?? null;
}

/**
 * Runs a creation's own renderer for a render the studio asked for, and brings its WAV back into the
 * song as a soloed audio track. `found`: the creation (null: not here). `say` tells the studio how it
 * goes.
 */
export async function renderPiece(
  job: RenderJob,
  o: { base: string; found: Found | null; where: string; say: (line: string) => void },
): Promise<void> {
  const { base, found, say } = o;
  const started = Date.now();
  const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${base}${path}`, init);
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `${path}: ${res.status}`);
    return body;
  };
  const spec = found?.manifest.render;
  if (!found || !spec || !NAME.test(job.piece) || !Array.isArray(spec.command) || !spec.command.length) {
    throw new Error(`${job.creation} has no render command in its holo.creation.json (in ${o.where})`);
  }
  const scratch = mkdtempSync(join(tmpdir(), 'holo-render-'));
  try {
    const sessions = join(scratch, 'sessions');
    const out = join(scratch, 'out');
    mkdirSync(sessions);
    mkdirSync(out);
    const session = await fetch(`${base}/api/renders/${job.id}/session`);
    if (!session.ok) throw new Error('The song could not be read from HO[LO]');
    const text = await session.text();
    writeFileSync(join(sessions, `${job.piece}.holo.json`), text);
    // and its own audio files beside it, as Send leaves them in the creation (<piece>.audio/)
    for (const f of (JSON.parse(text) as Project).files ?? []) {
      if (!/^aud_[a-z0-9]+$/.test(f.id)) continue;
      const res = await fetch(`${base}/api/projects/${job.project}/files/${f.id}`);
      if (!res.ok) continue;
      const ext = /\.[a-z0-9]{2,5}$/i.exec(f.name)?.[0]?.toLowerCase() ?? '.wav';
      mkdirSync(join(sessions, `${job.piece}.audio`), { recursive: true });
      writeFileSync(join(sessions, `${job.piece}.audio`, `${f.id}${ext}`), new Uint8Array(await res.arrayBuffer()));
    }
    const fill = (s: string) =>
      s.replaceAll('{piece}', job.piece).replaceAll('{out}', out).replaceAll('{sessions}', sessions);
    const [cmd, ...args] = spec.command.map(fill);
    const env = {
      ...process.env,
      ...Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, fill(v)])),
    };
    say(`${found.manifest.title} renders ${job.piece}: ${[cmd, ...args].join(' ')}`);
    const tail: string[] = [];
    const code = await new Promise<number>((done, fail) => {
      const child = spawn(cmd as string, args, { cwd: found.root, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        fail(new Error(`The render took longer than ${LIMIT_MS / 60000} minutes`));
      }, LIMIT_MS);
      let last = 0;
      let pending = '';
      const lines = (chunk: Buffer) => {
        const text = pending + chunk.toString();
        const parts = text.split(/\r?\n/);
        pending = parts.pop() ?? '';
        for (const raw of parts) {
          const line = raw.trimEnd();
          if (!line) continue;
          tail.push(line);
          if (tail.length > 20) tail.shift();
          // a few lines a second is plenty for a progress line
          const now = Date.now();
          if (now - last > 300) {
            last = now;
            say(line);
          }
        }
      };
      child.stdout.on('data', lines);
      child.stderr.on('data', lines);
      child.on('error', (err) => {
        clearTimeout(timer);
        fail(err);
      });
      child.on('close', (c) => {
        clearTimeout(timer);
        done(c ?? 1);
      });
    });
    if (code !== 0) throw new Error(`The renderer stopped (exit ${code}):\n${tail.slice(-8).join('\n')}`);
    const file = outputFile(fill(spec.output));
    if (!file || !resolve(file).startsWith(resolve(out) + sep)) {
      throw new Error(`The renderer finished but wrote no ${spec.output} into the scratch folder`);
    }
    say(`uploading ${(statSync(file).size / 1e6).toFixed(1)} MB`);
    const title = found.manifest.title;
    const up = await api<{ id: string; seconds?: number; rate?: number; channels?: number }>(
      `/api/projects/${job.project}/files?name=${encodeURIComponent(`${title} render of ${job.piece}.wav`)}`,
      { method: 'POST', headers: { 'content-type': 'application/x-holo-audio' }, body: readFileSync(file) },
    );
    if (!up.seconds || !up.rate || !up.channels) throw new Error('HO[LO] could not read the rendered WAV');
    // on its own track at the top, replacing the last render, soloed so Play is the creation's sound
    const project = await api<Project>(`/api/projects/${job.project}`);
    const trackId = `trk_render_${job.creation.replace(/[^a-z0-9]/g, '_')}`;
    const existing = project.tracks.find((t) => t.id === trackId);
    const ops: Op[] = [
      {
        op: 'addFile',
        file: {
          id: up.id,
          name: `${title} render of ${job.piece}.wav`,
          seconds: up.seconds,
          rate: up.rate,
          channels: up.channels,
        },
      },
    ];
    if (existing) for (const r of existing.regions) ops.push({ op: 'removeRegion', track: trackId, region: r.id });
    else ops.push({ op: 'addTrack', track: { ...newAudioTrack(`${title} render`, '#9aa3b2'), id: trackId }, index: 0 });
    const length = Math.max(1, Math.round(secondsToTick(project.tempo, up.seconds)));
    const region = newRegion(0, length, `Rendered by ${title}`);
    region.audio = { file: up.id, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    ops.push(
      { op: 'addRegion', track: trackId, region },
      { op: 'updateChannel', target: trackId, patch: { solo: true } },
    );
    await api(`/api/projects/${job.project}/ops`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ops,
        author: title,
        label: `its own render of ${job.piece} (soloed: unsolo it to hear the studio's mix)`,
      }),
    });
    console.log(`[${job.piece}] done in ${Math.round((Date.now() - started) / 1000)} s`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A queue of renders, one at a time: each told to the studio as it goes, done or failed. */
export function renderQueue(
  send: (msg: unknown) => void,
  render: (job: RenderJob, say: (line: string) => void) => Promise<void>,
): (job: RenderJob) => void {
  const queue: RenderJob[] = [];
  let busy = false;
  const next = async () => {
    if (busy) return;
    const job = queue.shift();
    if (!job) return;
    busy = true;
    try {
      await render(job, (line) => {
        console.log(`[${job.piece}] ${line}`);
        send({ type: 'render-progress', id: job.id, line });
      });
      send({ type: 'render-done', id: job.id });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[${job.piece}] failed: ${message}`);
      send({ type: 'render-failed', id: job.id, error: message });
    } finally {
      busy = false;
      void next();
    }
  };
  return (job) => {
    queue.push(job);
    void next();
  };
}

/** A render job as the host sends one, checked. */
export function renderJobOf(msg: Record<string, unknown>): RenderJob {
  return {
    id: String(msg.id),
    creation: String(msg.creation),
    creationId: typeof msg.creationId === 'string' ? msg.creationId : null,
    piece: String(msg.piece),
    project: String(msg.project),
  };
}

export async function runner(base: string, creationsDir: string): Promise<void> {
  const name = `runner on ${hostname()}`;
  const repo = resolve(import.meta.dirname, '../../..');
  let ws: WebSocket | null = null;
  const send = (msg: unknown) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  // the in-app agent's jobs, sign-ins and updates (@holo/agent): they run beside renders, never in their queue
  const agent = startAgentRunner({ base, send, repo });
  // Settings › Other devices: Tailscale on this computer, read and driven here (the server runs no commands)
  const tailnet = tailnetRunner(send);
  // speech to text for the agent's voice requests: set up when asked, run for each recording, here
  const speech = speechRunner({ base, send });
  // a harness runs in a process group of its own: it doesn't hear the terminal's Ctrl C; nor would a
  // `tailscale login` the runner started be stopped by the runner's exit
  stopOnSignal(() => {
    tailnet.stop();
    speech.stop();
    agent.stop();
  });

  // renders, one at a time, by each creation's own renderer
  const render = renderQueue(send, (job, say) =>
    renderPiece(job, {
      base,
      found: findCreation(creationsDir, job.creation, job.creationId),
      where: creationsDir,
      say,
    }),
  );

  // the server's key, read on each connection (the server makes it the first time it starts)
  let keyless = false;
  const connect = () => {
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`);
    ws = socket;
    socket.onopen = () => {
      const caps = { render: true, music: true, musicRemove: true, ...agent.caps, ...tailnet.caps, ...speech.caps };
      const key = readRunnerKey(repo);
      // the creations it has (by id): the studio hands it only theirs when another runner has others
      const creations = creationsIn(creationsDir).map((c) => ({ id: c.manifest.id ?? null, name: c.manifest.name }));
      socket.send(JSON.stringify({ type: 'hello', role: 'runner', name, caps, creations, ...(key ? { key } : {}) }));
      // the agent's harnesses are looked for without holding up the socket (only a keyed runner gets its jobs)
      if (key) {
        agent.connected();
        speech.connected();
      }
      console.log(`Creation runner connected to ${base} (creations in ${creationsDir}). Waiting for renders…`);
      if (!key && !keyless) {
        keyless = true;
        console.log(
          `The agent needs the runner key (${runnerKeyFile(repo)}, or HOLO_RUNNER_KEY), which couldn’t be read: renders work without it.`,
        );
      }
    };
    socket.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data)) as Record<string, unknown>;
        if (agent.handle(msg)) return;
        if (tailnet.handle(msg)) return;
        if (speech.handle(msg)) return;
        if (msg.type === 'music-send') {
          void musicSend(msg as unknown as MusicJob, { base, creationsDir }).then(send);
          return;
        }
        // a piece taken out of a private creation here (its song moved to the bin in the studio, say)
        if (msg.type === 'music-remove') {
          void musicRemove(msg as unknown as MusicJob, { base, creationsDir }).then(send);
          return;
        }
        if (msg.type !== 'render') return;
        render(renderJobOf(msg));
      } catch {
        // not for us
      }
    };
    socket.onclose = () => {
      ws = null;
      setTimeout(connect, 3000);
    };
    socket.onerror = () => undefined;
  };
  connect();
  await new Promise<never>(() => undefined);
}
