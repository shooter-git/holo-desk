import {
  type AutomationTarget,
  automationAt,
  automationTargets,
  newPlugin,
  newProject,
  PPQ,
  type Project,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { glideTicks, laneTolerance, spliceLane, thinPoints, writePass } from '../src/edits/automation.ts';

/** A song of one track with an EQ (a frequency on a log knob) and a Gain (its Mode in steps). */
function song(): Project {
  const p = newProject('Rides');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const t = p.tracks[0];
  if (!t) throw new Error('no track');
  const eq = newPlugin('eq');
  eq.id = 'fx_eq';
  const gain = newPlugin('gain');
  gain.id = 'fx_gain';
  t.channel.inserts = [eq, gain];
  return p;
}
const targetOf = (p: Project, param: string): AutomationTarget => {
  const t = automationTargets(p, (p.tracks[0] as Project['tracks'][number]).channel).find((x) => x.param === param);
  if (!t) throw new Error(`no ${param}`);
  return t;
};

/** A pass as a hand records it: a point every 10 ms (at 120 bpm, 19.2 ticks). */
function recorded(from: number, seconds: number, value: (s: number) => number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= Math.round(seconds * 100); i++)
    out.push([Math.round(from + (i / 100) * PPQ * 2), value(i / 100)]);
  return out;
}

/** The largest gap between a thinned lane and the points it was made from, in the tolerance's units. */
function worst(thin: [number, number][], from: readonly [number, number][], measure: (v: number) => number): number {
  let most = 0;
  for (const [t, v] of from) {
    const at = automationAt({ points: thin }, t) as number;
    most = Math.max(most, Math.abs(measure(at) - measure(v)));
  }
  return most;
}

describe('thinning a recorded pass', () => {
  const p = song();
  const channel = (p.tracks[0] as Project['tracks'][number]).channel;

  it('keeps a fader ride within 0.1 dB with far fewer points', () => {
    // (a slow lift, a dip and back: two seconds of a hand on a fader)
    const ride = recorded(0, 2, (s) => -12 + 9 * Math.sin(s * 1.3) - 4 * Math.exp(-((s - 1.2) ** 2) * 30));
    const tol = laneTolerance(channel, targetOf(p, 'volume'));
    const thin = thinPoints(ride, tol);
    expect(thin.length).toBeLessThan(ride.length / 5);
    expect(worst(thin, ride, tol.measure)).toBeLessThanOrEqual(0.1);
    expect(thin[0]).toEqual(ride[0]);
    expect(thin[thin.length - 1]).toEqual(ride[ride.length - 1]);
  });

  it('keeps a ramp to its two ends and a step to its corners', () => {
    const tol = laneTolerance(channel, targetOf(p, 'pan'));
    const ramp = recorded(PPQ, 1, (s) => -1 + 2 * s);
    expect(thinPoints(ramp, tol)).toEqual([ramp[0], ramp[ramp.length - 1]]);
    const step = recorded(0, 1, (s) => (s < 0.5 ? -0.5 : 0.5));
    const thin = thinPoints(step, tol);
    expect(thin.length).toBeLessThanOrEqual(4);
    expect(worst(thin, step, tol.measure)).toBeLessThanOrEqual(0.005);
  });

  it('measures a frequency along its knob, half a percent of the travel, not in hertz', () => {
    const freq = targetOf(p, 'fx:fx_eq:b1Freq');
    const tol = laneTolerance(channel, freq);
    // (a sweep up the knob: in hertz most of it is at the top, along the knob it's a line)
    const sweep = recorded(0, 2, (s) => freq.min * (freq.max / freq.min) ** (s / 2));
    const thin = thinPoints(sweep, tol);
    expect(thin.length).toBeLessThan(sweep.length / 3);
    expect(worst(thin, sweep, tol.measure)).toBeLessThanOrEqual(0.005);
  });

  it('keeps a setting in steps exactly', () => {
    const mode = targetOf(p, 'fx:fx_gain:mode');
    expect(mode.stepped).toBe(true);
    const tol = laneTolerance(channel, mode);
    const pass = recorded(0, 1, (s) => (s < 0.3 ? 0 : s < 0.6 ? 2 : 1));
    const thin = thinPoints(pass, tol);
    expect(thin.length).toBe(4);
    for (const [t, v] of pass) expect(automationAt({ points: thin }, t, true)).toBe(v);
  });
});

describe('writing a pass over a lane', () => {
  const lane = {
    points: [
      [0, -20],
      [PPQ * 8, 0],
      [PPQ * 16, -20],
    ] as [number, number][],
  };

  it('replaces only its stretch, joining the lane at each edge', () => {
    const out = spliceLane(lane, 0, {
      points: [
        [PPQ * 4, -5],
        [PPQ * 6, -2],
      ],
    });
    expect(out).toEqual([
      [0, -20],
      [PPQ * 4, -10],
      [PPQ * 4, -5],
      [PPQ * 6, -2],
      [PPQ * 6, -5],
      [PPQ * 8, 0],
      [PPQ * 16, -20],
    ]);
    // before and after, the lane is as it was
    for (const t of [0, PPQ * 2, PPQ * 7, PPQ * 12])
      expect(automationAt({ points: out }, t)).toBe(automationAt(lane, t));
  });

  it('glides back to the lane after a pass a hand let go of', () => {
    const out = spliceLane(lane, 0, {
      points: [
        [PPQ * 4, -10],
        [PPQ * 5, -3],
      ],
      glide: 96,
    });
    expect(out).toContainEqual([PPQ * 5, -3]);
    expect(out).toContainEqual([PPQ * 5 + 96, automationAt(lane, PPQ * 5 + 96) as number]);
  });

  it("joins the setting's own value where there was no lane", () => {
    const out = spliceLane(undefined, -6, {
      points: [
        [PPQ, -12],
        [PPQ * 2, -3],
      ],
      glide: 50,
    });
    expect(out).toEqual([
      [PPQ, -6],
      [PPQ, -12],
      [PPQ * 2, -3],
      [PPQ * 2 + 50, -6],
    ]);
    expect(automationAt({ points: out }, 0)).toBe(-6);
    expect(automationAt({ points: out }, PPQ * 9)).toBe(-6);
  });

  it('writes a recorded pass thinned, with a glide of a tenth of a second at the song tempo', () => {
    const p = song();
    const channel = (p.tracks[0] as Project['tracks'][number]).channel;
    const ride = recorded(PPQ * 4, 1, (s) => -6 + 6 * s);
    const out = writePass(p, channel, targetOf(p, 'volume'), ride, 0.1);
    // (at 120 bpm a tenth of a second is 192 ticks)
    expect(glideTicks(p.tempo, PPQ * 6)).toBe(192);
    expect(out).toEqual([
      [PPQ * 4, 0],
      [PPQ * 4, -6],
      [PPQ * 6, 0],
      [PPQ * 6 + 192, 0],
    ]);
  });
});
