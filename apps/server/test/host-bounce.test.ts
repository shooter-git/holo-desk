import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource, renderWorkersFor } from '@holo/engine/node';
import { decodeFlac } from '@holo/music';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import { newProject, newRegion, type Project, type Track } from '@holo/session';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { BOUNCE_STOPPED, bounceFileName, HostBounces, threadsAllowed } from '../src/host-bounce.ts';
import { BAR, FakeChild, takeWorld } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-host-bounce-'));
  made.push(dir);
  return join(dir, 'data');
};

/** A queue whose rendering processes are stand-ins, each kept to be spoken through. */
function fakes(options: { limitMs?: number; waiting?: number } = {}) {
  const dataDir = scratch();
  const children: FakeChild[] = [];
  const bounces = new HostBounces({
    dataDir,
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    ...options,
  });
  const ask = (title = 'Song', id = 'prj_one') => {
    const song = newProject(title);
    song.id = id;
    return bounces.start({ song, from: 0, to: BAR * 4, tail: 3, name: title });
  };
  /** The stand-in writes its file where it was told to, as the child does before it says it's done. */
  const wrote = (child: FakeChild, bytes = 'RIFF') => {
    const input = child.sent[0]?.input as { part: string };
    writeFileSync(input.part, bytes);
    return input.part;
  };
  return { dataDir, bounces, children, ask, wrote };
}

const settled = () => new Promise((done) => setImmediate(done));

describe('a bounce’s file name', () => {
  it('is when it was made and what it’s of, with nothing a folder can’t hold', () => {
    const at = new Date('2026-03-04T05:06:07.890Z');
    expect(bounceFileName('Lantern Sketch (cycle)', at)).toBe('2026-03-04 05.06.07 Lantern Sketch (cycle).wav');
    expect(bounceFileName('../../etc/passwd: "x"', at)).toBe('2026-03-04 05.06.07 ....etcpasswd x.wav');
    expect(bounceFileName('  ', at)).toBe('2026-03-04 05.06.07 Bounce.wav');
    expect(bounceFileName('é'.repeat(4) + 'a'.repeat(120), at)).toHaveLength(20 + 80 + 4);
    expect(bounceFileName('Lantern Sketch', at, 'flac')).toBe('2026-03-04 05.06.07 Lantern Sketch.flac');
    expect(bounceFileName('Lantern Sketch (stems)', at, 'zip')).toBe('2026-03-04 05.06.07 Lantern Sketch (stems).zip');
  });
});

describe('the bounces the host makes', () => {
  afterEach(() => vi.useRealTimers());

  it('starts nothing until one is asked for, then one process for it', () => {
    const { bounces, children, ask } = fakes();
    expect(children).toHaveLength(0);
    expect(bounces.busy()).toBe(false);
    const job = ask();
    expect(job).toMatchObject({ project: 'prj_one', name: 'Song', state: 'running', lost: false, file: null });
    expect(children).toHaveLength(1);
    expect(bounces.busy()).toBe(true);
    expect(children[0]?.sent[0]).toMatchObject({
      type: 'run',
      id: job?.id,
      input: { from: 0, to: BAR * 4, tail: 3, project: { id: 'prj_one', title: 'Song' } },
    });
    bounces.close();
  });

  it('says how far it has got, keeps the file under the bounce’s name, and lets its process go', async () => {
    const { dataDir, bounces, children, ask, wrote } = fakes();
    const job = ask('Lantern Sketch');
    const child = children[0] as FakeChild;
    child.say({ type: 'progress', id: job?.id, line: 'Rendering… 40%' });
    expect(bounces.get(job?.id ?? '')?.line).toBe('Rendering… 40%');
    // (something said of another bounce is nothing to this one)
    child.say({ type: 'progress', id: 'bnc_other', line: 'Rendering… 99%' });
    expect(job?.line).toBe('Rendering… 40%');
    const part = wrote(child, 'the wav');
    child.say({ type: 'done', id: job?.id, seconds: 12.5 });
    expect(job).toMatchObject({ state: 'done', seconds: 12.5, error: null, lost: false });
    expect(job?.file).toMatch(/^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d Lantern Sketch\.wav$/);
    expect(job?.url).toBe(`/api/projects/prj_one/bounces/${encodeURIComponent(job?.file ?? '')}`);
    expect(job?.path).toBe(`bounces/prj_one/${job?.file}`);
    expect(readFileSync(join(dataDir, 'bounces', 'prj_one', job?.file ?? ''), 'utf8')).toBe('the wav');
    expect(existsSync(part)).toBe(false);
    expect(child.killed).toBe(true);
    await settled();
    expect(bounces.busy()).toBe(false);
  });

  it('makes them one at a time, in the order they were asked for', async () => {
    const { bounces, children, ask, wrote } = fakes();
    const [a, b, c] = [ask('A'), ask('B'), ask('C')];
    expect([a?.state, b?.state, c?.state]).toEqual(['running', 'waiting', 'waiting']);
    expect(children).toHaveLength(1);
    wrote(children[0] as FakeChild);
    children[0]?.say({ type: 'done', id: a?.id, seconds: 1 });
    expect([a?.state, b?.state, c?.state]).toEqual(['done', 'running', 'waiting']);
    expect(children).toHaveLength(2);
    // (the first one's process leaving is nothing to the second)
    await settled();
    expect(b?.state).toBe('running');
    children[1]?.say({ type: 'failed', id: b?.id, error: 'No instrument vsco2/violin' });
    expect([b?.state, c?.state]).toEqual(['failed', 'running']);
    expect(bounces.busy()).toBe(true);
    bounces.close();
  });

  it('takes a few to wait their turn and no more', () => {
    const { bounces, ask } = fakes({ waiting: 2 });
    expect([ask(), ask(), ask()].every((j) => j !== null)).toBe(true);
    expect(ask()).toBeNull();
    bounces.close();
    expect(ask()).toBeNull();
  });

  it('says why one it couldn’t make failed: the song, or the host out of room', async () => {
    const { dataDir, bounces, children, ask, wrote } = fakes();
    // the render says what's wrong with the song: the device would fail the same way
    const a = ask('A');
    const part = wrote(children[0] as FakeChild);
    children[0]?.say({ type: 'failed', id: a?.id, error: 'The engine stopped: no such preset' });
    expect(a).toMatchObject({ state: 'failed', error: 'The engine stopped: no such preset', lost: false });
    expect(existsSync(part)).toBe(false);
    // its process gone before it was done
    const b = ask('B');
    children[1]?.kill();
    await settled();
    expect(b).toMatchObject({ state: 'failed', error: BOUNCE_STOPPED, lost: false });
    // said done, with no file to show for it
    const c = ask('C');
    children[2]?.say({ type: 'done', id: c?.id, seconds: 3 });
    expect(c).toMatchObject({ state: 'failed', lost: false });
    expect(readdirSync(join(dataDir, 'bounces', 'prj_one'))).toEqual([]);
    expect(bounces.busy()).toBe(false);
  });

  it('stops one that takes too long, and goes on to the next', () => {
    vi.useFakeTimers();
    const { children, ask } = fakes({ limitMs: 60_000 });
    const [a, b] = [ask('A'), ask('B')];
    vi.advanceTimersByTime(59_000);
    expect(a?.state).toBe('running');
    vi.advanceTimersByTime(2_000);
    expect(a).toMatchObject({ state: 'failed', lost: false });
    expect(a?.error).toContain('too long');
    expect(children[0]?.killed).toBe(true);
    expect(b?.state).toBe('running');
  });

  it('clears away what an earlier bounce left half-written, and nothing else', () => {
    const { dataDir, bounces, ask } = fakes();
    const dir = join(dataDir, 'bounces', 'prj_one');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.bnc_stale123.part'), 'half');
    writeFileSync(join(dir, '2026-01-01 00.00.00 Kept.wav'), 'whole');
    ask();
    expect(readdirSync(dir)).toEqual(['2026-01-01 00.00.00 Kept.wav']);
    bounces.close();
  });

  it('stops everything when the server closes', async () => {
    const { bounces, children, ask, wrote } = fakes();
    const [a, b] = [ask('A'), ask('B')];
    const part = wrote(children[0] as FakeChild);
    const listening = process.listenerCount('exit');
    bounces.close();
    expect(a).toMatchObject({ state: 'failed', error: 'HO[LO] is closing', lost: true });
    expect(b).toMatchObject({ state: 'failed', error: 'HO[LO] is closing', lost: true });
    expect(children[0]?.killed).toBe(true);
    expect(children).toHaveLength(1);
    expect(existsSync(part)).toBe(false);
    expect(bounces.busy()).toBe(false);
    // (and it listens for this process's end only while one is under way)
    expect(process.listenerCount('exit')).toBe(listening - 1);
    await settled();
    expect(a?.error).toBe('HO[LO] is closing');
  });

  it('tells whoever listens once when a bounce ends, with the device that asked, and never of one the server’s closing ended', async () => {
    vi.useFakeTimers();
    const { bounces, children, wrote } = fakes({ limitMs: 60_000 });
    const told: [string, string, string | null][] = [];
    bounces.onEnd = (job, device) => void told.push([job.name, job.state, device]);
    const song = (title: string) => {
      const p = newProject(title);
      p.id = 'prj_one';
      return { song: p, from: 0, to: BAR, tail: 3, name: title };
    };
    // done, for a device
    const a = bounces.start(song('A'), 'dev_phone');
    wrote(children[0] as FakeChild);
    children[0]?.say({ type: 'done', id: a?.id, seconds: 1 });
    // failed, for no device anyone knows
    const b = bounces.start(song('B'));
    children[1]?.say({ type: 'failed', id: b?.id, error: 'No instrument' });
    // its process gone
    bounces.start(song('C'), 'dev_phone');
    children[2]?.emit('exit');
    // too long
    bounces.start(song('D'), 'dev_tablet');
    vi.advanceTimersByTime(61_000);
    expect(told).toEqual([
      ['A', 'done', 'dev_phone'],
      ['B', 'failed', null],
      ['C', 'failed', 'dev_phone'],
      ['D', 'failed', 'dev_tablet'],
    ]);
    // (the device is nothing a studio following the job is shown)
    expect(JSON.stringify(a)).not.toContain('dev_phone');
    // a listener that throws is nothing to the bounce
    bounces.onEnd = () => {
      throw new Error('no');
    };
    const e = bounces.start(song('E'), 'dev_phone');
    children.at(-1)?.say({ type: 'failed', id: e?.id, error: 'no' });
    expect(e?.state).toBe('failed');
    // closing: one under way and one waiting end, and nobody is told
    bounces.onEnd = (job, device) => void told.push([job.name, job.state, device]);
    bounces.start(song('F'), 'dev_phone');
    bounces.start(song('G'), 'dev_phone');
    bounces.close();
    expect(told).toHaveLength(4);
  });

  it('forgets the oldest finished bounces past the few it keeps', () => {
    const { bounces, children, ask } = fakes();
    const first = ask('First');
    children[0]?.say({ type: 'failed', id: first?.id, error: 'no' });
    for (let i = 0; i < 21; i++) {
      const job = ask(`Song ${i}`);
      children.at(-1)?.say({ type: 'failed', id: job?.id, error: 'no' });
    }
    expect(bounces.get(first?.id ?? '')).toBeNull();
    bounces.close();
  });
});

describe('a bounce of a song with installed plugins', () => {
  const plugin = (name: string, host: string, hostName: string) => ({
    plugin: {
      format: 'vst3',
      uid: `${name.toUpperCase()}0123`,
      name,
      vendor: 'Someone',
      version: '1',
      kind: 'instrument',
    },
    host,
    hostName,
  });
  /** A song: one track on a plugin host connected here, one on a computer that isn't, a bus plugin on the first. */
  function song(): Project {
    const p = newProject('Hosted');
    p.id = 'prj_hosted';
    const on: Track = {
      ...p.tracks[0],
      id: 'trk_on',
      name: 'Keys',
      instrument: { type: 'plugin', ...plugin('Keys Synth', 'hst_on', 'Plugin PC') },
      regions: [{ ...newRegion(0, BAR), notes: [{ t: 0, d: 480, p: 60, v: 90 }] }],
    } as Track;
    const off: Track = {
      ...on,
      id: 'trk_off',
      name: 'Pad',
      instrument: { type: 'plugin', ...plugin('Pad Synth', 'hst_off', 'Old Laptop') },
    } as Track;
    p.tracks = [on, off];
    if (p.buses[0])
      p.buses[0].channel.inserts.push({
        id: 'fx_verb',
        type: 'hosted',
        bypass: false,
        params: {},
        hosted: plugin('A Reverb', 'hst_on', 'Plugin PC'),
      });
    return p;
  }
  function queue() {
    const dataDir = scratch();
    const bounces: FakeChild[] = [];
    const renders: FakeChild[] = [];
    const ended: { id: string; only: boolean }[] = [];
    const host = { up: true };
    const q = new HostBounces({
      dataDir,
      spawn: () => {
        const c = new FakeChild();
        bounces.push(c);
        return c;
      },
      delegate: (ask) => {
        if (!ask.freeze || !host.up) return null;
        const c = new FakeChild();
        renders.push(c);
        return c;
      },
      reachable: (h) => h.host === 'hst_on',
    });
    q.onEnd = (job) => ended.push({ id: job.id, only: !!job.freeze?.only });
    return { dataDir, q, bounces, renders, ended, host };
  }
  const renderDone = (child: FakeChild) => {
    const input = child.sent[0]?.input as { part: string };
    writeFileSync(input.part, 'RIFF');
    child.say({ type: 'done', id: child.sent[0]?.id, seconds: 2, rate: 48000, channels: 2 });
  };

  it('renders its tracks on their plugin hosts first, plays those renders, and says what it couldn’t', async () => {
    const { q, bounces, renders, ended } = queue();
    const job = q.start({ song: song(), from: 0, to: BAR, tail: 3, name: 'Hosted' });
    // (the track on the connected host first, as a freeze but not frozen to; the bounce waits)
    expect(renders).toHaveLength(1);
    expect(bounces).toHaveLength(0);
    expect(renders[0]?.sent[0]).toMatchObject({ input: { freeze: { track: 'trk_on' } } });
    expect(job?.state).toBe('waiting');
    expect(job?.line).toMatch(/Rendering Keys on its plugin host/);
    expect(job?.warnings).toEqual([
      'Pad wasn’t rendered (Pad Synth plays on Old Laptop, which isn’t connected here): it’s silent (it has no render)',
      'A Reverb on Reverb was left out (only its plugin host plays it)',
    ]);
    // (not a freeze the studios follow)
    expect(q.freezesOf('prj_hosted')).toEqual([]);
    renderDone(renders[0] as FakeChild);
    expect(ended).toEqual([expect.objectContaining({ only: true })]);
    await settled();
    expect(bounces).toHaveLength(1);
    const played = (bounces[0]?.sent[0]?.input as { project: Project } | undefined)?.project as Project;
    const keys = played.tracks.find((t) => t.id === 'trk_on');
    expect(keys?.frozen?.file).toMatch(/^aud_/);
    expect(played.files?.some((f) => f.id === keys?.frozen?.file)).toBe(true);
    expect(played.tracks.find((t) => t.id === 'trk_off')?.frozen).toBeUndefined();
  });

  it('plays the renders of a plugin’s other outputs too, each into its bus', async () => {
    const { q, bounces, renders } = queue();
    const s = song();
    const keys = s.tracks[0] as Track;
    const bus = s.buses[0]?.id ?? '';
    if (keys.instrument.type === 'plugin') keys.instrument = { ...keys.instrument, outputs: [{ pair: 1, bus }] };
    const job = q.start({ song: s, from: 0, to: BAR, tail: 3, name: 'Hosted' });
    const r = renders[0] as FakeChild;
    const input = r.sent[0]?.input as { part: string };
    writeFileSync(input.part, 'RIFF');
    r.say({
      type: 'done',
      id: r.sent[0]?.id,
      seconds: 2,
      rate: 48000,
      channels: 2,
      outputs: [{ pair: 1, id: 'aud_out2', seconds: 2, channels: 2 }],
    });
    await settled();
    const played = (bounces[0]?.sent[0]?.input as { project: Project } | undefined)?.project as Project;
    const frozen = played.tracks.find((t) => t.id === 'trk_on')?.frozen;
    expect(frozen?.outputs).toEqual([{ pair: 1, file: 'aud_out2' }]);
    expect(played.files?.some((f) => f.id === 'aud_out2')).toBe(true);
    expect(job?.state).toBe('running');
  });

  it('says so when a render fails, and stops its renders when it’s stopped', async () => {
    const { q, bounces, renders } = queue();
    const job = q.start({ song: song(), from: 0, to: BAR, tail: 3, name: 'Hosted' });
    renders[0]?.say({ type: 'failed', id: renders[0]?.sent[0]?.id, error: 'The plugin host went away' });
    await settled();
    expect(bounces).toHaveLength(1);
    expect(job?.warnings).toContain(
      'Keys couldn’t be rendered (The plugin host went away): it’s silent (it has no render)',
    );
    // stopped while its render waits: both go
    const other = q.start({ song: song(), from: 0, to: BAR, tail: 3, name: 'Again' });
    expect(other && q.cancel(other.id)).toBe(true);
    expect(other?.state).toBe('failed');
    await settled();
    expect(renders).toHaveLength(1);
  });

  it('doesn’t render silence for a track whose plugin host went before its turn', async () => {
    const { q, bounces, renders, host } = queue();
    host.up = false;
    const job = q.start({ song: song(), from: 0, to: BAR, tail: 3, name: 'Hosted' });
    await settled();
    expect(renders).toHaveLength(0);
    expect(bounces).toHaveLength(1);
    expect(job?.warnings).toContain(
      'Keys couldn’t be rendered (Keys Synth plays on Plugin PC, which isn’t connected here): it’s silent (it has no render)',
    );
  });

  it('renders for a bounce a studio makes itself, only the tracks it asks for', () => {
    const { q, renders } = queue();
    const r = q.renderForBounce(song(), new Set(['trk_on']));
    expect(r.jobs).toEqual([{ track: 'trk_on', id: expect.stringMatching(/^bnc_/) }]);
    expect(r.warnings).toEqual([]);
    expect(renders).toHaveLength(1);
    const all = q.renderForBounce(song());
    expect(all.warnings[0]).toMatch(/^Pad wasn’t rendered/);
  });
});

describe('a bounce asked of the host', () => {
  const config = (dataDir: string) => ({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    creationsDir: null,
    webDir: join(dataDir, 'no-web'),
    install: 'checkout' as const,
    repoDir: resolve(import.meta.dirname, '../../..'),
    networkMidi: null,
  });

  /** The take's song (a recording, and a synth sent to a reverb bus playing chords through four bars), as a studio has it. */
  function world() {
    const w = takeWorld();
    made.push(join(w.dataDir, '..'));
    const keys = w.song.tracks[0] as Track;
    const r = newRegion(0, BAR * 4, 'Chords');
    for (let b = 0; b < 4; b++) for (const p of [50, 53, 57]) r.notes.push({ t: b * BAR, d: BAR, p, v: 90 });
    keys.regions.push(r);
    return w;
  }

  it('is refused for what isn’t a bounce of a song the host has', async () => {
    const children: FakeChild[] = [];
    const { dataDir, song } = world();
    const { app, services } = await buildApp(config(dataDir), {
      bounceSpawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
    });
    try {
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } });
      const ask = (payload: Record<string, unknown>, id = song.id) =>
        app.inject({ method: 'POST', url: `/api/projects/${id}/bounces/host`, payload });
      const whole = { doc: song, from: 0, to: BAR * 4, whole: true, tail: 3, name: 'Measured' };
      expect((await ask(whole, 'prj_nosuchsong')).statusCode).toBe(404);
      expect((await ask({ ...whole, doc: { nothing: 'here' } })).statusCode).toBe(400);
      expect((await ask({ ...whole, doc: { ...song, id: 'prj_another' } })).statusCode).toBe(400);
      // (without both ends the engine would render the song's loop: another file)
      expect((await ask({ ...whole, to: undefined })).statusCode).toBe(400);
      expect((await ask({ ...whole, from: undefined })).statusCode).toBe(400);
      expect((await ask({ ...whole, from: BAR * 4, to: BAR * 4 })).statusCode).toBe(400);
      expect((await ask({ ...whole, tail: 600 })).statusCode).toBe(400);
      expect((await ask({ ...whole, format: 'mp3' })).statusCode).toBe(400);
      expect(children).toHaveLength(0);
      expect((await app.inject({ method: 'GET', url: '/api/health' })).json().busy).toBe(false);

      // asked for properly: a job to ask about, and an update waits for it
      const res = await ask(whole);
      expect(res.statusCode).toBe(202);
      const { id, started } = res.json() as { id: string; started: number };
      // (when it began, by the host's clock: what its file will be stamped after)
      expect(Math.abs(started - Date.now())).toBeLessThan(5000);
      expect(children).toHaveLength(1);
      expect(children[0]?.sent[0]).toMatchObject({ input: { from: 0, to: BAR * 4, whole: true } });
      expect((await app.inject({ method: 'GET', url: '/api/health' })).json().busy).toBe(true);
      children[0]?.say({ type: 'progress', id, line: 'Loading instruments (1/2)' });
      const job = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${id}` })).json();
      expect(job).toMatchObject({ id, project: song.id, name: 'Measured', state: 'running' });
      expect(job.line).toBe('Loading instruments (1/2)');
      // (the job is what a studio follows: the song isn't sent back with it)
      expect(JSON.stringify(job)).not.toContain('tracks');
      expect((await app.inject({ method: 'GET', url: '/api/bounce-jobs/bnc_nosuch' })).statusCode).toBe(404);

      // the tail is three seconds unless said, and the name the song's
      await ask({ doc: song, from: 0, to: BAR });
      // asked with a token the agent doesn't know (or none): made all the same, for no device to be told
      const told: (string | null)[] = [];
      services.bounces.onEnd = (_job, device) => void told.push(device);
      const unknown = await app.inject({
        method: 'POST',
        url: `/api/projects/${song.id}/bounces/host`,
        headers: { authorization: `Bearer ${'0'.repeat(64)}` },
        payload: whole,
      });
      expect(unknown.statusCode).toBe(202);
      children[0]?.say({ type: 'failed', id, error: 'no' });
      children[1]?.say({ type: 'failed', id: children[1]?.running, error: 'no' });
      children[2]?.say({ type: 'failed', id: children[2]?.running, error: 'no' });
      expect(told).toEqual([null, null, null]);
      // more than may wait (one under way and four behind it): the device is told to bounce it itself
      for (let i = 0; i < 5; i++) expect((await ask(whole)).statusCode).toBe(202);
      expect((await ask(whole)).statusCode).toBe(503);
      expect(children).toHaveLength(4);
      expect(services.bounces.busy()).toBe(true);
    } finally {
      await app.close();
    }
    // closed with the server
    expect(children[3]?.killed).toBe(true);
    expect(services.bounces.busy()).toBe(false);
  });

  it('is the file the studio’s own bounce makes, the whole song or a stretch of it', async () => {
    const { dataDir, song } = world();
    const { app, services } = await buildApp(config(dataDir));
    try {
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } });
      /** As the studio's bounce renders (apps/web/src/audio/render.worker.ts), from the data folder. */
      const studio = async (p: Project, from: number, to: number) => {
        const out = await renderSession(p, dataFolderSource(dataDir, p.id), {
          sampleRate: p.sampleRate ?? 48000,
          from,
          to,
          tail: 3,
        });
        expect(out.errors).toEqual([]);
        return Buffer.from(encodeWav(out.channels, out.sampleRate, 'pcm24'));
      };
      const bounced = async (payload: Record<string, unknown>) => {
        const res = await app.inject({ method: 'POST', url: `/api/projects/${song.id}/bounces/host`, payload });
        expect(res.statusCode).toBe(202);
        const { id } = res.json() as { id: string };
        await vi.waitFor(
          async () => {
            const job = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${id}` })).json();
            expect(job.error).toBeNull();
            expect(job.state).toBe('done');
          },
          { timeout: 60_000, interval: 100 },
        );
        return services.bounces.get(id);
      };

      // the whole song
      const whole = await bounced({ doc: song, from: 0, to: BAR * 4, tail: 3, name: 'Measured' });
      expect(whole?.seconds).toBeGreaterThan(8);
      const file = await app.inject({ method: 'GET', url: whole?.url ?? '' });
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-type']).toBe('audio/wav');
      expect(file.headers['content-disposition']).toBe(`attachment; filename="${whole?.file}"`);
      expect(file.rawPayload.equals(await studio(song, 0, BAR * 4))).toBe(true);
      // (it sounds: a chord and a take, not silence)
      expect(file.rawPayload.subarray(44).some((b) => b !== 0)).toBe(true);
      // saved on a device under the name it asks for, when that's a name a file can have
      const named = (as: string) => app.inject({ method: 'GET', url: `${whole?.url}?as=${encodeURIComponent(as)}` });
      expect((await named('Measured')).headers['content-disposition']).toBe('attachment; filename="Measured.wav"');
      expect((await named('a/b"c')).headers['content-disposition']).toBe(`attachment; filename="${whole?.file}"`);
      // and listed with the song's bounces, the half-written name gone
      const listed = (await app.inject({ method: 'GET', url: `/api/projects/${song.id}/bounces` })).json();
      expect(listed.map((b: { file: string }) => b.file)).toEqual([whole?.file]);
      expect(readdirSync(join(dataDir, 'bounces', song.id))).toEqual([whole?.file]);

      // a stretch of the song as the page has it, changed since it was saved (a bounce is of what's there)
      const edited = structuredClone(song);
      (edited.tracks[0] as Track).regions[0]?.notes.push({ t: BAR, d: BAR, p: 62, v: 100 });
      const part = await bounced({ doc: edited, from: BAR, to: BAR * 3, tail: 3, name: 'Measured (cycle)' });
      expect(part?.file).toContain('Measured (cycle)');
      const stretch = readFileSync(join(dataDir, 'bounces', song.id, part?.file ?? ''));
      expect(stretch.equals(await studio(edited, BAR, BAR * 3))).toBe(true);
      expect(stretch.equals(await studio(song, BAR, BAR * 3))).toBe(false);
      expect((await app.inject({ method: 'GET', url: '/api/health' })).json().busy).toBe(false);
      // the first one's process kept what it compiled, for those after it to start from: the same files, as checked
      expect(readdirSync(join(dataDir, '.compiled'), { recursive: true }).length).toBeGreaterThan(50);

      // on a computer with cores to spare both were rendered on threads (the same files, as checked):
      // what the song's strips cost is kept, away from its bounces, and the second went by it
      const kept = join(dataDir, 'bounces', '.render');
      if (renderWorkersFor(availableParallelism(), threadsAllowed()) >= 2) {
        const costs = JSON.parse(readFileSync(join(kept, `${song.id}.json`), 'utf8'));
        expect(Object.keys(costs.strips).length).toBeGreaterThan(0);
        expect(costs.scale.tracks).toBeGreaterThan(0);
        expect(JSON.parse(readFileSync(join(kept, 'host.json'), 'utf8'))).toEqual({ scale: costs.scale, strips: {} });
      }
      // told to stay on one engine, the host makes the same file and keeps nothing more
      const before = existsSync(kept) ? readdirSync(kept).map((f) => readFileSync(join(kept, f), 'utf8')) : [];
      process.env.HOLO_BOUNCE_THREADS = '1';
      try {
        const single = await bounced({ doc: song, from: 0, to: BAR * 4, tail: 3, name: 'On one' });
        const one = readFileSync(join(dataDir, 'bounces', song.id, single?.file ?? ''));
        expect(one.equals(await studio(song, 0, BAR * 4))).toBe(true);
      } finally {
        delete process.env.HOLO_BOUNCE_THREADS;
      }
      expect(existsSync(kept) ? readdirSync(kept).map((f) => readFileSync(join(kept, f), 'utf8')) : []).toEqual(before);

      // as a FLAC: the host's file is the one the studio's worker makes, tags and all, to the byte
      await app.inject({
        method: 'PUT',
        url: `/api/projects/${song.id}/details`,
        payload: { artist: 'Ünder Glass', album: 'Rooms' },
      });
      const flac = await bounced({
        doc: song,
        from: BAR,
        to: BAR * 3,
        tail: 3,
        name: 'Measured (cycle)',
        format: 'flac',
      });
      expect(flac?.file).toMatch(/ Measured \(cycle\)\.flac$/);
      const served = await app.inject({ method: 'GET', url: flac?.url ?? '' });
      expect(served.headers['content-type']).toBe('audio/flac');
      expect(
        (await app.inject({ method: 'GET', url: `${flac?.url}?as=${encodeURIComponent('Measured.flac')}` })).headers[
          'content-disposition'
        ],
      ).toBe('attachment; filename="Measured.flac"');
      // the tags a device asks for before it makes its own
      const tags = (
        await app.inject({
          method: 'GET',
          url: `/api/projects/${song.id}/bounce-tags?name=${encodeURIComponent('Measured (cycle)')}`,
        })
      ).json() as FlacTags;
      expect(tags).toEqual({
        title: 'Measured (cycle)',
        artist: 'Ünder Glass',
        album: 'Rooms',
        encoder: `HO[LO] Desk ${(await app.inject({ method: 'GET', url: '/api/health' })).json().version}`,
      });
      const studioFlac = async (p: Project, from: number, to: number) => {
        const out = await renderSession(p, dataFolderSource(dataDir, p.id), {
          sampleRate: p.sampleRate ?? 48000,
          from,
          to,
          tail: 3,
        });
        return Buffer.concat(encodeFlacParts(out.channels, out.sampleRate, { tags }));
      };
      expect(served.rawPayload.equals(await studioFlac(song, BAR, BAR * 3))).toBe(true);
      // and its samples are the WAV's of the same stretch, exactly
      const samples = decodeFlac(new Uint8Array(served.rawPayload));
      const again = Buffer.alloc((samples.channels[0]?.length ?? 0) * 6);
      for (let i = 0, p = 0; i < (samples.channels[0]?.length ?? 0); i++)
        for (const ch of samples.channels) {
          again.writeIntLE(ch[i] as number, p, 3);
          p += 3;
        }
      expect(again.equals((await studio(song, BAR, BAR * 3)).subarray(44))).toBe(true);
      // listed with its length, as a WAV is
      const rows = (await app.inject({ method: 'GET', url: `/api/projects/${song.id}/bounces` })).json() as {
        file: string;
        seconds?: number;
      }[];
      expect(rows.find((r) => r.file === flac?.file)?.seconds).toBeCloseTo(flac?.seconds ?? 0, 3);
    } finally {
      await app.close();
    }
  }, 240_000);
});

describe('how many threads the host may bounce on', () => {
  it('is as many as its cores allow unless it’s told a number', () => {
    expect(threadsAllowed({})).toBe(Number.POSITIVE_INFINITY);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: '' })).toBe(Number.POSITIVE_INFINITY);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: 'many' })).toBe(Number.POSITIVE_INFINITY);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: '-2' })).toBe(Number.POSITIVE_INFINITY);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: ' 3 ' })).toBe(3);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: '1' })).toBe(1);
    expect(threadsAllowed({ HOLO_BOUNCE_THREADS: '0' })).toBe(0);
    // (one, or none: one engine, as before there were threads)
    expect(renderWorkersFor(8, threadsAllowed({ HOLO_BOUNCE_THREADS: '1' }))).toBe(0);
    expect(renderWorkersFor(8, threadsAllowed({ HOLO_BOUNCE_THREADS: '4' }))).toBe(4);
    expect(renderWorkersFor(8, threadsAllowed({}))).toBe(6);
  });
});

describe('a song’s bounces, listed and deleted', () => {
  const config = (dataDir: string) => ({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    creationsDir: null,
    webDir: join(dataDir, 'no-web'),
    install: 'checkout' as const,
    repoDir: resolve(import.meta.dirname, '../../..'),
    networkMidi: null,
  });
  /** Half a second of a tone, as a bounce is written: 24-bit, two channels. */
  const tone = (seconds = 0.5) => {
    const c = Float32Array.from({ length: Math.round(48000 * seconds) }, (_, i) => Math.sin(i / 20) / 2);
    return Buffer.from(encodeWav([c, c], 48000, 'pcm24'));
  };
  type Listed = { file: string; bytes: number; url: string; made: number; seconds?: number };

  async function studio() {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    const song = (await app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'Listed' } })).json();
    const id = song.id as string;
    const list = async (of = id) =>
      (await app.inject({ method: 'GET', url: `/api/projects/${of}/bounces` })).json() as Listed[];
    const upload = (name: string, body: Buffer | Readable = tone()) =>
      app.inject({
        method: 'POST',
        url: `/api/projects/${id}/bounces?name=${encodeURIComponent(name)}`,
        headers: { 'content-type': 'audio/wav' },
        payload: body,
      });
    return { app, dataDir, id, list, upload, dir: join(dataDir, 'bounces', id) };
  }

  it('lists each with its size, when it was made and how long it is, the newest first', async () => {
    const { app, id, list, upload, dir } = await studio();
    try {
      expect(await list()).toEqual([]);
      const before = Date.now();
      const first = (await upload('Listed')).json();
      expect(first.path).toBe(`bounces/${id}/${first.file}`);
      // an older one, and a file that isn't audio under a bounce's name
      writeFileSync(join(dir, '2020-01-02 03.04.05 Listed (cycle).wav'), tone(2));
      writeFileSync(join(dir, '2019-01-02 03.04.05 Odd.wav'), 'not a wave file');
      writeFileSync(join(dir, 'notes.txt'), 'nothing to list');
      const all = await list();
      expect(all.map((b) => b.file)).toEqual([
        first.file,
        '2020-01-02 03.04.05 Listed (cycle).wav',
        '2019-01-02 03.04.05 Odd.wav',
      ]);
      expect(all[0]?.bytes).toBe(tone().length);
      expect(all[0]?.url).toBe(first.url);
      expect(all[0]?.seconds).toBeCloseTo(0.5, 6);
      expect(all[0]?.made).toBeGreaterThanOrEqual(before - 2000);
      expect(all[0]?.made).toBeLessThanOrEqual(Date.now() + 2000);
      expect(all[1]?.seconds).toBeCloseTo(2, 6);
      // (a length that can't be read: listed without one)
      expect(all[2]).not.toHaveProperty('seconds');
      // a song with none, or that isn't one
      expect(await list('prj_nobody')).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('doesn’t list an upload until it is whole, and keeps nothing of one that breaks off', async () => {
    const { app, list, upload, dir } = await studio();
    try {
      const wav = tone();
      // half of it, then the rest
      const slow = new Readable({ read() {} });
      const sent = upload('Slow', slow);
      slow.push(wav.subarray(0, 1000));
      await vi.waitFor(() => expect(readdirSync(dir).some((f) => f.endsWith('.part'))).toBe(true), { timeout: 5000 });
      expect(await list()).toEqual([]);
      slow.push(wav.subarray(1000));
      slow.push(null);
      const done = (await sent).json();
      expect(readdirSync(dir)).toEqual([done.file]);
      expect(readFileSync(join(dir, done.file)).equals(wav)).toBe(true);
      expect((await list()).map((b) => b.file)).toEqual([done.file]);

      // one that breaks off
      const broken = new Readable({ read() {} });
      const lost = upload('Broken', broken).catch(() => null);
      broken.push(wav.subarray(0, 1000));
      await vi.waitFor(() => expect(readdirSync(dir).some((f) => f.endsWith('.part'))).toBe(true), { timeout: 5000 });
      broken.destroy(new Error('the device went away'));
      await lost;
      await vi.waitFor(() => expect(readdirSync(dir)).toEqual([done.file]), { timeout: 5000 });

      // what the host stopping left of one long ago is cleared by the next; a fresh one is another's, still coming
      const old = join(dir, '.up_0123456789ab.part');
      const fresh = join(dir, '.up_ba9876543210.part');
      writeFileSync(old, 'half');
      writeFileSync(fresh, 'half');
      utimesSync(old, new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000));
      await upload('Next');
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('takes a FLAC the device made, named as the device says, and lists, serves and deletes it as a WAV', async () => {
    const { app, id, list, dir } = await studio();
    try {
      const c = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 20) / 2);
      const flac = Buffer.concat(encodeFlacParts([c, c], 48000, { tags: { title: 'Listed' } }));
      const sent = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/bounces?name=${encodeURIComponent('Listed.flac')}`,
        headers: { 'content-type': 'audio/flac' },
        payload: flac,
      });
      expect(sent.statusCode).toBe(201);
      const kept = sent.json() as { file: string; url: string };
      expect(kept.file).toMatch(/^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d Listed\.flac$/);
      expect(readFileSync(join(dir, kept.file)).equals(flac)).toBe(true);
      // a page from before FLAC sends the title alone: a WAV, as ever (never told by the bytes)
      const old = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/bounces?name=${encodeURIComponent('Old')}`,
        headers: { 'content-type': 'audio/wav' },
        payload: tone(),
      });
      expect(old.json().file).toMatch(/ Old\.wav$/);
      const rows = await list();
      const row = rows.find((b) => b.file === kept.file);
      expect(row).toMatchObject({ bytes: flac.length, url: kept.url });
      expect(row?.seconds).toBeCloseTo(1, 6);
      const served = await app.inject({ method: 'GET', url: kept.url });
      expect(served.headers['content-type']).toBe('audio/flac');
      expect(served.rawPayload.equals(flac)).toBe(true);
      expect(
        (await app.inject({ method: 'GET', url: `${kept.url}?as=${encodeURIComponent('Listed')}` })).headers[
          'content-disposition'
        ],
      ).toBe('attachment; filename="Listed.flac"');
      expect((await app.inject({ method: 'DELETE', url: kept.url })).statusCode).toBe(200);
      expect(existsSync(join(dir, kept.file))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('deletes one for good, and only what is a bounce of that song', async () => {
    const { app, dataDir, id, list, upload, dir } = await studio();
    try {
      const kept = (await upload('Kept')).json();
      writeFileSync(join(dir, '2020-01-02 03.04.05 Gone.wav'), tone());
      const gone = `/api/projects/${id}/bounces/${encodeURIComponent('2020-01-02 03.04.05 Gone.wav')}`;
      const first = await app.inject({ method: 'DELETE', url: gone });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ ok: true });
      expect(readdirSync(dir)).toEqual([kept.file]);
      expect((await list()).map((b) => b.file)).toEqual([kept.file]);
      // gone is gone
      expect((await app.inject({ method: 'DELETE', url: gone })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: gone })).statusCode).toBe(404);
      // nothing but a bounce, and nothing outside the song's folder
      writeFileSync(join(dir, 'notes.txt'), 'kept');
      writeFileSync(join(dataDir, 'outside.wav'), tone());
      for (const name of ['notes.txt', '../outside.wav', '..%2F..%2Foutside.wav', '.up_0123456789ab.part'])
        expect(
          (await app.inject({ method: 'DELETE', url: `/api/projects/${id}/bounces/${encodeURIComponent(name)}` }))
            .statusCode,
        ).toBe(404);
      expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
      expect(existsSync(join(dataDir, 'outside.wav'))).toBe(true);
      // another song's isn't this one's
      const other = (await app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'Other' } })).json();
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/projects/${other.id}/bounces/${encodeURIComponent(kept.file)}`,
          })
        ).statusCode,
      ).toBe(404);
      expect(existsSync(join(dir, kept.file))).toBe(true);
    } finally {
      await app.close();
    }
  });
});
