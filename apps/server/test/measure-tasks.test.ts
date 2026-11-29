import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { Biquad } from '@holo/engine/dsp';
import { newPlugin, newRegion, newTrack, type Project, type Track } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { measureSource } from '../src/agent/measure/source.ts';
import { renderRange, runTask, sendsReach, soloCopy, wetCopy } from '../src/agent/measure/tasks.ts';
import { BAR, SR, takeWorld, tone } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** The take's song, with its Keys (a synth, sent to the reverb bus) playing chords through bars 1–4. */
function world(format: 'wav' | 'flac' = 'wav') {
  const w = takeWorld(format);
  made.push(join(w.dataDir, '..'));
  const keys = w.song.tracks[0] as Track;
  const r = newRegion(0, BAR * 4, 'Chords');
  for (let b = 0; b < 4; b++) for (const p of [50, 53, 57]) r.notes.push({ t: b * BAR, d: BAR, p, v: 90 });
  keys.regions.push(r);
  return { ...w, keys };
}

const progressOf = () => {
  const seen: number[] = [];
  return { seen, progress: (f: number) => void seen.push(f) };
};

describe('the measurements', () => {
  it('renders the mix as it plays, from two bars before, and measures what was asked', async () => {
    const { dataDir, song } = world();
    expect(renderRange(song, BAR * 2, BAR * 4)).toEqual({ start: 0, from: BAR * 2, to: BAR * 4 });
    const { seen, progress } = progressOf();
    const r = await runTask({ kind: 'mix', dataDir, project: song, from: BAR * 2, to: BAR * 4 }, progress);
    if (r.kind !== 'mix') throw new Error(r.kind);
    expect(r).toMatchObject({ source: 'render', tick: BAR * 2, end: BAR * 4, errors: [] });
    // two bars at 120: four seconds, the pre-roll left out
    expect(r.loudness.seconds).toBeCloseTo(4, 1);
    expect(r.loudness.integrated).toBeLessThan(-6);
    expect(r.loudness.truePeak).not.toBeNull();
    expect(r.sections).toHaveLength(1);
    expect(r.octaves).toHaveLength(10);
    expect(r.tilt).not.toBeNull();
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((f, i) => i === 0 || f >= (seen[i - 1] as number))).toBe(true);
  });

  it('plays a FLAC recording in a render', async () => {
    const { dataDir, song, keys } = world('flac');
    keys.channel.mute = true;
    const r = await runTask({ kind: 'mix', dataDir, project: song, from: BAR, to: BAR * 3 }, () => {});
    if (r.kind !== 'mix') throw new Error(r.kind);
    expect(r.errors).toEqual([]);
    expect(r.loudness.integrated).toBeGreaterThan(-30);
  });

  it('renders each track alone, says which play nothing, and where two compete', async () => {
    const { dataDir, song, keys, vocals } = world();
    const empty = { ...newTrack('Empty', { type: 'synth', preset: 'Warm Pad' }), id: 'trk_empty' };
    song.tracks.push(empty);
    keys.channel.mute = true;
    const r = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id, vocals.id] }, () => {});
    if (r.kind !== 'tracks') throw new Error(r.kind);
    const [k, v] = r.tracks;
    expect(k).toMatchObject({ name: 'Keys', muted: true, silent: false, output: 'master' });
    expect(k?.lufs).not.toBeNull();
    expect(v?.source?.lufs).not.toBeNull();
    // the recording alone, mono, a channel's worth of power under the track as it reaches the master
    expect((v?.lufs ?? 0) - (v?.source?.lufs ?? 0)).toBeCloseTo(3, 0);
    expect(r.masking).toMatchObject({ a: keys.id, b: vocals.id });
    const alone = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [empty.id] }, () => {});
    if (alone.kind !== 'tracks') throw new Error(alone.kind);
    expect(alone.tracks[0]).toMatchObject({ silent: true, lufs: null });
  });

  it('gives the mix’s stereo picture and each track’s: a part panned hard, a part widened', async () => {
    const { dataDir, song, keys, vocals } = world();
    vocals.channel.mute = true;
    keys.channel.sends = [];
    keys.channel.pan = 1;
    const mix = await runTask({ kind: 'mix', dataDir, project: song, from: 0, to: BAR * 4 }, () => {});
    if (mix.kind !== 'mix') throw new Error(mix.kind);
    // panned hard right at constant power: next to nothing on the left
    expect(mix.stereo?.balance).toBeGreaterThan(20);
    expect(mix.stereo?.octaves).toHaveLength(10);
    // centred, made stereo by a chorus (a synth alone is the same on both sides: nothing to widen)
    keys.channel.pan = 0;
    keys.channel.inserts.push(newPlugin('chorus'));
    const centred = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id] }, () => {});
    keys.channel.inserts.push({ ...newPlugin('width'), params: { width: 200, position: 0, mono: 0, monoFreq: 120 } });
    const wide = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id] }, () => {});
    if (centred.kind !== 'tracks' || wide.kind !== 'tracks') throw new Error('tracks');
    const before = centred.tracks[0]?.stereo;
    const after = wide.tracks[0]?.stereo;
    expect(Math.abs(before?.balance ?? 9)).toBeLessThan(1);
    expect(before?.octaves).toHaveLength(10);
    expect(after?.side ?? -99).toBeGreaterThan((before?.side ?? 0) + 3);
    expect(after?.correlation ?? 1).toBeLessThan(before?.correlation ?? 0);
  }, 30_000);

  it('reads a filter’s, a reverb’s and a delay’s response to an impulse', async () => {
    const { dataDir, song, keys } = world();
    const eq = newPlugin('eq', { b2Freq: 1000, b2Gain: 12, b2Q: 1 });
    const delay = newPlugin('delay', { sync: 0, time: 300, feedback: 50, mix: 50, lowcut: 20, highcut: 20000 });
    keys.channel.inserts.push(eq, delay);
    const response = async (channel: string, plugin: string) => {
      const r = await runTask({ kind: 'plugin', dataDir, project: song, channel, plugin }, () => {});
      if (r.kind !== 'plugin' || !r.response) throw new Error('no response');
      return r.response;
    };
    const g = await response(keys.id, eq.id);
    expect(g.thirds[16]).toBeCloseTo(12, 0); // 1 kHz
    expect(Math.abs(g.thirds[4] ?? 99)).toBeLessThan(1); // 63 Hz
    const d = await response(keys.id, delay.id);
    expect(d.echoes?.map(([ms]) => Math.round(ms / 10) * 10).slice(0, 2)).toEqual([300, 600]);
    const bus = song.buses[0];
    const reverb = bus?.channel.inserts[0];
    const rv = await response(bus?.id ?? '', reverb?.id ?? '');
    expect(rv.decay).toBeGreaterThan(0.5);
    expect(rv.predelay).toBeGreaterThan(5);
  });

  it('reads what a width and a mid/side EQ do to the side, apart from the middle', async () => {
    const { dataDir, song, keys } = world();
    const width = { ...newPlugin('width'), params: { width: 200, position: 0, mono: 0, monoFreq: 120 } };
    const peq = { ...newPlugin('peq'), params: { t1: 1, f1: 300, q1: 0.7, w1: 2 } };
    const plain = { ...newPlugin('peq'), params: { t1: 1, f1: 300, q1: 0.7 } };
    keys.channel.inserts.push(width, peq, plain);
    const at = (r: Awaited<ReturnType<typeof runTask>>, hz: number, side = false) => {
      if (r.kind !== 'plugin' || !r.response) throw new Error('no response');
      const list = side ? r.response.side : r.response.thirds;
      return (
        list?.[[25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000].indexOf(hz)] ?? null
      );
    };
    const w = await runTask({ kind: 'plugin', dataDir, project: song, channel: keys.id, plugin: width.id }, () => {});
    // twice as wide: the side 6 dB up, the middle as it was
    expect(at(w, 1000, true) ?? 0).toBeCloseTo(6, 0);
    expect(at(w, 1000) ?? 9).toBeCloseTo(0, 0);
    const m = await runTask({ kind: 'plugin', dataDir, project: song, channel: keys.id, plugin: peq.id }, () => {});
    expect(at(m, 50, true) ?? 0).toBeLessThan(-20);
    expect(Math.abs(at(m, 50) ?? 9)).toBeLessThan(0.5);
    const p = await runTask({ kind: 'plugin', dataDir, project: song, channel: keys.id, plugin: plain.id }, () => {});
    if (p.kind !== 'plugin') throw new Error(p.kind);
    expect(p.response?.side).toBeUndefined();
  }, 30_000);

  it('measures a compressor’s gain reduction on its track’s own sound', async () => {
    const { dataDir, song, keys } = world();
    const comp = newPlugin('compressor', { threshold: -40, ratio: 4, attack: 5, release: 100 });
    keys.channel.inserts.push(comp, newPlugin('saturator'));
    keys.channel.volume = -20;
    const r = await runTask({ kind: 'plugin', dataDir, project: song, channel: keys.id, plugin: comp.id }, () => {});
    if (r.kind !== 'plugin' || !r.signal) throw new Error('no signal');
    expect(r.method).toBe('signal');
    expect(r.signal.gr?.active).toBeGreaterThan(0.5);
    expect(r.signal.gr?.median).toBeGreaterThan(3);
    expect((r.signal.out.lufs ?? 0) < (r.signal.in.lufs ?? 0)).toBe(true);
    // on a bus, only what a plugin's response says is measured
    const bus = song.buses[0] as Project['buses'][number];
    const busComp = newPlugin('compressor');
    bus.channel.inserts.push(busComp);
    await expect(
      runTask({ kind: 'plugin', dataDir, project: song, channel: bus.id, plugin: busComp.id }, () => {}),
    ).rejects.toThrow('on a bus');
  });

  it('measures a take as it comes out of its track’s plugins: a Pitch Correction’s result, on time', async () => {
    const { dataDir, song, vocals, keys } = world();
    // the F4 is 30 cents sharp; Pitch Correction (chromatic, 1024 frames late) pulls it in
    const pitch = newPlugin('pitch');
    vocals.channel.inserts.push(pitch);
    vocals.channel.volume = -12;
    vocals.channel.pan = 1;
    const take = { kind: 'take' as const, dataDir, project: song, track: vocals.id, against: 'key', grid: 240 };
    const raw = await runTask(take, () => {});
    const { seen, progress } = progressOf();
    const fx = await runTask({ ...take, through: 'effects' }, progress);
    if (raw.kind !== 'take' || fx.kind !== 'take') throw new Error('not a take');
    expect(raw.notes.map((n) => [n.target, Math.round(n.cents)])).toEqual([
      [62, 0],
      [65, 30],
      [69, 0],
    ]);
    expect(raw.through).toBeUndefined();
    expect(fx.through).toEqual({ plugins: [{ id: pitch.id, name: 'Pitch Correction', bypass: false }], errors: [] });
    expect(fx.notes.map((n) => n.target)).toEqual([62, 65, 69]);
    for (const n of fx.notes) expect(Math.abs(n.cents), `${n.target}`).toBeLessThan(5);
    // on the timeline where the recording's notes are (its delay made up for), at their level (no fader, no pan)
    fx.notes.forEach((n, i) => {
      const r = raw.notes[i] as (typeof raw.notes)[number];
      expect(Math.abs((n.grid ?? 99) - (r.grid ?? 0)), `note ${i}`).toBeLessThan(3);
      expect(Math.abs(n.db - r.db), `note ${i}`).toBeLessThan(0.5);
      expect(n.region).toBe('rgn_take1');
    });
    expect(fx).toMatchObject({ regions: ['rgn_take1'], seconds: 4, against: { kind: 'key', keys: ['D minor'] } });
    expect(seen.length).toBeGreaterThan(2);
    // bypassed, it leaves the take as it is; a region, or some bars of it
    pitch.bypass = true;
    const off = await runTask({ ...take, through: 'effects' }, () => {});
    expect(off.kind === 'take' && off.notes.map((n) => Math.round(n.cents))).toEqual([0, 30, 0]);
    expect(off.kind === 'take' && off.through?.plugins[0]?.bypass).toBe(true);
    pitch.bypass = false;
    const some = await runTask({ ...take, through: 'effects', region: 'rgn_take1', from: BAR + 2400 }, () => {});
    expect(some.kind === 'take' && some.notes.map((n) => n.target)).toEqual([65, 69]);
    // a track with nothing recorded where it's asked
    await expect(runTask({ ...take, through: 'effects', to: BAR }, () => {})).rejects.toThrow('plays nothing');
    // (the song itself is left as it was)
    expect(vocals.channel).toMatchObject({ volume: -12, pan: 1 });
    expect(keys.channel.mute).toBe(false);
  });

  it('renders what plays a pack that isn’t installed here silent, as the studio does, and says so', async () => {
    const { dataDir, song, keys } = world();
    // no packs in this data folder: the piano's (with a compressor) and the Drum Replacer's kit are missing
    const piano = { ...newTrack('Piano', { type: 'sampler', pack: 'vsco2', name: 'piano' }), id: 'trk_piano' };
    const r = newRegion(0, BAR * 4, 'Chords');
    r.notes.push({ t: 0, d: BAR * 4, p: 60, v: 90 });
    piano.regions.push(r);
    const comp = newPlugin('compressor');
    piano.channel.inserts.push(comp);
    song.tracks.push(piano);
    const replacer = { ...newPlugin('replacer'), settings: { kit: 'vsco2/kit' } };
    keys.channel.inserts.push(replacer);
    keys.channel.automation = [{ param: `fx:${replacer.id}:mix`, points: [[0, 50]], mode: 'read' }];
    const unplayable = {
      tracks: [{ id: piano.id, name: 'Piano', pack: 'vsco2' }],
      plugins: [{ id: replacer.id, name: 'Drum Replacer', channel: keys.id, pack: 'vsco2' }],
    };
    const mix = await runTask({ kind: 'mix', dataDir, project: song, from: BAR, to: BAR * 3 }, () => {});
    if (mix.kind !== 'mix') throw new Error(mix.kind);
    expect(mix.unplayable).toEqual(unplayable);
    expect(mix.errors).toEqual([]);
    // the same as the mix without them
    const without = structuredClone(song);
    without.tracks = without.tracks.filter((t) => t.id !== piano.id);
    const k = without.tracks.find((t) => t.id === keys.id) as Track;
    k.channel.inserts = k.channel.inserts.filter((p) => p.id !== replacer.id);
    k.channel.automation = [];
    const plain = await runTask({ kind: 'mix', dataDir, project: without, from: BAR, to: BAR * 3 }, () => {});
    if (plain.kind !== 'mix') throw new Error(plain.kind);
    expect(plain.unplayable).toBeUndefined();
    expect(mix.loudness.integrated).toBeCloseTo(plain.loudness.integrated ?? 0, 1);
    // the song itself is left as it is
    expect(piano.instrument).toEqual({ type: 'sampler', pack: 'vsco2', name: 'piano' });
    expect(keys.channel.inserts.map((p) => p.id)).toContain(replacer.id);
    // each track alone: the piano silent, the Keys without its replacer
    const each = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [piano.id, keys.id] }, () => {});
    if (each.kind !== 'tracks') throw new Error(each.kind);
    expect(each.tracks[0]).toMatchObject({ name: 'Piano', silent: true, missing: 'vsco2', lufs: null });
    expect(each.tracks[1]?.lufs).not.toBeNull();
    expect(each.unplayable).toEqual(unplayable);
    const vocalsAlone = await runTask({ kind: 'tracks', dataDir, project: song, tracks: ['trk_vocals'] }, () => {});
    expect(vocalsAlone.kind === 'tracks' && vocalsAlone.unplayable).toBeUndefined();
    // a plugin with nothing to work on, or one that plays the missing pack itself, says why
    await expect(
      runTask({ kind: 'plugin', dataDir, project: song, channel: piano.id, plugin: comp.id }, () => {}),
    ).rejects.toThrow("Piano plays vsco2, a pack that isn't installed here");
    await expect(
      runTask({ kind: 'plugin', dataDir, project: song, channel: keys.id, plugin: replacer.id }, () => {}),
    ).rejects.toThrow("The Drum Replacer plays a sound from vsco2, a pack that isn't installed here");
  }, 30_000);

  it('measures a bounce, as the song from its start', async () => {
    const { dataDir, song } = world();
    const dir = join(dataDir, 'bounces', song.id);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, '2026-11-12 10.00.00 Measured.wav');
    const s = tone(69 + 12 * Math.log2(1000 / 440), 8, 0.1);
    writeFileSync(path, encodeWav([s, s], SR, 'pcm24'));
    const r = await runTask({ kind: 'file', path, name: 'x.wav', source: 'bounce', project: song }, () => {});
    if (r.kind !== 'mix') throw new Error(r.kind);
    expect(r.source).toBe('bounce');
    expect(r.loudness.integrated).toBeCloseTo(-20, 0);
    expect(r.tick).toBe(0);
  });

  it('compares the mix with a reference recording, and with a reference track left out of the mix', async () => {
    const { dataDir, song, keys, vocals } = world();
    keys.channel.sends = [];
    // a reference file of one channel: a sine
    const path = join(dataDir, 'reference.wav');
    const pcm = tone(57, 8, 0.25);
    writeFileSync(path, encodeWav([pcm], SR, 'pcm24'));
    const r = await runTask(
      { kind: 'mix', dataDir, project: song, from: 0, to: BAR * 4, reference: { kind: 'file', path, name: 'Ref.wav' } },
      () => {},
    );
    if (r.kind !== 'mix') throw new Error(r.kind);
    expect(r.reference?.name).toBe('Ref.wav');
    expect(r.reference?.mono).toBe(true);
    expect(r.reference?.stereo).toBeNull();
    // one channel read as the same on both sides (BS.1770: both sides' power), not 3 dB lower
    expect(r.reference?.loudness.integrated).toBeCloseTo(-0.691 + 10 * Math.log10(0.25 ** 2), 0);
    expect(r.reference?.balance).toHaveLength(30);
    expect(r.reference?.ranges.map((x) => x.name)[0]).toBe('sub (25–50 Hz)');
    // the vocals' recording as the reference: left out of the mix it's compared with
    const t = await runTask(
      { kind: 'mix', dataDir, project: song, from: 0, to: BAR * 4, reference: { kind: 'track', track: vocals.id } },
      () => {},
    );
    if (t.kind !== 'mix') throw new Error(t.kind);
    expect(t.reference?.name).toBe('Vocals');
    vocals.inactive = true;
    const without = await runTask({ kind: 'mix', dataDir, project: song, from: 0, to: BAR * 4 }, () => {});
    if (without.kind !== 'mix') throw new Error(without.kind);
    expect(t.loudness.integrated).toBe(without.loudness.integrated);
  }, 30_000);

  it('matches a Parametric EQ to a reference, and applied, its balance follows the reference', async () => {
    // a song of one audio track playing noise, a Parametric EQ on the master; the reference is the
    // same noise with its top lifted 4 dB and its lows cut 3
    const { dataDir, song } = takeWorld();
    const n = SR * 6;
    const noise = new Float32Array(n);
    let seed = 7;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = 0.15 * ((seed / 2 ** 32) * 2 - 1);
    }
    const dir = join(dataDir, 'audio', song.id);
    writeFileSync(join(dir, 'aud_noise.wav'), encodeWav([noise, noise], SR, 'pcm24'));
    song.files = [...(song.files ?? []), { id: 'aud_noise', name: 'noise.wav', seconds: 6, rate: SR, channels: 2 }];
    const t = { ...newTrack('Noise', { type: 'none' }), id: 'trk_noise', kind: 'audio' as const };
    const r = { ...newRegion(0, BAR * 3, 'Noise'), id: 'rgn_noise' };
    r.audio = { file: 'aud_noise', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    t.regions = [r];
    song.tracks = [t];
    const peq = newPlugin('peq');
    song.master.inserts = [peq];
    const shaped = [noise.slice(), noise.slice()];
    const f = new Biquad();
    f.set('highshelf', 6000, 0.7, 4, SR);
    f.process(shaped[0] as Float32Array, shaped[1] as Float32Array, n);
    const g = new Biquad();
    g.set('lowshelf', 150, 0.7, -3, SR);
    g.process(shaped[0] as Float32Array, shaped[1] as Float32Array, n);
    const path = join(dataDir, 'reference.wav');
    writeFileSync(path, encodeWav(shaped, SR, 'pcm24'));
    const reference = { kind: 'file' as const, path, name: 'Ref.wav' };
    const m = await runTask(
      { kind: 'plugin', dataDir, project: song, channel: 'master', plugin: peq.id, from: 0, to: BAR * 3, reference },
      () => {},
    );
    if (m.kind !== 'plugin' || !m.match) throw new Error('no match');
    expect(m.method).toBe('match');
    expect(m.match.before).toBeGreaterThan(1.5);
    expect(m.match.after).toBeLessThan(0.6);
    expect(m.match.bands.some((b) => b.kind === 'highshelf' && b.gain > 2)).toBe(true);
    // applied: the mix against the reference reads within about 1 dB in every range
    peq.params = { ...peq.params, ...m.match.full };
    const mix = await runTask({ kind: 'mix', dataDir, project: song, from: 0, to: BAR * 3, reference }, () => {});
    if (mix.kind !== 'mix') throw new Error(mix.kind);
    for (const x of mix.reference?.ranges ?? []) if (x.db !== null) expect(Math.abs(x.db), x.name).toBeLessThan(1.2);
  }, 30_000);

  it('renders the mix finished as its bounces are, when asked', async () => {
    const { dataDir, song } = world();
    song.finish = { lufs: -12, ceiling: -1, glue: true, lowcut: 28, tilt: 0 };
    const r = await runTask({ kind: 'mix', dataDir, project: song, finished: true }, () => {});
    if (r.kind !== 'mix') throw new Error(r.kind);
    expect(r.finished).toEqual({ lufs: -12, ceiling: -1 });
    expect(r.loudness.integrated).toBeCloseTo(-12, 0);
    expect(r.loudness.truePeak ?? 0).toBeLessThanOrEqual(-0.9);
  }, 30_000);

  it('says what’s left of the mix through the Listen stand-ins, and of each track on a phone', async () => {
    const { dataDir, song, keys, vocals } = world();
    vocals.channel.mute = true;
    // the chords an octave and a half down: mostly lows
    for (const r of keys.regions) for (const n of r.notes) n.p -= 18;
    const mix = await runTask({ kind: 'mix', dataDir, project: song, from: 0, to: BAR * 4 }, () => {});
    if (mix.kind !== 'mix') throw new Error(mix.kind);
    const by = new Map(mix.devices?.map((d) => [d.mode, d]));
    expect([...by.keys()]).toEqual(['phone', 'laptop', 'earbuds', 'car', 'mono']);
    expect(by.get('phone')?.lufs ?? 0).toBeLessThan(-10);
    expect(by.get('phone')?.lows ?? 0).toBeLessThan(-20);
    expect(by.get('car')?.lows ?? 0).toBeGreaterThan(0);
    const t = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id] }, () => {});
    if (t.kind !== 'tracks') throw new Error(t.kind);
    expect(t.tracks[0]?.phone ?? 0).toBeLessThan(-10);
  }, 30_000);

  it('looks at one track in detail: its resonances, and an audio track’s esses and plosives', async () => {
    const { dataDir, song, keys, vocals } = world();
    const v = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [vocals.id] }, () => {});
    const k = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id] }, () => {});
    const both = await runTask({ kind: 'tracks', dataDir, project: song, tracks: [keys.id, vocals.id] }, () => {});
    if (v.kind !== 'tracks' || k.kind !== 'tracks' || both.kind !== 'tracks') throw new Error('tracks');
    // the sung tones: no hiss, no thumps
    expect(v.tracks[0]?.resonances).toBeDefined();
    expect(v.tracks[0]?.esses).toEqual([]);
    expect(v.tracks[0]?.plosives).toEqual([]);
    expect(k.tracks[0]?.resonances).toBeDefined();
    expect(k.tracks[0]?.esses).toBeUndefined();
    expect(both.tracks[0]?.resonances).toBeUndefined();
  }, 30_000);

  it('says where each track sits: what its sends add against its dry sound, and the spaces they reach', async () => {
    const { dataDir, song, keys, vocals } = world();
    vocals.channel.sends = [];
    const r = await runTask({ kind: 'depth', dataDir, project: song, tracks: [keys.id, vocals.id] }, () => {});
    if (r.kind !== 'depth') throw new Error(r.kind);
    const [k, v] = r.tracks;
    expect(k?.sends).toEqual(['Reverb']);
    expect(k?.wet ?? 0).toBeLessThan(0);
    expect(k?.wet ?? -99).toBeGreaterThan(-40);
    expect(k?.top).not.toBeNull();
    expect(v?.sends).toEqual([]);
    expect(v?.wet).toBeNull();
    expect(r.spaces.map((x) => x.bus)).toContain('Reverb');
    expect(r.spaces[0]?.decay ?? 0).toBeGreaterThan(0.2);
    // more send, further back
    keys.channel.sends = keys.channel.sends.map((x) => ({ ...x, level: x.level + 9 }));
    const more = await runTask({ kind: 'depth', dataDir, project: song, tracks: [keys.id] }, () => {});
    if (more.kind !== 'depth') throw new Error(more.kind);
    expect(more.tracks[0]?.wet ?? 0).toBeCloseTo((k?.wet ?? 0) + 9, 0);
  }, 30_000);

  it('splits a track exactly: its dry sound and what its sends add make up the two together', async () => {
    const { dataDir, song, keys } = world();
    const both = structuredClone(wetCopy(song, keys.id));
    (both.tracks[0] as Track).channel.output = 'master';
    const opts = { sampleRate: SR, from: 0, to: BAR * 4, tail: 0, finish: false, loop: false } as const;
    const source = measureSource(dataDir, song.id);
    const [dry, wet, all] = await Promise.all(
      [soloCopy(song, keys.id), wetCopy(song, keys.id), both].map((p) => renderSession(p, source, opts)),
    );
    let worst = 0;
    let peak = 0;
    for (let c = 0; c < 2; c++) {
      const a = dry?.channels[c] as Float32Array;
      const b = wet?.channels[c] as Float32Array;
      const t = all?.channels[c] as Float32Array;
      for (let i = 0; i < t.length; i++) {
        worst = Math.max(worst, Math.abs((a[i] as number) + (b[i] as number) - (t[i] as number)));
        peak = Math.max(peak, Math.abs(t[i] as number));
      }
    }
    expect(peak).toBeGreaterThan(0.01);
    expect(20 * Math.log10(worst / peak)).toBeLessThan(-100);
  }, 30_000);

  it('makes a track’s wet copy: its sends and the buses they reach, its own output unheard', () => {
    const { song, keys } = world();
    const bus = song.buses[0];
    if (!bus) throw new Error('no bus');
    expect(sendsReach(song, keys)).toEqual([bus.id]);
    const w = wetCopy(song, keys.id);
    expect(w.tracks.map((t) => t.id)).toEqual([keys.id]);
    const sink = w.buses.find((b) => b.id === (w.tracks[0] as Track).channel.output);
    expect(sink?.channel.mute).toBe(true);
    expect(w.buses.map((b) => b.id)).toEqual([bus.id, sink?.id]);
    expect((w.tracks[0] as Track).channel.sends).toEqual(keys.channel.sends);
    expect(w.master.inserts).toEqual([]);
    keys.channel.sends = [{ bus: bus.id, level: -144, pre: false }];
    expect(sendsReach(song, keys)).toEqual([]);
  });

  it('makes a track’s solo copy: it alone, out to a bare master; before a plugin, without its fader', () => {
    const { song, keys } = world();
    const eq = newPlugin('eq');
    const comp = newPlugin('compressor');
    keys.channel.inserts.push(eq, comp);
    keys.channel.volume = -6;
    keys.channel.automation = [
      { param: 'volume', points: [[0, -6]], mode: 'read' },
      { param: `fx:${eq.id}:b2Gain`, points: [[0, 3]], mode: 'read' },
      { param: `send:${song.buses[0]?.id}`, points: [[0, -10]], mode: 'read' },
    ];
    const solo = soloCopy(song, keys.id);
    expect(solo.tracks.map((t) => t.id)).toEqual([keys.id]);
    expect(solo.buses).toEqual([]);
    expect(solo.tracks[0]?.channel).toMatchObject({ sends: [], output: 'master', volume: -6 });
    expect(solo.master).toMatchObject({ inserts: [], volume: 0, automation: [] });
    expect(solo.tracks[0]?.channel.automation?.map((a) => a.param)).toEqual(['volume', `fx:${eq.id}:b2Gain`]);
    const before = soloCopy(song, keys.id, comp.id);
    expect(before.tracks[0]?.channel.inserts.map((p) => p.id)).toEqual([eq.id]);
    expect(before.tracks[0]?.channel).toMatchObject({ volume: 0, pan: 0 });
    expect(before.tracks[0]?.channel.automation?.map((a) => a.param)).toEqual([`fx:${eq.id}:b2Gain`]);
    // the song itself is left as it was
    expect(song.tracks).toHaveLength(2);
  });
});
