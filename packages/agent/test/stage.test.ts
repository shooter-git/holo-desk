/**
 * A channel's stage through track_set, as the mixer's Stage slot and its window set it: put on a stage
 * (the slot's new stage), its distance, each seat's depth and rooms (added, changed, taken away), a
 * bus's too, taken off; and each mistake refused with what it takes. The stages as song_show lists
 * them come from the server (apps/server/test/stages-text.test.ts).
 */
import { newBus } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { call, lastOps, refused, setup } from './helpers.ts';

/** The test song with a "Room", a "Hall" and a "Group" bus, Strings playing into the Group. */
function staged() {
  const api = setup();
  api.project.buses.push(
    { ...newBus('Room'), id: 'bus_room' },
    { ...newBus('Hall'), id: 'bus_hall' },
    { ...newBus('Group'), id: 'bus_group' },
  );
  const strings = api.project.tracks.find((t) => t.id === 'trk_strings');
  if (strings) strings.channel.output = 'bus_group';
  return api;
}

const stageOf = (api: ReturnType<typeof staged>, id: string) =>
  (api.project.tracks.find((t) => t.id === id) ?? api.project.buses.find((b) => b.id === id))?.channel.stage;

describe('track_set "stage"', () => {
  it('puts a track on a stage as the Stage slot does, then sets its distance and its seats', async () => {
    const api = staged();
    const said = await call(api, 'track_set', {
      track: 'Strings',
      stage: {
        distance: 0.4,
        near: { depth: 0.1, sends: [{ bus: 'Room', level: -10 }] },
        far: { sends: [{ bus: 'Hall', level: '-6' }] },
      },
    });
    expect(lastOps(api)).toEqual([
      {
        op: 'updateChannel',
        target: 'trk_strings',
        patch: {
          stage: {
            distance: 0.4,
            near: { depth: 0.1, sends: [{ bus: 'bus_room', level: -10 }] },
            far: { depth: 0.85, sends: [{ bus: 'bus_hall', level: -6 }] },
          },
        },
      },
    ]);
    expect(said.text).toContain('on a stage');
    expect(said.text).toContain('distance 40%');
    // a send changed and one taken away, the rest kept
    await call(api, 'track_set', {
      track: 'Strings',
      stage: {
        near: { depth: 0.25, sends: [{ bus: 'Room', level: -14.04 }] },
        far: { sends: [{ bus: 'Hall', level: 'off' }] },
      },
    });
    expect(stageOf(api, 'trk_strings')).toEqual({
      distance: 0.4,
      near: { depth: 0.25, sends: [{ bus: 'bus_room', level: -14 }] },
      far: { depth: 0.85, sends: [] },
    });
    // and off it
    expect((await call(api, 'track_set', { track: 'Strings', stage: { off: true } })).text).toContain('off its stage');
    expect(lastOps(api)).toEqual([{ op: 'updateChannel', target: 'trk_strings', patch: { stage: null } }]);
  });

  it("sets a bus's stage, by its name, as a track's", async () => {
    const api = staged();
    await call(api, 'track_set', { track: 'Group', stage: { distance: 1 } });
    expect(stageOf(api, 'bus_group')).toEqual({
      distance: 1,
      near: { depth: 0.12, sends: [] },
      far: { depth: 0.85, sends: [] },
    });
  });

  it('refuses what a stage has no room for, out of range, or a room that plays back into it', async () => {
    const api = staged();
    expect(await refused(api, 'track_set', { track: 'Strings', stage: { off: true } })).toContain("isn't on a stage");
    expect(await refused(api, 'track_set', { track: 'Strings', stage: { width: 1 } })).toContain(
      'A stage has "distance", "near" and "far"',
    );
    expect(await refused(api, 'track_set', { track: 'Strings', stage: { distance: 2 } })).toContain(
      '"distance" (0 the near seat, 1 the far one) goes from 0 to 1',
    );
    expect(await refused(api, 'track_set', { track: 'Strings', stage: { near: 0.3 } })).toContain('"near" is a seat');
    expect(await refused(api, 'track_set', { track: 'Strings', stage: { far: { depth: -1 } } })).toContain(
      'far seat\'s "depth" (0 close, 1 far back) goes from 0 to 1',
    );
    expect(
      await refused(api, 'track_set', { track: 'Strings', stage: { near: { sends: [{ bus: 'Room', level: 9 }] } } }),
    ).toContain("A seat's send level");
    expect(
      await refused(api, 'track_set', {
        track: 'Strings',
        stage: { near: { sends: [{ bus: 'Nowhere', level: -9 }] } },
      }),
    ).toContain('No bus "Nowhere"');
    // the Group can't send to a room that plays back into it
    const room = api.project.buses.find((b) => b.id === 'bus_room');
    if (room) room.channel.output = 'bus_group';
    expect(
      await refused(api, 'track_set', { track: 'Group', stage: { near: { sends: [{ bus: 'Room', level: -9 }] } } }),
    ).toContain('plays back into Group');
  });
});
