/**
 * `pnpm packs check [ids…]`: every installed pack played the way an agent plays it, and heard. Each
 * instrument is put on a track by the agent's own tools ("pack/name"), given a few notes it has
 * (a kit's first pads, else a key at the middle of its range), and rendered by the engine from this
 * data folder; each palette sound is added as "pack/Sound name" and played the same way; each impulse
 * response goes into a Convolution Reverb and a Shimmer through the agent's `fx` tool, and must change
 * the sound. What's wrong is said pack by pack: no sound, a sample that isn't a number, or a level
 * that clips by itself.
 *
 * It only reads the data folder (the songs it makes stay in memory), so it can run beside a studio.
 * CI has no samples, so this is for a computer with packs installed: yours, after installing or
 * changing some.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  check,
  type FakeJobApi,
  fakeJobApi,
  newMemory,
  type PackSummary,
  type ToolResult,
  toolNamed,
} from '@holo/agent';
import { renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { newProject, type Project, parseProject } from '@holo/session';

const SR = 48000;
/** Quieter than this over the whole render is no sound. */
const SILENT_RMS = 0.0005;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** A MIDI note as the agent writes it (middle C is C4); a root between keys is taken to the nearest. */
const noteName = (key: number): string => {
  const m = Math.round(key);
  return `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
};

interface Zone {
  lo?: number;
  hi?: number;
  root?: number;
}
interface MapInstrument {
  name: string;
  title: string;
  category: string;
  zones?: Zone[];
  pads?: { key: number }[];
  mics?: unknown;
  performance?: string;
}
interface MapSound {
  name: string;
  category?: string;
  coming?: boolean;
}
interface PackMap {
  id: string;
  name: string;
  instruments?: MapInstrument[];
  sounds?: MapSound[];
  impulses?: { name: string; title?: string }[];
  requires?: string[];
}

export interface PackCheck {
  id: string;
  /** What was played: instruments, sounds, impulse responses. */
  played: number;
  problems: string[];
}

/** The installed packs' maps, as the data folder has them. */
function installedMaps(dataDir: string): PackMap[] {
  const dir = join(dataDir, 'packs');
  if (!existsSync(dir)) return [];
  const maps: PackMap[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name, 'holo-pack.json');
    if (entry.isDirectory() && existsSync(file)) maps.push(JSON.parse(readFileSync(file, 'utf8')) as PackMap);
  }
  return maps.sort((a, b) => a.id.localeCompare(b.id));
}

/** What a kit's first pads, or a pitched instrument's middle key, are as notes. */
function notesFor(m: MapInstrument): string {
  if (m.pads?.length)
    return m.pads
      .slice(0, 4)
      .map((p) => `${noteName(p.key)}:1`)
      .join(' ');
  const roots = (m.zones ?? []).map((z) => z.root ?? z.lo ?? 60).sort((a, b) => a - b);
  return `${noteName(roots[Math.floor(roots.length / 2)] ?? 60)}:2`;
}

interface Heard {
  finite: boolean;
  peak: number;
  rms: number;
}

function heard(channels: Float32Array[]): Heard {
  let finite = true;
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (const c of channels)
    for (const v of c) {
      if (!Number.isFinite(v)) finite = false;
      else {
        peak = Math.max(peak, Math.abs(v));
        sum += v * v;
      }
      n++;
    }
  return { finite, peak, rms: Math.sqrt(sum / Math.max(1, n)) };
}

/** Every installed pack (or those named) played as an agent plays it; what's wrong, pack by pack. */
export async function checkPacks(
  dataDir: string,
  only: string[] = [],
  log: (line: string) => void = () => {},
): Promise<PackCheck[]> {
  const maps = installedMaps(dataDir);
  const listed: PackSummary[] = maps.map((m) => ({
    id: m.id,
    name: m.name,
    instruments: (m.instruments ?? []).map((i) => ({
      name: i.name,
      title: i.title,
      category: i.category,
      ...(i.pads?.length ? { kit: true } : {}),
      ...(i.performance ? { performance: i.performance } : {}),
    })),
    sounds: m.sounds as PackSummary['sounds'],
    impulses: m.impulses,
    requires: m.requires,
  }));
  const source = dataFolderSource(dataDir, 'pack-check');

  const song = (): Project => {
    const p = newProject('Pack check');
    p.tempo = [{ tick: 0, bpm: 120 }];
    p.master.inserts = [];
    p.buses = [];
    p.tracks = [];
    return parseProject(p);
  };
  const use = async (api: FakeJobApi, name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const tool = toolNamed(name);
    if (!tool) throw new Error(`the agent has no tool "${name}"`);
    const checked = check(tool.args, args);
    if (!checked.ok) throw new Error(`${name}: ${checked.errors.join('; ')}`);
    return tool.run({ api, middleC: 'C4', memory: newMemory() }, checked.args);
  };
  const render = async (project: Project) =>
    (
      await renderSession(parseProject(structuredClone(project)), source, {
        sampleRate: SR,
        tail: 0.5,
        finish: false,
      })
    ).channels;
  const verdict = (h: Heard): string | null =>
    !h.finite
      ? "a sample that isn't a number"
      : h.rms < SILENT_RMS
        ? 'no sound'
        : h.peak >= 2
          ? `clips by itself (peak ${h.peak.toFixed(2)})`
          : null;

  const results: PackCheck[] = [];
  for (const m of maps) {
    if (only.length && !only.includes(m.id)) continue;
    const problems: string[] = [];
    let played = 0;
    for (const inst of m.instruments ?? []) {
      const ref = `${m.id}/${inst.name}`;
      try {
        const api = fakeJobApi(song(), { packs: listed });
        await use(api, 'track_add', { name: 'Part', instrument: ref });
        await use(api, 'notes_write', { track: 'Part', at: '1', notes: notesFor(inst) });
        const wrong = verdict(heard(await render(api.project)));
        if (wrong) problems.push(`instrument ${inst.name}: ${wrong}`);
      } catch (err) {
        problems.push(`instrument ${inst.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
      played++;
    }
    for (const s of m.sounds ?? []) {
      if (s.coming) continue;
      try {
        const api = fakeJobApi(song(), { packs: listed });
        await use(api, 'track_add', { name: 'Part', sound: `${m.id}/${s.name}` });
        const notes = s.category === 'Drums' ? 'C2:1 D2:1 F#2:1' : '(C3 E3 G3):2';
        await use(api, 'notes_write', { track: 'Part', at: '1', notes });
        const wrong = verdict(heard(await render(api.project)));
        if (wrong) problems.push(`sound ${s.name}: ${wrong}`);
      } catch (err) {
        problems.push(`sound ${s.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
      played++;
    }
    for (const ir of m.impulses ?? []) {
      for (const type of ['space', 'shimmer']) {
        try {
          const api = fakeJobApi(song(), { packs: listed });
          await use(api, 'track_add', { name: 'Part', instrument: 'synth:Warm Pad' });
          await use(api, 'notes_write', { track: 'Part', at: '1', notes: '(C3 E3 G3):1' });
          const dry = await render(api.project);
          await use(api, 'fx', { action: 'add', target: 'Part', plugin: type, settings: { ir: `${m.id}/${ir.name}` } });
          const wet = await render(api.project);
          const h = heard(wet);
          let moved = 0;
          wet.forEach((c, i) => {
            const d = dry[i] as Float32Array;
            for (let k = 0; k < c.length; k++) moved += Math.abs((c[k] as number) - (d[k] ?? 0));
          });
          const wrong = verdict(h) ?? (moved < 1 ? 'changes nothing' : null);
          if (wrong)
            problems.push(`impulse ${ir.name} in a ${type === 'space' ? 'Convolution Reverb' : 'Shimmer'}: ${wrong}`);
        } catch (err) {
          problems.push(`impulse ${ir.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      played++;
    }
    results.push({ id: m.id, played, problems });
    if (problems.length) {
      log(`✗ ${m.id}`);
      for (const p of problems) log(`    ${p}`);
    } else log(`✓ ${m.id}: ${played} played`);
  }
  return results;
}
