import { type AutomationLane, applyOps, newBus, newPlugin, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type CheckMeasure, fakeJobApi } from '../src/api.ts';
import { ANTIGRAVITY_TOOL_BYTES, mcpServer } from '../src/harness/workspace.ts';
import { listTools } from '../src/tool-list.ts';
import { backOps, stillOff } from '../src/tools/back.ts';
import { checkLines, checkText, newCheckMemory, signOff } from '../src/tools/check.ts';
import { newMemory } from '../src/tools/common.ts';
import { TOOLS } from '../src/tools/index.ts';
import { toolsFor } from '../src/tools/playbook.ts';
import { BAR, setup, song } from './helpers.ts';

const share = (id: string, bands: number[], bus = false) => ({
  id,
  name: id,
  bus,
  into: bus ? null : 'bus',
  lufs: -20,
  bands,
  lowSwing: 6,
});
const flat = (v: number) => Array.from({ length: 12 }, () => v);

/** A whole song's check: no reference, nothing wrong, unless said. */
const measured = (more: Partial<CheckMeasure> = {}): CheckMeasure => ({
  kind: 'check',
  whole: true,
  from: 0,
  to: BAR * 8,
  loud: { name: 'Chorus', from: 0, to: BAR * 4, lufs: -14, shortTerm: -13, psr: 10 },
  integrated: -15,
  truePeak: -1.2,
  finish: null,
  sections: [],
  bands: flat(-10),
  swing: flat(5).slice(0, 6),
  side: -8,
  lowSide: null,
  monoLoss: -1,
  phoneLost: -4,
  distortion: { average: -40, worst: [{ tick: BAR, db: -35, phone: -34, playing: ['Bass'] }] },
  lead: { name: 'Voice', level: -3, low: null, tone: flat(-10) },
  reverb: -14,
  shares: [share('Voice', flat(-3)), share('Bass', flat(-12))],
  reference: null,
  like: null,
  ducks: [],
  phase: [],
  moves: [],
  after: null,
  sum: -60,
  errors: [],
  ...more,
});
const states = (c: CheckMeasure, p: Project = song(), from?: CheckMeasure, first?: Project) =>
  new Map(checkLines(c, p, from, first).map((l) => [l.key, l.state]));
const lane = (param: string, points: [number, number][]): AutomationLane => ({ param, points, mode: 'read' });
const pumping = (): [number, number][] =>
  Array.from({ length: 32 }, (_, i): [number, number][] => [
    [i * 960, -8],
    [i * 960 + 700, 0],
  ]).flat();

describe('the Mixing playbook’s switch', () => {
  it('leaves the tools exactly as they are when off', () => {
    expect(toolsFor(false)).toBe(TOOLS);
    const measure = TOOLS.find((t) => t.name === 'measure');
    expect(measure?.args.find((a) => a.name === 'what')?.values).not.toContain('check');
    expect(JSON.stringify(TOOLS)).not.toMatch(/playbook/i);
  });

  it('changes three tools when on, and adds none', () => {
    const on = toolsFor(true);
    expect(on.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(on.filter((t, i) => t !== TOOLS[i]).map((t) => t.name)).toEqual(['measure', 'version', 'finish']);
  });

  it('fits what Antigravity keeps of a tool list, the rest said in full beside it', () => {
    const { listed, details } = listTools(toolsFor(true), 'C4', ANTIGRAVITY_TOOL_BYTES);
    expect(listed.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(ANTIGRAVITY_TOOL_BYTES);
    expect(details).toContain('"check"');
  });

  it('reaches HO[LO]’s server only when on', () => {
    const target = { node: 'node', repo: '/r', base: 'http://h', job: 'j', workspace: '/w', middleC: 'C4' as const };
    expect(mcpServer(target).env).not.toHaveProperty('HOLO_PLAYBOOK');
    expect(mcpServer({ ...target, playbook: true }).env.HOLO_PLAYBOOK).toBe('1');
  });

  it('opens the guide with the playbook, and keeps its topics', async () => {
    const measure = toolsFor(true).find((t) => t.name === 'measure');
    const ctx = { api: setup(), middleC: 'C4' as const, memory: newMemory() };
    expect((await measure?.run(ctx, { what: 'guide' }))?.text).toContain('# The Mixing playbook');
    expect((await measure?.run(ctx, { what: 'guide', topic: 'eq' }))?.text).toContain('Mixing and mastering: eq.');
    expect((await measure?.run(ctx, { what: 'parts' }))?.text).toContain('Strings');
    // a fade they drew is never listed as something to mend
    const faded = song();
    const t = faded.tracks[0];
    if (t)
      t.channel.automation = [
        lane('volume', [
          [BAR, 0],
          [BAR + 120, -60],
        ]),
      ];
    const own = { ...ctx, api: fakeJobApi(faded) };
    expect((await measure?.run(own, { what: 'parts' }))?.text).not.toMatch(/cut short/i);
  });
});

describe('the mix check takes no side on style', () => {
  it('finds nothing at fault in a sunken voice, a wash of reverb, a blend, a quiet or a loud master', () => {
    const styles: Record<string, Partial<CheckMeasure>> = {
      'a voice sunk in a wash': {
        lead: { name: 'Voice', level: -11, low: null, tone: flat(-10) },
        reverb: -3,
        side: 1,
      },
      'a voice alone in front': { lead: { name: 'Voice', level: -0.3, low: null, tone: flat(-10) }, reverb: null },
      'a string section': { shares: Array.from({ length: 9 }, (_, i) => share(`Desk ${i}`, flat(-9))), lead: null },
      'a whisper of a master': { loud: { name: null, from: 0, to: BAR, lufs: -27, shortTerm: -26, psr: 18 } },
      'a wall of a master': { loud: { name: null, from: 0, to: BAR, lufs: -5, shortTerm: -4.6, psr: 5 } },
      'a chorus that drops': {
        sections: ['Verse', 'Chorus', 'Chorus'].map((name, i) => ({
          name,
          from: BAR * i,
          to: BAR * (i + 1),
          lufs: -12 - i * 4,
        })),
      },
      'groups that pump': { ducks: [{ name: 'Pads', most: 14, tick: 0, plugins: ['compressor'] }] },
      'a flanged voice': { phase: [{ name: 'Voice', ripple: 6, plugins: ['chorus'] }] },
    };
    for (const [name, more] of Object.entries(styles)) {
      const wrong = [...states(measured(more))].filter(([, s]) => s === 'FAULT' || s === 'OFF');
      expect(wrong, name).toEqual([]);
    }
  });

  it('leaves pumping drawn before the request alone, and says it when the request drew it', () => {
    const plain = song();
    const drawn = song();
    const t = drawn.tracks[0];
    if (t) t.channel.automation = [lane('volume', pumping())];
    expect(states(measured(), drawn).get('pumping')).toBe('NOTE');
    expect(states(measured(), drawn, measured(), plain).get('pumping')).toBe('FAULT');
  });

  it('says when a check of some bars is too close to the limit to be sure', () => {
    const near = { average: -30, worst: [{ tick: BAR, db: -27, phone: -26, playing: ['Toms'] }] };
    const text = (c: CheckMeasure) => checkLines(c, song()).find((l) => l.key === 'distortion')?.text;
    expect(text(measured({ whole: false, distortion: near }))).toContain('Close to the limit');
    expect(text(measured({ distortion: near }))).not.toContain('Close to the limit');
  });

  it('says what is wrong in any style', () => {
    const grit = { average: -20, worst: [{ tick: BAR, db: -18, phone: -17, playing: ['Toms'] }] };
    expect(states(measured({ distortion: grit })).get('distortion')).toBe('FAULT');
    expect(states(measured({ truePeak: 0.6 })).get('peak')).toBe('FAULT');
    expect(states(measured({ finish: { lufs: -9 } })).get('finish')).toBe('FAULT');
  });
});

describe('the moves towards a reference', () => {
  const reference = {
    name: 'Ref',
    integrated: -9,
    loud: -12,
    shortTerm: -11,
    at: 0,
    bands: [...flat(0).slice(0, 4), 4, ...flat(0).slice(0, 7)],
    swing: flat(0).slice(0, 6),
    side: -8,
    phoneLost: -4,
    phoneBands: flat(0),
  };
  const moves = [{ id: 'bus', name: 'Keys', gain: -2, eq: [] }];
  const said = (after: number) => checkText(measured({ reference, moves, after }), song(), newCheckMemory());
  it('leaves out sections that play other instruments than the reference', () => {
    const part = (name: string, bands: number[]) => ({
      name,
      from: 0,
      to: BAR,
      lufs: -20,
      at: 0,
      ref: -18,
      bands,
      sides: flat(0).slice(0, 8),
      holds: [9, 9, 9, 9],
      blanket: 6,
      full: false,
    });
    const guitars = part(
      'Guitars alone',
      flat(0).map((_, i) => (i % 2 ? -16 : 12)),
    );
    const verse = part('Verse', flat(0));
    const like = {
      loud: { ...verse, blanket: 0, holds: [0, 0, 0, 0] },
      quiet: guitars,
      every: [guitars, { ...verse, blanket: 0 }],
    };
    const lines = new Map(
      checkLines(measured({ reference: { ...reference, bands: flat(0) }, like }), song()).map((l) => [l.key, l]),
    );
    for (const k of ['mud', 'muffled', 'everywhere', 'open']) expect(lines.get(k)?.state, k).toBe('OK');
    expect(lines.get('everywhere')?.text).toContain(
      'Not compared, as other instruments play there than in the reference: Guitars alone',
    );
    expect(lines.has('quiet')).toBe(false);
  });
  it('are given only when they bring the tone clearly closer', () => {
    expect(said(0.5)).toContain('Moves that would bring the tone');
    expect(said(1.3)).not.toContain('Moves that would');
  });
});

describe('a session that goes from song to song', () => {
  it('holds each song against itself alone', async () => {
    const measure = toolsFor(true).find((t) => t.name === 'measure');
    const memory = newMemory();
    const one = song();
    const two = { ...song(), id: 'prj_two' };
    const t = two.tracks[0];
    if (t) t.channel.automation = [lane('volume', pumping())];
    const run = async (p: Project) => {
      const api = fakeJobApi(p);
      api.measure = async () => ({ done: true, task: 'msr_1', result: measured() });
      return (await measure?.run({ api, middleC: 'C4', memory }, { what: 'check' }))?.text ?? '';
    };
    memory.first = one;
    expect(await run(one)).toContain('nothing at fault');
    // the second song's own pumping isn't this session's doing, though the first had none
    expect(await run(two)).toContain('nothing at fault');
    expect(memory.mix?.song).toBe('prj_two');
  });
});

describe('the end of a turn', () => {
  const check = (c: CheckMeasure, m = newCheckMemory()) => {
    m.start ??= c;
    m.last = c;
    m.changed = false;
    m.checks++;
    checkText(c, song(), m);
    return m;
  };
  const grit = (db: number) => ({ average: -20, worst: [{ tick: BAR, db, phone: db, playing: ['Toms'] }] });

  it('never waits for a fault that was there before', () => {
    const m = check(measured({ distortion: grit(-18) }));
    check(measured({ distortion: grit(-18) }), m);
    expect(signOff(m)).toBeNull();
  });

  it('waits for damage of its own, twice at most', () => {
    const m = check(measured());
    check(measured({ distortion: grit(-18) }), m);
    expect(signOff(m)).toContain('distortion');
    m.held = 2;
    expect(signOff(m)).toBeNull();
  });

  it('waits when a mix with no reference comes out at another loudness than it was found at', () => {
    const at = (lufs: number) =>
      measured({ loud: { name: 'Chorus', from: 0, to: BAR * 4, lufs, shortTerm: lufs + 1, psr: 10 } });
    const m = check(at(-10));
    check(at(-12.2), m);
    expect(signOff(m)).toContain('quieter than you found it');
    check(at(-10.6), m);
    expect(signOff(m)).toBeNull();
  });

  it('waits for a last look once the song has changed since', () => {
    const m = check(measured());
    m.changed = true;
    expect(signOff(m)).toContain('changed after the last check');
  });

  it('keeps nobody waiting when no whole song was checked', () => {
    expect(signOff(newCheckMemory())).toBeNull();
  });
});

describe('putting the song back', () => {
  it('takes back plugins, lanes, sends, faders, new buses and changed regions', () => {
    const first = song();
    const a = first.tracks[0];
    if (a) {
      a.channel.inserts = [newPlugin('eq'), newPlugin('delay')];
      a.channel.automation = [
        lane('volume', [
          [0, 0],
          [BAR, -6],
        ]),
      ];
    }
    const now = structuredClone(first);
    const bus = newBus('Hall');
    now.buses.push(bus);
    const b = now.tracks[0];
    if (b) {
      b.channel.inserts = [newPlugin('reverb'), ...b.channel.inserts.slice(0, 1)];
      b.channel.volume = -12;
      b.channel.sends = [{ bus: bus.id, level: -10, pre: false }];
      b.channel.automation = [{ ...lane('volume', [[0, -60]]), curve: 'smooth' }, lane('pan', [[0, 1]])];
      const r = b.regions[0];
      if (r) r.start += BAR;
    }
    now.master.volume = -3;
    const ops = backOps(now, first);
    expect(stillOff(now, first, ops)).toEqual([]);
    expect(backOps(first, first)).toEqual([]);
  });

  it('takes back an instrument, a MIDI effect, markers and how bounces end', () => {
    const first = song();
    const now = structuredClone(first);
    const t = now.tracks[0];
    if (t) {
      t.instrument = { type: 'synth', preset: 'Soft Keys' };
      t.midiFx = [newPlugin('harmonizer')];
      t.inactive = true;
      t.comment = 'Mine';
    }
    now.markers = [{ tick: BAR, name: 'Chorus' } as Project['markers'][number]];
    now.finish = { lufs: -14, ceiling: -1, glue: false } as unknown as Project['finish'];
    const after = applyOps(now, backOps(now, first));
    expect(after.tracks[0]).toEqual(first.tracks[0]);
    expect(after.markers).toEqual(first.markers);
    expect(after.finish).toEqual(first.finish);
  });
});
