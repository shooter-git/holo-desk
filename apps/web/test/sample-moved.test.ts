/**
 * A studio tab open across an update that renamed a pack's files: an instrument whose map it read before
 * asks for a sample by its old name. When that's missing, the instrument's map is fetched again, once,
 * and it loads from the new names; a sample missing under both says so instead of asking for ever.
 */
import type { SamplerSpec } from '@holo/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What the audio thread was given, by instrument. */
const given = new Map<string, SamplerSpec>();

vi.mock('../src/audio/engine.ts', () => ({
  engine: {
    ctx: { sampleRate: 48000 },
    sampleRate: 48000,
    playing: false,
    hasSampler: (key: string) => given.has(key),
    addSampler: (spec: SamplerSpec) => {
      given.set(spec.key, spec);
      return true;
    },
    onRestart: () => undefined,
    onForget: () => undefined,
  },
}));

/** The server: its files renamed (or not), what was asked of it, and how often a map was let go. */
const server = { renamed: false, gone: false, asked: [] as string[], forgotten: 0 };
const zone = (file: string) => ({
  file,
  root: 36,
  lo: 36,
  hi: 36,
  lovel: 1,
  hivel: 127,
  gain: 0,
  start: 0,
  end: 10,
  loopStart: 0,
  loopEnd: 0,
  rate: 48000,
  rr: 1,
});
const map = () => ({
  pack: 'tabla',
  name: 'strokes',
  title: 'Tabla, Strokes',
  pitched: false,
  release: 0.3,
  attack: 0,
  oneShot: true,
  velocityRange: 24,
  zones: [zone(server.renamed ? 'strokes/na/sonic-tabla_na.wav' : 'strokes/na/sonic:tabla_na.wav')],
});
/** The tab's copy of the map (pack-files.ts keeps one an instrument). */
let kept: ReturnType<typeof map> | null = null;

vi.mock('../src/audio/pack-files.ts', () => ({
  instrumentManifest: async () => {
    kept ??= map();
    return kept;
  },
  forgetInstrumentManifest: () => {
    server.forgotten++;
    kept = null;
  },
  packFileData: async (_pack: string, file: string) => {
    server.asked.push(file);
    const here = !server.gone && (server.renamed ? !file.includes(':') : file.includes(':'));
    if (!here) throw new Error(`Missing sample ${file}`);
    return new ArrayBuffer(64);
  },
  pcm16: () => ({ rate: 48000, channels: 1, offset: 44, frames: 10 }),
  channelData: () => new Float32Array(10),
  channelPcm: () => new Int16Array(10),
  pcmChannel: () => new Float32Array(10),
}));

const { SampleLibrary } = await import('../src/audio/samples.ts');

beforeEach(() => {
  given.clear();
  Object.assign(server, { renamed: false, gone: false, asked: [], forgotten: 0 });
  kept = null;
});

describe('an instrument whose pack’s files were renamed while its map was open', () => {
  it('fetches its map again once, and loads from the new names', async () => {
    const lib = new SampleLibrary();
    // the map read before the update
    kept = map();
    server.renamed = true;
    await lib.ensure('tabla', 'strokes');
    expect(lib.state('tabla', 'strokes')).toEqual({ state: 'ready' });
    expect(server.asked).toEqual(['strokes/na/sonic:tabla_na.wav', 'strokes/na/sonic-tabla_na.wav']);
    expect(server.forgotten).toBe(1);
    expect(given.get('tabla/strokes')?.zones).toHaveLength(1);
  });

  it('says a sample is missing when it is, after one more look', async () => {
    const lib = new SampleLibrary();
    server.gone = true;
    await lib.ensure('tabla', 'strokes');
    expect(lib.state('tabla', 'strokes')).toMatchObject({
      state: 'error',
      message: expect.stringMatching(/^Missing sample/),
    });
    expect(server.forgotten).toBe(1);
    expect(server.asked).toHaveLength(2);
  });
});
