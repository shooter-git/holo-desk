/**
 * A bus's mix through the agent's tools: a group bus's fader, sends (before or after its fader) and
 * output set by `track_set` as a track's are, raw `ops_apply` refused with the way to do it when it
 * names a field its operation doesn't take, and a loop of buses refused wherever it would close.
 */
import { newBus, type Op } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { call, lastOps, refused, setup } from './helpers.ts';

/** The test song (its first bus "Reverb"), Strings through a group bus "Strings Bus", and a "Plate". */
function routed() {
  const api = setup();
  const group = { ...newBus('Strings Bus'), id: 'bus_group' };
  const plate = { ...newBus('Plate'), id: 'bus_plate' };
  api.project.buses.push(group, plate);
  const strings = api.project.tracks.find((t) => t.id === 'trk_strings');
  if (strings) strings.channel.output = 'bus_group';
  return api;
}

describe('track_set on a bus', () => {
  it('sets its fader, pan, mute, sends and output, by its name, as a track’s', async () => {
    const api = routed();
    const reverb = api.project.buses[0]?.id as string;
    const said = await call(api, 'track_set', {
      track: 'strings bus',
      volume: -3,
      pan: 0.2,
      sends: [
        { bus: 'Reverb', level: -14 },
        { bus: 'Plate', level: -20, pre: true },
      ],
      output: 'Plate',
    });
    expect(lastOps(api)).toEqual([
      {
        op: 'updateChannel',
        target: 'bus_group',
        patch: {
          volume: -3,
          pan: 0.2,
          sends: [
            { bus: reverb, level: -14, pre: false },
            { bus: 'bus_plate', level: -20, pre: true },
          ],
          output: 'bus_plate',
        },
      },
    ]);
    expect(said.text).toBe(
      'Strings Bus: volume -3 dB, pan 0.2, send to Reverb -14 dB, send to Plate -20 dB pre-fader, to Plate.',
    );
    // a send's level changed keeps whether it's before the fader; "pre" changes it
    await call(api, 'track_set', { track: 'Strings Bus', sends: [{ bus: 'Plate', level: -18 }] });
    const sends = (lastOps(api)[0] as Extract<Op, { op: 'updateChannel' }>).patch.sends;
    expect(sends?.find((s) => s.bus === 'bus_plate')).toEqual({ bus: 'bus_plate', level: -18, pre: true });
    await call(api, 'track_set', {
      track: 'Strings Bus',
      sends: [{ bus: 'Plate', level: -18, pre: false }],
      output: 'Stereo Out',
    });
    expect(lastOps(api)[0]).toMatchObject({ patch: { output: 'master' } });
  });

  it('renames and colours it, and refuses what only a track has', async () => {
    const api = routed();
    await call(api, 'track_set', { track: 'Strings Bus', name: 'Strings Group', color: '#336699' });
    expect(lastOps(api)).toEqual([
      { op: 'updateBus', bus: 'bus_group', patch: { name: 'Strings Group', color: '#336699' } },
    ]);
    expect(await refused(api, 'track_set', { track: 'Strings Group', instrument: 'synth:Warm Pad', solo: true })).toBe(
      'Strings Group is a bus: track_set changes a bus\'s volume, pan, mute, sends, output, warmth, stage, name and color, not "solo", "instrument"',
    );
    expect(await refused(api, 'track_set', { track: 'Strings Group' })).toContain('Say what to change on the bus');
  });

  it('is never a track’s by the same name: a track named exactly is the track', async () => {
    const api = routed();
    api.project.buses.push({ ...newBus('Bass'), id: 'bus_bass' });
    await call(api, 'track_set', { track: 'Bass', volume: -2 });
    expect(lastOps(api)[0]).toMatchObject({ op: 'updateChannel', target: 'trk_bass' });
    await call(api, 'track_set', { track: 'bus_bass', volume: -2 });
    expect(lastOps(api)[0]).toMatchObject({ op: 'updateChannel', target: 'bus_bass' });
  });

  it('refuses a send or an output that would play back into itself, naming the loop', async () => {
    const api = routed();
    await call(api, 'track_set', { track: 'Plate', output: 'Strings Bus' });
    expect(await refused(api, 'track_set', { track: 'Strings Bus', sends: [{ bus: 'Plate', level: -9 }] })).toBe(
      "Plate plays back into Strings Bus (Strings Bus → Plate → Strings Bus): a bus can't play into one that plays back into it",
    );
    expect(await refused(api, 'track_set', { track: 'Strings Bus', output: 'Strings Bus' })).toBe(
      "Strings Bus can't play into itself",
    );
    // a track plays into any bus: nothing plays into a track
    await call(api, 'track_set', { track: 'Strings', sends: [{ bus: 'Plate', level: -9 }] });
  });
});

describe('ops_apply', () => {
  it('refuses a bus’s sends given to updateBus, saying they’re its channel’s, and changes nothing', async () => {
    const api = routed();
    const why = await refused(api, 'ops_apply', {
      label: 'Test bus send support',
      ops: [{ op: 'updateBus', bus: 'bus_group', patch: { sends: [{ bus: 'bus_plate', level: -144 }] } }],
    });
    expect(why).toContain('That change can\'t be made: updateBus changes name, color; not "sends"');
    expect(why).toContain('(updateChannel, "target": "bus_group")');
    expect(api.batches).toHaveLength(0);
    await call(api, 'ops_apply', {
      label: 'Strings Bus to the Plate',
      ops: [
        { op: 'updateChannel', target: 'bus_group', patch: { sends: [{ bus: 'bus_plate', level: -12, pre: false }] } },
      ],
    });
    expect((await call(api, 'song_show')).text).toContain('Strings Bus [bus_group] 0.0 dB; sends Plate -12.0 dB');
  });
});
