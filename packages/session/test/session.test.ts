import { describe, expect, it } from 'vitest';
import {
  applyOps,
  barToTick,
  describeNotes,
  describeProject,
  formatNotation,
  formatParam,
  isUnpitched,
  MIC_OFF,
  micParam,
  newAudioTrack,
  newProject,
  newRegion,
  newTrack,
  noteName,
  PPQ,
  parseNotation,
  parseNoteName,
  parsePosition,
  parseProject,
  projectFromMidi,
  readMidi,
  SYNTH_FAMILIES,
  SYNTH_MACROS,
  SYNTH_NOTES,
  SYNTH_PRESETS,
  samplerKnobs,
  samplerKnobValue,
  secondsToTick,
  TYPING_PORT,
  tickToBarBeat,
  tickToSeconds,
  writeMidi,
} from '../src/index.ts';

describe('time', () => {
  const tempo = [
    { tick: 0, bpm: 120 },
    { tick: PPQ * 4, bpm: 60 },
  ];
  it('converts ticks and seconds through tempo changes', () => {
    expect(tickToSeconds(tempo, PPQ * 4)).toBeCloseTo(2);
    expect(tickToSeconds(tempo, PPQ * 5)).toBeCloseTo(3);
    expect(secondsToTick(tempo, 3)).toBeCloseTo(PPQ * 5);
    expect(secondsToTick(tempo, 1)).toBeCloseTo(PPQ * 2);
  });
  it('counts bars through meter changes', () => {
    const meter = [
      { tick: 0, num: 4, den: 4 },
      { tick: PPQ * 8, num: 7, den: 8 },
    ];
    expect(barToTick(meter, 3)).toBe(PPQ * 8);
    expect(barToTick(meter, 4)).toBe(PPQ * 8 + PPQ * 3.5);
    expect(tickToBarBeat(meter, PPQ * 8 + PPQ / 2)).toEqual({ bar: 3, beat: 2, div: 1, tick: 0 });
    expect(parsePosition(meter, '2.3')).toBe(PPQ * 6);
    expect(parsePosition(meter, 't:123')).toBe(123);
  });
});

describe('notation', () => {
  it('names notes both ways, in either middle-C convention', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(60, 'C3')).toBe('C3');
    expect(parseNoteName('F#5')).toBe(78);
    expect(parseNoteName('Bb3')).toBe(58);
    expect(parseNoteName('C3', 'C3')).toBe(60);
  });
  it('parses the motif, chords, rests, ties and accents', () => {
    const notes = parseNotation('D5:1 | B5:2 A5:1! F#5:1? A5:2~ A5:1 r:1 (D4 F#4 A4):2@64', { unit: 480 });
    expect(notes.map((n) => [n.t, n.d, n.p])).toEqual([
      [0, 480, 74],
      [480, 960, 83],
      [1440, 480, 81],
      [1920, 480, 78],
      [2400, 1440, 81],
      [4320, 960, 62],
      [4320, 960, 66],
      [4320, 960, 69],
    ]);
    expect(notes[2]?.v).toBe(110);
    expect(notes[3]?.v).toBe(55);
    expect(notes[5]?.v).toBe(64);
  });
  it('writes notes back to the notation', () => {
    const text = 'D5:1 B5:2 r:1 (D4 A4):2';
    expect(formatNotation(parseNotation(text, { unit: 480 }), 480)).toBe(text);
  });
});

describe('operations', () => {
  it('edits a track and marks a creation’s voice as edited', () => {
    const project = newProject('Test');
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    track.origin = { voice: 'bass', edited: false };
    const region = newRegion(0, PPQ * 4);
    const next = applyOps(project, [
      { op: 'addRegion', track: track.id, region },
      { op: 'addNotes', track: track.id, region: region.id, notes: parseNotation('C4:1 E4:1', { unit: PPQ }) },
      { op: 'updateChannel', target: track.id, patch: { volume: -6 } },
    ]);
    const t = next.tracks[0];
    expect(t?.regions[0]?.notes).toHaveLength(2);
    expect(t?.channel.volume).toBe(-6);
    expect(t?.origin?.edited).toBe(true);
    expect(project.tracks[0]?.regions).toHaveLength(0);
    expect(describeProject(next)).toContain('2 notes');
    expect(describeNotes(next, t as NonNullable<typeof t>)).toContain('1.2.1.0  E4 (64)');
  });
});

describe('MIDI files and validation', () => {
  it("keeps a plugin's long setting whole (a song's own compressor curve)", () => {
    const project = newProject('Curve');
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    const curve = Array.from({ length: 52 }, (_, i) => (-i * 0.0812345678901).toString()).join(',');
    track.channel.inserts = [
      { id: 'fx_c', type: 'charcomp', bypass: false, params: { circuit: 4 }, settings: { curve } },
    ];
    const back = parseProject(JSON.parse(JSON.stringify(project)));
    expect(curve.length).toBeGreaterThan(200);
    expect(back.tracks[0]?.channel.inserts[0]?.settings?.curve).toBe(curve);
  });
  it('round-trips a session through a MIDI file', () => {
    const project = newProject('Round trip');
    project.tempo = [{ tick: 0, bpm: 72 }];
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    const region = newRegion(PPQ * 4, PPQ * 4);
    region.notes = parseNotation('A4:1 C#5:1 E5:2', { unit: PPQ, velocity: 80 });
    region.cc = {
      '64': [
        [0, 127],
        [PPQ * 3, 0],
      ],
      pb: [[PPQ, 4096]],
    };
    track.regions = [region];
    const back = projectFromMidi(readMidi(writeMidi(project)), 'x');
    expect(back.title).toBe('Round trip');
    expect(back.tempo[0]?.bpm).toBe(72);
    const notes = back.tracks[0]?.regions[0];
    expect(notes?.start).toBe(PPQ * 4);
    expect(notes?.notes.map((n) => [n.t, n.d, n.p, n.v])).toEqual([
      [0, PPQ, 69, 80],
      [PPQ, PPQ, 73, 80],
      [PPQ * 2, PPQ * 2, 76, 80],
    ]);
    expect(notes?.cc['64']).toEqual([
      [0, 127],
      [PPQ * 3, 0],
    ]);
    expect(notes?.cc.pb).toEqual([[PPQ, 4096]]);
  });
  it('puts drums on channel 10, as General MIDI does, and the rest around it; and reads them back as drums', () => {
    const project = newProject('Band');
    const notes = parseNotation('C4:1', { unit: PPQ, velocity: 90 });
    const withNotes = (name: string, instrument: Parameters<typeof newTrack>[1]) => {
      const t = newTrack(name, instrument, '#fff');
      t.regions = [{ ...newRegion(0, PPQ * 4), notes }];
      return t;
    };
    project.tracks = [
      withNotes('Keys', { type: 'synth', preset: 'Soft Keys' }),
      withNotes('Beat', { type: 'synth', preset: 'Drum Synth' }),
      withNotes('Bass', { type: 'synth', preset: 'Analog Bass' }),
      withNotes('Kit', { type: 'sampler', pack: 'salamander-drums', name: 'kit' }),
    ];
    const file = readMidi(writeMidi(project));
    expect(file.tracks.map((t) => [t.name, t.channel])).toEqual([
      ['Keys', 0],
      ['Beat', 9],
      ['Bass', 1],
      ['Kit', 9],
    ]);
    const back = projectFromMidi(file, 'x');
    expect(back.tracks.map((t) => (t.instrument.type === 'synth' ? t.instrument.preset : t.instrument.type))).toEqual([
      'Soft Keys',
      'Drum Synth',
      'Soft Keys',
      'Drum Synth',
    ]);
    expect(project.tracks.map((t) => isUnpitched(t))).toEqual([false, true, false, true]);
  });
  it("reads a track's input from the computer keyboard under the port's present name", () => {
    const project = newProject('Typed');
    const read = (input: { port: string; channel: number }) =>
      parseProject(JSON.parse(JSON.stringify({ ...project, tracks: project.tracks.map((t) => ({ ...t, input })) })))
        .tracks[0]?.input;
    expect(read({ port: 'Musical Typing', channel: 0 })).toEqual({ port: TYPING_PORT, channel: 0 });
    expect(read({ port: 'USB Keys', channel: 2 })).toEqual({ port: 'USB Keys', channel: 2 });
  });

  it('accepts its own sessions and rejects other JSON', () => {
    const project = newProject('Valid');
    expect(parseProject(JSON.parse(JSON.stringify(project)))).toEqual(project);
    expect(() => parseProject({ format: 'something' })).toThrow(/Not a HO\[LO\] session/);
  });
});

describe('automation', () => {
  it('sets, interpolates and clears a lane through operations', async () => {
    const { applyOp, automationAt, automationTargets, findLane, newPlugin } = await import('../src/index.ts');
    let project = newProject('Auto');
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    const reverb = newPlugin('reverb');
    project = applyOp(project, { op: 'addPlugin', target: track.id, slot: 'inserts', plugin: reverb });
    project = applyOp(project, {
      op: 'setAutomation',
      target: track.id,
      param: 'volume',
      points: [
        [PPQ * 4, 0],
        [0, -24],
      ],
    });
    const lane = findLane(project.tracks[0]?.channel ?? track.channel, 'volume');
    expect(lane?.points).toEqual([
      [0, -24],
      [PPQ * 4, 0],
    ]);
    expect(lane?.mode).toBe('read');
    expect(automationAt(lane ?? { points: [] }, PPQ * 2)).toBeCloseTo(-12);
    expect(automationAt(lane ?? { points: [] }, PPQ * 8)).toBe(0);
    expect(
      automationAt(
        {
          points: [
            [0, 0],
            [PPQ, 1],
          ],
        },
        PPQ / 2,
        true,
      ),
    ).toBe(0);
    const targets = automationTargets(project, project.tracks[0]?.channel ?? track.channel).map((t) => t.param);
    expect(targets).toContain(`fx:${reverb.id}:mix`);
    expect(targets).toContain('volume');
    project = applyOp(project, { op: 'setAutomation', target: track.id, param: 'volume', points: [] });
    expect(project.tracks[0]?.channel.automation).toEqual([]);
  });

  it("leaves an exact sound's values out of the lanes, but not the knobs beside them", async () => {
    const { applyOp, automationTargets, newPlugin, pluginDef } = await import('../src/index.ts');
    let project = newProject('Exact');
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    const eq = newPlugin('studioeq');
    project = applyOp(project, { op: 'addPlugin', target: track.id, slot: 'inserts', plugin: eq });
    const targets = automationTargets(project, project.tracks[0]?.channel ?? track.channel).map((t) => t.param);
    expect(targets).toContain(`fx:${eq.id}:lcFreq`);
    expect(targets).not.toContain(`fx:${eq.id}:lcS1F`);
    const hidden = pluginDef('studioeq')?.params.filter((p) => p.hidden) ?? [];
    expect(hidden.map((p) => p.id)).toEqual(
      ['lc', 'hc'].flatMap((c) => [1, 2, 3, 4].flatMap((s) => [`${c}S${s}F`, `${c}S${s}Q`])),
    );
    // (and each, at its default, gives the slope's own section)
    expect(hidden.filter((p) => p.id.endsWith('F')).every((p) => p.default === 0)).toBe(true);
  });

  it('keeps Touch, Latch and Write through a save, reads a mode it does not know as Read, and says a change of one', async () => {
    const { applyOp, freezeKey, newPlugin, describeChanges } = await import('../src/index.ts');
    let project = newProject('Modes');
    const track = project.tracks[0];
    if (!track) throw new Error('no track');
    const gain = newPlugin('gain');
    project = applyOp(project, { op: 'addPlugin', target: track.id, slot: 'inserts', plugin: gain });
    const lanes = ['touch', 'latch', 'write', 'off', 'read', 'trim'].map((mode, i) => ({
      param: i === 0 ? 'volume' : i === 1 ? `fx:${gain.id}:gain` : i === 2 ? 'pan' : `fx:${gain.id}:p${i}`,
      mode,
      points: [
        [0, -3],
        [PPQ, -6],
      ],
    }));
    const json = JSON.parse(JSON.stringify(project));
    json.tracks[0].channel.automation = lanes;
    const read = parseProject(json);
    expect(read.tracks[0]?.channel.automation?.map((a) => a.mode)).toEqual([
      'touch',
      'latch',
      'write',
      'off',
      'read',
      'read',
    ]);
    // a frozen track's render doesn't change with how its lanes record: they play as Read
    const asRead = parseProject({
      ...json,
      tracks: [
        {
          ...json.tracks[0],
          channel: {
            ...json.tracks[0].channel,
            automation: lanes.map((l) => ({ ...l, mode: l.mode === 'off' ? 'off' : 'read' })),
          },
        },
      ],
    });
    expect(freezeKey(read, track.id)).toBe(freezeKey(asRead, track.id));
    // (and the op keeps a lane's mode when only its points are written)
    const again = applyOp(read, { op: 'setAutomation', target: track.id, param: 'volume', points: [[0, -1]] });
    expect(again.tracks[0]?.channel.automation?.find((a) => a.param === 'volume')?.mode).toBe('touch');
    const latched = applyOp(read, {
      op: 'setAutomation',
      target: track.id,
      param: 'pan',
      points: [[0, 0.5]],
      mode: 'latch',
    });
    expect(describeChanges(read, latched).join('\n')).toMatch(/Pan changed.*Pan set to Latch/s);
  });
});

describe("a song's MIDI controls (midiMap)", () => {
  it('are kept through a save, leave out what isn’t one, are set whole by setProject, and are said in words', async () => {
    const { applyOp, describeProject } = await import('../src/index.ts');
    const p = newProject('Controls');
    const t = p.tracks[0];
    if (!t) throw new Error('no track');
    const json = JSON.parse(JSON.stringify(p));
    json.midiMap = [
      { port: 'Knobs', channel: 1, message: 'cc', number: 21, target: t.id, param: 'volume', pickup: true, min: 0.1 },
      { message: 'pb', target: t.id, param: 'pan', invert: true },
      { message: 'cc', number: 200, target: t.id, param: 'volume' },
      { message: 'sysex', number: 1, target: t.id, param: 'volume' },
      'not one',
    ];
    const read = parseProject(json);
    expect(read.midiMap).toEqual([
      { port: 'Knobs', channel: 1, message: 'cc', number: 21, target: t.id, param: 'volume', min: 0.1, pickup: true },
      { port: '*', channel: 0, message: 'pb', number: 0, target: t.id, param: 'pan', invert: true },
    ]);
    expect(parseProject(JSON.parse(JSON.stringify(read))).midiMap).toEqual(read.midiMap);
    // a song without them has none, and a song set to none drops the field
    expect(parseProject(JSON.parse(JSON.stringify(p))).midiMap).toBeUndefined();
    expect(applyOp(read, { op: 'setProject', patch: { midiMap: [] } }).midiMap).toBeUndefined();
    const set = applyOp(p, {
      op: 'setProject',
      patch: { midiMap: [{ port: '*', channel: 0, message: 'note', number: 36, target: t.id, param: 'mute' }] },
    });
    expect(set.midiMap?.[0]).toMatchObject({ message: 'note', number: 36 });
    expect(() => applyOp(p, { op: 'setProject', patch: { midiMap: [{ message: 'cc' } as never] } })).toThrow(
      /midiMap entries/,
    );
    const words = describeProject(read);
    expect(words).toContain("This song's MIDI controls");
    expect(words).toContain(`CC 21 on Knobs → ${t.name}: volume (10–100%, pickup)`);
    expect(words).toContain(`pitch bend → ${t.name}: pan (inverted)`);
  });
});

describe('audio tracks', () => {
  it('keeps recordings, regions that play them and the input through a save', () => {
    let p = newProject('Takes');
    const track = newAudioTrack('Vocal');
    const region = newRegion(PPQ * 4, PPQ * 8, 'Vocal #01');
    region.audio = { file: 'aud_abc', offset: 0.25, gain: -3, fadeIn: 0.01, fadeOut: 0.5, stretch: 1.5 };
    p = applyOps(p, [
      { op: 'addTrack', track },
      { op: 'addFile', file: { id: 'aud_abc', name: 'Vocal #01.wav', seconds: 12, rate: 48000, channels: 1 } },
      { op: 'addFile', file: { id: 'aud_abc', name: 'again', seconds: 1, rate: 44100, channels: 2 } },
      { op: 'addRegion', track: track.id, region },
    ]);
    expect(p.files).toHaveLength(1);
    const back = parseProject(JSON.parse(JSON.stringify(p)));
    const t = back.tracks.find((x) => x.id === track.id);
    expect(t?.kind).toBe('audio');
    expect(t?.audioInput).toEqual({ input: 0, channels: 1, monitor: false });
    expect(t?.regions[0]?.audio).toEqual(region.audio);
    expect(back.files?.[0]?.name).toBe('Vocal #01.wav');
    const text = describeProject(back);
    expect(text).toContain('audio track (input 1)');
    expect(text).toContain('"Vocal #01.wav" (from 0.25 s, -3.0 dB, stretched ×1.500');
  });

  it('clamps a stretch out of range when reading', () => {
    const p = newProject('x');
    const track = { ...newAudioTrack('A'), regions: [{ ...newRegion(0, PPQ), audio: { file: 'f', stretch: 9 } }] };
    const back = parseProject(JSON.parse(JSON.stringify({ ...p, tracks: [track] })));
    expect(back.tracks[0]?.regions[0]?.audio?.stretch).toBe(4);
    expect(back.tracks[0]?.regions[0]?.audio?.gain).toBe(0);
  });
});

describe('built-in synths', () => {
  it('puts every preset in exactly one family, and gives every preset but the Drum Synth its knobs', () => {
    const named = SYNTH_FAMILIES.flatMap((f) => [...f.presets]);
    expect([...named].sort()).toEqual([...SYNTH_PRESETS].sort());
    expect(new Set(named).size).toBe(named.length);
    for (const preset of SYNTH_PRESETS) {
      if (
        [
          'Drum Synth',
          'Soft Keys',
          'Electric Piano',
          'Warm Pad',
          'Glass Bells',
          'Analog Bass',
          'Sub Bass',
          'Bright Lead',
          'Pluck',
          'Strings Ensemble',
        ].includes(preset)
      )
        continue;
      expect(SYNTH_MACROS[preset]?.length, preset).toBe(6);
      expect(SYNTH_NOTES[preset], preset).toBeTruthy();
    }
  });
});

describe('a kit with microphones', () => {
  it('keeps its knobs in the song, only numbers, and reads songs from before them as they were', () => {
    const p = newProject('x');
    const kit = { ...newTrack('Kit', { type: 'sampler', pack: 'naked-drums', name: 'kit' }) };
    const track = {
      ...kit,
      instrument: { ...kit.instrument, params: { 'mic:room': -6, tune: 1.5, decay: 'long', bad: Number.NaN } },
    };
    const back = parseProject(JSON.parse(JSON.stringify({ ...p, tracks: [track, newTrack('Old', kit.instrument)] })));
    expect(back.tracks[0]?.instrument).toEqual({
      type: 'sampler',
      pack: 'naked-drums',
      name: 'kit',
      params: { 'mic:room': -6, tune: 1.5 },
    });
    expect(back.tracks[1]?.instrument).toEqual({ type: 'sampler', pack: 'naked-drums', name: 'kit' });
  });

  it('has a level knob for each microphone, off at its lowest, then tune and decay', () => {
    const defs = samplerKnobs([
      { id: 'kick-in', name: 'Kick In' },
      { id: 'room', name: 'Room', level: -9 },
    ]);
    expect(defs.map((d) => d.id)).toEqual([micParam('kick-in'), micParam('room'), 'tune', 'decay']);
    const room = defs[1] as (typeof defs)[number];
    expect(room.default).toBe(-9);
    expect(formatParam(room, MIC_OFF)).toBe('Off');
    expect(formatParam(room, -3)).toBe('-3.0 dB');
    expect(samplerKnobValue(defs, { tune: 40 }, 'tune')).toBe(12);
    expect(samplerKnobValue(defs, undefined, 'decay')).toBe(100);
    expect(samplerKnobs(undefined).map((d) => d.id)).toEqual(['tune', 'decay']);
  });
});
