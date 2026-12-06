/** What a song would hold on a phone, before it loads: its played keys' samples and its recordings. */
import { applyOps, freezeKey, newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { InstrumentMap } from '../src/audio/pack-files.ts';
import { PHONE_BUDGET, songCost, tracksToLeaveOut } from '../src/audio/phone-budget.ts';

const MB = 2 ** 20;
const BAR = PPQ * 4;

/** An instrument of one zone a key, 60 to 71, each zone's sample `mb` megabytes at 48 kHz. */
function map(name: string, mb: number, extra: Partial<InstrumentMap> = {}): InstrumentMap {
  const zones = Array.from({ length: 12 }, (_, i) => ({
    file: `${name}-${60 + i}.wav`,
    root: 60 + i,
    lo: 60 + i,
    hi: 60 + i,
    lovel: 0,
    hivel: 127,
    gain: 0,
    start: 0,
    end: 48000,
    loopStart: 0,
    loopEnd: 0,
    rate: 48000,
    rr: 0,
  }));
  return { name, zones, held: zones.map(() => mb * MB), ...extra } as unknown as InstrumentMap;
}

function song(): Project {
  const p = newProject('Big');
  const piano = (name: string, keys: number[]): Track => ({
    ...newTrack(name, { type: 'sampler', pack: 'p', name: 'grand' }),
    id: `trk_${name}`,
    regions: [{ ...newRegion(0, BAR), notes: keys.map((k) => ({ t: 0, d: PPQ, p: k, v: 90 })) }],
  });
  const strings: Track = {
    ...newTrack('Strings', { type: 'sampler', pack: 'p', name: 'strings' }),
    id: 'trk_strings',
    regions: [{ ...newRegion(0, BAR), notes: [{ t: 0, d: PPQ, p: 65, v: 90 }] }],
  };
  p.tracks = [piano('Verse', [60]), piano('Chorus', [70]), strings];
  return p;
}

const maps = new Map([
  ['p/grand', map('grand', 100)],
  ['p/strings', map('strings', 10)],
]);

describe('what a song would hold on a phone', () => {
  it('adds up the played keys’ samples (and a key either side), at the engine’s rate, biggest first', () => {
    const cost = songCost(song(), maps, 48000, true);
    // grand: keys 59–61 (60, 61 there) and 69–71 (69, 70, 71): five zones; strings: 64–66, three
    expect(cost.instruments.map((i) => [i.key, Math.round(i.bytes / MB), i.tracks.map((t) => t.name)])).toEqual([
      ['p/grand', 500, ['Verse', 'Chorus']],
      ['p/strings', 30, ['Strings']],
    ]);
    // at 44.1 kHz, less
    expect(Math.round(songCost(song(), maps, 44100, true).instruments[0]?.bytes ?? 0)).toBe(
      Math.round(500 * MB * 0.91875),
    );
  });

  it('counts a shared sample once, and nothing for an instrument whose sizes aren’t said', () => {
    const shared = map('grand', 100);
    for (const z of shared.zones) (z as { file: string }).file = 'one.wav';
    const cost = songCost(song(), new Map([['p/grand', shared]]), 48000, true);
    expect(cost.instruments.map((i) => [i.key, i.bytes / MB])).toEqual([['p/grand', 100]]);
    const unsaid = { ...map('grand', 100), held: undefined } as InstrumentMap;
    expect(songCost(song(), new Map([['p/grand', unsaid]]), 48000, true).bytes).toBe(0);
  });

  it('holds recordings at 16 bits in memory, or the stream’s slots from the device’s storage', () => {
    const p = song();
    p.files = [{ id: 'aud_take', name: 'Take.wav', seconds: 100, rate: 48000, channels: 2 }];
    const vocal: Track = {
      ...newTrack('Vocal', { type: 'none' }),
      kind: 'audio',
      id: 'trk_vocal',
      regions: [
        {
          ...newRegion(0, BAR * 4),
          audio: { file: 'aud_take', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
        },
      ],
    };
    p.tracks.push(vocal);
    expect(songCost(p, new Map(), 48000, false).recordings).toBe(100 * 48000 * 2 * 2);
    expect(songCost(p, new Map(), 48000, true).recordings).toBe(64 * MB);
  });

  it('leaves out the biggest instruments’ tracks until the rest fits, never one frozen to a current render', () => {
    const big = new Map([
      ['p/grand', map('grand', 300)],
      ['p/strings', map('strings', 10)],
    ]);
    const p = song();
    const cost = songCost(p, big, 48000, true);
    expect(cost.bytes).toBeGreaterThan(PHONE_BUDGET);
    expect(tracksToLeaveOut(p, cost)).toEqual(['trk_Verse', 'trk_Chorus']);
    expect(tracksToLeaveOut(p, songCost(p, maps, 48000, true))).toEqual([]);
    // the verse piano frozen: it plays its render, holding none of the piano
    const verse = p.tracks[0] as Track;
    const frozen = applyOps(p, [
      {
        op: 'setFrozen',
        track: verse.id,
        frozen: { file: 'aud_v', key: freezeKey(p, verse.id) as string, rate: 48000 },
        file: { id: 'aud_v', name: 'Verse (frozen).wav', seconds: 10, rate: 48000, channels: 2 },
      },
    ]);
    const after = songCost(frozen, big, 48000, true);
    expect(after.instruments[0]?.tracks.map((t) => t.name)).toEqual(['Chorus']);
    expect(Math.round((after.instruments[0]?.bytes ?? 0) / MB)).toBe(900);
  });
});
