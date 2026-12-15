/**
 * Touch, Latch and Write say how the studio records over a lane; every render plays them as Read:
 * a bounce (and a host's render), a frozen track's render, stems and an experience's build each give the
 * very samples the same song with Read lanes gives.
 */
import { freezeCopy, stemSongs } from '@holo/agent/edits';
import { renderSession } from '@holo/engine';
import { type Experience, renderSong } from '@holo/music';
import {
  type AutomationMode,
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
} from '@holo/session';
import { describe, expect, it } from 'vitest';

const BAR = PPQ * 4;
const none = async (): Promise<never> => {
  throw new Error('synths only');
};
const source = { instrument: none, sample: none, audio: none, impulse: none };

/** Two synth tracks whose fader, pan, send and a plugin's knob move, in the given mode, into a hall. */
function song(mode: AutomationMode): Project {
  const p = newProject('Rides');
  p.tempo = [{ tick: 0, bpm: 132 }];
  p.master.inserts = [];
  const hall = newBus('Hall');
  hall.channel.inserts = [newPlugin('reverb')];
  p.buses = [hall];
  p.tracks = ['Soft Keys', 'Fat Mono'].map((preset, k) => {
    const t = newTrack(preset, { type: 'synth', preset });
    const r = newRegion(0, BAR * 2, preset);
    for (let n = 0; n < 6; n++) r.notes.push({ t: n * PPQ, d: PPQ, p: 50 + k * 7 + n, v: 96 });
    t.regions = [r];
    const gain = newPlugin('gain');
    t.channel.inserts = [gain];
    t.channel.sends = [{ bus: hall.id, level: -14, pre: false }];
    t.channel.automation = [
      {
        param: 'volume',
        mode,
        points: [
          [0, -24],
          [BAR, -2],
          [BAR * 2, -12],
        ],
      },
      {
        param: 'pan',
        mode,
        points: [
          [0, -0.8],
          [BAR * 2, 0.8],
        ],
        curve: 'smooth',
      },
      {
        param: `send:${hall.id}`,
        mode,
        points: [
          [0, -40],
          [BAR, -6],
        ],
      },
      {
        param: `fx:${gain.id}:gain`,
        mode,
        points: [
          [0, -9],
          [BAR, 3],
          [BAR * 2, -3],
        ],
      },
      {
        param: 'mute',
        mode,
        points: [
          [0, 0],
          [PPQ * 5, 1],
          [PPQ * 6, 0],
        ],
      },
    ];
    return t;
  });
  return p;
}

const same = (a: readonly Float32Array[], b: readonly Float32Array[]) =>
  a.length === b.length &&
  a.every((ch, i) => Buffer.from(ch.buffer).equals(Buffer.from((b[i] as Float32Array).buffer)));
const render = async (p: Project, opts: { to?: number } = {}) =>
  (await renderSession(p, source, { sampleRate: 48000, ...opts })).channels;

describe('Touch, Latch and Write lanes in every render', () => {
  const recording = ['touch', 'latch', 'write'] as const;

  it('a bounce plays them as Read, to the sample (and an Off lane is not played)', async () => {
    const read = await render(song('read'));
    for (const mode of recording) expect(same(await render(song(mode)), read)).toBe(true);
    expect(same(await render(song('off')), read)).toBe(false);
  });

  it("a frozen track's render plays them as Read", async () => {
    const id = (p: Project) => (p.tracks[0] as Project['tracks'][number]).id;
    const of = async (p: Project) => {
      const f = freezeCopy(p, id(p));
      return render(f.song, { to: f.to });
    };
    const read = await of(song('read'));
    for (const mode of recording) expect(same(await of(song(mode)), read)).toBe(true);
  });

  it('stems play them as Read', async () => {
    const stems = async (p: Project) => Promise.all(stemSongs(p).map((s) => render(s.song)));
    const read = await stems(song('read'));
    expect(read.length).toBeGreaterThan(1);
    for (const mode of recording) {
      const other = await stems(song(mode));
      expect(other.every((s, i) => same(s, read[i] as Float32Array[]))).toBe(true);
    }
  });

  it("an experience's build plays them as Read", async () => {
    // (synths alone: no pack is fetched)
    const exp = {
      packs: { format: 'holo-packs', version: 1, packs: [] },
      catalog: {},
      build: { tail: 2, format: 'float32' },
    } as unknown as Experience;
    const build = async (p: Project) => (await renderSong(exp, p, '/nonexistent', {} as never)).channels;
    const read = await build(song('read'));
    for (const mode of recording) expect(same(await build(song(mode)), read)).toBe(true);
  });
});
