import { PLUGINS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { GUIDE_TOPICS, guide, guideSections, guideText } from '../src/tools/guide.ts';
import { TOOLS } from '../src/tools/index.ts';
import { STREAMING, streamingCeiling, streamingGain, streamingLines } from '../src/tools/streaming.ts';
import { call, setup } from './helpers.ts';

const text = guideText() ?? '';
const { opening, topics } = guideSections(text);

describe('the mixing and mastering guide', () => {
  it('has a section for each topic, in order, and nothing else', () => {
    expect(text.length).toBeGreaterThan(1000);
    expect([...topics.keys()]).toEqual([...GUIDE_TOPICS]);
    for (const t of GUIDE_TOPICS) expect(opening).toContain(t);
  });

  it('keeps each part short enough to read in one call', () => {
    expect(opening.length).toBeLessThan(3000);
    for (const [name, body] of topics) expect(body.length, name).toBeLessThan(4000);
  });

  it('names only plugin settings that exist (TYPE.PARAM)', () => {
    const types = new Map(PLUGINS.map((p) => [p.type, new Set(p.params.map((x) => x.id))]));
    const named: string[] = [];
    for (const m of text.matchAll(/\b([a-z]+)\.([A-Za-z_]+)\b/g)) {
      const params = types.get(m[1] as string);
      if (!params) continue;
      named.push(m[0]);
      expect(params.has(m[2] as string), m[0]).toBe(true);
    }
    expect(named).toContain('width.monoFreq');
  });

  it('names in snake_case only the agent’s own tools, fields and values', () => {
    const own = new Set([
      ...TOOLS.map((t) => t.name),
      ...TOOLS.flatMap((t) => t.args.flatMap((a) => [a.name, ...(a.values ?? [])])),
    ]);
    for (const m of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) expect(own.has(m[0]), m[0]).toBe(true);
  });

  it('names only plugins and presets that exist', () => {
    const presets = new Set(PLUGINS.flatMap((p) => (p.presets ?? []).map((x) => x.name)));
    for (const m of text.matchAll(/"([A-Z][A-Za-z ]+)" preset|preset "([A-Z][A-Za-z ]+)"|its "([A-Z][A-Za-z ]+)"/g)) {
      const name = (m[1] ?? m[2] ?? m[3]) as string;
      expect(presets.has(name), name).toBe(true);
    }
    // (a word in backticks after a bracket is a plugin type, or one of the tools' own names, fields and values)
    const fields = new Set(TOOLS.flatMap((t) => [t.name, ...t.args.flatMap((a) => [a.name, ...(a.values ?? [])])]));
    for (const m of text.matchAll(/\(`([a-z]+)`/g)) {
      if (fields.has(m[1] as string)) continue;
      expect(
        PLUGINS.some((p) => p.type === m[1]),
        m[1],
      ).toBe(true);
    }
  });

  it('is what measure answers for "guide", with or without a topic, without reading the song', async () => {
    const api = setup();
    const all = await call(api, 'measure', { what: 'guide' });
    expect(all.text).toBe(opening);
    expect(all.text).toContain('A mixing pass, in order');
    const master = await call(api, 'measure', { what: 'guide', topic: 'master' });
    expect(master.text).toBe(guide('master'));
    expect(master.text).toContain('Mixing and mastering: master.');
    expect(master.text).toContain('peak to loudness ratio');
    expect(api.calls.filter((c) => c.method === 'song')).toEqual([]);
  });
});

describe('streaming services', () => {
  const spotify = STREAMING.find((s) => s.name === 'Spotify');
  const youtube = STREAMING.find((s) => s.name === 'YouTube');

  it('turns louder songs down, and raises quieter ones only until their true peak reaches -1 dBTP', () => {
    if (!spotify || !youtube) throw new Error('no table');
    expect(streamingGain(spotify, -9, -0.5)).toBeCloseTo(-5);
    // Spotify's own example: -20 LUFS with peaks at -5 dBFS is raised to -16, not -14
    expect(streamingGain(spotify, -20, -5)).toBeCloseTo(4);
    expect(streamingGain(spotify, -20, -12)).toBeCloseTo(6);
    expect(streamingGain(youtube, -20, -12)).toBe(0);
    expect(streamingGain(youtube, -10, -1)).toBeCloseTo(-4);
  });

  it('advises -2 dBTP for a master louder than -14 LUFS, -1 otherwise', () => {
    expect(streamingCeiling(-9)).toBe(-2);
    expect(streamingCeiling(-14)).toBe(-1);
    expect(streamingCeiling(-18)).toBe(-1);
  });

  it('says what each service does, and when the true peak leaves no room for lossy encoding', () => {
    const loud = streamingLines(-9.2, -0.6);
    expect(loud[0]).toContain('Spotify (-14, published) turns it down 4.8 dB');
    expect(loud[0]).toContain('Apple Music (Sound Check) (-16, reported) turns it down 6.8 dB');
    expect(loud.join('\n')).toContain('Being louder than -14 LUFS gains nothing there');
    expect(loud.join('\n')).toContain('True peak -0.6 dBTP is over -2 dBTP');
    const quiet = streamingLines(-20, -5, 'its bounces');
    expect(quiet[0]).toContain(
      'Spotify (-14, published) raises its bounces 4.0 dB, 2.0 dB short of the rest because the peaks reach -1 dBTP',
    );
    expect(quiet[0]).toContain('YouTube (-14, reported) leaves its bounces 6.0 dB quieter than most songs there');
    expect(quiet).toHaveLength(1);
    expect(streamingLines(-14.2, -1.5)[0]).toContain('Spotify (-14, published) makes almost no change');
    expect(streamingLines(null, null)).toEqual([]);
  });
});
