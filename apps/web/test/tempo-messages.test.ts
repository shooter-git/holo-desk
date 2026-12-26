/** What the studio tells its engine of a new tempo, as the song plays. */
import { newProject, newTrack, PPQ, type Project } from '@holo/session';
import { expect, it } from 'vitest';
import { engine } from '../src/audio/engine.ts';

it('sends the cycle’s new place straight after the tempo’s and the playhead’s, before the song is laid out again', () => {
  // (HO[LO] Engine plays on between messages: a cycle whose new end is passed meanwhile is never gone round)
  const sent: { type: string }[] = [];
  const inside = engine as unknown as { port: unknown; transport: Float64Array };
  const port = inside.port;
  inside.port = { postMessage: (m: { type: string }) => sent.push(m) };
  try {
    let p: Project = { ...newProject('Tempo'), cycle: { on: true, start: 0, end: PPQ * 4 } };
    p.tracks = [1, 2, 3].map((n) => newTrack(`Keys ${n}`, { type: 'synth', preset: 'Soft Keys' }));
    engine.sync(p);
    const types = () => sent.map((m) => m.type).filter((t) => ['tempo', 'locate', 'cycle', 'sequence'].includes(t));
    expect(types().filter((t) => t === 'cycle')).toHaveLength(1);
    // (playing, almost at the end of the bar)
    inside.transport[0] = 90000;
    inside.transport[1] = 1;
    sent.length = 0;
    p = { ...p, tempo: [{ tick: 0, bpm: 150 }] };
    engine.sync(p);
    expect(types()).toEqual(['tempo', 'locate', 'cycle', 'sequence', 'sequence', 'sequence']);
    expect(sent.find((m) => m.type === 'cycle')).toMatchObject({ on: true, start: 0, end: 4 * 19200 });
  } finally {
    inside.port = port;
  }
});
