/** A song's stems, made on the host: a ZIP of a WAV (or FLAC) for each track, which add up to the mix. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stemSongs } from '@holo/agent/edits';
import { decodeWav, encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { bytesAccess, decodeFlac, ZipFile } from '@holo/music';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import {
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  type Plugin,
  type Project,
  type Track,
} from '@holo/session';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { HostBounces } from '../src/host-bounce.ts';
import { BAR, FakeChild } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
afterEach(() => vi.useRealTimers());

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-host-stems-'));
  made.push(dir);
  return join(dir, 'data');
};

/** Three synth tracks through two bars, each sent to a hall, the bass through a bus of its own. */
function song(): Project {
  const p = newProject('Stems');
  p.tempo = [{ tick: 0, bpm: 120 }];
  // (nothing that reacts to level: these stems add up to the mix)
  p.master.inserts = [];
  const hall = newBus('Hall');
  hall.channel.inserts = [newPlugin('reverb')];
  const low = newBus('Low');
  low.channel.inserts = [newPlugin('eq')];
  p.buses = [hall, low];
  const part = (name: string, preset: string, pitches: number[], pan: number): Track => {
    const t = newTrack(name, { type: 'synth', preset });
    const r = newRegion(0, BAR * 2, name);
    for (let b = 0; b < 2; b++) for (const pitch of pitches) r.notes.push({ t: b * BAR, d: BAR / 2, p: pitch, v: 90 });
    t.regions = [r];
    t.channel.pan = pan;
    t.channel.volume = -9;
    t.channel.sends = [{ bus: hall.id, level: -12, pre: false }];
    return t;
  };
  const bass = part('Bass', 'Analog Bass', [38], 0);
  bass.channel.output = low.id;
  const muted = part('Muted', 'Pluck', [72], 0);
  muted.channel.mute = true;
  p.tracks = [part('Keys', 'Soft Keys', [50, 53, 57], -0.4), bass, part('Lead', 'Bright Lead', [69], 0.5), muted];
  return p;
}

describe('a stems job in the host’s queue', () => {
  function fakes(limitMs?: number) {
    const dataDir = scratch();
    const children: FakeChild[] = [];
    const bounces = new HostBounces({
      dataDir,
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      ...(limitMs ? { limitMs } : {}),
    });
    return { dataDir, bounces, children };
  }

  it('tells its process to make stems, and keeps the ZIP it wrote under the job’s name', async () => {
    const { bounces, children } = fakes();
    const s = song();
    const job = bounces.start({ song: s, from: 0, to: BAR * 2, tail: 3, name: 'Stems (stems)', stems: true });
    expect(job?.stems).toBe(true);
    const child = children[0] as FakeChild;
    const input = child.sent[0]?.input as { part: string; stems?: boolean };
    expect(input.stems).toBe(true);
    writeFileSync(input.part, 'PK');
    child.say({ type: 'progress', id: job?.id, line: 'Stem 2 of 3, Bass: Rendering 40%' });
    expect(bounces.get(job?.id ?? '')?.line).toBe('Stem 2 of 3, Bass: Rendering 40%');
    child.say({ type: 'done', id: job?.id, seconds: 7 });
    const done = bounces.get(job?.id ?? '');
    expect([done?.state, done?.seconds]).toEqual(['done', 7]);
    expect(done?.file).toMatch(/^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d Stems \(stems\)\.zip$/);
    expect(done?.url).toContain('.zip');
    bounces.close();
  });

  it('tells its process to make them by stack when that’s asked, and has a bounce’s time for each of those', async () => {
    vi.useFakeTimers();
    const { bounces, children } = fakes(1000);
    const s = song();
    // Keys and Bass stacked: two stems (the stack, and the Lead)
    s.stacks = [{ id: 'stk_a', name: 'Rhythm' }];
    for (const t of s.tracks.slice(0, 2)) t.stack = 'stk_a';
    const job = bounces.start({ song: s, from: 0, to: BAR * 2, tail: 3, name: 'S', stems: true, stemsBy: 'stacks' });
    expect(children[0]?.sent[0]?.input).toMatchObject({ stems: true, stemsBy: 'stacks' });
    await vi.advanceTimersByTimeAsync(1900);
    expect(bounces.get(job?.id ?? '')?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(200);
    expect(bounces.get(job?.id ?? '')?.error).toMatch(/took too long/);
    // (by track, nothing is said of stacks)
    bounces.start({ song: s, from: 0, to: BAR * 2, tail: 3, name: 'T', stems: true });
    expect(children[1]?.sent[0]?.input).not.toHaveProperty('stemsBy');
    bounces.close();
  });

  it('gives it a bounce’s time for each stem, and a bounce only its own', async () => {
    vi.useFakeTimers();
    const { bounces, children } = fakes(1000);
    const s = song();
    const stems = bounces.start({ song: s, from: 0, to: BAR * 2, tail: 3, name: 'S', stems: true });
    // three stems: three bounces' time
    await vi.advanceTimersByTimeAsync(2900);
    expect(bounces.get(stems?.id ?? '')?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(200);
    expect(bounces.get(stems?.id ?? '')?.error).toMatch(/took too long/);
    const mix = bounces.start({ song: s, from: 0, to: BAR * 2, tail: 3, name: 'M' });
    await vi.advanceTimersByTimeAsync(1100);
    expect(bounces.get(mix?.id ?? '')?.error).toMatch(/took too long/);
    expect(children).toHaveLength(2);
    bounces.close();
  });
});

describe('stems asked of the host', () => {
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

  it('are a ZIP of each track’s own render, which add up to the mix before its finish', async () => {
    const dataDir = scratch();
    const s = song();
    // (a finish on the song: the stems are without it, whatever it is)
    s.finish = { lufs: -16, ceiling: -1, glue: true, lowcut: 28, tilt: 0 };
    const { app, services } = await buildApp(config(dataDir));
    try {
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: s } });
      const id = (made.json() as { id: string }).id;
      const doc = { ...s, id };
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/bounces/host`,
        payload: { doc, from: 0, to: BAR * 2, tail: 2, stems: true },
      });
      expect(res.statusCode).toBe(202);
      const job = (res.json() as { id: string }).id;
      await vi.waitFor(
        async () => {
          const j = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${job}` })).json();
          expect(j.error).toBeNull();
          expect(j.state).toBe('done');
        },
        { timeout: 120_000, interval: 100 },
      );
      const done = services.bounces.get(job);
      expect(done?.file).toMatch(/ Stems \(stems\)\.zip$/);
      const file = await app.inject({ method: 'GET', url: done?.url ?? '' });
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-type']).toBe('application/zip');
      expect(file.headers['content-disposition']).toBe(`attachment; filename="${done?.file}"`);
      const named = await app.inject({ method: 'GET', url: `${done?.url}?as=${encodeURIComponent('My stems')}` });
      expect(named.headers['content-disposition']).toBe('attachment; filename="My stems.zip"');

      // a file for each track the mix is made of (the muted one has none), in the song's order
      const zip = new ZipFile(bytesAccess(new Uint8Array(file.rawPayload)));
      expect(zip.names()).toEqual(['01 Keys.wav', '02 Bass.wav', '03 Lead.wav']);

      const render = async (p: Project) => {
        const out = await renderSession(p, dataFolderSource(dataDir, id), {
          sampleRate: 48000,
          from: 0,
          to: BAR * 2,
          tail: 2,
          finish: false,
        });
        expect(out.errors).toEqual([]);
        return out.channels;
      };
      // each is that track rendered alone, to the byte
      const stems = stemSongs(doc as Project);
      for (const stem of stems) {
        const own = Buffer.from(encodeWav(await render(stem.song), 48000, 'pcm24'));
        expect(Buffer.from(zip.read(stem.file)).equals(own), stem.file).toBe(true);
      }
      // and together they are the mix, to within the 24 bits each was written at
      const mix = await render(doc as Project);
      const sum = mix.map((ch) => new Float64Array(ch.length));
      for (const stem of stems) {
        const wav = decodeWav(zip.read(stem.file));
        wav.channels.forEach((ch, c) => {
          const into = sum[c] as Float64Array;
          for (let i = 0; i < ch.length; i++) into[i] = (into[i] as number) + (ch[i] as number);
        });
      }
      let off = 0;
      let peak = 0;
      mix.forEach((ch, c) => {
        for (let i = 0; i < ch.length; i++) {
          off = Math.max(off, Math.abs((ch[i] as number) - ((sum[c] as Float64Array)[i] as number)));
          peak = Math.max(peak, Math.abs(ch[i] as number));
        }
      });
      expect(peak).toBeGreaterThan(0.01);
      expect(off).toBeLessThan((stems.length + 1) / 2 ** 23);

      // listed with the song's bounces, with its size and no length (it's not one recording)
      const listed = (await app.inject({ method: 'GET', url: `/api/projects/${id}/bounces` })).json();
      expect(listed).toHaveLength(1);
      expect(listed[0].file).toBe(done?.file);
      expect(listed[0].bytes).toBe(file.rawPayload.length);
      expect(listed[0].seconds).toBeUndefined();
      // and deleted as a bounce is
      expect((await app.inject({ method: 'DELETE', url: done?.url ?? '' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: `/api/projects/${id}/bounces` })).json()).toEqual([]);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('keep a side chain’s source playing, unheard: a bass that ducks to the keys still does, and the stems add up', async () => {
    const s = song();
    const [keys, bass] = s.tracks as [Track, Track];
    bass.channel.inserts = [
      {
        ...newPlugin('compressor', { threshold: -40, ratio: 8, attack: 2, release: 90 }),
        settings: { sidechain: keys.id },
      },
    ];
    const nothing = {
      instrument: () => Promise.reject(new Error('no packs here')),
      sample: () => Promise.reject(new Error('no packs here')),
      audio: () => Promise.reject(new Error('no audio here')),
      impulse: () => Promise.reject(new Error('no packs here')),
    };
    const render = async (p: Project) =>
      (await renderSession(p, nothing, { sampleRate: 48000, from: 0, to: BAR * 2, tail: 1, finish: false })).channels;
    const mix = await render(s);
    const stems = stemSongs(s);
    expect(stems.map((x) => x.name)).toEqual(['Keys', 'Bass', 'Lead']);
    // in the bass's stem the keys play on (not inactive), muted
    const inBass = stems[1]?.song.tracks.find((t) => t.id === keys.id);
    expect(inBass?.inactive).toBeUndefined();
    expect(inBass?.channel.mute).toBe(true);
    expect(inBass?.channel.sends).toEqual([]);
    expect(stems[2]?.song.tracks.find((t) => t.id === keys.id)?.inactive).toBe(true);
    const sum = mix.map((ch) => new Float64Array(ch.length));
    const each: Float32Array[][] = [];
    for (const stem of stems) {
      const out = await render(stem.song);
      each.push(out);
      out.forEach((ch, c) => {
        for (let i = 0; i < ch.length; i++)
          (sum[c] as Float64Array)[i] = ((sum[c] as Float64Array)[i] as number) + (ch[i] as number);
      });
    }
    let off = 0;
    mix.forEach((ch, c) => {
      for (let i = 0; i < ch.length; i++)
        off = Math.max(off, Math.abs((ch[i] as number) - ((sum[c] as Float64Array)[i] as number)));
    });
    expect(off).toBeLessThan(1e-5);
    // and the side chain was at work in it: the bass with nothing to listen to is another sound
    bass.channel.inserts = [{ ...(bass.channel.inserts[0] as Plugin), settings: { sidechain: '' } }];
    const plain = await render(stemSongs({ ...s, tracks: [...s.tracks] })[1]?.song as Project);
    const bassStem = (each[1] as Float32Array[])[0] as Float32Array;
    let differs = 0;
    for (let i = 0; i < (plain[0] as Float32Array).length; i++)
      differs = Math.max(differs, Math.abs(((plain[0] as Float32Array)[i] as number) - (bassStem[i] as number)));
    expect(differs).toBeGreaterThan(0.005);
  }, 120_000);

  it('finds where a recording of the song has its hits, for a Sampler’s slices', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    try {
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song() } });
      const id = (made.json() as { id: string }).id;
      // two seconds: a click that rings every half second, from half a second in
      const take = new Float32Array(48000 * 2);
      for (let h = 0; h < 3; h++)
        for (let i = 0; i < 6000; i++)
          take[24000 * (h + 1) + i] = 0.6 * Math.sin((2 * Math.PI * 900 * i) / 48000) * Math.exp(-i / 1500);
      const up = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/files?name=Loop.wav`,
        headers: { 'content-type': 'application/x-holo-audio' },
        payload: Buffer.from(encodeWav([take], 48000)),
      });
      const file = (up.json() as { id: string }).id;
      const got = await app.inject({ method: 'GET', url: `/api/projects/${id}/files/${file}/hits` });
      expect(got.statusCode).toBe(200);
      const { seconds, hits } = got.json() as { seconds: number; hits: number[] };
      expect(seconds).toBeCloseTo(2, 3);
      expect(hits).toHaveLength(3);
      [0.5, 1, 1.5].forEach((t, i) => {
        expect(t - (hits[i] as number)).toBeGreaterThanOrEqual(0);
        expect(t - (hits[i] as number)).toBeLessThan(0.012);
      });
      // a stretch of it; a file that isn't there
      const part = await app.inject({ method: 'GET', url: `/api/projects/${id}/files/${file}/hits?from=0.8&to=1.2` });
      expect((part.json() as { hits: number[] }).hits).toHaveLength(1);
      expect((await app.inject({ method: 'GET', url: `/api/projects/${id}/files/aud_nope/hits` })).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  }, 60_000);

  it('says how loud a recording of the song is, for the studio’s reference A/B', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    try {
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song() } });
      const id = (made.json() as { id: string }).id;
      // one channel, a 0.25 sine at 250 Hz (where K-weighting is about flat), counted on both sides
      const tone = Float32Array.from({ length: 48000 * 4 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 250 * i) / 48000));
      const up = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/files?name=Ref.wav`,
        headers: { 'content-type': 'application/x-holo-audio' },
        payload: Buffer.from(encodeWav([tone], 48000)),
      });
      const file = (up.json() as { id: string }).id;
      const got = (await app.inject({ method: 'GET', url: `/api/projects/${id}/files/${file}/loudness` })).json() as {
        lufs: number;
        peak: number;
      };
      expect(got.lufs).toBeCloseTo(-0.691 + 10 * Math.log10(0.25 ** 2), 0);
      expect(got.peak).toBeCloseTo(0.25, 3);
      expect((await app.inject({ method: 'GET', url: `/api/projects/${id}/files/aud_nope/loudness` })).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  }, 60_000);

  it('as FLACs, are each track’s render to the byte, titled by its track, and a song quiet in places takes under half the room', async () => {
    const dataDir = scratch();
    // eight bars, each part playing two of them: each stem silent for most of the song
    const s = song();
    s.tracks = s.tracks.slice(0, 3);
    for (const [i, t] of s.tracks.entries())
      for (const r of t.regions) {
        r.start = i * 2 * BAR;
        for (const n of r.notes) n.d = BAR / 4;
      }
    const { app, services } = await buildApp(config(dataDir));
    try {
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: s } });
      const id = (made.json() as { id: string }).id;
      const doc = { ...s, id };
      await app.inject({ method: 'PUT', url: `/api/projects/${id}/details`, payload: { artist: 'Ünder Glass' } });
      const make = async (format?: 'flac') => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/projects/${id}/bounces/host`,
          payload: { doc, from: 0, to: BAR * 8, tail: 2, stems: true, ...(format ? { format } : {}) },
        });
        expect(res.statusCode).toBe(202);
        const job = (res.json() as { id: string }).id;
        await vi.waitFor(
          async () => {
            const j = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${job}` })).json();
            expect(j.error).toBeNull();
            expect(j.state).toBe('done');
          },
          { timeout: 120_000, interval: 100 },
        );
        const done = services.bounces.get(job);
        expect(done?.file).toMatch(/ Stems \(stems\)\.zip$/);
        return (await app.inject({ method: 'GET', url: done?.url ?? '' })).rawPayload;
      };
      const wavs = await make();
      const flacs = await make('flac');
      const zip = new ZipFile(bytesAccess(new Uint8Array(flacs)));
      expect(zip.names()).toEqual(['01 Keys.flac', '02 Bass.flac', '03 Lead.flac']);
      const version = (await app.inject({ method: 'GET', url: '/api/health' })).json().version;
      for (const stem of stemSongs(doc as Project, 'tracks', 'flac')) {
        const out = await renderSession(stem.song, dataFolderSource(dataDir, id), {
          sampleRate: 48000,
          from: 0,
          to: BAR * 8,
          tail: 2,
          finish: false,
        });
        const tags: FlacTags = { title: stem.name, artist: 'Ünder Glass', encoder: `HO[LO] Desk ${version}` };
        const own = Buffer.concat(encodeFlacParts(out.channels, 48000, { tags }));
        expect(Buffer.from(zip.read(stem.file)).equals(own), stem.file).toBe(true);
        expect(decodeFlac(zip.read(stem.file)).bits).toBe(24);
      }
      // the same stems as WAVs are more than twice the room
      expect(flacs.length).toBeLessThan(wavs.length / 2);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('are refused for a song with nothing to hear', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    try {
      const empty = newProject('Empty');
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: empty } });
      const id = (made.json() as { id: string }).id;
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/bounces/host`,
        payload: { doc: { ...empty, id }, from: 0, to: BAR, stems: true },
      });
      expect([res.statusCode, res.json().error]).toEqual([
        400,
        expect.stringMatching(/Nothing in the song would be heard/),
      ]);
    } finally {
      await app.close();
    }
  });
});
