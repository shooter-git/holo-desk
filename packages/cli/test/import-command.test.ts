/**
 * `holo import FILE --as notes` as the terminal runs it: its flags read as the agent's import fields
 * (`toolArgs`), then the agent's own tool (`runTool`), against a studio that answers as HO[LO] would
 * (the agent's fake job API, a hummed line's notes as the host finds them). Synthetic notes only.
 */
import { type FakeJobApi, fakeJobApi, newMemory, type Tool, toolNamed } from '@holo/agent';
import { newProject, PPQ, parseNoteName } from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { TerminalApi } from '../src/terminal-api.ts';
import { runTool, toolArgs, type Wording } from '../src/tool-commands.ts';

const BAR = 4 * PPQ;
const FILE = 'att_0000000f11e5';
// a tune in 4/4 from a quarter-note pickup: [start in quarters, pitch]
const TUNE: [number, string][] = [
  [0, 'g4'],
  [1, 'c5'],
  [2, 'c5'],
  [3, 'e5'],
  [4, 'g5'],
  [5, 'a5'],
  [7, 'g5'],
  [9, 'f5'],
  [10, 'f5'],
  [11, 'e5'],
  [12, 'e5'],
  [13, 'd5'],
];

/** The fake studio, as the terminal's API, the tune hummed at 100 in a 120 song with a second verse at bar 9. */
function terminal(): FakeJobApi & TerminalApi {
  const p = newProject('Song');
  p.markers = [
    { id: 'mrk_v1', tick: 0, name: 'Verse' },
    { id: 'mrk_v2', tick: BAR * 8, name: 'Verse' },
  ];
  const beat = 0.6;
  const api = fakeJobApi(p, {
    attachments: { [FILE]: { name: 'hum.wav', type: 'audio/wav', size: 1000, meta: null } },
    measured: {
      melody: {
        done: true,
        task: 'msr_1',
        result: {
          kind: 'melody',
          name: 'hum.wav',
          seconds: 12,
          looks: 'mono',
          notes: TUNE.map(([t, p], i) => ({
            t: 0.5 + t * beat,
            d: (TUNE[i + 1] ? (TUNE[i + 1]?.[0] as number) - t : 3) * beat * 0.85,
            p: parseNoteName(p) - 0.2,
            db: (t - 1 + 40) % 4 === 0 ? -12 : -18,
          })),
        },
      },
    },
  });
  return Object.assign(api, { changes: [], measured: null, attach: () => FILE });
}

const how: Wording = { command: 'holo import' };
const tool = toolNamed('import') as Tool;

describe('holo import --as notes', () => {
  it('puts a hummed line in the song as notes from flags: at a section, moved an octave down, half quantized', async () => {
    const api = terminal();
    const args = toolArgs(
      tool,
      new Map([
        ['as', 'notes'],
        ['at', 'Verse 2'],
        ['transpose', '-12'],
        ['quantize', '50'],
        ['name', 'Lead vocal'],
      ]),
      how,
    );
    expect(args).toEqual({ as: 'notes', at: 'Verse 2', transpose: '-12', quantize: '50', name: 'Lead vocal' });
    const r = await runTool({ api, middleC: 'C4', memory: newMemory() }, 'import', { ...args, attachment: FILE }, how);
    expect(api.batches).toHaveLength(1);
    const track = api.project.tracks.find((t) => t.name === 'Lead vocal');
    const notes = track?.regions[0]?.notes ?? [];
    expect(notes.map((n) => n.p)).toEqual(TUNE.map(([, p]) => parseNoteName(p) - 12));
    expect(r.text).toContain('Moved down an octave, as asked.');
    expect(r.text).toContain('from bar 9 ("Verse 2") with its pickup in bar 8; 50% of the way onto the grid.');
    // the terminal's words: holo's commands, not the agent's tools
    expect(r.text).not.toContain('track_set');
  });
});
