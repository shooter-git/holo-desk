/**
 * The process a bounce on the host is rendered in (host-bounce.ts forks one per bounce, at the lowest
 * priority). It renders the song as the studio's own bounce does (apps/web/src/audio/render.worker.ts):
 * the same engine and the same options, its samples and recordings read from the data folder, the
 * result a 24-bit WAV, or a 24-bit FLAC of the same samples (the same encoder as the studio's,
 * @holo/music/flac-encode). So the file is the one that studio would have made. On a host with cores
 * to spare the render is split over threads of this process (`threads`): the same file to the byte.
 *
 * A track's freeze is rendered here too: the track alone through its plugins (@holo/agent/edits
 * freezeCopy), from the song's start to where its tail falls silent, a 32-bit float WAV (the render
 * to the number) written as one of the song's audio files.
 *
 * In: `{type: 'run', id, input}`. Out: `{type: 'progress', id, line}`, then `{type: 'done', id,
 * seconds}` (the file written where it was told to; a freeze's with its rate and channels) or
 * `{type: 'failed', id, error}`.
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { availableParallelism, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { freezeCopy, type StemsBy, stemSongs, trimSilence } from '@holo/agent/edits';
import { encodeWav, type RenderCosts, type RenderSplit, renderSession } from '@holo/engine';
import { dataFolderSource, renderThreads, renderWorkersFor } from '@holo/engine/node';
import { flushCompiled } from '@holo/host/node-flags';
import { ZipWriter } from '@holo/music';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import type { Project } from '@holo/session';
import { writeWav } from './audio-files.ts';
import { threadsAllowed } from './host-bounce.ts';

interface Input {
  dataDir: string;
  project: Project;
  /** The stretch of the song, ticks. */
  from: number;
  to: number;
  /** The whole song: `to` is its written end. */
  whole?: boolean;
  /** How long it rings on after, seconds. */
  tail: number;
  /** Where the file is written. */
  part: string;
  /** The song's stems, a WAV (or FLAC) for each track in one ZIP, instead of its mix. */
  stems?: boolean;
  /** A stem for each stack and each track in no stack, instead of one a track. */
  stemsBy?: StemsBy;
  /** A FLAC (each stem a FLAC in the ZIP) instead of a WAV, the same 24-bit samples, tagged with these (a stem titled by its name). */
  format?: 'flac';
  tags?: FlacTags;
  /** A track's freeze instead: rendered alone through its plugins (freezeCopy), written to `part` as a float WAV. */
  freeze?: { track: string };
}

try {
  setPriority(19);
} catch {
  // (the server set it already, where it may)
}
try {
  // should the host run out of memory, this is what the system stops, not the server
  writeFileSync('/proc/self/oom_score_adj', '900');
} catch {
  // (no such thing here: not Linux, or not allowed)
}

const parent = process.ppid;
const send = (msg: Record<string, unknown>) => {
  if (process.connected) process.send?.(msg);
};

const read = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

/**
 * A bounce on the host's other cores (the engine's render.ts, RenderOptions.split): the same file,
 * sooner. The threads share the song's strips out by what each cost the last time the song was
 * bounced here, kept beside its bounces; a song bounced for the first time goes by guesses, brought
 * to this host's speed by what its last bounce of any song found. Null: one engine (a host with
 * fewer than three cores to itself, or told to).
 */
function threads(dataDir: string, song: string): RenderSplit | null {
  const workers = renderWorkersFor(availableParallelism(), threadsAllowed());
  if (workers < 2) return null;
  // (a folder of their own: a song's folder holds its bounces and nothing else)
  const kept = join(dataDir, 'bounces', '.render');
  const all = join(kept, 'host.json');
  const own = join(kept, `${song.replace(/[^\w-]/g, '')}.json`);
  const costs = (read(own) ?? read(all)) as Partial<RenderCosts> | null;
  const keep = (path: string, what: unknown) => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.part`, JSON.stringify(what));
      renameSync(`${path}.part`, path);
    } catch {
      // (nowhere to keep it: the next bounce goes by guesses)
    }
  };
  return {
    ...renderThreads(workers),
    costs:
      costs?.scale && typeof costs.scale.tracks === 'number' && typeof costs.scale.buses === 'number'
        ? { scale: costs.scale, strips: costs.strips && typeof costs.strips === 'object' ? costs.strips : {} }
        : null,
    learned(found) {
      keep(own, found);
      keep(all, { scale: found.scale, strips: {} });
    },
  };
}

async function bounce(input: Input, line: (text: string) => void): Promise<number> {
  const { project } = input;
  // (a host where the threads can't even be set up bounces on one engine, as before there were any)
  let split: RenderSplit | null = null;
  try {
    split = threads(input.dataDir, project.id);
  } catch {
    split = null;
  }
  const out = await renderSession(project, dataFolderSource(input.dataDir, project.id), {
    sampleRate: project.sampleRate ?? 48000,
    from: input.from,
    to: input.to,
    whole: input.whole === true,
    tail: input.tail,
    ...(split ? { split } : {}),
    onProgress: line,
  });
  if (out.errors.length) throw new Error(`The engine stopped: ${out.errors[0]}`);
  mkdirSync(dirname(input.part), { recursive: true });
  if (input.format === 'flac')
    writeParts(input.part, encodeFlacParts(out.channels, out.sampleRate, flacOptions(input)));
  else writeFileSync(input.part, encodeWav(out.channels, out.sampleRate, 'pcm24'));
  return (out.channels[0]?.length ?? 0) / out.sampleRate;
}

/** A FLAC's tags: the bounce's, a stem's titled by its name. */
const flacOptions = (input: Input, title?: string) =>
  input.tags ? { tags: { ...input.tags, ...(title === undefined ? {} : { title }) } } : {};

/** A file written from its parts, one after another (a FLAC as it was encoded: never joined in memory). */
function writeParts(path: string, parts: readonly Uint8Array[]): void {
  const fd = openSync(path, 'w');
  try {
    for (const p of parts) for (let done = 0; done < p.length; ) done += writeSync(fd, p, done, p.length - done);
  } finally {
    closeSync(fd);
  }
}

/**
 * The song's stems: each track the mix is made of rendered alone (the others switched off, the
 * song's finish left out), one after another into a ZIP. A stem's sound is let go once it's written,
 * so the job holds one at a time however many there are. Each render is split over the host's
 * threads as a bounce is, by what the song's last bounce learned; what a one-track song costs is
 * not kept, so the next bounce of the whole song is laid out as it was.
 */
async function stems(input: Input, line: (text: string) => void): Promise<number> {
  const list = stemSongs(input.project, input.stemsBy, input.format === 'flac' ? 'flac' : 'wav');
  if (!list.length) throw new Error('Nothing in the song would be heard: no track has anything to play');
  let split: RenderSplit | null = null;
  try {
    const all = threads(input.dataDir, input.project.id);
    split = all ? { ...all, learned: undefined } : null;
  } catch {
    split = null;
  }
  mkdirSync(dirname(input.part), { recursive: true });
  const zip = new ZipWriter(input.part);
  let seconds = 0;
  try {
    for (const [i, stem] of list.entries()) {
      const said = `Stem ${i + 1} of ${list.length}, ${stem.name}`;
      line(said);
      const out = await renderSession(stem.song, dataFolderSource(input.dataDir, input.project.id), {
        sampleRate: input.project.sampleRate ?? 48000,
        from: input.from,
        to: input.to,
        whole: input.whole === true,
        tail: input.tail,
        finish: false,
        ...(split ? { split } : {}),
        onProgress: (text) => line(`${said}: ${text}`),
      });
      if (out.errors.length) throw new Error(`The engine stopped on ${stem.name}: ${out.errors[0]}`);
      if (input.format === 'flac')
        zip.addParts(stem.file, encodeFlacParts(out.channels, out.sampleRate, flacOptions(input, stem.name)));
      else zip.add(stem.file, encodeWav(out.channels, out.sampleRate, 'pcm24'));
      seconds = Math.max(seconds, (out.channels[0]?.length ?? 0) / out.sampleRate);
    }
  } finally {
    zip.close();
  }
  return seconds;
}

/**
 * A track's freeze: the song its render is made from (freezeCopy: the track alone through its
 * plugins, what its side chains listen to playing unheard), rendered at the song's rate from its start
 * to the music's end and the tail after it, the silence at the end taken off, and written as a 32-bit
 * float WAV (whole, or not at all). What strips cost here isn't kept: the song's own bounce is laid
 * out by its own.
 */
async function freeze(
  input: Input,
  line: (text: string) => void,
): Promise<{ seconds: number; rate: number; channels: number }> {
  const track = input.freeze?.track ?? '';
  const job = freezeCopy(input.project, track);
  let split: RenderSplit | null = null;
  try {
    const all = threads(input.dataDir, input.project.id);
    split = all ? { ...all, learned: undefined } : null;
  } catch {
    split = null;
  }
  const out = await renderSession(job.song, dataFolderSource(input.dataDir, input.project.id), {
    sampleRate: input.project.sampleRate ?? 48000,
    from: 0,
    to: job.to,
    whole: true,
    tail: job.tail,
    finish: false,
    loop: false,
    ...(split ? { split } : {}),
    onProgress: line,
  });
  if (out.errors.length) throw new Error(`The engine stopped: ${out.errors[0]}`);
  const channels = trimSilence(out.channels);
  mkdirSync(dirname(input.part), { recursive: true });
  writeWav(input.part, channels, out.sampleRate);
  return { seconds: (channels[0]?.length ?? 0) / out.sampleRate, rate: out.sampleRate, channels: channels.length };
}

process.on('message', (raw) => {
  const msg = raw as { type?: string; id?: string; input?: Input };
  if (msg.type !== 'run' || typeof msg.id !== 'string' || !msg.input) return;
  const id = msg.id;
  let last = 0;
  const run = (input: Input, line: (text: string) => void): Promise<number | { seconds: number }> =>
    input.freeze ? freeze(input, line) : input.stems ? stems(input, line) : bounce(input, line);
  run(msg.input, (text) => {
    // (the render doesn't stop to listen: a server that went without stopping it is noticed here)
    if (process.ppid !== parent) process.exit(1);
    const now = Date.now();
    if (now - last < 200) return;
    last = now;
    send({ type: 'progress', id, line: text.slice(0, 120) });
  }).then(
    (done) => send({ type: 'done', id, ...(typeof done === 'number' ? { seconds: done } : done) }),
    (err: unknown) => send({ type: 'failed', id, error: err instanceof Error ? err.message : String(err) }),
  );
});

process.on('disconnect', () => process.exit(0));

// (ended with a signal once it's done: what it compiled is kept now)
flushCompiled();
