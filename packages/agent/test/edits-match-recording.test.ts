/** The song matched to a recording: its tempo and key, the recording on the bars, the rest keeping their time. */
import {
  applyOps,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  secondsToTick,
  type Track,
  tickToSeconds,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  type MatchChoice,
  matchOffer,
  matchRecording,
  offerWords,
  readingWords,
  recordingRegion,
  type TempoReading,
} from '../src/edits/match-recording.ts';

const BAR = PPQ * 4;
const way = (bpm: number, firstDownbeat: number | null = 0.43, downbeatSure = 0.6) => ({
  bpm,
  score: 0.6,
  firstDownbeat,
  downbeatSure,
});
const reading = (over: Partial<TempoReading> = {}): TempoReading => ({
  bpm: 92,
  alternatives: [way(46), way(92), way(184)],
  steady: true,
  spreadMs: 6,
  range: null,
  firstDownbeat: 0.43,
  downbeatSure: 0.6,
  key: { text: 'A minor', fifths: 0, mode: 'minor', score: 0.9 },
  keyRunnerUp: { text: 'C major', fifths: 0, mode: 'major', score: 0.7 },
  keySure: true,
  tuningCents: 4,
  looks: 'poly',
  seconds: 30,
  readSeconds: 30,
  ...over,
});
const all: MatchChoice = { bpm: 92, key: 'A minor', lineUp: true };

/** At 120: a 30 s recording from bar 2, another at bar 9 (10 s), a stretched loop, and notes. */
function song(start = BAR): Project {
  const p = newProject('Match');
  const audio = (id: string, at: number, seconds: number, stretch = 1): Track => {
    const t = { ...newTrack(id, { type: 'none' }), id: `trk_${id}`, kind: 'audio' as const };
    const end = secondsToTick(p.tempo, tickToSeconds(p.tempo, at) + seconds);
    t.regions = [
      {
        ...newRegion(at, Math.round(end) - at, id),
        id: `rgn_${id}`,
        audio: { file: `aud_${id}`, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch },
      },
    ];
    return t;
  };
  const keys = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_keys' };
  keys.regions = [{ ...newRegion(BAR * 4, BAR * 2), id: 'rgn_keys', notes: [{ t: PPQ, d: PPQ, p: 60, v: 90 }] }];
  p.tracks = [audio('demo', start, 30), audio('second', BAR * 8, 10), audio('loop', BAR * 16, 4, 2), keys];
  return p;
}
const after = (p: Project, choice: MatchChoice = all, r = reading()) =>
  parseProject(applyOps(p, matchRecording(p, 'rgn_demo', r, choice).ops));
const seconds = (p: Project, id: string) => {
  const { region } = recordingRegion(p, id);
  return [tickToSeconds(p.tempo, region.start), tickToSeconds(p.tempo, region.start + region.length)] as const;
};

describe('matching the song to a recording', () => {
  it('takes its tempo and key, puts its first full bar on a bar line, and plays it to its end', () => {
    const p = song();
    const q = after(p);
    expect(q.tempo).toEqual([{ tick: 0, bpm: 92 }]);
    expect(q.key).toBe('A minor');
    const [from, to] = seconds(q, 'rgn_demo');
    expect(to - from).toBeCloseTo(30, 2);
    const bar = (4 * 60) / 92;
    const bars = (from + 0.43) / bar;
    expect(Math.abs(bars - Math.round(bars))).toBeLessThan(0.002);
    // half a bar at most from where it was (2 s in)
    expect(Math.abs(from - 2)).toBeLessThanOrEqual(bar / 2 + 0.001);
  });

  it('keeps the other recordings’ time and the notes’ bars; a stretched one goes with the bars', () => {
    const p = song();
    const q = after(p);
    expect(seconds(q, 'rgn_second')[0]).toBeCloseTo(16, 2);
    expect(seconds(q, 'rgn_second')[1]).toBeCloseTo(26, 2);
    const at = (s: Project, id: string) => s.tracks.flatMap((t) => t.regions).find((r) => r.id === id);
    expect(at(q, 'rgn_keys')).toEqual(at(parseProject(p), 'rgn_keys'));
    expect(at(q, 'rgn_loop')?.start).toBe(BAR * 16);
  });

  it('never starts it before the song: with no room, its downbeat goes to the next bar', () => {
    const q = after(song(0));
    const { region } = recordingRegion(q, 'rgn_demo');
    expect(region.start).toBeGreaterThan(0);
    expect((seconds(q, 'rgn_demo')[0] + 0.43) / ((4 * 60) / 92)).toBeCloseTo(1, 2);
  });

  it('follows the choices: half the tempo, the key alone, no lining up, a region begun part-way', () => {
    expect(after(song(), { ...all, bpm: 46 }).tempo[0]?.bpm).toBe(46);
    const keyOnly = after(song(), { bpm: null, key: 'A minor', lineUp: false });
    expect(keyOnly.tempo[0]?.bpm).toBe(120);
    expect(recordingRegion(keyOnly, 'rgn_demo').region.start).toBe(BAR);
    const cut = song();
    (cut.tracks[0]?.regions[0]?.audio as { offset: number }).offset = 1;
    const q = after(cut);
    const bar = (4 * 60) / 92;
    // (0.43 s is before what it plays: the next bar's start, 0.43 + a bar, less the second it skips)
    const beats = (seconds(q, 'rgn_demo')[0] + 0.43 + bar - 1) / bar;
    expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.002);
  });

  it('counts a stretched recording as it plays', () => {
    const p = song();
    (p.tracks[0]?.regions[0]?.audio as { stretch: number }).stretch = 2;
    expect(after(p).tempo[0]?.bpm).toBe(46);
  });

  it('refuses, in words, a song that changes tempo, notes, and a match that changes nothing', () => {
    const p = song();
    p.tempo = [
      { tick: 0, bpm: 120 },
      { tick: BAR * 4, bpm: 90 },
    ];
    expect(() => matchRecording(p, 'rgn_demo', reading(), all)).toThrow(/changes tempo/);
    expect(after(p, { ...all, bpm: null, lineUp: false }).key).toBe('A minor');
    expect(() => matchRecording(song(), 'rgn_keys', reading(), all)).toThrow(/is notes/);
    const done = after(song());
    expect(() => matchRecording(done, 'rgn_demo', reading(), all)).toThrow(/already/);
  });

  it('says what changes', () => {
    expect(matchRecording(song(), 'rgn_demo', reading(), all).said).toBe(
      'The song becomes 92 BPM in A minor. demo keeps its sound and lines up with bar 2; the other parts keep their bars and beats.',
    );
  });
});

describe('what’s offered', () => {
  const offer = (r: Partial<TempoReading> = {}, p = song()) =>
    matchOffer(p, recordingRegion(p, 'rgn_demo').region, reading(r));
  it('offers a steady tempo the song isn’t at, and a clear key it isn’t in', () => {
    const c = offer() as MatchChoice;
    expect(c).toEqual({ bpm: 92, key: 'A minor', lineUp: true });
    expect(offerWords(c)).toBe('92 BPM, in A minor');
  });
  it('offers the key alone when the tempo matches, half or double included; nothing for free playing with no clear key', () => {
    expect(offer({ bpm: 60, alternatives: [way(60), way(120)] })?.bpm).toBeNull();
    expect(offer({ steady: false, keySure: false })).toBeNull();
    expect(offer({ seconds: 6 })).toBeNull();
    const keyed = song();
    keyed.key = 'A minor';
    expect(offer({ steady: false }, keyed)).toBeNull();
  });
});

it('says a reading in words', () => {
  expect(readingWords(reading())).toBe(
    '92 BPM, steady (beats within 6 ms); or counted at 46 or 184; first downbeat at 0.43 s; A minor (or its relative C major, the same notes); tuned 4 cents sharp.',
  );
  expect(
    readingWords(
      reading({
        steady: false,
        range: [84, 96],
        keySure: false,
        keyRunnerUp: { text: 'E minor', fifths: 1, mode: 'minor', score: 0.88 },
        tuningCents: -30,
      }),
    ),
  ).toMatch(
    /^played freely, about 84–96 BPM;.*perhaps A minor \(or its relative C major, the same notes; E minor close behind\); tuned 30 cents flat/,
  );
});
