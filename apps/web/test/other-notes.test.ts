import { newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OtherModule from '../src/app/other-notes.ts';
import type * as StoreModule from '../src/app/store.ts';

const kept = new Map<string, string>();
let S: typeof StoreModule;
let O: typeof OtherModule;

beforeAll(async () => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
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
  S = await import('../src/app/store.ts');
  O = await import('../src/app/other-notes.ts');
});

/** A track with a note a beat from `at`, all of one pitch. */
const part = (name: string, preset: string, pitch: number, at = 0): Track => {
  const region = newRegion(at, PPQ * 8);
  region.notes = [0, 1, 2, 3].map((i) => ({ t: i * PPQ, d: PPQ / 2, p: pitch, v: 90 }));
  return { ...newTrack(name, { type: 'synth', preset }), id: `trk_${name.toLowerCase()}`, regions: [region] };
};

function song(): Project {
  const p = newProject('Others');
  p.tracks = [
    part('Bass', 'Analog Bass', 40),
    part('Keys', 'Soft Keys', 60),
    part('Pad', 'Warm Pad', 64, PPQ * 4),
    part('Kick', 'Drum Synth', 36),
    part('Snare', 'Punch Machine', 38),
    { ...newTrack('Empty', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_empty' },
  ];
  return p;
}
const ids = (list: readonly { id: string }[]) => list.map((t) => t.id.slice(4));

beforeEach(() => S.store.set({ project: song(), selectedTrack: 'trk_bass', moreTracks: [], picking: false }));

describe('which tracks show behind the one being edited', () => {
  it('those selected with it, or all with notes, or none', () => {
    const p = song();
    expect(O.otherTracks(p, 'trk_bass', [], 'selected')).toEqual([]);
    expect(ids(O.otherTracks(p, 'trk_bass', ['trk_pad', 'trk_empty'], 'selected'))).toEqual(['pad']);
    expect(ids(O.otherTracks(p, 'trk_bass', [], 'all'))).toEqual(['keys', 'pad']);
    expect(O.otherTracks(p, 'trk_bass', ['trk_pad'], 'off')).toEqual([]);
    expect(O.otherTracks(p, null, ['trk_pad'], 'all')).toEqual([]);
  });

  it('kits only behind a kit, though one was selected, and never a track that’s switched off', () => {
    const p = song();
    expect(O.otherTracks(p, 'trk_bass', ['trk_kick'], 'selected')).toEqual([]);
    expect(ids(O.otherTracks(p, 'trk_kick', ['trk_snare'], 'selected'))).toEqual(['snare']);
    expect(ids(O.otherTracks(p, 'trk_kick', [], 'all'))).toContain('snare');
    (p.tracks[1] as Track).inactive = true;
    expect(ids(O.otherTracks(p, 'trk_bass', [], 'all'))).toEqual(['pad']);
  });

  it('is the same list after a fader moves, and another after a mute, a color or a note', () => {
    const p = song();
    const list = (q: Project) => O.otherTracks(q, 'trk_bass', [], 'all');
    const keys = (patch: Partial<Track>): Project => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === 'trk_keys' ? { ...t, ...patch } : t)),
    });
    const channel = (p.tracks[1] as Track).channel;
    expect(O.sameOthers(list(p), list(keys({ channel: { ...channel, volume: -20 } })))).toBe(true);
    expect(O.sameOthers(list(p), list(keys({ channel: { ...channel, mute: true } })))).toBe(false);
    expect(O.sameOthers(list(p), list(keys({ color: '#123456' })))).toBe(false);
    expect(
      O.sameOthers(list(p), list(keys({ regions: [newRegion(0, PPQ), ...part('X', 'Soft Keys', 61).regions] }))),
    ).toBe(false);
  });
});

describe('their notes', () => {
  it('are gathered once for a track’s regions, by where they start, muted regions marked', () => {
    const late = part('A', 'Soft Keys', 60, PPQ * 4).regions[0];
    const early = part('B', 'Soft Keys', 62).regions[0];
    if (!late || !early) throw new Error('no regions');
    early.muted = true;
    (early.notes[0] as { d: number }).d = PPQ * 3;
    const regions = [late, early];
    const n = O.gatherNotes(regions);
    expect(O.gatherNotes(regions)).toBe(n);
    expect([...n.start].map((t) => t / PPQ)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect([...n.muted]).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
    expect([n.someMuted, n.someHeard, n.longest / PPQ]).toEqual([true, true, 3]);
    // a long one that began before the view still reaches into it; those past its end don't
    const [from, to] = O.reaching(n, PPQ * 2.5, PPQ * 4.5);
    expect([from, to]).toEqual([0, 5]);
  });

  it('are found under a press: the one on top first, a little beside it for a finger', () => {
    const p = song();
    (p.tracks[2] as Track).regions = part('Pad', 'Warm Pad', 60).regions;
    const list = O.otherTracks(p, 'trk_bass', [], 'all');
    expect(O.otherAt(list, PPQ * 0.25, 60)?.id).toBe('trk_pad');
    expect(O.otherAt(list, PPQ * 0.25, 61)).toBeNull();
    expect(O.otherAt(list, PPQ * 0.75, 60)).toBeNull();
    expect(O.otherAt(list, PPQ * 0.55, 60, PPQ * 0.1)?.id).toBe('trk_pad');
  });

  it('are drawn in their track’s color, faint, fainter where muted, and only those in view', () => {
    const p = song();
    (p.tracks[1] as Track).channel.mute = true;
    (p.tracks[1] as Track).color = '#aa0000';
    (p.tracks[2] as Track).color = '#00aa00';
    const drawn: { color: string; alpha: number; x: number; y: number }[] = [];
    const ctx = {
      fillStyle: '',
      globalAlpha: 1,
      fillRect(x: number, y: number) {
        drawn.push({ color: this.fillStyle, alpha: this.globalAlpha, x, y });
      },
    };
    const px = 100 / PPQ;
    O.drawOthers(ctx as unknown as CanvasRenderingContext2D, O.otherTracks(p, 'trk_bass', [], 'all'), {
      width: 550,
      height: 128 * 10,
      keyHeight: 10,
      pxPerTick: px,
      tickToX: (t) => t * px,
      xToTick: (x) => x / px,
      yOf: (pitch) => (127 - pitch) * 10,
    });
    const of = (t: number) => drawn.filter((d) => d.color === p.tracks[t]?.color);
    expect(of(1).map((d) => [Math.round(d.x), d.y, d.alpha])).toEqual(
      [0, 100, 200, 300].map((x) => [x, 671, O.FAINTER]),
    );
    expect(of(2).map((d) => [Math.round(d.x), d.y, d.alpha])).toEqual([400, 500].map((x) => [x, 631, O.FAINT]));
    expect(ctx.globalAlpha).toBe(1);
  });
});

describe('choosing', () => {
  it('View’s switch and the roll’s choice are one: off keeps which tracks for when it’s on again', () => {
    S.store.set(O.othersPatch('all', S.store.get().show));
    expect(O.othersMode(S.store.get())).toBe('all');
    S.store.set({ show: { ...S.store.get().show, otherNotes: false } });
    expect(O.othersMode(S.store.get())).toBe('off');
    S.store.set({ show: { ...S.store.get().show, otherNotes: true } });
    expect(O.othersMode(S.store.get())).toBe('all');
    S.store.set(O.othersPatch('off', S.store.get().show));
    expect(S.store.get().show.otherNotes).toBe(false);
  });

  it('begins on the selected tracks, and this device remembers it', async () => {
    expect(S.SHOW_DEFAULTS.otherNotes).toBe(true);
    S.store.set(O.othersPatch('all', S.store.get().show));
    await new Promise((ok) => setTimeout(ok, 350));
    expect(JSON.parse(kept.get('holo:view') ?? '{}')).toMatchObject({ rollOthers: 'all', show: { otherNotes: true } });
    vi.resetModules();
    kept.clear();
    const fresh = await import('../src/app/store.ts');
    expect(fresh.store.get().rollOthers).toBe('selected');
  });

  it('editing one selected with this keeps them together, this one among the faint; another is alone', () => {
    S.store.set({ selectedTrack: 'trk_bass', moreTracks: ['trk_keys', 'trk_pad'] });
    O.editOther('trk_pad');
    expect(S.store.get()).toMatchObject({ selectedTrack: 'trk_pad', moreTracks: ['trk_bass', 'trk_keys'] });
    O.editOther('trk_snare');
    expect(S.store.get()).toMatchObject({ selectedTrack: 'trk_snare', moreTracks: [] });
  });
});
