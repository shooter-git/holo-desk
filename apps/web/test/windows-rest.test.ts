import { SCOPE_AT, scopeTag } from '@holo/engine';
import { defaultParams, type Plugin } from '@holo/session';
import { createElement, type FunctionComponent } from 'react';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffect, type Host } from '../../../packages/engine/src/fx.ts';

// A plugin's window keeps the studio drawing at the screen's pace while its meters move (what a
// frame's work returns), and must let go of it once they hold still: a stopped song's last readings
// stay where they were, they don't go away. Each window's real frame work is run here on a made-up canvas,
// with the real effect's readings: a few notes, the silence after them, then nothing more (a silent
// channel's effects stop running), then a note again.

/** Anything asked of a canvas's context: a call, a color, a gradient. */
const paint: unknown = new Proxy(() => {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : paint),
  apply: () => paint,
  set: () => true,
});

const stage = vi.hoisted(() => ({
  frames: [] as ((now: number) => unknown)[],
  part: null as unknown,
}));

vi.mock('react', async (real) => {
  const react = await real<typeof import('react')>();
  // (what React would have put there: an element, on the page)
  return { ...react, useRef: (first: unknown) => react.useRef(first === null ? stage.part : first) };
});
vi.mock('../src/ui/frame.ts', async (real) => ({
  ...(await real<object>()),
  prepare: () => paint,
  useSize: () => ({ w: 600, h: 300 }),
  useFrame: (fn: (now: number) => unknown) => {
    stage.frames.push(fn);
  },
}));
vi.mock('../src/ui/plugin-look.ts', async (real) => ({
  ...(await real<object>()),
  glass: () => ({ lcd: '#000', grid: '#111', zero: '#222', label: '#999', lampRgb: '1,2,3', lightRgb: '4,5,6' }),
}));

const { engine } = await import('../src/audio/engine.ts');
// (what the engine writes and the windows read: every channel's levels, then the open window's own readings)
const { meters } = engine as unknown as { meters: Float32Array };
const more = await import('../src/ui/MoreFxViews.tsx');
const { DynamicsView } = await import('../src/ui/FxViews.tsx');
const { HearthFace } = await import('../src/ui/HearthFace.tsx');
const { OrbitFace } = await import('../src/ui/OrbitFace.tsx');
const { PrecisionEqView } = await import('../src/ui/PrecisionEq.tsx');
const { GrLeds } = await import('../src/ui/pro-parts.tsx');
const { WreckerFace } = await import('../src/ui/wrecker-face.tsx');

const WINDOWS: [name: string, view: unknown, type: string][] = [
  ['Precision EQ', PrecisionEqView, 'precisioneq'],
  ['Punch Compressor’s saturation', more.PunchLights, 'punchcomp'],
  ['Punch Compressor’s reduction', GrLeds, 'punchcomp'],
  ['Color Box', more.ColorBoxMeters, 'colorbox'],
  ['Resonance Tamer', more.TamerView, 'tamer'],
  ['Orbit Filter', OrbitFace, 'orbit'],
  ['Auto Filter', more.AutoFilterView, 'autofilter'],
  ['Imager', more.ImagerView, 'imager'],
  ['Hearth', HearthFace, 'hearth'],
  ['Bus Compressor', more.BusCompView, 'buscomp'],
  ['Expander', DynamicsView, 'expander'],
  ['Gate', DynamicsView, 'gate'],
  ['Compressor', DynamicsView, 'compressor'],
  ['Level Wrecker', WreckerFace, 'wrecker'],
  ['Tape Color', more.TapeColorView, 'tapecolor'],
  ['Multiband Compressor', more.MultibandView, 'multiband'],
  ['De-Esser', more.DeEsserView, 'deesser'],
  ['Analyzer', more.AnalyzerView, 'analyzer'],
];

const SR = 48000;
/** Samples a frame of the screen: 60 a second. */
const FRAME = SR / 60;
/** How long a silent channel's effects go on before they stop (packages/engine, TWIN_HOLD_SECONDS). */
const HOLD = 4;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};

describe('a plugin’s window', () => {
  let now = 0;

  beforeAll(() => {
    const canvas = {
      width: 600,
      height: 300,
      style: {},
      dataset: {},
      getContext: () => paint,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 }),
    };
    stage.part = canvas;
    vi.stubGlobal('window', { devicePixelRatio: 1, matchMedia: () => ({ matches: false }) });
    vi.stubGlobal('document', { createElement: () => ({ ...canvas }), hidden: false });
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    stage.frames = [];
    meters.fill(0);
    now = 1000;
  });

  /** One frame of the window: whether it asks for the screen's pace to be kept. */
  const frame = (): boolean => {
    now += 1000 / 60;
    return stage.frames.map((f) => f(now)).some((asked) => asked === true);
  };
  /** Seconds until a second goes by without its asking for the pace (Infinity: it never lets go of it). */
  const settles = (most = 30): number => {
    let quiet = 0;
    for (let i = 0; i < most * 60; i++) {
      quiet = frame() ? 0 : quiet + 1;
      if (quiet === 60) return (i - 59) / 60;
    }
    return Number.POSITIVE_INFINITY;
  };

  it.each(WINDOWS)('%s moves with the sound and rests without it', (_, view, type) => {
    // (hard enough at work for all of it to show; the Punch Compressor's cell still letting go as its channel rests)
    const params = { ...defaultParams(type), threshold: -40, saturation: 8, opto: 1 };
    const plugin = { id: 'fx_test0001', type, bypass: false, params } as Plugin;
    const props = { target: 'master', plugin, width: 600, setting: () => null, set: () => {}, knob: () => null };
    renderToString(createElement(view as FunctionComponent<typeof props>, props));
    expect(stage.frames.length).toBeGreaterThan(0);
    const fx = createEffect(type, host);
    if (!fx) throw new Error(type);
    fx.setParams(params);
    const send = () => {
      meters[3] = fx.gr;
      if (!fx.scope) return;
      meters[SCOPE_AT] = scopeTag(plugin.id);
      meters.set(fx.scope, SCOPE_AT + 1);
    };
    /** Some seconds of sound (a chord's hits, four a second) or of silence: how many frames asked for the pace. */
    const run = (seconds: number, level: number): number => {
      const l = new Float32Array(FRAME);
      const r = new Float32Array(FRAME);
      let asked = 0;
      for (let f = 0; f < seconds * 60; f++) {
        for (let i = 0; i < FRAME; i++) {
          const t = (f * FRAME + i) / SR;
          const hit = level * Math.exp(-6 * (t % 0.25));
          l[i] = hit * (Math.sin(2 * Math.PI * 220 * t) + 0.5 * Math.sin(2 * Math.PI * 6600 * t));
          r[i] = hit * (Math.sin(2 * Math.PI * 330 * t) + 0.5 * Math.sin(2 * Math.PI * 5900 * t));
        }
        fx.onRead?.();
        for (let at = 0; at < FRAME; at += 128)
          fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), Math.min(128, FRAME - at));
        send();
        if (frame()) asked++;
      }
      return asked;
    };
    // opened, no readings having come yet
    // (a history of the reduction takes up to 12 s to scroll away)
    expect(settles(), 'before any readings').toBeLessThan(13);
    run(1, 0);
    expect(settles(), 'before anything has played').toBeLessThan(13);
    // the song plays (the pace is kept for a second after each asking), and stops
    expect(run(1.5, 0.6), 'while it plays').toBeGreaterThan(20);
    run(HOLD, 0);
    expect(settles(), 'after Stop').toBeLessThan(13);
    // (the master goes on running its effects in silence: only a filter that sweeps by itself has more to show)
    run(8, 0);
    if (!['orbit', 'autofilter'].includes(type)) expect(run(1, 0), 'running in silence').toBe(0);
    // and a note played by hand has it moving again
    expect(run(0.2, 0.6), 'at a note by hand').toBeGreaterThan(0);
  });

  /** A window opened, with the parts of its plugin's own that it reads. */
  const open = (view: unknown, type: string) => {
    const plugin = { id: 'fx_test0001', type, bypass: false, params: defaultParams(type) } as Plugin;
    const props = { target: 'master', plugin, width: 600 };
    renderToString(createElement(view as FunctionComponent<typeof props>, props));
    return plugin;
  };

  it('scrolls the line of a very light reduction all the way in, and all the way out', () => {
    open(DynamicsView, 'limiter');
    // what a release leaves (no line drawn), a reduction just deep enough for one, and that gone again
    meters[3] = -0.02;
    settles();
    meters[3] = -0.06;
    expect(settles()).toBeGreaterThan(4);
    meters[3] = -0.02;
    expect(settles()).toBeGreaterThan(4);
  });

  it.each([
    ['the Punch Compressor’s', more.PunchLights, 'punchcomp'],
    ['the Color Box’s', more.ColorBoxMeters, 'colorbox'],
  ])('keeps looking at %s saturation while an input is listened to', (_, view, type) => {
    const plugin = open(view, type);
    meters[SCOPE_AT] = scopeTag(plugin.id);
    const inputs = engine as unknown as { sentInputs: string };
    expect(settles()).toBeLessThan(1);
    inputs.sentInputs = '1:0:1:1:0:1';
    try {
      expect(settles(5)).toBe(Number.POSITIVE_INFINITY);
    } finally {
      inputs.sentInputs = '';
    }
    expect(settles()).toBeLessThan(1);
  });
});
