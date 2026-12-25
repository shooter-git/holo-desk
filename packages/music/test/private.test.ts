import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileTempo, decodeWav, encodeWav, tickToFrame } from '@holo/engine';
import { newProject, newRegion, newTrack, PPQ, type Project, parseProject } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { demoSong } from '../../../apps/server/src/demo-song.ts';
import { buildMusic, findRoot, isAsBuilt, listSongs, openExperience, readState, songInput } from '../src/build.ts';
import { carriedPrintWhole } from '../src/carried.ts';
import { headCommit, type SongCues, songCues, withLoopPoints } from '../src/cues.ts';
import { SampleCache, sha256 } from '../src/fetch.ts';
import { type ExperienceManifest, manifestFile, readManifest, writeManifest } from '../src/manifest.ts';
import { formatPinnedPacks, pinPack } from '../src/packs.ts';
import { wontPlay } from '../src/playable.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-private-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function toneWav(seconds = 0.5, rate = 44100, hz = 440): Uint8Array {
  const n = Math.round(seconds * rate);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / rate) * Math.exp(-i / rate);
  return encodeWav([x], rate, 'pcm24');
}

/** A song of a tone and a pad, four bars at 120 unless told. */
function song(title: string, bars = 4): Project {
  const p = newProject(title);
  const t = newTrack('Tone', { type: 'sampler', pack: 'tones', name: 'tone' }, '#fff');
  t.regions = [{ ...newRegion(0, PPQ * 4 * bars, ''), notes: [{ t: 0, d: PPQ, p: 69, v: 100 }] }];
  const s = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff');
  s.regions = [{ ...newRegion(0, PPQ * 4 * bars, ''), notes: [{ t: PPQ, d: PPQ * 2, p: 57, v: 80 }] }];
  p.tracks = [t, s];
  return p;
}

/**
 * An experience (a game, say) with its music private: the manifest, the pinned engine's packs and the
 * songs in .holo/, the build going to assets/music, its state kept in .holo/.
 */
function privateExperience(name: string, songs: Record<string, Project>) {
  const root = join(work, name);
  const tone = toneWav();
  const pack = pinPack(
    {
      format: 'holo-pack',
      version: 1,
      id: 'tones',
      name: 'Tones',
      license: 'CC0-1.0',
      credit: '',
      source: { kind: 'local' },
      root: 'samples',
      instruments: [
        {
          name: 'tone',
          release: 0.2,
          attack: 0,
          oneShot: false,
          velocityRange: 12,
          zones: [
            {
              file: 'tone.wav',
              root: 69,
              lo: 0,
              hi: 127,
              lovel: 1,
              hivel: 127,
              gain: 0,
              start: 0,
              end: 0,
              loopStart: 0,
              loopEnd: 0,
              rate: 44100,
              rr: 1,
            },
          ],
        },
      ],
    },
    { 'tone.wav': sha256(tone) },
  );
  const packsText = formatPinnedPacks([pack]);
  mkdirSync(join(root, '.holo/engine'), { recursive: true });
  writeFileSync(join(root, '.holo/engine/packs.json'), packsText);
  const manifest: ExperienceManifest = {
    format: 'holo-creation',
    version: 1,
    id: 'exp_test',
    layout: 'private',
    name,
    title: name,
    sessions: '.holo/sessions',
    engine: {
      version: '0.1.0',
      source: 'e'.repeat(64),
      commit: null,
      date: null,
      node: process.versions.node,
      file: '.holo/engine/holo-music.mjs',
      sha256: '0'.repeat(64),
      packs: '.holo/engine/packs.json',
      packsSha256: sha256(Buffer.from(packsText)),
    },
    build: {
      out: 'assets/music',
      format: 'wav24',
      tail: 1,
      state: '.holo/build-state.json',
      cues: true,
      loopPoints: true,
      readme: true,
    },
  };
  writeManifest(root, manifest);
  mkdirSync(join(root, '.holo/sessions'), { recursive: true });
  for (const [piece, p] of Object.entries(songs))
    writeFileSync(join(root, '.holo/sessions', `${piece}.holo.json`), JSON.stringify(p));
  const cache = new SampleCache(join(work, `${name}-cache`));
  cache.put(sha256(tone), '.wav', tone, 'tone');
  return { root, cache };
}

describe("a private project's music", () => {
  it('keeps its manifest in .holo/, found from the project and from inside .holo/', () => {
    const { root } = privateExperience('salt-flats', {});
    expect(manifestFile(root)).toBe(join(root, '.holo/holo.creation.json'));
    expect(existsSync(join(root, 'holo.creation.json'))).toBe(false);
    expect(findRoot(root)).toBe(root);
    expect(findRoot(join(root, '.holo/sessions'))).toBe(root);
    expect(readManifest(root).layout).toBe('private');
    // two manifests at once is a mistake to say
    writeFileSync(join(root, 'holo.creation.json'), JSON.stringify(readManifest(root)));
    expect(() => readManifest(root)).toThrow(/two manifests/);
    rmSync(join(root, 'holo.creation.json'));
  });

  it('builds into the folder the experience commits: the music and its cues, nothing else', async () => {
    const { root, cache } = privateExperience('tide-pools', { theme: song('Theme'), ending: song('Ending', 2) });
    const exp = openExperience(root);
    expect(exp.state).toBe(join(root, '.holo/build-state.json'));
    const opts = { fetch: { cache }, log: () => undefined };
    const first = await buildMusic(exp, opts);
    expect(first.built.map((b) => b.piece)).toEqual(['ending', 'theme']);
    expect(readdirSync(join(root, 'assets/music')).sort()).toEqual([
      'README.md',
      'ending.cues.json',
      'ending.wav',
      'theme.cues.json',
      'theme.wav',
    ]);
    expect(existsSync(join(root, '.holo/build-state.json'))).toBe(true);
    // 24-bit, as the manifest asks
    const wav = decodeWav(new Uint8Array(readFileSync(join(root, 'assets/music/theme.wav'))));
    expect(wav.channels).toHaveLength(2);
    expect((await buildMusic(exp, opts)).fresh).toEqual(['ending', 'theme']);
    // a song that's gone takes its music and its cues with it, and only those
    writeFileSync(join(root, 'assets/music/theme.wav.import'), 'a game engine’s own file');
    rmSync(join(root, '.holo/sessions/ending.holo.json'));
    expect((await buildMusic(exp, opts)).removed).toEqual(['ending']);
    expect(readdirSync(join(root, 'assets/music')).sort()).toEqual([
      'README.md',
      'theme.cues.json',
      'theme.wav',
      'theme.wav.import',
    ]);
  }, 60_000);

  it('says where the tempo, bars, markers and loop are, as the engine plays them', async () => {
    const p = song('Waltz', 8);
    p.tempo = [
      { tick: 0, bpm: 120 },
      { tick: PPQ * 16, bpm: 90 },
    ];
    p.meter = [
      { tick: 0, num: 4, den: 4 },
      { tick: PPQ * 16, num: 3, den: 4 },
    ];
    p.markers = [
      { id: 'm1', tick: 0, name: 'Intro' },
      { id: 'm2', tick: PPQ * 8, name: 'Theme' },
      { id: 'm3', tick: PPQ * 16, name: 'Waltz' },
    ];
    p.finish = { lufs: -16, ceiling: -1, glue: false, lowcut: 0, tilt: 0 };
    const { root, cache } = privateExperience('waltz', { waltz: p });
    const exp = openExperience(root);
    await buildMusic(exp, { fetch: { cache }, log: () => undefined });
    const cues = JSON.parse(readFileSync(join(root, 'assets/music/waltz.cues.json'), 'utf8')) as SongCues;
    const wav = decodeWav(new Uint8Array(readFileSync(join(root, 'assets/music/waltz.wav'))));
    expect(cues.frames).toBe(wav.channels[0]?.length);
    expect(cues.rate).toBe(48000);
    const seg = compileTempo(parseProject(p), 48000);
    const at = (tick: number) => Math.round(tickToFrame(seg, tick));
    expect(cues.tempo.map((t) => [t.frame, t.bpm])).toEqual([
      [0, 120],
      [at(PPQ * 16), 90],
    ]);
    expect(cues.meter.map((m) => [m.bar, m.num, m.den])).toEqual([
      [1, 4, 4],
      [5, 3, 4],
    ]);
    expect(cues.markers.map((m) => [m.name, m.bar, m.frame, m.endFrame])).toEqual([
      ['Intro', 1, 0, at(PPQ * 8)],
      ['Theme', 3, at(PPQ * 8), at(PPQ * 16)],
      ['Waltz', 5, at(PPQ * 16), at(PPQ * 32)],
    ]);
    // four bars of 4/4 at 120 before it: 8 s
    expect(cues.markers[2]?.at).toBe(8);
    expect(cues.tail).toBe(1);
    expect(cues.finish).toEqual({ lufs: -16, ceiling: -1 });
    expect(cues.from.session).toBe(sha256(readFileSync(join(root, '.holo/sessions/waltz.holo.json'))));
    expect(cues.from.engine.source).toBe('e'.repeat(64));
  }, 60_000);

  it("marks a loop's turn in the WAV, and the file starts at the loop", async () => {
    const p = song('Loop', 4);
    p.loop = { start: PPQ * 4, end: PPQ * 12, tail: 0.5 };
    p.markers = [{ id: 'm1', tick: PPQ * 8, name: 'B' }];
    const { root, cache } = privateExperience('loops', { loop: p });
    const exp = openExperience(root);
    await buildMusic(exp, { fetch: { cache }, log: () => undefined });
    const bytes = new Uint8Array(readFileSync(join(root, 'assets/music/loop.wav')));
    const cues = JSON.parse(readFileSync(join(root, 'assets/music/loop.cues.json'), 'utf8')) as SongCues;
    // two bars at 120: 4 s, then the loop's start again for half a second
    expect(cues.loop).toEqual({ start: 0, end: 192000, frames: 192000, seconds: 4, tail: 0.5 });
    expect(cues.frames).toBe(192000 + 24000);
    expect(cues.markers.map((m) => [m.name, m.frame])).toEqual([['B', 96000]]);
    // the smpl chunk: one forward loop over the turn, forever
    const at = Buffer.from(bytes).indexOf('smpl');
    expect(at).toBeGreaterThan(44);
    const v = new DataView(bytes.buffer, bytes.byteOffset + at);
    expect(v.getUint32(36, true)).toBe(1);
    expect(v.getUint32(52, true)).toBe(0);
    expect(v.getUint32(56, true)).toBe(192000 - 1);
    expect(v.getUint32(64, true)).toBe(0);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)).toBe(bytes.length - 8);
    // the samples are the ones without the chunk
    const plain = withLoopPoints(bytes.slice(0, at), 48000, 0, 0);
    expect(decodeWav(bytes).channels[0]).toEqual(decodeWav(plain).channels[0]);
  }, 60_000);

  it("won't build while the project's own git would take .holo/ in", async () => {
    const { root, cache } = privateExperience('leaky', { theme: song('Theme', 1) });
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    const exp = openExperience(root);
    const opts = { fetch: { cache }, log: () => undefined };
    await expect(buildMusic(exp, opts)).rejects.toThrow(/isn't ignored by this project's git/);
    expect(existsSync(join(root, 'assets/music'))).toBe(false);
    writeFileSync(join(root, '.gitignore'), '/.holo/\n');
    expect((await buildMusic(exp, opts)).built).toHaveLength(1);
    // a file force-added under .holo/ is tracked all the same
    git('add', '-f', '.holo/holo.creation.json');
    await expect(buildMusic(exp, { ...opts, force: true } as never)).rejects.toThrow(/tracked by this project's git/);
  }, 60_000);

  it('plays a pack of your own carried in .holo/packs, never fetching it, and credits it', async () => {
    const p = song('Own', 1);
    p.tracks = [p.tracks[0] as Project['tracks'][number]];
    (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-bells', name: 'bell' };
    const { root } = privateExperience('own-pack', { own: p });
    const tone = toneWav(0.5, 44100, 660);
    mkdirSync(join(root, '.holo/packs/mine-bells/files'), { recursive: true });
    writeFileSync(join(root, '.holo/packs/mine-bells/files/bell.wav'), tone);
    writeFileSync(
      join(root, '.holo/packs/mine-bells/holo-pack.json'),
      JSON.stringify({
        format: 'holo-pack',
        version: 1,
        id: 'mine-bells',
        name: 'My Bells',
        license: 'Your own license',
        credit: 'recorded at home',
        source: { kind: 'imported' },
        instruments: [
          {
            name: 'bell',
            release: 0.2,
            attack: 0,
            oneShot: false,
            velocityRange: 12,
            zones: [
              {
                file: 'bell.wav',
                root: 69,
                lo: 0,
                hi: 127,
                lovel: 1,
                hivel: 127,
                gain: 0,
                start: 0,
                end: 0,
                loopStart: 0,
                loopEnd: 0,
                rate: 44100,
                rr: 1,
              },
            ],
          },
        ],
      }),
    );
    // an empty cache: nothing can be fetched, and nothing need be
    const exp = openExperience(root);
    const built = await buildMusic(exp, {
      fetch: { cache: new SampleCache(join(work, 'own-pack-empty-cache')) },
      log: () => undefined,
    });
    expect(built.built).toHaveLength(1);
    expect(readFileSync(join(root, 'assets/music/README.md'), 'utf8')).toMatch(
      /\*\*My Bells\*\* \(Your own license\): recorded at home/,
    );
    // carried again (its file changed): built again
    expect(
      (
        await buildMusic(exp, {
          fetch: { cache: new SampleCache(join(work, 'own-pack-empty-cache')) },
          log: () => undefined,
        })
      ).fresh,
    ).toEqual(['own']);
    writeFileSync(join(root, '.holo/packs/mine-bells/files/bell.wav'), toneWav(0.6, 44100, 660));
    const again = openExperience(root);
    expect(
      (
        await buildMusic(again, {
          fetch: { cache: new SampleCache(join(work, 'own-pack-empty-cache')) },
          log: () => undefined,
        })
      ).built,
    ).toHaveLength(1);
  }, 60_000);

  it('builds a song again only when what it plays of a carried pack changed, not the rest of the pack', async () => {
    const playing = (name: string) => {
      const p = song(name, 1);
      p.tracks = [p.tracks[0] as Project['tracks'][number]];
      (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'mine-bells', name };
      return p;
    };
    const { root } = privateExperience('shared-pack', { bell: playing('bell'), gong: playing('gong') });
    const folder = join(root, '.holo/packs/mine-bells');
    mkdirSync(join(folder, 'files'), { recursive: true });
    const zone = { root: 69, lo: 0, hi: 127, lovel: 1, hivel: 127, gain: 0, start: 0, end: 0 };
    const instrument = (name: string) => ({
      name,
      release: 0.2,
      attack: 0,
      oneShot: false,
      velocityRange: 12,
      zones: [{ ...zone, file: `${name}.wav`, loopStart: 0, loopEnd: 0, rate: 44100, rr: 1 }],
    });
    const carry = (names: string[]) => {
      const map = { format: 'holo-pack', version: 1, id: 'mine-bells', name: 'My Bells', license: 'Yours', credit: '' };
      const instruments = names.map(instrument);
      writeFileSync(
        join(folder, 'holo-pack.json'),
        JSON.stringify({ ...map, source: { kind: 'imported' }, instruments }),
      );
    };
    for (const [name, hz] of [
      ['bell', 660],
      ['gong', 110],
      ['chime', 990],
    ] as const)
      writeFileSync(join(folder, `files/${name}.wav`), toneWav(0.3, 44100, hz));
    carry(['bell', 'gong']);
    const cache = new SampleCache(join(work, 'shared-pack-cache'));
    const build = () => buildMusic(openExperience(root), { fetch: { cache }, log: () => undefined });
    expect((await build()).built.map((b) => b.piece)).toEqual(['bell', 'gong']);
    // more of the pack, for another song, and its instruments in another order
    carry(['chime', 'gong', 'bell']);
    expect((await build()).fresh).toEqual(['bell', 'gong']);
    // the sample one of them plays
    writeFileSync(join(folder, 'files/gong.wav'), toneWav(0.4, 44100, 120));
    const third = await build();
    expect(third.built.map((b) => b.piece)).toEqual(['gong']);
    expect(third.fresh).toEqual(['bell']);
  }, 60_000);

  it('knows a build an older engine made as the song it still is', async () => {
    const own = song('Own', 1);
    const { root, cache } = privateExperience('older-build', { own });
    mkdirSync(join(root, '.holo/packs/mine-bells/files'), { recursive: true });
    const map = { format: 'holo-pack', version: 1, id: 'mine-bells', name: 'My Bells', instruments: [] };
    writeFileSync(join(root, '.holo/packs/mine-bells/holo-pack.json'), JSON.stringify(map));
    (own.tracks[0] as { articulations: unknown }).articulations = [];
    const exp = openExperience(root);
    await buildMusic(exp, { fetch: { cache }, log: () => undefined });
    const [one] = listSongs(exp);
    if (!one) throw new Error('no song');
    const built = readState(exp.state).songs.own;
    if (!built) throw new Error('not built');
    expect(isAsBuilt(exp, one, built)).toBe(true);
    // as engines up to 0.35 fingerprinted the packs it plays
    const bytes = new Uint8Array(readFileSync(one.file));
    const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
    const older = songInput(exp, bytes, project, join(root, 'none'), built.node, carriedPrintWhole);
    expect(isAsBuilt(exp, one, { ...built, input: older })).toBe(true);
    expect(isAsBuilt(exp, one, { ...built, input: 'f'.repeat(64) })).toBe(false);
    expect(isAsBuilt(exp, one, { ...built, engine: 'f'.repeat(64) })).toBe(false);
    expect(isAsBuilt(exp, one, undefined)).toBe(false);
    // its file isn't the one that was built
    writeFileSync(join(exp.out, built.output), 'something else');
    expect(isAsBuilt(exp, one, built)).toBe(false);
  }, 60_000);

  it("stops on a recording that's still a Git LFS pointer, saying how to bring it", async () => {
    const p = song('Take', 1);
    p.files = [{ id: 'aud_lfs1', name: 'take.wav', seconds: 0.5, rate: 44100, channels: 1 }];
    const audio = newTrack('Take', { type: 'none' }, '#fff');
    audio.kind = 'audio';
    const region = newRegion(0, PPQ * 2, 'take');
    region.audio = { file: 'aud_lfs1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    audio.regions = [region];
    p.tracks.push(audio);
    const { root, cache } = privateExperience('lfs-pointer', { take: p });
    mkdirSync(join(root, '.holo/sessions/take.audio'), { recursive: true });
    writeFileSync(
      join(root, '.holo/sessions/take.audio/aud_lfs1.wav'),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 123456\n`,
    );
    await expect(buildMusic(openExperience(root), { fetch: { cache }, log: () => undefined })).rejects.toThrow(
      /Git LFS pointer.*git lfs pull/,
    );
  }, 60_000);

  it('records the commit its sources were at', () => {
    const dir = join(work, 'repo');
    mkdirSync(join(dir, 'sessions'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    expect(headCommit(join(dir, 'sessions'), dir)).toBeNull();
    writeFileSync(join(dir, 'sessions/a.holo.json'), '{}');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a');
    expect(headCommit(join(dir, 'sessions'), dir)).toBe(git('rev-parse', 'HEAD'));
    git('pack-refs', '--all');
    expect(headCommit(join(dir, 'sessions'), dir)).toBe(git('rev-parse', 'HEAD'));
    // never above the project
    expect(headCommit(join(work, 'elsewhere'), join(work, 'elsewhere'))).toBeNull();
  });

  it('works out the same cues for a song with no markers and no tempo changes', () => {
    const p = parseProject(song('Plain'));
    const cues = songCues('plain', p, {
      rate: 48000,
      tail: 2,
      frames: 1000,
      session: 'x',
      engine: { version: '1', source: 's', commit: null } as never,
      commit: null,
    });
    expect(cues.tempo).toEqual([{ at: 0, frame: 0, bar: 1, beat: 1, bpm: p.tempo[0]?.bpm }]);
    expect(cues.markers).toEqual([]);
    expect(cues.loop).toBeUndefined();
  });
});

describe('what an engine plays differently', () => {
  it('finds nothing to say of a song it wrote itself', () => {
    const demo = demoSong();
    const raw = JSON.parse(JSON.stringify(demo));
    expect(wontPlay(raw, parseProject(raw))).toEqual([]);
    const plain = JSON.parse(JSON.stringify(song('Plain')));
    expect(wontPlay(plain, parseProject(plain))).toEqual([]);
  });

  it('says what a newer HO[LO] wrote that it drops, and plugins and synths it lacks', () => {
    const raw = JSON.parse(JSON.stringify(song('Newer')));
    // (a field no HO[LO] has written yet)
    raw.notYetAField = [{ cc: 74 }];
    raw.tracks[0].glide = 3;
    raw.tracks[1].instrument.preset = 'Future Pad';
    raw.tracks[1].channel.inserts.push({ id: 'fx_1', type: 'time-machine', bypass: false, params: {} });
    const lines = wontPlay(raw, parseProject(raw));
    expect(lines.some((l) => l.includes('notYetAField'))).toBe(true);
    expect(lines.some((l) => l.includes('tracks["Tone"].glide'))).toBe(true);
    expect(lines.some((l) => l.includes('no time-machine plugin'))).toBe(true);
    expect(lines.some((l) => l.includes('no "Future Pad" synth'))).toBe(true);
  });

  it('says when a gradual tempo change has no steps to play it by', () => {
    const raw = JSON.parse(JSON.stringify(song('Rit')));
    raw.tempo = [{ tick: 0, bpm: 120, ramp: PPQ * 8, to: 80 }];
    expect(wontPlay(raw, parseProject(raw)).join('\n')).toMatch(/no steps: it plays at 120 bpm/);
    raw.tempo.push({ tick: PPQ * 4, bpm: 100, gen: true });
    expect(wontPlay(raw, parseProject(raw)).join('\n')).not.toMatch(/no steps/);
  });
});

describe('songs built side by side', () => {
  /** The renderer as a project runs it, from its sources: what it printed, and how it ended. */
  const run = (root: string, cache: SampleCache, ...args: string[]) => {
    const r = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        join(import.meta.dirname, '../src/main.ts'),
        'build',
        '--root',
        root,
        ...args,
      ],
      { encoding: 'utf8', env: { ...process.env, HOLO_MUSIC_CACHE: cache.dir } },
    );
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const songs = () => ({ calm: song('Calm', 2), dawn: song('Dawn', 1), storm: song('Storm', 3), theme: song('Theme') });

  it('are the files, the cues and the record they are one after another', async () => {
    const one = privateExperience('one-by-one', songs());
    const many = privateExperience('side-by-side', songs());
    // (the same songs: their tracks' and notes' ids too)
    cpSync(join(one.root, '.holo/sessions'), join(many.root, '.holo/sessions'), { recursive: true });
    const a = run(one.root, one.cache, '--jobs', '1');
    const b = run(many.root, many.cache, '--jobs', '3');
    expect(a.err).toBe('');
    expect(b.err).toBe('');
    expect(a.out).not.toMatch(/at once/);
    expect(b.out).toMatch(/Building 4 songs, 3 at once/);
    // the report in the songs' order, whichever was through first
    expect([...b.out.matchAll(/^ {2}(\w+)\.wav: /gm)].map((m) => m[1])).toEqual(['calm', 'dawn', 'storm', 'theme']);
    expect(b.out).toMatch(/Built 4 songs into/);
    const files = readdirSync(join(one.root, 'assets/music')).sort();
    expect(readdirSync(join(many.root, 'assets/music')).sort()).toEqual(files);
    expect(files.filter((f) => f.endsWith('.wav'))).toHaveLength(4);
    for (const f of files.filter((f) => f !== 'README.md'))
      expect(readFileSync(join(many.root, 'assets/music', f)), f).toEqual(
        readFileSync(join(one.root, 'assets/music', f)),
      );
    const kept = (root: string) =>
      Object.entries(readState(join(root, '.holo/build-state.json')).songs).map(([piece, { built: _b, ...rest }]) => ({
        piece,
        ...rest,
      }));
    expect(kept(many.root)).toEqual(kept(one.root));
    expect(run(many.root, many.cache, '--jobs', '3').out).toMatch(/Nothing to build: 4 songs/);
  }, 120_000);

  it('keep what was made when one of them fails, and say which', async () => {
    const { root, cache } = privateExperience('one-broken', songs());
    const file = join(root, '.holo/sessions/storm.holo.json');
    const p = JSON.parse(readFileSync(file, 'utf8')) as Project;
    (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: 'nowhere', name: 'thing' };
    writeFileSync(file, JSON.stringify(p));
    // (big, so it's among the first begun)
    writeFileSync(file, `${readFileSync(file, 'utf8')}${' '.repeat(20_000)}`);
    const r = run(root, cache, '--jobs', '2');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/"Storm" can't be built:\n {2}nowhere\/thing/);
    const kept = Object.keys(readState(join(root, '.holo/build-state.json')).songs);
    expect(kept).toHaveLength(1);
    expect(existsSync(join(root, `assets/music/${kept[0]}.wav`))).toBe(true);
    expect(run(root, cache, '--jobs', 'lots').err).toMatch(/--jobs N/);
  }, 120_000);
});
