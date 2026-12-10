/** The stages after a song's description (the agent's song_show, holo show): who's on one, and each seat. */
import { newBus, newProject, newTrack } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { stagesText } from '../src/stages-text.ts';

describe('stagesText', () => {
  it('is nothing with no stage, and a line for each track or bus on one', () => {
    const p = newProject('Stages');
    const room = { ...newBus('Room'), id: 'bus_room' };
    const hall = { ...newBus('Hall'), id: 'bus_hall' };
    p.buses = [room, hall];
    const piano = newTrack('Piano', { type: 'synth', preset: 'Soft Keys' });
    p.tracks = [piano];
    expect(stagesText(p)).toBe('');
    piano.channel.stage = {
      distance: 0.4,
      near: { depth: 0.12, sends: [{ bus: 'bus_room', level: -10 }] },
      far: { depth: 0.85, sends: [] },
    };
    piano.channel.automation = [{ param: 'distance', points: [[0, 0]], mode: 'read' }];
    hall.channel.stage = {
      distance: 1,
      near: { depth: 0, sends: [] },
      far: { depth: 1, sends: [{ bus: 'bus_room', level: 2 }] },
    };
    expect(stagesText(p)).toBe(
      [
        '',
        'Stages (track_set "stage"):',
        '  Piano: distance 40% (automated); near seat 12% back → Room -10.0 dB; far seat 85% back, no rooms',
        '  bus Hall: distance 100%; near seat 0% back, no rooms; far seat 100% back → Room +2.0 dB',
      ].join('\n'),
    );
  });
});
