/**
 * The agent freezing tracks (`POST /api/agent/jobs/:job/freeze`, `GET …/freeze?jobs=…`): the host's own
 * freeze on the song as the job has it, waited for until each track is frozen to its render (or fails,
 * with why), and the tracks that can't be, with why. And the host asked again for a track it's rendering:
 * the same render, or a new one in its place when the track has changed since.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { applyOps, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorld } from './agent-fakes.ts';
import { FakeChild } from './measure-fakes.ts';

const BAR = PPQ * 4;
let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function setup() {
  const children: FakeChild[] = [];
  const w = await agentWorld({
    bounceSpawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
  });
  close = w.close;
  // Keys plays a bar of chords, Empty nothing
  const keys: Track = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_keys' };
  keys.regions = [{ ...newRegion(0, BAR), notes: [60, 64].map((p) => ({ t: 0, d: BAR, p, v: 90 })) }];
  const empty: Track = { ...newTrack('Empty', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_empty' };
  const song = await w.save({ ...(w.services.store.get(w.s.id) as Project), tracks: [keys, empty] });
  /** The render under way finished, as the host's process says it (`n`: which process). */
  const render = async (n: number) => {
    await until(() => !!children[n]?.sent[0]);
    const sent = children[n]?.sent[0] as { id: string; input: { part: string } };
    writeFileSync(sent.input.part, 'RIFF');
    children[n]?.say({ type: 'done', id: sent.id, seconds: 2, rate: 48000, channels: 2 });
    return sent.input.part;
  };
  return { ...w, song, children, render };
}

const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('the agent freezing tracks', () => {
  it('freezes a track on the host and answers once it’s frozen to its render', async () => {
    const { start, tool, song, children, render } = await setup();
    const { job, token } = await start({ project: song.id, text: 'Freeze Keys' });
    const asked = tool(job, token, 'POST', '/freeze', { tracks: ['trk_keys'] });
    await until(() => !!children[0]?.sent[0]);
    const part = await render(0);
    const res = await asked;
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json() as { freezes: { track: string; job: string; state: string }[]; refused: unknown[] };
    expect(answer).toEqual({
      freezes: [{ track: 'trk_keys', job: expect.stringMatching(/^bnc_/), state: 'frozen' }],
      refused: [],
    });
    expect(existsSync(part)).toBe(true);
    // asked after: the same, at once
    const again = await tool(job, token, 'GET', `/freeze?jobs=${answer.freezes[0]?.job}`);
    expect(again.json()).toEqual(answer);
  });

  it('says why a track can’t be frozen, and checks what it’s given', async () => {
    const { start, tool, song } = await setup();
    const { job, token } = await start({ project: song.id, text: 'Freeze' });
    const none = await tool(job, token, 'POST', '/freeze', { tracks: ['trk_empty'] });
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({
      error: 'Empty has nothing to play',
      refused: [{ track: 'trk_empty', error: 'Empty has nothing to play' }],
    });
    expect((await tool(job, token, 'POST', '/freeze', {})).json()).toEqual({ error: 'Say tracks or a stack' });
    expect((await tool(job, token, 'POST', '/freeze', { tracks: 'trk_keys' })).statusCode).toBe(400);
    expect((await tool(job, token, 'GET', '/freeze?jobs=nonsense')).statusCode).toBe(400);
    // a freeze the host doesn't know (or another song's): failed, said so
    expect((await tool(job, token, 'GET', '/freeze?jobs=bnc_nosuch')).json()).toEqual({
      freezes: [{ track: '', job: 'bnc_nosuch', state: 'failed', error: expect.stringMatching(/no such freeze/) }],
      refused: [],
    });
  });

  it('follows the render under way when asked again, and starts a new one when the track changed since', async () => {
    const { app, song, children, render } = await setup();
    // (as the studio asks: with the song as it has it)
    const freeze = async (doc: Project = song) =>
      (
        (
          await app.inject({
            method: 'POST',
            url: `/api/projects/${song.id}/freeze`,
            payload: { tracks: ['trk_keys'], doc },
          })
        ).json() as { jobs: { id: string }[] }
      ).jobs[0]?.id;
    const first = await freeze();
    expect(await freeze()).toBe(first);
    expect(children).toHaveLength(1);
    // changed meanwhile: the first render is stopped, a new one takes its place
    const keys = song.tracks[0] as Track;
    const edited = applyOps(song, [
      { op: 'setNotes', track: keys.id, region: keys.regions[0]?.id ?? '', notes: [{ t: 0, d: BAR, p: 62, v: 90 }] },
    ]);
    const second = await freeze(edited);
    expect(second).not.toBe(first);
    expect((await app.inject({ method: 'GET', url: `/api/bounce-jobs/${first}` })).json()).toMatchObject({
      state: 'failed',
      error: 'Stopped',
    });
    await until(() => children.length === 2);
    await render(1);
    // frozen to it (through the studio that has the song open): the job says so
    let landed = false;
    for (let i = 0; i < 200 && !landed; i++) {
      const job = (await app.inject({ method: 'GET', url: `/api/bounce-jobs/${second}` })).json();
      landed = job.state === 'done' && job.freeze?.landed === true;
      if (!landed) await new Promise((r) => setTimeout(r, 10));
    }
    expect(landed).toBe(true);
  });
});
