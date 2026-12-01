/**
 * Where a song names packs: every place (an instrument, an articulation's, a Drum Replacer's kit, a
 * space's response), what the store keeps of them beside each song (db.ts), and the song with them named
 * otherwise (song-file.ts, for the packs a song file brings in under other ids). A pack is found by its
 * id as it is: a song naming `MINE-X` never plays `mine-x`.
 */
import type { Instrument, Project } from '@holo/session';

/**
 * Every place a song names a pack (an instrument, an articulation's, a Drum Replacer's kit, a space's
 * response, played now or not), each with the way to name another: what withPackIds changes, and what
 * packIdsNamed lists.
 */
function packRefs(project: Project): { id: string; set: (id: string) => void }[] {
  const refs: { id: string; set: (id: string) => void }[] = [];
  const instrument = (i: Instrument) => {
    if (i.type === 'sampler' || i.type === 'performance')
      refs.push({
        id: i.pack,
        set: (id) => {
          i.pack = id;
        },
      });
  };
  // "pack/name", as a kit or a response is named: a kit as the engine reads it, trimmed (insertKit); a
  // response as it's written (the engine splits it as it is, as it takes an instrument's pack)
  const named = (s: Record<string, string>, k: string, trimmed: boolean) => {
    const v = trimmed ? (s[k] ?? '').trim() : (s[k] ?? '');
    const at = v.indexOf('/');
    if (at > 0)
      refs.push({
        id: v.slice(0, at),
        set: (id) => {
          s[k] = `${id}${v.slice(at)}`;
        },
      });
  };
  for (const t of project.tracks) {
    instrument(t.instrument);
    for (const a of t.articulations ?? []) instrument(a.instrument);
  }
  for (const c of [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)])
    for (const p of c.inserts ?? []) {
      const s = p.settings;
      if (!s) continue;
      if (p.type === 'replacer' && s.kit) named(s, 'kit', true);
      if (p.type === 'space' || p.type === 'shimmer')
        for (const k of Object.keys(s)) if (/^ir\d*$/.test(k)) named(s, k, false);
    }
  return refs;
}

/** Every pack id a song names, anywhere. */
export function packIdsNamed(project: Project): Set<string> {
  return new Set(packRefs(project).map((r) => r.id));
}

/**
 * What a song's saved text (JSON, as the store writes it) has where it names a pack of this id, every
 * place packRefs knows: an instrument's (a track's, an articulation's) `"pack":"<id>"`, and a Drum
 * Replacer's kit's or a space's response's `"…":"<id>/…"` (any setting so begun is taken for one: a
 * Shimmer's responses are `ir`, `ir1`, `ir2`…).
 */
export const namedInText = (id: string): string[] => {
  const quoted = JSON.stringify(id);
  return [`"pack":${quoted}`, `":${quoted.slice(0, -1)}/`];
};

const PACK_IN_TEXT = /"pack":"((?:[^"\\]|\\.)*)"/g;
const KIT_IN_TEXT = /"kit":"((?:[^"\\/]|\\.)*)\//g;
const RESPONSE_IN_TEXT = /"ir\d*":"((?:[^"\\/]|\\.)*)\//g;

/** A string's text as JSON wrote it (its escapes read), or as it is where it can't be read. */
const unescaped = (raw: string): string => {
  if (!raw.includes('\\')) return raw;
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
};

/**
 * The pack ids a song's saved text names, found in the text (no song read whole): every `"pack":"<id>"`,
 * every kit's and response's `"kit":"<id>/…"`, `"ir…":"<id>/…"` (a kit's as the engine reads it, what's
 * before it trimmed). At least what packRefs finds in the song (more only where something else is so
 * written: a pack that then goes in under another id), and for a stored song that can't be read as one,
 * what it says all the same.
 */
export function packsInText(doc: string): Set<string> {
  const ids = new Set<string>();
  for (const m of doc.matchAll(PACK_IN_TEXT)) ids.add(unescaped(m[1] ?? ''));
  for (const m of doc.matchAll(KIT_IN_TEXT)) {
    const id = unescaped(m[1] ?? '').trimStart();
    if (id) ids.add(id);
  }
  for (const m of doc.matchAll(RESPONSE_IN_TEXT)) ids.add(unescaped(m[1] ?? ''));
  return ids;
}

/** Whether a song's saved text names a pack of this id (what packsInText would find, the fast way first). */
export function namesInText(doc: string, id: string): boolean {
  const [pack, other] = namedInText(id) as [string, string];
  if (doc.includes(pack) || doc.includes(other)) return true;
  // (a kit written with space before it, which the engine trims)
  if (!doc.includes('"kit":"')) return false;
  for (const m of doc.matchAll(KIT_IN_TEXT)) if (unescaped(m[1] ?? '').trimStart() === id) return true;
  return false;
}

/** The song with the packs it plays named as `ids` says, wherever it names one: an instrument, a Drum Replacer's kit, a space's response. */
export function withPackIds(project: Project, ids: ReadonlyMap<string, string>): Project {
  if (!ids.size) return project;
  const copy = structuredClone(project);
  for (const r of packRefs(copy)) {
    const to = ids.get(r.id);
    if (to) r.set(to);
  }
  return copy;
}
