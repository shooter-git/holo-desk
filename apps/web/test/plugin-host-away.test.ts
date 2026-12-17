/**
 * A song's installed plugins on a plugin host, as the studio offers and says them: a multi-out
 * plugin's outputs (as many as are heard from it live), what its slot says when that computer is away,
 * and a bounce made here rendering its tracks there first.
 */
import { newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { prepareBounce } from '../src/app/bounce-renders.ts';
import { hosted, NET_PAIRS } from '../src/audio/hosted.ts';
import { insteadWords, otherOutputs, statusWords } from '../src/ui/HostedPlugin.tsx';

const SAMPLER = {
  format: 'vst3',
  uid: 'S0123',
  name: 'Big Sampler',
  vendor: 'Maker',
  version: '8',
  kind: 'instrument',
};
const outs = Array.from({ length: 16 }, (_, i) => ({
  name: `Out ${i + 1}`,
  channels: 2,
  ...(i ? {} : { main: true }),
}));
const onHost = { type: 'plugin' as const, plugin: SAMPLER, host: 'hst_vm', hostName: 'Studio VM' };

function song(): Project {
  const p = newProject('Away');
  const t = newTrack('Keys', onHost);
  t.id = 'trk_keys';
  t.armed = false;
  t.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  p.tracks = [t];
  return p;
}

describe('a plugin on a plugin host', () => {
  it('offers its other outputs into buses, as many as are heard from it live', () => {
    hosted.setRemote([
      { id: 'hst_vm', name: 'Studio VM', windows: true, net: true, plugins: [{ ...SAMPLER, caps: { outs } }] },
    ]);
    const entry = hosted.entryOf(onHost);
    expect(entry?.caps?.outs).toHaveLength(16);
    const names = otherOutputs(entry);
    expect(names).toHaveLength(15);
    expect(names[0]).toBe('Out 2');
    // (NetLink carries this many stereo pairs a plugin: the first plays in its track)
    expect(NET_PAIRS).toBe(8);
    // a host that says nothing of its outputs: none offered
    hosted.setRemote([{ id: 'hst_vm', name: 'Studio VM', windows: true, plugins: [SAMPLER] }]);
    expect(otherOutputs(hosted.entryOf(onHost))).toEqual([]);
  });

  it('says which computer it plays on when that computer is away, and what plays instead', () => {
    hosted.setRemote([]);
    const p = song();
    const snap = hosted.snapshot();
    expect(statusWords(onHost, undefined, snap, insteadWords(p, 'trk_keys', 'instrument'))).toBe(
      'plays on Studio VM, which isn’t connected: it’s silent here until it’s frozen',
    );
    const frozen: Project = {
      ...p,
      files: [{ id: 'aud_r', name: 'Keys (frozen).wav', seconds: 2, rate: 48000, channels: 2 }],
      tracks: p.tracks.map((t) => ({ ...t, frozen: { file: 'aud_r', key: 'old', rate: 48000 } }) as Track),
    };
    expect(statusWords(onHost, undefined, snap, insteadWords(frozen, 'trk_keys', 'instrument'))).toBe(
      'plays on Studio VM, which isn’t connected: its render plays here',
    );
    expect(insteadWords(p, 'bus_x', 'insert')).toBe('it’s left out here');
    // its plugin host here, not played live: its render, or nothing yet, until it's frozen there
    hosted.setRemote([{ id: 'hst_vm', name: 'Studio VM', windows: true, plugins: [SAMPLER] }]);
    expect(statusWords(onHost, { status: 'ready' }, hosted.snapshot(), insteadWords(p, 'trk_keys', 'instrument'))).toBe(
      'on Studio VM: it’s silent here until it’s frozen',
    );
  });
});

describe('a bounce made here', () => {
  it('has its tracks of installed plugins rendered on their plugin hosts first, and plays those renders', async () => {
    const p = song();
    const asked: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/bounce-renders')) {
        expect(JSON.parse(String(init?.body)).tracks).toEqual(['trk_keys']);
        return Response.json({ jobs: [{ track: 'trk_keys', id: 'bnc_1' }], warnings: [] });
      }
      if (url === '/api/bounce-jobs/bnc_1' && asked.filter((a) => a.includes('bnc_1')).length < 2)
        return Response.json({ state: 'running', line: 'Rendering on the plugin host' });
      return Response.json({
        state: 'done',
        freeze: {
          track: 'trk_keys',
          key: 'k',
          file: { id: 'aud_new', name: 'Keys (rendered).wav', seconds: 2, rate: 48000, channels: 2 },
        },
      });
    }) as typeof fetch;
    const lines: string[] = [];
    const r = await prepareBounce(p, undefined, { fetch: fake, wait: async () => {}, onLine: (l) => lines.push(l) });
    expect(r.warnings).toEqual([]);
    expect(r.song.tracks[0]?.frozen).toEqual({ file: 'aud_new', key: 'k', rate: 48000 });
    expect(r.song.files?.map((f) => f.id)).toContain('aud_new');
    expect(p.tracks[0]?.frozen).toBeUndefined();
    expect(lines[0]).toMatch(/^Rendering Keys on its plugin host/);
  });

  it('plays the renders of a plugin’s other outputs too', async () => {
    const p = song();
    const file = (id: string) => ({ id, name: `${id}.wav`, seconds: 2, rate: 48000, channels: 2 as const });
    const fake = (async (url: string) => {
      if (url.endsWith('/bounce-renders'))
        return Response.json({ jobs: [{ track: 'trk_keys', id: 'bnc_2' }], warnings: [] });
      return Response.json({
        state: 'done',
        freeze: { track: 'trk_keys', key: 'k', file: file('aud_main'), outputs: [{ pair: 1, file: file('aud_out2') }] },
      });
    }) as typeof fetch;
    const r = await prepareBounce(p, undefined, { fetch: fake, wait: async () => {} });
    expect(r.song.tracks[0]?.frozen?.outputs).toEqual([{ pair: 1, file: 'aud_out2' }]);
    expect(r.song.files?.map((f) => f.id)).toEqual(expect.arrayContaining(['aud_main', 'aud_out2']));
  });

  it('says what it couldn’t have rendered, and plays the song as it is', async () => {
    const p = song();
    const down = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    const r = await prepareBounce(p, undefined, { fetch: down, wait: async () => {} });
    expect(r.song).toBe(p);
    expect(r.warnings).toEqual(['Keys wasn’t rendered (HO[LO] couldn’t be asked to)']);
    // nothing to render: nothing asked
    const none = await prepareBounce(p, () => true, { fetch: down });
    expect(none).toEqual({ song: p, warnings: [] });
  });
});
