/**
 * What this engine won't play of a song the way a newer HO[LO] would: settings it doesn't read (a
 * newer HO[LO] wrote them; this one drops them as it reads the song), plugins and synths it doesn't
 * have, and gradual tempo changes written without the steps it plays them by. A game's music is built
 * by the engine pinned with it, so the studio, the build and `holo mcp` say so before anyone is
 * surprised by the difference.
 */
import { type Project, pluginDef, SYNTH_PRESETS } from '@holo/session';

/** A value's JSON shape, as a plain object or array (anything else is a leaf). */
type Json = unknown;

const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Lines saying what this engine won't play as written. `raw` is the session file as JSON; `project`
 * what this engine reads from it (`parseProject`). Nothing to say gives [].
 */
export function wontPlay(raw: Json, project: Project): string[] {
  const out: string[] = [];
  const trackName = (i: number) => `"${project.tracks[i]?.name ?? `track ${i + 1}`}"`;

  // settings this engine doesn't read: in the file, gone from what it read
  const dropped = new Set<string>();
  const walk = (a: Json, b: Json, path: string, depth: number) => {
    if (depth > 6) return;
    if (isObj(a)) {
      if (!isObj(b)) return;
      for (const [k, v] of Object.entries(a)) {
        if (v === undefined || v === null) continue;
        if (!(k in b)) dropped.add(`${path}${path ? '.' : ''}${k}`);
        else walk(v, b[k], `${path}${path ? '.' : ''}${k}`, depth + 1);
      }
    } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      // tracks are named, everything else by its place
      for (let i = 0; i < a.length; i++) {
        const here = path === 'tracks' ? `tracks[${trackName(i)}]` : `${path}[${i}]`;
        walk(a[i], b[i], here, depth + 1);
      }
    }
  };
  walk(raw, JSON.parse(JSON.stringify(project)) as Json, '', 0);
  for (const d of [...dropped].sort())
    out.push(`it doesn't read ${d} (written by a newer HO[LO]): it plays without it`);

  // plugins and synths it doesn't have
  const plugins = (where: string, list: readonly { type: string }[]) => {
    for (const p of list)
      if (!pluginDef(p.type)) out.push(`${where}: it has no ${p.type} plugin, so it plays without it`);
  };
  project.tracks.forEach((t, i) => {
    plugins(`track ${trackName(i)}`, t.channel.inserts);
    plugins(`track ${trackName(i)}`, t.midiFx);
    if (t.instrument.type === 'synth' && !(SYNTH_PRESETS as readonly string[]).includes(t.instrument.preset))
      out.push(`track ${trackName(i)}: it has no "${t.instrument.preset}" synth`);
  });
  for (const b of project.buses) plugins(`bus "${b.name}"`, b.channel.inserts);
  plugins('Stereo Out', project.master.inserts);

  // a gradual change without its steps (they're made when it's edited in HO[LO]: one typed into the
  // file by hand has none, and plays as one tempo)
  const tempo = project.tempo;
  for (let i = 0; i < tempo.length; i++) {
    const t = tempo[i];
    if (!t || t.ramp === undefined || t.ramp <= t.tick) continue;
    const end = t.ramp;
    const steps = tempo.some((s) => s.gen && s.tick > t.tick && s.tick <= end);
    if (!steps)
      out.push(
        `the gradual change from tick ${t.tick} to ${end} (${t.bpm} → ${t.to ?? t.bpm} bpm) has no steps: it plays at ${t.bpm} bpm throughout (send it from HO[LO] to make them)`,
      );
  }
  return out;
}
