/**
 * Your presets from the terminal: `holo preset list|save|rename|delete`, `holo sound save` and `holo
 * presets export|import`, and `holo mcp`'s `presets` tool. Saving, renaming and deleting them is the
 * user's, so the in-app agent only uses them (edits/presets.ts); a terminal (and an app the terminal's
 * `holo mcp` serves) can do it all. They're kept on the host (`/api/presets`).
 */
import { channelRef, ToolError } from '@holo/agent';
import {
  chainPreset,
  effectPreset,
  isNewPreset,
  type NewPreset,
  PRESET_KINDS,
  type Preset,
  type PresetKind,
  soundPreset,
  trackPreset,
} from '@holo/agent/edits';
import { type Plugin, type Project, pluginDef } from '@holo/session';

export type Call = <T>(path: string, init?: RequestInit) => Promise<T>;

export interface PresetsAsk {
  action: 'list' | 'save' | 'rename' | 'delete' | 'export' | 'import';
  /** list, rename, delete: only this kind. save: what to save (an effect, a chain, an instrument's sound, a track as a sound). */
  kind?: PresetKind;
  /** save: the track (or bus, or "master") it's saved from. */
  track?: string;
  /** save an effect: the plugin, by type ("compressor", "eq#2") or id. */
  plugin?: string;
  /** save a chain: the audio effects or the MIDI effects. */
  chain?: 'audio' | 'midi';
  /** Its name; rename: the old one. */
  name?: string;
  /** rename: the new name. */
  to?: string;
  /** import: the presets, as export gives them. */
  presets?: unknown;
}

const KIND_WORDS: Record<PresetKind, string> = {
  effect: 'effect presets',
  sound: 'instrument sounds',
  chain: 'chains',
  track: 'track sounds',
};

/** A plugin on a chain by type ("eq", "eq#2") or id. */
function pluginOn(list: readonly Plugin[], ref: string): Plugin | undefined {
  const byId = list.find((p) => p.id === ref);
  if (byId) return byId;
  const [type = '', nth = '1'] = ref.toLowerCase().split('#');
  return list.filter((p) => p.type === type || pluginDef(p.type)?.name.toLowerCase() === type)[Number(nth) - 1];
}

function lines(presets: readonly Preset[]): string[] {
  if (!presets.length) return ['No presets of yours yet.'];
  const out: string[] = [];
  for (const kind of PRESET_KINDS) {
    const of = presets.filter((p) => p.kind === kind);
    if (!of.length) continue;
    out.push(`Your ${KIND_WORDS[kind]}:`);
    for (const p of of) out.push(`  ${p.name} (${p.type})`);
  }
  return out;
}

/** The one preset of a name (and a kind, when given), or a ToolError saying why there isn't one. */
async function one(call: Call, name: string, kind?: PresetKind): Promise<Preset> {
  const all = await call<Preset[]>(`/api/presets${kind ? `?kind=${kind}` : ''}`);
  const found = all.filter((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  if (!found.length)
    throw new ToolError(`You have no preset "${name}"${kind ? ` among your ${KIND_WORDS[kind]}` : ''}`);
  if (found.length > 1)
    throw new ToolError(
      `"${name}" names ${found.length} of your presets (${found.map((p) => `a ${p.kind}`).join(', ')}): say which kind`,
    );
  return found[0] as Preset;
}

/** What's asked of your presets: done, and said. `project`: the song a preset is saved from. */
export async function presetsCommand(
  call: Call,
  project: Project | null,
  ask: PresetsAsk,
): Promise<{ text: string; presets?: NewPreset[] }> {
  if (ask.kind && !PRESET_KINDS.includes(ask.kind)) throw new ToolError(`A kind is one of ${PRESET_KINDS.join(', ')}`);
  switch (ask.action) {
    case 'list':
      return { text: lines(await call<Preset[]>(`/api/presets${ask.kind ? `?kind=${ask.kind}` : ''}`)).join('\n') };
    case 'save': {
      const name = ask.name?.trim();
      if (!name) throw new ToolError('Say its "name"');
      if (!project) throw new ToolError('A preset is saved from a song: open one');
      const at = channelRef(project, ask.track);
      const kind: PresetKind = ask.kind ?? (ask.chain ? 'chain' : ask.plugin ? 'effect' : 'track');
      let made: NewPreset;
      try {
        if (kind === 'effect') {
          const p = pluginOn([...(at.track?.midiFx ?? []), ...at.channel.inserts], ask.plugin ?? '');
          if (!p) throw new ToolError(`${at.name} has no "${ask.plugin ?? ''}": say the "plugin" by type or id`);
          made = effectPreset(p, name);
        } else if (kind === 'chain') {
          const midi = ask.chain === 'midi';
          made = chainPreset(midi ? (at.track?.midiFx ?? []) : at.channel.inserts, midi ? 'midiFx' : 'inserts', name);
        } else {
          if (!at.track) throw new ToolError(`${at.name} isn't a track: a sound is a track's`);
          made = kind === 'sound' ? soundPreset(at.track.instrument, name) : trackPreset(project, at.track, name);
        }
      } catch (err) {
        if (err instanceof ToolError) throw err;
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      const kept = await call<Preset>('/api/presets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(made),
      });
      return {
        text: `Saved ${kept.name}, one of your ${KIND_WORDS[kept.kind]} (${kept.type}): in every song, on every device that opens this HO[LO].`,
      };
    }
    case 'rename': {
      const to = ask.to?.trim();
      if (!ask.name || !to) throw new ToolError('Say its "name" and the new one ("to")');
      const p = await one(call, ask.name, ask.kind);
      await call(`/api/presets/${p.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: to }),
      });
      return { text: `${p.name} is ${to} now.` };
    }
    case 'delete': {
      if (!ask.name) throw new ToolError('Say its "name"');
      const p = await one(call, ask.name, ask.kind);
      await call(`/api/presets/${p.id}`, { method: 'DELETE' });
      return { text: `Deleted ${p.name}, one of your ${KIND_WORDS[p.kind]}.` };
    }
    case 'export': {
      const all = await call<Preset[]>('/api/presets');
      const presets = all.map(({ kind, type, name, data }) => ({ kind, type, name, data }));
      return { text: `${presets.length} of your presets.`, presets };
    }
    case 'import': {
      const given = Array.isArray(ask.presets) ? ask.presets : [];
      if (!given.length || !given.every(isNewPreset))
        throw new ToolError(
          'Presets to bring in are a list of {kind, type, name, data}, as holo presets export writes them',
        );
      const kept = await call<Preset[]>('/api/presets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(given),
      });
      const renamed = kept.filter((k, i) => k.name !== (given[i] as NewPreset).name).length;
      return {
        text: `Brought in ${kept.length} presets${renamed ? ` (${renamed} renamed: a name was taken, so " 2" was added)` : ''}.`,
      };
    }
  }
}
