/**
 * A sung, hummed or played line put in a song as notes (`import` with `as: "notes"`), and read by
 * `analyze_played`: its notes as the host finds them (measure `melody`, given here by a stand-in
 * singer), read as a melody, fitted to the song or setting its tempo, moved into its key, quantized.
 */
import { type MelodyNote, readMelody, type SungNote } from '@holo/score';
import { newAudioTrack, newProject, newTrack, PPQ, type Project, parseNoteName } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { ApiError, type Attachment, type FakeJobApi, fakeJobApi, type MeasureAnswer } from '../src/api.ts';
import { keyMove, lineNotes, melodySong } from '../src/edits/melody.ts';
import { allOps, BAR, call, refused, setup } from './helpers.ts';

/** A note of a written melody: [start, length] in quarter notes, and its pitch. */
type Written = [number, number, string];

function part(text: string, start = 0): Written[] {
  const out: Written[] = [];
  let t = start;
  for (const token of text.split(/\s+/)) {
    if (!token || token === '|') continue;
    const [pitch = 'r', length = '1'] = token.split(':');
    const [a, b] = length.split('/').map(Number);
    const beats = b ? (a as number) / b : (a as number);
    if (pitch !== 'r') out.push([t, beats, pitch]);
    t += beats;
  }
  return out;
}

// a hymn tune in 4/4 from a quarter-note pickup, in C major
const HYMN = part(
  'g4:1 | c5:1 c5:1 e5:1 g5:1 | a5:2 g5:2 | f5:1 f5:1 e5:1 e5:1 | d5:4 | e5:1 e5:1 d5:1 c5:1 | ' +
    'b4:3/2 a4:1/2 g4:2 | a4:1 b4:1 c5:1 d5:1 | c5:3',
);
/** Accents of 4/4 from a pickup a quarter before the bar. */
const accent = (t: number) => {
  const x = (t - 1 + 40) % 4;
  return x === 0 ? 1.6 : x === 2 ? 0.9 : 0.2;
};

/** A stand-in singer: the melody as the host's note detection finds it (seconds), `cents` off, a little early or late. */
function sing(written: Written[], bpm: number, { cents = 0, jitter = 15, seed = 3 } = {}): SungNote[] {
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const beat = 60 / bpm;
  return written.map(([t, d, p]) => {
    const u = 0.02 + random() * 0.03;
    const at = 0.6 + t * beat + ((random() * 2 - 1) * jitter) / 1000;
    return {
      t: at - u,
      d: u + d * beat * 0.9,
      p: parseNoteName(p) + (cents + (random() * 2 - 1) * 8) / 100,
      u,
      db: -18 + accent(t) * 5 + (random() * 2 - 1),
    };
  });
}

const A = 'att_00000000000a';
const WAV: Attachment = { name: 'hum.wav', type: 'audio/wav', size: 400_000, meta: null };
const found = (notes: SungNote[], name = 'hum.wav', heard = ''): MeasureAnswer => ({
  done: true,
  task: 'msr_melody1',
  result: {
    kind: 'melody',
    name,
    seconds: 20,
    notes,
    looks: 'mono',
    quality: { issues: heard ? [{ kind: 'quiet', text: 'very quiet' }] : [], words: heard },
  },
});

/** What the host says of a hum recorded faintly. */
const FAINT = 'Hard to hear: very quiet and noisy.';

/** A fake over `project`, the hymn sung at `bpm` attached as A. */
function humming(project: Project, bpm = 100, more: Parameters<typeof fakeJobApi>[1] = {}): FakeJobApi {
  return fakeJobApi(project, {
    attachments: { [A]: WAV },
    measured: { melody: found(sing(HYMN, bpm)) },
    ...more,
  });
}

/** The song with markers: Intro (bar 1), Verse (bar 3), Chorus (bar 7), Verse (bar 9), an end at bar 17. */
function withSections(): Project {
  const p = setup().project;
  p.markers = [
    { id: 'mrk_intro', tick: 0, name: 'Intro' },
    { id: 'mrk_v1', tick: BAR * 2, name: 'Verse' },
    { id: 'mrk_ch', tick: BAR * 6, name: 'Chorus' },
    { id: 'mrk_v2', tick: BAR * 8, name: 'Verse' },
    { id: 'mrk_end', tick: BAR * 16, name: 'End' },
  ];
  return p;
}

/** The notes the import added: on the new track's region, each [song tick, pitch]. */
function placedNotes(api: FakeJobApi): [number, number][] {
  const region = allOps(api).find((o) => o.op === 'addRegion');
  if (region?.op !== 'addRegion') throw new Error('no region');
  return region.region.notes.map((n) => [region.region.start + n.t, n.p]);
}

const hymnPitches = HYMN.map(([, , p]) => parseNoteName(p));

describe('a sung line as notes, in a song', () => {
  it('goes at a section by name, its first full bar there and its pickup before, at the song’s tempo', async () => {
    const api = humming(withSections());
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: 'Verse 2' });
    expect(api.batches).toHaveLength(1);
    expect(api.calls.find((c) => c.method === 'measure')?.args[0]).toEqual({ what: 'melody', attachment: A });
    // the recording itself isn't brought into the song
    expect(api.calls.some((c) => c.method === 'importAttachment')).toBe(false);
    const ops = allOps(api);
    expect(ops.map((o) => o.op)).toEqual(['addTrack', 'addRegion']);
    expect(ops[0]).toMatchObject({ op: 'addTrack', track: { name: 'Melody', kind: 'instrument' } });
    const notes = placedNotes(api);
    expect(notes.map(([, p]) => p)).toEqual(hymnPitches);
    // its pickup a quarter before bar 9, its beats kept: one quarter each, the song's quarters
    expect(notes[0]?.[0]).toBe(BAR * 8 - PPQ);
    expect(notes[1]?.[0]).toBe(BAR * 8);
    expect(notes[5]?.[0]).toBe(BAR * 9);
    expect(r.text).toContain(
      'Read "hum.wav" as a melody: 24 notes, G4–A5, sung at about 100, 4/4 with a pickup of one quarter, in C major.',
    );
    expect(r.text).toContain("It plays at the song's tempo (120), its beats kept: faster than it was sung.");
    expect(r.text).toContain('The song has no key: kept as sung.');
    expect(r.text).toMatch(
      /On a new track "Melody" \(trk_\w+\): 24 notes, bars 8–16, from bar 9 \("Verse 2"\) with its pickup in bar 8; on the grid\./,
    );
    expect(r.text).toContain('give it a voice that fits with track_set');
    expect(r.progress).toBe('Imported hum.wav as notes on Melody, bars 8–16');
  });

  it('hears the beat the song means: sung slowly, its notes twice as long at the song’s tempo', async () => {
    const api = humming(withSections(), 60);
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    // read at about 120, the song's: each quarter sung at 60 a half note, so it plays as fast as it was sung
    expect(r.text).toMatch(/sung at about 1[12]\d/);
    expect(r.text).not.toContain('than it was sung');
    const notes = placedNotes(api);
    expect(notes[1]?.[0]).toBe(BAR * 8);
    expect(notes[2]?.[0]).toBe(BAR * 8 + PPQ * 2);
  });

  it('names a section that isn’t there, or one named twice without which, and lists them', async () => {
    const api = humming(withSections());
    expect(await refused(api, 'import', { attachment: A, as: 'notes', at: 'Bridge' })).toBe(
      '"Bridge" is neither a position (bar.beat, e.g. "17") nor a section. The sections: "Intro" (bars 1–2), "Verse" (bars 3–6), "Chorus" (bars 7–8), "Verse" (bars 9–16), "End" (bar 17)',
    );
    expect(await refused(api, 'import', { attachment: A, as: 'notes', at: 'Verse' })).toMatch(
      /^2 sections are named "Verse": say which, "Verse 1" … "Verse 2"/,
    );
  });

  it('moves into the song’s key when it was sung in another, and says by how much', async () => {
    const p = withSections();
    p.key = 'A major';
    const api = humming(p);
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches.map((n) => n - 3));
    expect(r.text).toContain(
      "Moved down 3 semitones into the song's key (A major): 100% of it in the key, against 53% as sung. Now E4–F#5.",
    );
  });

  it('stays as sung when it’s in the song’s key, or told not to move, or moves as told', async () => {
    const p = withSections();
    p.key = 'C major';
    let api = humming(p);
    let r = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches);
    expect(r.text).toContain("It's in the song's key (C major) as sung.");

    // in F major's notes all but its two Bs, sung around C: said, not moved
    const f = withSections();
    f.key = 'F major';
    api = humming(f);
    r = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches);
    expect(r.text).toContain(
      `It's in the song's key (F major) as sung. It was sung in C major: "transpose" "5" puts its home note on the song's.`,
    );

    const a = withSections();
    a.key = 'A major';
    api = humming(a);
    r = await call(api, 'import', { attachment: A, as: 'notes', at: '9', transpose: 'none' });
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches);
    api = humming(a);
    r = await call(api, 'import', { attachment: A, as: 'notes', at: '9', transpose: '-12' });
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches.map((n) => n - 12));
    expect(r.text).toContain('Moved down an octave, as asked. Now G3–A4.');
    expect(await refused(humming(a), 'import', { attachment: A, as: 'notes', transpose: 'up' })).toMatch(
      /^"transpose" is "key", "none", or whole semitones from -24 to 24/,
    );
  });

  it('places each note as far onto the grid as the quantize strength says', async () => {
    const reading = readMelody(sing(HYMN, 100, { jitter: 40 }), { bpm: 120, meter: '4/4' });
    const at = (q: number) => lineNotes(reading.line, q, 0).map((n) => n.t);
    const grid = at(100);
    const sung = at(0);
    const half = at(50);
    expect(grid.every((t) => t % (PPQ / 4) === 0)).toBe(true);
    expect(sung).not.toEqual(grid);
    expect(sung.some((t) => t % (PPQ / 4) !== 0)).toBe(true);
    half.forEach((t, i) => {
      expect(Math.abs(t - ((grid[i] as number) + (sung[i] as number)) / 2)).toBeLessThanOrEqual(1);
    });

    const api = humming(withSections());
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9', quantize: 0 });
    expect(r.text).toContain('; as sung (not quantized).');
    expect(placedNotes(api).some(([t]) => t % (PPQ / 4) !== 0)).toBe(true);
    expect(
      (await call(humming(withSections()), 'import', { attachment: A, as: 'notes', quantize: 40 })).text,
    ).toContain('; 40% of the way onto the grid.');
  });

  it('goes onto an instrument track named, never an audio track', async () => {
    const api = humming(withSections());
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9', track: 'Bass' });
    expect(allOps(api).map((o) => o.op)).toEqual(['addRegion']);
    expect(allOps(api)[0]).toMatchObject({ track: 'trk_bass' });
    expect(r.text).toContain('On "Bass": 24 notes');
    expect(r.text).not.toContain('give it a voice');
    const p = withSections();
    p.tracks.push({ ...newAudioTrack('Vocal'), id: 'trk_vocal' });
    expect(await refused(humming(p), 'import', { attachment: A, as: 'notes', track: 'Vocal' })).toMatch(
      /^"Vocal" is an audio track: a melody's notes go on an instrument track/,
    );
  });

  it('says when those bars play more than once', async () => {
    const p = withSections();
    p.form = [
      { tick: BAR * 8, k: 'start' },
      { tick: BAR * 12, k: 'end' },
    ];
    const r = await call(humming(p), 'import', { attachment: A, as: 'notes', at: '9' });
    expect(r.text).toContain("Some of those bars play twice (the song's repeats): the melody plays each time through.");
  });

  it('sets an empty song’s tempo, meter, pickup and key from the melody, with tempo adopt', async () => {
    const empty = newProject('New song');
    const api = humming(empty);
    const r = await call(api, 'import', { attachment: A, as: 'notes', tempo: 'adopt' });
    const [set, ...rest] = allOps(api);
    expect(set?.op).toBe('setProject');
    if (set?.op !== 'setProject') throw new Error('no setProject');
    const bpm = set.patch.tempo?.[0]?.bpm ?? 0;
    expect(bpm).toBeGreaterThanOrEqual(97);
    expect(bpm).toBeLessThanOrEqual(103);
    expect(set.patch.tempo).toHaveLength(1);
    expect(set.patch.meter).toEqual([{ tick: 0, num: 4, den: 4, pickup: PPQ }]);
    expect(set.patch.key).toBe('C major');
    expect(rest.map((o) => o.op)).toEqual(['addTrack', 'addRegion']);
    // bar 1 a full bar after the pickup bar (bar 0): the pickup at its end
    const notes = placedNotes(api);
    expect(notes[0]?.[0]).toBe(BAR - PPQ);
    expect(notes[1]?.[0]).toBe(BAR);
    expect(r.text).toContain(
      `The song takes it from the melody, for the whole song: tempo ${bpm}, 4/4 with a pickup of one quarter (bar 0), C major.`,
    );
    expect(r.text).toMatch(/bars 0–8, from bar 1 with its pickup in bar 0; on the grid\./);
    // (it isn't moved: the song's key is the melody's now)
    expect(r.text).not.toContain('Moved');
  });

  it('sets an empty song’s key where the melody is moved to', async () => {
    const api = humming(newProject('New song'));
    const r = await call(api, 'import', { attachment: A, as: 'notes', tempo: 'adopt', transpose: '2' });
    const set = allOps(api)[0];
    if (set?.op !== 'setProject') throw new Error('no setProject');
    expect(set.patch.key).toBe('D major');
    expect(placedNotes(api).map(([, n]) => n)).toEqual(hymnPitches.map((n) => n + 2));
    expect(r.text).toContain('Moved up 2 semitones, as asked.');
    const flat = humming(newProject('New song'));
    await call(flat, 'import', { attachment: A, as: 'notes', tempo: 'adopt', transpose: '1' });
    const one = allOps(flat)[0];
    expect(one?.op === 'setProject' && one.patch.key).toBe('Db major');
  });

  it('gives way to the melody’s tempo while it runs, in a song with music already', async () => {
    const api = humming(withSections());
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9', tempo: 'adopt' });
    const tempo = allOps(api).find((o) => o.op === 'setProject');
    if (tempo?.op !== 'setProject') throw new Error('no tempo');
    expect(tempo.patch.tempo?.find((t) => t.tick === BAR * 7)?.bpm).toBeGreaterThanOrEqual(97);
    expect(tempo.patch.meter).toBeUndefined();
    expect(r.text).toMatch(/The song's tempo gives way to the melody's (9[7-9]|10[0-3]) while it runs\./);
  });

  it('says how far the finding of its notes has got, and the same call again carries on', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: {
        melody: [
          { done: false, task: 'msr_melody1', progress: 0.4, eta: 3, stage: 'Finding the notes in hum.wav' },
          found(sing(HYMN, 100)),
        ],
      },
    });
    const first = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(first.text).toBe(
      'Still finding the notes in hum.wav: 40% done (Finding the notes in hum.wav). Call import again with the same arguments: it carries on (each call waits up to 40 s). Meanwhile, tell the user if it is long.',
    );
    expect(api.batches).toHaveLength(0);
    await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(api.batches).toHaveLength(1);
  });

  it('has an MP3 made WAV by the studio first, then finds its notes in that', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: { name: 'hum.m4a', type: 'audio/mp4', size: 90_000, meta: null } },
      imports: {
        [A]: {
          done: true,
          kind: 'audio',
          how: 'studio',
          file: { id: 'aud_hum0000001', name: 'hum.m4a', seconds: 20, rate: 48000, channels: 1 },
        },
      },
      measured: { melody: found(sing(HYMN, 100), 'hum.m4a') },
    });
    await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(api.calls.find((c) => c.method === 'measure')?.args[0]).toEqual({ what: 'melody', audio: 'aud_hum0000001' });
    // the WAV is kept as one of the song's files, not put in it
    expect(allOps(api).map((o) => o.op)).toEqual(['addTrack', 'addRegion']);
  });

  it('carries on with a recording heard poorly, and has the reply say what was wrong and offer a retake', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: { melody: found(sing(HYMN, 100), 'hum.wav', FAINT) },
    });
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: 'Verse 2' });
    // it went in all the same
    expect(allOps(api).map((o) => o.op)).toEqual(['addTrack', 'addRegion']);
    const lines = r.text.split('\n');
    expect(lines[0]).toMatch(/^Read "hum.wav" as a melody/);
    expect(lines[1]).toBe(
      "Hard to hear: very quiet and noisy. So its notes may not be all that was sung: carry on with them, and say in your reply, in a sentence, what was wrong with the recording and that they can record it again (closer to the microphone, somewhere quieter, a phone's or computer's own microphone rather than a headset's) if it isn't what they meant.",
    );
    // heard clearly, nothing's said
    expect((await call(humming(withSections()), 'import', { attachment: A, as: 'notes' })).text).not.toContain(
      'Hard to hear',
    );
  });

  it('refuses a recording with no notes in it, and one the host can’t read, in plain words', async () => {
    const quiet = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: { melody: found([{ t: 0.5, d: 0.3, p: null }]) },
    });
    expect(await refused(quiet, 'import', { attachment: A, as: 'notes' })).toMatch(
      /^No notes were found in hum.wav: a melody is read from one voice or instrument at a time/,
    );
    // why, when it was heard poorly
    const faint = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: { melody: found([{ t: 0.5, d: 0.3, p: null }], 'hum.wav', FAINT) },
    });
    expect(await refused(faint, 'import', { attachment: A, as: 'notes' })).toMatch(
      /clearly\. Hard to hear: very quiet and noisy\.$/,
    );
    const broken = fakeJobApi(withSections(), { attachments: { [A]: WAV } });
    broken.measure = async () => {
      throw new ApiError(422, 'The measurement failed: Only WAV, FLAC and AIFF recordings are measured here');
    };
    expect(await refused(broken, 'import', { attachment: A, as: 'notes' })).toBe(
      "hum.wav couldn't be read as notes: Only WAV, FLAC and AIFF recordings are measured here",
    );
  });

  it('brings a MIDI file in as it always does, whatever "as" says', async () => {
    const song = newProject('tune');
    const t = newTrack('Tune', { type: 'synth', preset: 'Soft Keys' });
    t.regions = [
      {
        id: 'rgn_t',
        name: 'Tune',
        start: 0,
        length: BAR,
        muted: false,
        notes: [{ t: 0, d: PPQ, p: 60, v: 90 }],
        cc: {},
      },
    ];
    song.tracks = [t];
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: { name: 'tune.mid', type: 'audio/midi', size: 200, meta: null } },
      imports: { [A]: { done: true, kind: 'notes', format: 'midi', name: 'tune.mid', song, warnings: [] } },
    });
    const r = await call(api, 'import', { attachment: A, as: 'notes', at: '9' });
    expect(r.text).toContain('Imported "tune.mid" (MIDI) at 9');
    expect(api.calls.some((c) => c.method === 'measure')).toBe(false);
  });

  it('says a recording put in as audio takes no quantize or transpose', async () => {
    const api = setup({
      attachments: { [A]: WAV },
      imports: {
        [A]: {
          done: true,
          kind: 'audio',
          how: 'copied',
          file: { id: 'aud_take000001', name: 'hum.wav', seconds: 4, rate: 48000, channels: 1 },
        },
      },
    });
    const r = await call(api, 'import', { attachment: A, at: '5', quantize: 50 });
    expect(r.text).toContain('"quantize" and "transpose" for "as": "notes"');
  });
});

describe('reading a recording the user attached', () => {
  it('reads it on the host, the singer’s tuning taken out, and says so', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: { melody: found(sing(HYMN, 100, { cents: -35 })) },
    });
    const r = await call(api, 'analyze_played', { attachment: A });
    expect(r.text).toContain('Heard 24 notes');
    expect(r.text).toContain('4/4');
    expect(r.text).toContain('C major');
    expect(r.text).toMatch(/Sung 3\d cents flat: taken out before each pitch was rounded\./);
    // a quarter-tone flat would round half the notes down a semitone: here every one is as written
    expect(r.text).toContain('g4');
    expect(r.text).not.toContain('Hard to hear');
  });

  it('says what was heard poorly in it, for the reply to pass on', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: { [A]: WAV },
      measured: { melody: found(sing(HYMN, 100), 'hum.wav', FAINT) },
    });
    const r = await call(api, 'analyze_played', { attachment: A });
    expect(r.text).toContain('Heard 24 notes');
    expect(r.text).toContain(`${FAINT} So its notes may not be all that was sung`);
  });

  it('falls back on what the studio heard where the host can’t read it', async () => {
    const api = fakeJobApi(withSections(), {
      attachments: {
        [A]: {
          name: 'hum.mp3',
          type: 'audio/mpeg',
          size: 1000,
          meta: { notes: sing(HYMN, 100).map((n) => [n.t, n.d, Math.round(n.p ?? 0), 90]) },
        },
      },
    });
    const r = await call(api, 'analyze_played', { attachment: A });
    expect(api.calls.some((c) => c.method === 'measure')).toBe(false);
    expect(r.text).toContain('Heard 24 notes');
  });
});

describe('melody edits', () => {
  const line = (pitches: number[]): Pick<MelodyNote, 'pitch' | 'durationTicks'>[] =>
    pitches.map((pitch) => ({ pitch, durationTicks: PPQ }));
  const C = { key: 'C major', fifths: 0, mode: 'major' as const, score: 0.85 };
  const D = { key: 'D major', fifths: 2, mode: 'major' as const, score: 0.85 };

  it('moves a line by the interval between its key and the song’s, or not at all when it fits', () => {
    // D major into F major: up a minor third
    expect(keyMove(line([62, 64, 66, 67, 69, 71, 73, 74]), -1, D)).toMatchObject({ shift: 3, after: 1 });
    // in C, into C: stays
    expect(keyMove(line([60, 62, 64, 65, 67]), 0, C)).toEqual({ shift: 0, before: 1, after: 1 });
    // a pentatonic tune fits G major as it is
    expect(keyMove(line([62, 64, 66, 69, 71]), 1, null).shift).toBe(0);
    // no clear key: whichever move fits best, the nearer on a tie
    expect(keyMove(line([62, 64, 66, 67, 69, 71, 73]), -1, null).shift).toBe(3);
  });

  it('writes a reading as a song of one track, its pickup in bar 0, each note ending by the next', () => {
    const reading = readMelody(sing(HYMN, 100), {});
    const song = melodySong(reading, { strength: 100, shift: 0, name: 'Tune', bpm: 120, meter: { num: 4, den: 4 } });
    expect(song.meter).toEqual([{ tick: 0, num: 4, den: 4, pickup: PPQ }]);
    expect(song.tempo).toEqual([{ tick: 0, bpm: reading.tempo?.quarterBpm }]);
    expect(song.tracks).toHaveLength(1);
    const notes = song.tracks[0]?.regions[0]?.notes ?? [];
    expect(notes).toHaveLength(24);
    expect(notes[0]?.t).toBe(BAR - PPQ);
    notes.forEach((n, i) => {
      const next = notes[i + 1];
      if (next) expect(n.t + n.d).toBeLessThanOrEqual(next.t);
    });
    expect(song.tracks[0]?.regions[0]?.length).toBe(BAR * 9);
  });
});
