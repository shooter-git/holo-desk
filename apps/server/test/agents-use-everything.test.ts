/**
 * Every stock plugin and every built-in instrument, used the way an agent uses them, and heard.
 *
 * First the agent's own tools, called as its MCP server calls them (arguments checked, then run):
 * they put each plugin on a track, set it from its lowest to its highest, give it each of its
 * presets and a side chain, and choose each synth and a Sampler. The song they leave is rendered by
 * the engine, and the sound is checked. Then the `holo` program itself, run as a terminal agent
 * runs it, against a real server: every plugin, every side chain, every synth, a Sampler.
 *
 * The tables drive it (PLUGINS, SYNTH_PRESETS), so a plugin or a synth added to them is covered
 * from that day.
 *
 * Not here: a pack's instruments (a checkout has no packs), and what a model makes of the tools'
 * words (that needs a model).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { check, type FakeJobApi, fakeJobApi, newMemory, type ToolResult, toolNamed } from '@holo/agent';
import { encodeWav, type RenderSource, renderSession, sliceAtHits } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import {
  newProject,
  newRegion,
  newTrack,
  type ParamDef,
  PLUGINS,
  type Plugin,
  type PluginDef,
  PPQ,
  type Project,
  parseProject,
  SAMPLE_PARAMS,
  SYNTH_MACROS,
  SYNTH_PRESETS,
  sampleSlices,
  sampleValue,
  type Track,
} from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const SR = 48000;
const REPO = resolve(import.meta.dirname, '../../..');
/** A table of many renders, on a machine that may be busy with the rest of the suite. */
const PATIENT = 120_000;

// ---- what's heard ----

const nothing: RenderSource = {
  instrument: () => Promise.reject(new Error('no packs here')),
  sample: () => Promise.reject(new Error('no packs here')),
  audio: () => Promise.reject(new Error('no audio here')),
  impulse: () => Promise.reject(new Error('no packs here')),
};

/** The song as it's saved and opened again, played by the engine: the mix before its finish. */
const render = async (project: Project, source: RenderSource = nothing): Promise<Float32Array[]> =>
  (
    await renderSession(parseProject(structuredClone(project)), source, {
      sampleRate: SR,
      tail: 0.1,
      finish: false,
    })
  ).channels;

interface Heard {
  /** Every sample is a number. */
  finite: boolean;
  peak: number;
  rms: number;
}

function heard(channels: Float32Array[]): Heard {
  let finite = true;
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const v = c[i] as number;
      if (!Number.isFinite(v)) finite = false;
      else {
        peak = Math.max(peak, Math.abs(v));
        sum += v * v;
      }
      n++;
    }
  }
  return { finite, peak, rms: Math.sqrt(sum / Math.max(1, n)) };
}

const same = (a: Float32Array[], b: Float32Array[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i] as Float32Array;
    return (
      x.length === y.length &&
      Buffer.from(x.buffer, x.byteOffset, x.byteLength).equals(Buffer.from(y.buffer, y.byteOffset, y.byteLength))
    );
  });

// ---- the songs ----

function blank(title: string): Project {
  const p = newProject(title);
  p.tempo = [{ tick: 0, bpm: 120 }];
  // (nothing between a track and what's measured)
  p.master.inserts = [];
  p.buses = [];
  p.tracks = [];
  return p;
}

function part(name: string, preset: string, notes: { t: number; d: number; p: number; v: number }[]): Track {
  const t = newTrack(name, { type: 'synth', preset });
  t.regions = [{ ...newRegion(0, PPQ * 2, name), notes }];
  t.channel.sends = [];
  return t;
}

/** A chord held for a second. */
const pad = () =>
  part(
    'Pad',
    'Warm Pad',
    [48, 55, 60, 64].map((p) => ({ t: 0, d: PPQ * 2, p, v: 100 })),
  );
/** Four eighth notes, two of them outside C major (a scale has something to move). */
const keys = () =>
  part(
    'Keys',
    'Soft Keys',
    [60, 61, 66, 70].map((p, i) => ({ t: (i * PPQ) / 2, d: PPQ / 2, p, v: 90 })),
  );
/** Two hits off the beat, never heard themselves: only what a side chain makes of them. */
function kick(plays = true): Track {
  const t = part(
    'Kick',
    'Drum Synth',
    plays ? [0, 1].map((b) => ({ t: b * PPQ + PPQ / 2, d: PPQ / 4, p: 36, v: 120 })) : [],
  );
  t.channel.mute = true;
  return t;
}

const songOf = (title: string, ...tracks: Track[]): Project => parseProject({ ...blank(title), tracks });

/** The track an effect of this kind goes on, alone in its song. */
const home = (def: PluginDef) => (def.kind === 'midi' ? keys() : pad());

// ---- the agent's tools ----

/** A tool called as the agent's MCP server calls it: its arguments checked, then run. */
async function use(api: FakeJobApi, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tool = toolNamed(name);
  if (!tool) throw new Error(`The agent has no tool "${name}"`);
  const checked = check(tool.args, args);
  if (!checked.ok) throw new Error(`${name}: ${checked.errors.join('; ')}`);
  return tool.run({ api, middleC: 'C4', memory: newMemory() }, checked.args);
}

const trackNamed = (project: Project, name: string): Track => {
  const t = project.tracks.find((x) => x.name === name);
  if (!t) throw new Error(`No track "${name}" in ${project.tracks.map((x) => x.name).join(', ') || 'an empty song'}`);
  return t;
};

/** The plugin of a type on a track, among its MIDI effects or its inserts. */
const placed = (project: Project, track: string, type: string): Plugin | undefined => {
  const t = trackNamed(project, track);
  return [...(t.midiFx ?? []), ...t.channel.inserts].find((p) => p.type === type);
};

const lowest = (params: ParamDef[]) => Object.fromEntries(params.map((p) => [p.id, p.min]));
const highest = (params: ParamDef[]) => Object.fromEntries(params.map((p) => [p.id, p.max]));

/**
 * Plugins that only show what they hear: nothing they're set to changes the sound. (Every other
 * plugin must change it at some setting.)
 */
const HEARS_ONLY = ['analyzer'];

/**
 * What a plugin is given, with its side chain, for the other track to be heard in what it does:
 * most react as they come.
 */
const KEYED: Record<string, Record<string, unknown>> = {
  compressor: {},
  charcomp: {},
  gate: {},
  vocoder: {},
  // (its bands listen once they have a Dynamic gain: this preset is made for a side chain)
  dyneq: { preset: 'Duck for the Kick' },
  // (its envelope follows the side chain once it has a depth)
  autofilter: { params: { envDepth: 60 } },
  // (it cuts the pad where the kick's own peaks stand out)
  tamer: { params: { amount: 70 } },
  buscomp: { params: { threshold: -15, ratio: 2 } },
  // (opened by the kick: the pad comes through only on its hits)
  expander: { params: { threshold: -30, range: 60 } },
  // (a band that moves with the kick: dynamic, listening to the side chain)
  precisioneq: { params: { t1: 1, f1: 120, g1: 0, q1: 1, d1: -12, h1: -50, e1: 1 } },
  // (driven hard enough that the kick's hits hold the pad down)
  punchcomp: { params: { input: 24, ratio: 6 } },
  // (every band on and low: each holds the pad's band down where the kick has that band)
  multiband: {
    params: Object.fromEntries(
      [1, 2, 3, 4].flatMap((b) => [
        [`on${b}`, 1],
        [`t${b}`, -40],
        [`r${b}`, 6],
      ]),
    ),
  },
};

describe('the agent’s tools use every stock plugin, and it’s heard', () => {
  const drys = new Map<string, Promise<Float32Array[]>>();
  /** The track alone, with nothing on it. */
  const dry = (def: PluginDef) => {
    const made = drys.get(def.kind) ?? render(songOf('Dry', home(def)));
    drys.set(def.kind, made);
    return made;
  };

  it.each(PLUGINS.map((def) => [def.name, def] as const))(
    '%s: added, set from its lowest to its highest, and given each preset',
    async (_name, def) => {
      const target = home(def).name;
      const plain = await dry(def);
      const level = heard(plain);
      const takes: Float32Array[][] = [];
      /** What a setting sounds like: never a bad number; as it comes and by a preset, a level a track could have. */
      const listen = async (what: string, project: Project, usable: boolean) => {
        const out = await render(project);
        const h = heard(out);
        expect(h.finite, `${def.type}, ${what}: a sample that isn't a number`).toBe(true);
        if (usable) {
          // (a band-pass on a soft pad is 20 dB down and still a sound: silence is what's refused)
          expect(h.rms, `${def.type}, ${what}: next to silent`).toBeGreaterThan(level.rms / 20);
          expect(h.peak, `${def.type}, ${what}: far louder than what went in`).toBeLessThan(level.peak * 6);
        }
        takes.push(out);
      };

      // as it comes
      const api = fakeJobApi(songOf('Sweep', home(def)));
      const added = await use(api, 'fx', { action: 'add', target, plugin: def.type });
      expect(added.text).toContain(def.name);
      expect(placed(api.project, target, def.type)?.type).toBe(def.type);
      await listen('as it comes', api.project, true);

      // every setting at its lowest, then at its highest
      for (const [what, values] of [
        ['everything at its lowest', lowest(def.params)],
        ['everything at its highest', highest(def.params)],
      ] as const) {
        await use(api, 'fx', { action: 'set', target, plugin: def.type, params: values });
        expect(placed(api.project, target, def.type)?.params, `${def.type}, ${what}`).toMatchObject(values);
        await listen(what, api.project, false);
      }

      // each of its presets, by name
      for (const preset of def.presets ?? []) {
        const fresh = fakeJobApi(songOf('Sweep', home(def)));
        await use(fresh, 'fx', { action: 'add', target, plugin: def.type, preset: preset.name });
        expect(placed(fresh.project, target, def.type)?.params, `${def.type}, "${preset.name}"`).toMatchObject(
          preset.params,
        );
        await listen(`preset "${preset.name}"`, fresh.project, true);
      }

      // and the agent can read back what it did
      expect((await use(api, 'fx', { action: 'show', target })).text).toContain(def.name);

      const changes = takes.some((t) => !same(t, plain));
      if (HEARS_ONLY.includes(def.type))
        expect(changes, `${def.type} only shows what it hears: it mustn't change the sound`).toBe(false);
      else
        expect(
          changes,
          `${def.type} changed nothing at any setting or preset (a plugin that only shows readings goes in HEARS_ONLY)`,
        ).toBe(true);
    },
    PATIENT,
  );

  it.each(PLUGINS.filter((d) => d.sidechain).map((def) => [def.name, def] as const))(
    '%s: given a side chain, it follows the other track',
    async (_name, def) => {
      const given = KEYED[def.type];
      if (!given)
        throw new Error(
          `${def.type} takes a side chain: say in KEYED what it's given for the other track to be heard in what it does`,
        );
      const takes: Float32Array[][] = [];
      for (const plays of [true, false]) {
        const api = fakeJobApi(songOf('Side chain', pad(), kick(plays)));
        const said = await use(api, 'fx', {
          action: 'add',
          target: 'Pad',
          plugin: def.type,
          sidechain: 'Kick',
          ...given,
        });
        expect(said.text).toContain('listening to Kick');
        expect(placed(api.project, 'Pad', def.type)?.settings?.sidechain).toBe(trackNamed(api.project, 'Kick').id);
        const out = await render(api.project);
        expect(heard(out).finite, `${def.type} with a side chain: a sample that isn't a number`).toBe(true);
        takes.push(out);
      }
      // (the kick is muted: all that differs is what the plugin made of it)
      expect(
        same(takes[0] as Float32Array[], takes[1] as Float32Array[]),
        `${def.type}: the track it listens to changed nothing`,
      ).toBe(false);

      // and back to its own sound
      const api = fakeJobApi(songOf('Side chain', pad(), kick()));
      await use(api, 'fx', { action: 'add', target: 'Pad', plugin: def.type, sidechain: 'Kick', ...given });
      await use(api, 'fx', { action: 'set', target: 'Pad', plugin: def.type, sidechain: 'none' });
      expect(placed(api.project, 'Pad', def.type)?.settings?.sidechain ?? '').toBe('');
    },
    PATIENT,
  );

  it('refuses a side chain on every plugin that can’t take one', async () => {
    for (const def of PLUGINS.filter((d) => !d.sidechain && d.kind === 'audio')) {
      const api = fakeJobApi(songOf('Side chain', pad(), kick()));
      await expect(
        use(api, 'fx', { action: 'add', target: 'Pad', plugin: def.type, sidechain: 'Kick' }),
        def.type,
      ).rejects.toThrow(/can't take a side chain/);
    }
  });
});

describe('the agent’s tools use every built-in instrument, and it’s heard', () => {
  it.each(SYNTH_PRESETS.map((preset) => [preset] as const))(
    'synth:%s: chosen for a new track, played, and its knobs turned all the way',
    async (preset) => {
      const api = fakeJobApi(songOf('Synths'));
      await use(api, 'track_add', { name: 'Part', instrument: `synth:${preset}` });
      expect(trackNamed(api.project, 'Part').instrument).toMatchObject({ type: 'synth', preset });
      await use(api, 'notes_write', { track: 'Part', at: '1', notes: '(C3 E3 G3):2' });
      const first = await render(api.project);
      const h = heard(first);
      expect(h.finite, `${preset}: a sample that isn't a number`).toBe(true);
      expect(h.rms, `${preset}: next to silent`).toBeGreaterThan(0.005);
      expect(h.peak, `${preset}: clips a track by itself`).toBeLessThan(2);

      const knobs = SYNTH_MACROS[preset];
      if (!knobs) return;
      // (its knobs as the agent reads them, then every one at its lowest and at its highest)
      const shown = (await use(api, 'synth_set', { track: 'Part' })).text;
      for (const k of knobs) expect(shown, `${preset}'s ${k.id}`).toContain(k.id);
      let moved = false;
      for (const [what, values] of [
        ['lowest', lowest(knobs)],
        ['highest', highest(knobs)],
      ] as const) {
        await use(api, 'synth_set', { track: 'Part', knobs: values });
        expect(trackNamed(api.project, 'Part').instrument, `${preset}, knobs at their ${what}`).toMatchObject({
          params: values,
        });
        const out = await render(api.project);
        expect(heard(out).finite, `${preset}, knobs at their ${what}: a sample that isn't a number`).toBe(true);
        moved ||= !same(out, first);
      }
      expect(moved, `${preset}: its knobs changed nothing`).toBe(true);
    },
    PATIENT,
  );

  it(
    'the Sampler: one of the song’s recordings on the keys, in each mode, cut at its hits',
    async () => {
      const take = recording();
      const source: RenderSource = { ...nothing, audio: async () => encodeWav([take], SR) };
      const song = songOf('Sampler');
      song.files = [{ id: 'aud_loop', name: 'Loop.wav', seconds: take.length / SR, rate: SR, channels: 1 }];
      // (the host answers where the hits are with the engine's own finder: so does this one)
      const api = fakeJobApi(song, {
        hits: { aud_loop: { seconds: take.length / SR, hits: sliceAtHits([take], SR) } },
      });
      await use(api, 'track_add', { name: 'Chops', instrument: 'sample:Loop' });
      const inst = () => {
        const i = trackNamed(api.project, 'Chops').instrument;
        if (i.type !== 'sample') throw new Error(`Chops plays ${i.type}, not a Sampler`);
        return i;
      };
      expect(inst().file).toBe('aud_loop');
      await use(api, 'notes_write', { track: 'Chops', at: '1', notes: 'C2:1 C#2:1 D2:1 C4:1' });
      const sounds = async (what: string) => {
        const h = heard(await render(api.project, source));
        expect(h.finite, `the Sampler, ${what}: a sample that isn't a number`).toBe(true);
        expect(h.rms, `the Sampler, ${what}: next to silent`).toBeGreaterThan(0.002);
      };
      // across the keys, then to its end whatever the key does
      await sounds('Classic');
      await use(api, 'kit_set', { track: 'Chops', knobs: { mode: 'One-shot' } });
      expect(sampleValue(inst(), 'mode')).toBe(1);
      await sounds('One-shot');
      // cut at its hits: a piece on each key from the first
      const cut = await use(api, 'kit_set', { track: 'Chops', slice: { how: 'hits' } });
      expect(cut.text).toMatch(/4 slices/);
      expect(sampleSlices(inst())).toHaveLength(3);
      expect(sampleValue(inst(), 'mode')).toBe(2);
      await sounds('Slices');
      // evenly, where told, and whole again
      await use(api, 'kit_set', { track: 'Chops', slice: { how: 'even', count: 8 } });
      expect(sampleSlices(inst())).toHaveLength(7);
      await use(api, 'kit_set', { track: 'Chops', slice: { how: 'at', at: [0.5, 1.25] } });
      expect(sampleSlices(inst())).toEqual([0.5, 1.25]);
      await sounds('two slice points');
      // every setting at its lowest and at its highest: never a bad number
      for (const values of [lowest(SAMPLE_PARAMS), highest(SAMPLE_PARAMS)]) {
        await use(api, 'kit_set', { track: 'Chops', knobs: values });
        expect(inst().params).toMatchObject(values);
        expect(heard(await render(api.project, source)).finite).toBe(true);
      }
      expect((await use(api, 'kit_set', { track: 'Chops' })).text).toContain('Loop.wav');
    },
    PATIENT,
  );
});

/** Two seconds: four clicks that ring, half a second apart from the start (so three places to cut). */
function recording(): Float32Array {
  const x = new Float32Array(SR * 2);
  for (let h = 0; h < 4; h++)
    for (let i = 0; i < 6000; i++)
      x[(SR / 2) * h + i] = 0.6 * Math.sin((2 * Math.PI * 900 * i) / SR) * Math.exp(-i / 1500);
  return x;
}

// ---- the terminal ----

interface Ran {
  code: number;
  out: string;
}

describe('the holo program, as a terminal agent runs it, uses them all on a real server', () => {
  const work = mkdtempSync(join(tmpdir(), 'holo-agents-use-everything-'));
  const dataDir = join(work, 'data');
  let close: () => Promise<void> = async () => undefined;
  let base = '';
  /** What each command said, by what it was for. */
  const ran = new Map<string, Ran>();
  /** The songs as the server has them, once every command has run. */
  const songs: Project[] = [];
  let sampler: Project | undefined;

  /** `holo …` on one of the server's songs. */
  const holo = (song: string, words: string[]) =>
    new Promise<Ran>((done) => {
      execFile(
        process.execPath,
        [join(REPO, 'packages/cli/src/main.ts'), ...words, '--song', song],
        {
          // (Node keeps what it compiled between runs: a fifth of the time for some two hundred of them)
          env: {
            ...process.env,
            HOLO_URL: base,
            HOLO_AUTHOR: 'Terminal agent',
            NODE_COMPILE_CACHE: join(work, 'compiled'),
          },
          timeout: 60_000,
        },
        (err, stdout, stderr) =>
          done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}`.trim() }),
      );
    });

  /** The plugin's first setting at its highest, as `holo fx add` takes it. */
  const first = (def: PluginDef) => def.params[0] as ParamDef;
  /** Every other setting at its lowest, for `holo fx set`. */
  const rest = (def: PluginDef) => (def.params.length > 1 ? def.params.slice(1) : def.params);
  const lastPreset = (def: PluginDef) => def.presets?.at(-1);

  beforeAll(async () => {
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      creationsDir: null,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: REPO,
      networkMidi: null,
    });
    close = () => app.close();
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const make = async (song: Project): Promise<string> => {
      const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } });
      if (res.statusCode >= 300) throw new Error(`A song for the terminal: ${res.body}`);
      return (res.json() as { id: string }).id;
    };

    // a few songs side by side (a song's commands one after another: each reads it, then changes it)
    const lanes = Math.max(1, Math.min(6, availableParallelism()));
    const ids = await Promise.all(
      Array.from({ length: lanes }, (_, i) => make(songOf(`Terminal ${i + 1}`, pad(), kick(), keys()))),
    );
    const queues: { key: string; words: string[] }[][] = ids.map(() => []);
    PLUGINS.forEach((def, i) => {
      const q = queues[i % lanes] as { key: string; words: string[] }[];
      const target = home(def).name;
      const p = first(def);
      // added with a setting (holo's own fx), then a preset by name or the rest of its settings
      q.push({ key: `add ${def.type}`, words: ['fx', 'add', target, def.type, `${p.id}=${p.max}`] });
      const preset = lastPreset(def);
      q.push(
        preset
          ? { key: `preset ${def.type}`, words: ['fx', 'preset', target, def.type, preset.name] }
          : {
              key: `set ${def.type}`,
              words: ['fx', 'set', target, def.type, ...rest(def).map((x) => `${x.id}=${x.min}`)],
            },
      );
      if (def.sidechain) q.push({ key: `sidechain ${def.type}`, words: ['fx', 'sidechain', target, def.type, 'Kick'] });
    });
    SYNTH_PRESETS.forEach((preset, i) => {
      (queues[i % lanes] as { key: string; words: string[] }[]).push({
        key: `synth ${preset}`,
        words: ['track', 'add', `Synth ${i + 1}`, '--instrument', `synth:${preset}`],
      });
    });
    queues.forEach((q) => {
      q.push({ key: `knobs ${q.length}`, words: ['synth', 'Pad'] });
    });
    // (each song's chain read back, as an agent would look at what it did)
    queues.forEach((q, i) => {
      q.push(
        { key: `show Pad ${i}`, words: ['fx', 'show', 'Pad'] },
        { key: `show Keys ${i}`, words: ['fx', 'show', 'Keys'] },
      );
    });

    // a Sampler, in a song of its own, of a recording the terminal brings in itself
    const own = await make(songOf('Terminal Sampler'));
    mkdirSync(join(work, 'in'));
    const wav = join(work, 'in', 'Loop.wav');
    writeFileSync(wav, Buffer.from(encodeWav([recording()], SR)));
    const chops: { key: string; words: string[] }[] = [
      { key: 'sampler audio', words: ['audio', wav] },
      { key: 'sampler make', words: ['sampler', 'make', 'Chops', '--file', 'Loop'] },
      { key: 'sampler set', words: ['sampler', 'set', 'Chops', 'gain=-3', 'filter=Low-pass', 'cutoff=6000'] },
      { key: 'sampler slice', words: ['sampler', 'slice', 'Chops', 'hits'] },
      { key: 'sampler write', words: ['write', '--track', 'Chops', '--at', '1', 'C2:1 C#2:1 D2:1 D#2:1'] },
      { key: 'sampler show', words: ['sampler', 'show', 'Chops'] },
    ];

    const lane = async (song: string, q: { key: string; words: string[] }[]) => {
      for (const { key, words } of q) ran.set(key, await holo(song, words));
    };
    await Promise.all([...queues.map((q, i) => lane(ids[i] as string, q)), lane(own, chops)]);

    const read = async (id: string) =>
      (await app.inject({ method: 'GET', url: `/api/projects/${id}` })).json() as Project;
    for (const id of ids) songs.push(await read(id));
    sampler = await read(own);
  }, 600_000);

  afterAll(async () => {
    await close();
    rmSync(work, { recursive: true, force: true });
  });

  /** A command's answer, which must have gone well. */
  const went = (key: string): string => {
    const r = ran.get(key);
    if (!r) throw new Error(`holo never ran "${key}"`);
    expect(r.code, `${key}: ${r.out}`).toBe(0);
    return r.out;
  };
  /** A plugin of a type as the server has it, in whichever song it was put. */
  const stored = (def: PluginDef): { plugin: Plugin; song: Project } => {
    for (const song of songs) {
      const plugin = placed(song, home(def).name, def.type);
      if (plugin) return { plugin, song };
    }
    throw new Error(`No song on the server has ${def.type}`);
  };

  it.each(PLUGINS.map((def) => [def.name, def] as const))('%s: holo fx adds it and sets it', (_name, def) => {
    expect(went(`add ${def.type}`)).toContain(`${def.name} on ${home(def).name}`);
    const { plugin } = stored(def);
    const preset = lastPreset(def);
    if (preset) {
      expect(went(`preset ${def.type}`)).toContain(`preset "${preset.name}"`);
      expect(plugin.params, `${def.type}, "${preset.name}"`).toMatchObject(preset.params);
      return;
    }
    went(`set ${def.type}`);
    const p = first(def);
    // (what it was added with stays, where the set left it alone)
    const want = { ...(def.params.length > 1 ? { [p.id]: p.max } : {}), ...lowest(rest(def)) };
    expect(plugin.params, def.type).toMatchObject(want);
  });

  it.each(PLUGINS.filter((d) => d.sidechain).map((def) => [def.name, def] as const))(
    '%s: holo fx sidechain makes it listen to another track',
    (_name, def) => {
      expect(went(`sidechain ${def.type}`)).toContain('side chain from Kick');
      const { plugin, song } = stored(def);
      expect(plugin.settings?.sidechain).toBe(trackNamed(song, 'Kick').id);
      const shown = songs.map((_s, i) => went(`show Pad ${i}`)).join('\n');
      expect(shown).toMatch(new RegExp(`${def.name}[^\\n]*side chain: Kick`));
    },
  );

  it('holo fx show lists every plugin where it was put', () => {
    const shown = songs.flatMap((_s, i) => [went(`show Pad ${i}`), went(`show Keys ${i}`)]).join('\n');
    for (const def of PLUGINS) expect(shown, def.type).toContain(def.name);
  });

  it.each(SYNTH_PRESETS.map((preset, i) => [preset, i] as const))(
    'synth:%s: holo track add makes a track that plays it',
    (preset, i) => {
      went(`synth ${preset}`);
      const track = songs.flatMap((s) => s.tracks).find((t) => t.name === `Synth ${i + 1}`);
      expect(track?.instrument).toEqual({ type: 'synth', preset });
    },
  );

  it(
    'holo sampler makes a Sampler of a recording, sets it, cuts it at its hits, and it’s heard',
    async () => {
      went('sampler audio');
      expect(went('sampler make')).toMatch(/Chops/);
      went('sampler set');
      expect(went('sampler slice')).toMatch(/4 slices/);
      went('sampler write');
      expect(went('sampler show')).toContain('Loop.wav');
      const song = sampler as Project;
      const inst = trackNamed(song, 'Chops').instrument;
      if (inst.type !== 'sample') throw new Error(`Chops plays ${inst.type}, not a Sampler`);
      expect(inst.file).toBe(song.files?.[0]?.id);
      expect(sampleValue(inst, 'gain')).toBe(-3);
      expect(sampleValue(inst, 'filter')).toBe(1);
      expect(sampleValue(inst, 'cutoff')).toBe(6000);
      expect(sampleValue(inst, 'mode')).toBe(2);
      // the host found the hits itself, from the file it was sent
      const cuts = sampleSlices(inst);
      expect(cuts).toHaveLength(3);
      [0.5, 1, 1.5].forEach((t, i) => {
        expect(Math.abs(t - (cuts[i] as number))).toBeLessThan(0.012);
      });
      // and the song the terminal left plays, from the server's own folder
      const h = heard(
        await render({ ...song, master: { ...song.master, inserts: [] } }, dataFolderSource(dataDir, song.id)),
      );
      expect(h.finite).toBe(true);
      expect(h.rms).toBeGreaterThan(0.002);
    },
    PATIENT,
  );
});
