import { newAudioTrack, newBus, newPlugin, newProject, newRegion, newTrack, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { songAudioIds } from '../../server/src/song-file.ts';
import { audioRefIds } from '../src/app/audio-refs.ts';

// The audio files a song can play, as a device keeps them: every place the host names one, but the
// song's bare list of files (a file only that names plays nowhere).

function song(): Project {
  const p = newProject('Refs');
  const vox = newAudioTrack('Vox');
  const take = newRegion(0, 960, 'take');
  take.audio = { file: 'aud_take', offset: 0, gain: 1, stretch: 1 } as NonNullable<typeof take.audio>;
  const muted = newRegion(960, 960, 'muted');
  muted.muted = true;
  muted.audio = { file: 'aud_muted', offset: 0, gain: 1, stretch: 1.25 } as NonNullable<typeof muted.audio>;
  vox.regions.push(take, muted);
  const off = newAudioTrack('Off');
  off.inactive = true;
  const r = newRegion(0, 960, 'off');
  r.audio = { file: 'aud_inactive', offset: 0, gain: 1, stretch: 1 } as NonNullable<typeof r.audio>;
  off.regions.push(r);
  const sampler = newTrack('Sampler', { type: 'sample', file: 'aud_sampler' });
  sampler.articulations = [{ id: 'art_1', name: 'Soft', instrument: { type: 'sample', file: 'aud_articulation' } }];
  sampler.frozen = { file: 'aud_render', key: 'k', rate: 48000 } as NonNullable<typeof sampler.frozen>;
  const bus = newBus('Wow');
  bus.channel.inserts = [{ ...newPlugin('wow'), settings: { curve: 'aud_bus_curve' } }];
  p.master.inserts = [{ ...newPlugin('wow'), settings: { curve: 'aud_master_curve' } }];
  vox.channel.inserts = [{ ...newPlugin('wow'), settings: { curve: 'aud_track_curve' } }];
  p.tracks.push(vox, off, sampler);
  p.buses.push(bus);
  p.files = ['aud_take', 'aud_listed_only'].map((id) => ({
    id,
    name: `${id}.wav`,
    seconds: 1,
    rate: 48000,
    channels: 2,
  }));
  return p;
}

describe('the audio files a song can play', () => {
  it('names every place the host does, but the bare list of files', () => {
    const p = song();
    const here = audioRefIds([p]);
    expect([...here].sort()).toEqual(songAudioIds(p).filter((id) => id !== 'aud_listed_only'));
    expect(here.has('aud_inactive')).toBe(true);
    expect(here.has('aud_muted')).toBe(true);
    expect(here.has('aud_render')).toBe(true);
  });

  it('takes a history’s songs together, each shared part read once', () => {
    const a = song();
    const b: Project = { ...a, tracks: a.tracks.filter((t) => t.name === 'Vox') };
    const added = newAudioTrack('New');
    const r = newRegion(0, 960);
    r.audio = { file: 'aud_new', offset: 0, gain: 1, stretch: 1 } as NonNullable<typeof r.audio>;
    added.regions.push(r);
    const c: Project = { ...b, tracks: [...b.tracks, added] };
    const ids = audioRefIds([c, b, a, null]);
    expect(ids.has('aud_new')).toBe(true);
    expect(ids.has('aud_render')).toBe(true);
    // only what HO[LO] makes as a file's id
    const odd = song();
    const clip = odd.tracks.find((t) => t.name === 'Vox')?.regions[0]?.audio;
    if (clip) clip.file = 'not-a-file';
    expect(audioRefIds([odd]).has('aud_take')).toBe(false);
    expect(audioRefIds([odd]).has('not-a-file')).toBe(false);
  });
});
