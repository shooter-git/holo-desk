import type { ToWorklet } from '@holo/engine';
import {
  applyOps,
  freezeKey,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  type Track,
} from '@holo/session';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as EngineModule from '../src/audio/engine.ts';

// A frozen track plays its render as a clip; played live again (unfrozen, or edited since) its clips
// go: the engine keeps a track's node as it was, and would play the render under the live instrument.

let E: typeof EngineModule;

beforeAll(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('document', {
    addEventListener() {},
    removeEventListener() {},
    documentElement: { style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} } },
    visibilityState: 'visible',
    hidden: false,
  });
  E = await import('../src/audio/engine.ts');
});

const BAR = PPQ * 4;

function song(): Project {
  const p = newProject('Sync');
  const pad = { ...newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }), id: 'trk_pad' };
  pad.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: BAR, p: 60, v: 90 }] }];
  pad.channel.inserts = [newPlugin('chorus')];
  p.tracks = [pad];
  return p;
}

const frozen = (p: Project): Project =>
  applyOps(p, [
    {
      op: 'setFrozen',
      track: 'trk_pad',
      frozen: { file: 'aud_render', key: freezeKey(p, 'trk_pad') as string, rate: 48000 },
      file: { id: 'aud_render', name: 'Pad (frozen).wav', seconds: 6, rate: 48000, channels: 2 },
    },
  ]);

describe('a frozen track in the studio’s engine', () => {
  it('plays its render as a clip, and has its clips taken away once it plays live again', () => {
    const engine = new E.AudioEngine();
    const sent: ToWorklet[] = [];
    (engine as unknown as { port: { postMessage(m: ToWorklet): void } }).port = {
      postMessage: (m) => void sent.push(m),
    };
    const clipsOf = (num: number) =>
      sent.filter((m): m is Extract<ToWorklet, { type: 'clips' }> => m.type === 'clips' && m.num === num);
    const p = song();
    const f = frozen(p);
    engine.sync(f);
    const num = engine.numOf('trk_pad');
    expect(
      clipsOf(num)
        .at(-1)
        ?.clips.map((c) => c.key),
    ).toEqual(['aud_render']);
    // unfrozen: its clips go, at once
    sent.length = 0;
    engine.sync(applyOps(f, [{ op: 'setFrozen', track: 'trk_pad', frozen: null }]));
    expect(clipsOf(num)).toEqual([{ type: 'clips', num, clips: [] }]);
    // frozen again, then edited (out of date): the same
    engine.sync(f);
    sent.length = 0;
    const pad = f.tracks[0] as Track;
    engine.sync(
      applyOps(f, [
        {
          op: 'setNotes',
          track: pad.id,
          region: (pad.regions[0] as Track['regions'][number]).id,
          notes: [{ t: 0, d: BAR, p: 62, v: 90 }],
        },
      ]),
    );
    expect(clipsOf(num)).toEqual([{ type: 'clips', num, clips: [] }]);
    // a track that never had clips is sent none
    sent.length = 0;
    engine.sync(p);
    expect(clipsOf(num)).toEqual([]);
  });

  it('plays nothing played into a frozen track, and plays it once it plays live again', async () => {
    const engine = new E.AudioEngine();
    const sent: ToWorklet[] = [];
    (engine as unknown as { port: { postMessage(m: ToWorklet): void } }).port = {
      postMessage: (m) => void sent.push(m),
    };
    const played = async () => {
      await Promise.resolve();
      return sent.filter((m) => m.type === 'live').length;
    };
    const f = frozen(song());
    engine.sync(f);
    engine.live(0x90, 60, 100, 'trk_pad');
    expect(await played()).toBe(0);
    engine.sync(applyOps(f, [{ op: 'setFrozen', track: 'trk_pad', frozen: null }]));
    engine.live(0x90, 60, 100, 'trk_pad');
    expect(await played()).toBe(1);
  });
});

describe('tracks a device leaves out (too big to load there)', () => {
  it('plays them as inactive tracks, every track while a song is weighed, never one playing its render', () => {
    const engine = new E.AudioEngine();
    const p = song();
    const kick = { ...newTrack('Kick', { type: 'synth', preset: 'Drum Synth' }), id: 'trk_kick' };
    kick.regions = [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 36, v: 100 }] }];
    p.tracks.push(kick);
    expect(engine.playedHere(p)).toBe(p);
    engine.setHeldBack(new Set(['trk_pad']));
    const here = engine.playedHere(p);
    expect(here.tracks.map((t) => [t.id, !!t.inactive])).toEqual([
      ['trk_pad', true],
      ['trk_kick', false],
    ]);
    // (the same while nothing changes)
    expect(engine.playedHere(p)).toBe(here);
    expect(engine.heldBackHere('trk_pad')).toBe(true);
    engine.setHeldBack('all');
    expect(engine.playedHere(p).tracks.every((t) => t.inactive)).toBe(true);
    // frozen to a current render: played, its render costing next to nothing
    engine.setHeldBack(new Set(['trk_pad']));
    const f = frozen(p);
    expect(engine.playedHere(f).tracks[0]?.inactive).toBeUndefined();
    // the song itself never changes
    expect(p.tracks[0]?.inactive).toBeUndefined();
  });
});
