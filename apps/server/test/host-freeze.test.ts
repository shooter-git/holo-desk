import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { frozenState, newPlugin, newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { buildApp } from '../src/app.ts';
import { withoutFrozen } from '../src/creations.ts';
import { HostBounces } from '../src/host-bounce.ts';
import { songAudioIds } from '../src/song-file.ts';
import { FakeChild } from './measure-fakes.ts';

/** A connection as the host's live channel sees one: messages in, what it was sent kept. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  say(msg: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
}

// Freezing tracks on the host: each rendered in the queue bounces wait in (one render at a time, as the
// host's update waits for), its render written as one of the song's audio files, and the track then
// frozen to it, through the studio that has the song open or here. A track changed while it rendered
// isn't frozen, and its render goes. And the song plays the same, frozen.

const BAR = PPQ * 4;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-host-freeze-'));
  made.push(dir);
  return join(dir, 'data');
};

/** Two synths, the second through a plugin, a bar of chords each; and a track with nothing on it. */
function song(id = 'prj_freeze'): Project {
  const p = newProject('Frozen');
  p.id = id;
  p.tempo = [{ tick: 0, bpm: 120 }];
  const keys = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
  keys.regions = [{ ...newRegion(0, BAR * 2), notes: [60, 64, 67].map((k) => ({ t: 0, d: BAR, p: k, v: 90 })) }];
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
  pad.regions = [{ ...newRegion(0, BAR * 2), notes: [48, 55].map((k) => ({ t: BAR, d: BAR, p: k, v: 80 })) }];
  pad.channel.inserts = [newPlugin('chorus')];
  const empty = newTrack('Empty', { type: 'synth', preset: 'Soft Keys' });
  p.tracks = [keys, pad, empty];
  return p;
}

describe('a freeze in the host’s queue', () => {
  function fakes() {
    const dataDir = scratch();
    const children: FakeChild[] = [];
    const bounces = new HostBounces({
      dataDir,
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
    });
    const freeze = (track = 'trk_x') =>
      bounces.start({ song: song(), from: 0, to: 0, tail: 0, name: 'Pad (frozen)', freeze: { track, key: 'k1' } });
    return { dataDir, bounces, children, freeze };
  }

  it('is rendered as one of the song’s audio files, which stays where it was written', async () => {
    const { dataDir, bounces, children, freeze } = fakes();
    const job = freeze();
    expect(job?.freeze).toEqual({ track: 'trk_x', key: 'k1', file: null });
    expect(bounces.busy()).toBe(true);
    const input = children[0]?.sent[0]?.input as { part: string; freeze: { track: string } };
    expect(input.freeze).toEqual({ track: 'trk_x' });
    expect(input.part).toMatch(
      new RegExp(`${join(dataDir, 'audio', 'prj_freeze').replace(/\\/g, '\\\\')}/aud_[a-z0-9]+\\.wav$`),
    );
    writeFileSync(input.part, 'RIFF');
    children[0]?.say({ type: 'done', id: job?.id, seconds: 4.5, rate: 48000, channels: 2 });
    expect(job?.state).toBe('done');
    const id = /aud_[a-z0-9]+/.exec(input.part)?.[0];
    expect(job?.freeze?.file).toEqual({ id, name: 'Pad (frozen).wav', seconds: 4.5, rate: 48000, channels: 2 });
    expect(job?.path).toBe(`audio/prj_freeze/${id}.wav`);
    expect(existsSync(input.part)).toBe(true);
    // noted as a render, which the host deletes a while after the song stops naming it
    expect(JSON.parse(readFileSync(join(dataDir, 'audio', 'prj_freeze', '.renders.json'), 'utf8'))).toEqual({
      [id as string]: {},
    });
    expect(bounces.busy()).toBe(false);
  });

  it('waits with a stack’s worth of others, and takes no bounce’s room (nor a bounce its)', () => {
    const { bounces, freeze } = fakes();
    const ask = { song: song(), from: 0, to: 0, tail: 0, name: 'Song' };
    const frozen = Array.from({ length: 12 }, (_, i) => freeze(`trk_${i}`));
    expect(frozen.every((j) => j !== null)).toBe(true);
    // (a bounce still has its room: four may wait)
    const waiting = Array.from({ length: 5 }, () => bounces.start(ask));
    expect(waiting.map((j) => j !== null)).toEqual([true, true, true, true, false]);
    expect(freeze('trk_more')).not.toBeNull();
  });

  it('can be stopped: waiting, or under way (what it wrote goes)', async () => {
    const { bounces, children, freeze } = fakes();
    const first = freeze('trk_a');
    const second = freeze('trk_b');
    expect(second?.state).toBe('waiting');
    expect(bounces.cancel(second?.id ?? '')).toBe(true);
    expect(second).toMatchObject({ state: 'failed', error: 'Stopped' });
    const input = children[0]?.sent[0]?.input as { part: string };
    writeFileSync(input.part, 'RIFF');
    expect(bounces.cancel(first?.id ?? '')).toBe(true);
    expect(first).toMatchObject({ state: 'failed', error: 'Stopped' });
    expect(existsSync(input.part)).toBe(false);
    expect(children[0]?.killed).toBe(true);
    // (nothing to stop once it's ended)
    expect(bounces.cancel(first?.id ?? '')).toBe(false);
    expect(bounces.busy()).toBe(false);
  });
});

describe('tracks frozen on the host', () => {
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

  it('are rendered, frozen to their renders (here, with no studio open), and play the same', async () => {
    const dataDir = scratch();
    const { app, services } = await buildApp(config(dataDir));
    try {
      const p = song();
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
      const live = await renderSession(p, dataFolderSource(dataDir, p.id), { sampleRate: 48000, tail: 3 });
      expect(live.errors).toEqual([]);
      const pad = p.tracks[1] as Track;
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${p.id}/freeze`,
        payload: { tracks: [pad.id] },
      });
      expect(res.statusCode).toBe(202);
      const { jobs } = res.json() as { jobs: { track: string; id: string }[] };
      expect(jobs).toHaveLength(1);
      let stored: Project | null = null;
      await vi.waitFor(
        async () => {
          const job = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${jobs[0]?.id}` })).json();
          expect(job.error).toBeNull();
          expect(job.state).toBe('done');
          stored = services.store.get(p.id);
          expect((stored?.tracks[1] as Track | undefined)?.frozen).toBeDefined();
        },
        { timeout: 60_000, interval: 200 },
      );
      const frozen = stored as unknown as Project;
      const t = frozen.tracks[1] as Track;
      expect(frozenState(frozen, t.id)).toBe('fresh');
      expect(existsSync(join(dataDir, 'audio', p.id, `${t.frozen?.file}.wav`))).toBe(true);
      // (a song file takes the render with it)
      expect(songAudioIds(frozen)).toContain(t.frozen?.file);
      const again = await renderSession(frozen, dataFolderSource(dataDir, p.id), { sampleRate: 48000, tail: 3 });
      expect(again.errors).toEqual([]);
      for (const [i, c] of live.channels.entries())
        expect(Buffer.from((again.channels[i] as Float32Array).buffer).equals(Buffer.from(c.buffer))).toBe(true);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('say why one can’t be: a track that’s armed, has nothing to play, or isn’t there; a stack’s are passed over with why', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir), { bounceSpawn: () => new FakeChild() });
    try {
      const p = song();
      (p.tracks[0] as Track).armed = true;
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
      const ask = (payload: Record<string, unknown>, id = p.id) =>
        app.inject({ method: 'POST', url: `/api/projects/${id}/freeze`, payload });
      expect((await ask({ tracks: ['trk_x'] }, 'prj_nosuch')).statusCode).toBe(404);
      expect((await ask({ tracks: [] })).statusCode).toBe(400);
      const armed = await ask({ tracks: [(p.tracks[0] as Track).id] });
      expect(armed.statusCode).toBe(409);
      expect(armed.json().error).toMatch(/armed/);
      const nothing = await ask({ tracks: [(p.tracks[2] as Track).id] });
      expect(nothing.json().error).toMatch(/nothing to play/);
      // all three: the one that can be is rendered, the others said
      const mixed = await ask({ tracks: p.tracks.map((t) => t.id) });
      expect(mixed.statusCode).toBe(202);
      const body = mixed.json() as { jobs: { track: string }[]; refused: { track: string; error: string }[] };
      expect(body.jobs.map((j) => j.track)).toEqual([(p.tracks[1] as Track).id]);
      expect(body.refused).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('don’t freeze a track changed while it rendered: its render goes, and the job says so', async () => {
    const dataDir = scratch();
    const children: FakeChild[] = [];
    const { app, services } = await buildApp(config(dataDir), {
      bounceSpawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
    });
    try {
      const p = song();
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
      const pad = p.tracks[1] as Track;
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${p.id}/freeze`,
        payload: { tracks: [pad.id] },
      });
      const { jobs } = res.json() as { jobs: { id: string }[] };
      // edited meanwhile: its notes
      const region = pad.regions[0] as Track['regions'][number];
      await app.inject({
        method: 'POST',
        url: `/api/projects/${p.id}/ops`,
        payload: {
          ops: [{ op: 'setNotes', track: pad.id, region: region.id, notes: [{ t: 0, d: BAR, p: 50, v: 70 }] }],
        },
      });
      const input = children[0]?.sent[0]?.input as { part: string };
      writeFileSync(input.part, 'RIFF');
      children[0]?.say({ type: 'done', id: jobs[0]?.id, seconds: 4, rate: 48000, channels: 2 });
      await vi.waitFor(async () => {
        const job = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${jobs[0]?.id}` })).json();
        expect(job.state).toBe('failed');
        expect(job.error).toMatch(/changed while it was being frozen/);
      });
      expect(existsSync(input.part)).toBe(false);
      expect((services.store.get(p.id)?.tracks[1] as Track | undefined)?.frozen).toBeUndefined();
      // and one can be stopped from outside
      const next = await app.inject({
        method: 'POST',
        url: `/api/projects/${p.id}/freeze`,
        payload: { tracks: [pad.id] },
      });
      const id = (next.json() as { jobs: { id: string }[] }).jobs[0]?.id;
      // under way: listed for a studio that opens the song
      const freezes = async () => (await app.inject({ method: 'GET', url: `/api/projects/${p.id}/freezes` })).json();
      expect(await freezes()).toEqual({ jobs: [{ track: pad.id, id }] });
      expect((await app.inject({ method: 'DELETE', url: `/api/bounce-jobs/${id}` })).json()).toEqual({ stopped: true });
      expect(await freezes()).toEqual({ jobs: [] });
      expect((await app.inject({ method: 'DELETE', url: '/api/bounce-jobs/bnc_nosuch' })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('a freeze landing in a studio that answers late', () => {
  it('keeps its render: the studio may have it, and saves the song naming it', async () => {
    const dataDir = scratch();
    const children: FakeChild[] = [];
    const { app, services } = await buildApp(
      {
        port: 0,
        host: '127.0.0.1',
        dataDir,
        creationsDir: null,
        webDir: join(dataDir, 'no-web'),
        install: 'checkout' as const,
        repoDir: resolve(import.meta.dirname, '../../..'),
        networkMidi: null,
      },
      {
        bounceSpawn: () => {
          const child = new FakeChild();
          children.push(child);
          return child;
        },
      },
    );
    try {
      const p = song('prj_late');
      await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: p } });
      // a studio with the song open: it takes the freeze's change, but its answer comes too late
      const studio = new FakeSocket();
      services.live.attach(studio as unknown as WebSocket);
      studio.say({ type: 'hello', role: 'editor', name: 'phone' });
      studio.say({ type: 'state', state: { project: p.id, revision: 1 } });
      const pad = p.tracks[1] as Track;
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${p.id}/freeze`,
        payload: { tracks: [pad.id] },
      });
      const job = (res.json() as { jobs: { id: string }[] }).jobs[0]?.id;
      const input = children[0]?.sent[0]?.input as { part: string };
      writeFileSync(input.part, 'RIFF');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        children[0]?.say({ type: 'done', id: job, seconds: 4, rate: 48000, channels: 2 });
        await vi.waitFor(() => expect(studio.sent.some((m) => m.type === 'ops')).toBe(true));
        // the host's wait for its answer runs out
        await vi.advanceTimersByTimeAsync(9000);
      } finally {
        vi.useRealTimers();
      }
      const state = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${job}` })).json() as { state: string };
      expect(state.state).toBe('done');
      // the render is still there for the song the studio saves, frozen to it
      expect(existsSync(input.part)).toBe(true);
      const ops = studio.sent.find((m) => m.type === 'ops') as { ops: { frozen: { file: string } }[] };
      expect(input.part.endsWith(`${ops.ops[0]?.frozen.file}.wav`)).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('a song written into a creation', () => {
  it('plays its frozen tracks live there, and leaves their renders behind (a file something else plays stays)', () => {
    const p = song();
    const pad = p.tracks[1] as Track;
    const keys = p.tracks[0] as Track;
    const render = { id: 'aud_render', name: 'Pad (frozen).wav', seconds: 6, rate: 48000, channels: 2 };
    const take = { id: 'aud_take', name: 'take.wav', seconds: 6, rate: 48000, channels: 2 };
    const frozen: Project = {
      ...p,
      files: [render, take],
      tracks: [
        { ...keys, frozen: { file: 'aud_take', key: 'k', rate: 48000 } },
        { ...pad, frozen: { file: 'aud_render', key: 'k', rate: 48000 } },
        p.tracks[2] as Track,
      ],
    };
    // (the take is also a region's, elsewhere in the song)
    (frozen.tracks[2] as Track).regions = [
      { ...newRegion(0, BAR), audio: { file: 'aud_take', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 } },
    ];
    const out = withoutFrozen(frozen);
    expect(out.tracks.every((t) => !t.frozen)).toBe(true);
    expect(out.files?.map((f) => f.id)).toEqual(['aud_take']);
    expect(withoutFrozen(p)).toBe(p);
  });
});
