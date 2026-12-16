/**
 * Installed plugins for the agent's tools: the real plugins on the computers open studios reach
 * (their HO[LO] Engines), named "plugin:NAME" (or "plugin:NAME@COMPUTER", or "plugin:FORMAT:UID"),
 * as a track's instrument (track_add, track_set), an insert or a MIDI effect (fx add); and what fx
 * does with one in a song: its parameters by name (the plugin's own value text), one set, its own
 * window opened, closed, looked at, and clicked, scrolled or typed in (a sound chosen in its browser).
 * Each is done by HO[LO] Engine where the plugin plays, through the studio there.
 */
import {
  type HostedPlugin,
  hostedPlugins,
  instrumentKey,
  newId,
  type Plugin,
  type PluginIdentity,
  type PluginInstrument,
  type Project,
} from '@holo/session';
import type { Image, InstalledPlugin, InstalledPlugins, JobApi } from '../api.ts';
import type { Args } from '../args.ts';
import { num, obj, str, type ToolContext, ToolError, type ToolResult } from './common.ts';

/** A format's name as people know it. */
export function formatWord(format: string): string {
  return (
    ({ vst3: 'VST3', clap: 'CLAP', au: 'Audio Unit', lv2: 'LV2', vst2: 'VST2' } as Record<string, string>)[format] ??
    format.toUpperCase()
  );
}

/** Whether a name is an installed plugin's ("plugin:…"). */
export const isInstalledRef = (spec: string): boolean => /^plugin:/i.test(spec.trim());

/** An installed plugin found by name, with the computer it's on. */
export interface Found {
  plugin: InstalledPlugin;
  host: { id: string; name: string };
}

/**
 * "plugin:NAME", "plugin:NAME@COMPUTER" or "plugin:FORMAT:UID": the plugin, on the computer named (else
 * the first that has it, the requester's studio's own first). `kind` keeps to instruments or effects.
 */
export async function installedRef(api: JobApi, spec: string, kind?: 'instrument' | 'effect'): Promise<Found> {
  const text = spec
    .trim()
    .replace(/^plugin:\s*/i, '')
    .replace(/^"(.*)"$/, '$1');
  const at = text.lastIndexOf('@');
  const name = (at > 0 ? text.slice(0, at) : text).trim();
  const hostName =
    at > 0
      ? text
          .slice(at + 1)
          .trim()
          .toLowerCase()
      : '';
  const all = await api.installedPlugins();
  if (!all.hosts.length)
    throw new ToolError(
      "No computer's installed plugins are in reach: they're reached through a studio open with HO[LO] Engine running on their computer",
    );
  const hosts = hostName
    ? all.hosts.filter((h) => h.host.name.toLowerCase() === hostName || h.host.id === hostName)
    : all.hosts;
  if (!hosts.length)
    throw new ToolError(
      `No computer "${hostName}" with installed plugins: ${all.hosts.map((h) => h.host.name).join(', ')}`,
    );
  const fmt = /^([a-z0-9-]{1,16}):(.+)$/i.exec(name);
  const lower = name.toLowerCase();
  const fits = (p: InstalledPlugin) =>
    (!kind || p.kind === kind || (kind === 'effect' && p.kind === 'midi')) &&
    (fmt && p.format === fmt[1]?.toLowerCase() ? p.uid === fmt[2] : p.name.toLowerCase() === lower);
  for (const h of hosts) {
    const exact = h.plugins.filter(fits);
    // (one in several formats: VST3 first, then CLAP, AU, LV2, then any)
    exact.sort((a, b) => rank(ORDER, a.format) - rank(ORDER, b.format));
    const p = exact[0];
    if (p) return { plugin: p, host: { id: h.host.id, name: h.host.name } };
  }
  const near = hosts
    .flatMap((h) => h.plugins)
    .filter((p) => (!kind || p.kind === kind) && p.name.toLowerCase().includes(lower))
    .slice(0, 8)
    .map((p) => `plugin:${p.name}`);
  throw new ToolError(
    `No installed ${kind ?? 'plugin'} "${name}"${hostName ? ` on ${hostName}` : ''}${near.length ? `. Close: ${[...new Set(near)].join(', ')}` : ': the instruments tool lists them'}`,
  );
}

/** Which format of a plugin in several is chosen first. */
const ORDER = ['vst3', 'clap', 'au', 'lv2'];

const rank = (order: string[], f: string) => {
  const i = order.indexOf(f);
  return i < 0 ? order.length : i;
};

const identity = (p: InstalledPlugin): PluginIdentity => ({
  format: p.format,
  uid: p.uid,
  name: p.name,
  vendor: p.vendor,
  version: p.version,
  kind: p.kind,
});

/** An installed plugin as a track's instrument. */
export function asInstrument(f: Found): PluginInstrument {
  return { type: 'plugin', plugin: identity(f.plugin), host: f.host.id, hostName: f.host.name };
}

/** An installed plugin as an insert or a MIDI effect. */
export function asInsert(f: Found): Plugin {
  return {
    id: newId('fx'),
    type: 'hosted',
    bypass: false,
    params: {},
    hosted: { plugin: identity(f.plugin), host: f.host.id, hostName: f.host.name },
  };
}

/** An installed plugin in a song, as fx shows it. */
export function hostedText(p: Plugin): string {
  const h = p.hosted;
  if (!h) return `${p.type} [${p.id}]`;
  return `${h.plugin.name} [installed ${formatWord(h.plugin.format)} plugin by ${h.plugin.vendor || 'its maker'}, on ${h.hostName || 'another computer'}, ${p.id}]${p.bypass ? ' (bypassed)' : ''}${h.state ? '' : ' (its own default sound)'}`;
}

/** The installed plugins listed for the instruments tool (or the plugins tool): by computer, then maker. */
export async function installedLines(
  api: JobApi,
  query: string | undefined,
  kind: 'instrument' | 'effect',
  max = 200,
): Promise<string[]> {
  let all: InstalledPlugins;
  try {
    all = await api.installedPlugins(query ? { search: query } : {});
  } catch {
    return [];
  }
  const lines: string[] = [];
  let listed = 0;
  let more = 0;
  for (const h of all.hosts) {
    const list = h.plugins.filter((p) => (kind === 'instrument' ? p.kind === 'instrument' : p.kind !== 'instrument'));
    if (!list.length) continue;
    lines.push(
      `Installed ${kind === 'instrument' ? 'instruments' : 'effects'} on ${h.host.name} (${kind === 'instrument' ? 'instrument' : 'fx add plugin'} "plugin:NAME"${all.hosts.length > 1 ? `, or "plugin:NAME@${h.host.name}"` : ''}):`,
    );
    const seen = new Set<string>();
    for (const p of list) {
      // (one plugin in several formats: once, its formats together)
      const key = `${p.vendor}|${p.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (listed >= max) {
        more++;
        continue;
      }
      listed++;
      // (in the order one is chosen: VST3, CLAP, Audio Unit, LV2)
      const formats = list
        .filter((x) => x.vendor === p.vendor && x.name === p.name)
        .sort((a, b) => rank(ORDER, a.format) - rank(ORDER, b.format))
        .map((x) => formatWord(x.format));
      lines.push(
        `  plugin:${p.name}  by ${p.vendor || 'its maker'}${p.category ? ` [${p.category}]` : ''} (${formats.join(', ')})${p.kind === 'midi' ? ' MIDI effect' : ''}`,
      );
    }
  }
  if (more) lines.push(`  … ${more} more: narrow it with "search"`);
  return lines;
}

/** A song's installed plugin by what fx names: "instrument" (a track's), its id, or its name. */
export function hostedIn(
  project: Project,
  owner: string,
  chain: readonly Plugin[],
  ref: string,
): { key: string; hosted: HostedPlugin; name: string } {
  const text = ref.trim();
  if (/^instrument$/i.test(text)) {
    const t = project.tracks.find((x) => x.id === owner);
    if (t?.instrument.type !== 'plugin')
      throw new ToolError(
        `${t?.name ?? 'It'} doesn't play an installed plugin: its instrument is ${t?.instrument.type ?? 'none'}`,
      );
    return { key: instrumentKey(owner), hosted: t.instrument, name: t.instrument.plugin.name };
  }
  const lower = text.replace(/^plugin:\s*/i, '').toLowerCase();
  const p = chain.find(
    (x) => x.type === 'hosted' && x.hosted && (x.id === text || x.hosted.plugin.name.toLowerCase() === lower),
  );
  if (!p?.hosted) {
    const named = hostedPlugins(project)
      .filter((h) => h.owner === owner)
      .map((h) => (h.slot === 'instrument' ? '"instrument"' : `${h.hosted.plugin.name} (${h.key})`));
    throw new ToolError(
      `No installed plugin "${text}" there${named.length ? `: ${named.join(', ')}` : ': it has none (fx add plugin "plugin:NAME")'}`,
    );
  }
  return { key: p.id, hosted: p.hosted, name: p.hosted.plugin.name };
}

interface Param {
  index: number;
  id: string;
  name: string;
  value: number;
  text?: string;
  automatable?: boolean;
}

async function paramsOf(ctx: ToolContext, key: string): Promise<Param[]> {
  const r = await ctx.api.pluginCommand({ key, op: 'params' });
  return ((r.result?.params ?? []) as Param[]).filter((p) => typeof p.index === 'number');
}

/** fx "params" on an installed plugin: every parameter by name, its value 0–1 and its own text ("search" narrows). */
export async function showParams(ctx: ToolContext, key: string, name: string, search?: string): Promise<ToolResult> {
  const all = await paramsOf(ctx, key);
  const words = (search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((p) => words.every((w) => p.name.toLowerCase().includes(w)));
  const shown = list.slice(0, 150);
  return {
    text: [
      `${name}: ${all.length} parameters${words.length ? `, ${list.length} matching` : ''} (values 0 to 1; fx set "params" by name):`,
      ...shown.map((p) => `  ${p.name} = ${p.value.toFixed(3)}${p.text ? ` (${p.text})` : ''}`),
      ...(list.length > shown.length ? [`  … ${list.length - shown.length} more: narrow it with "search"`] : []),
    ].join('\n'),
  };
}

/** fx "set" "params" on an installed plugin: each by name (any case), 0–1; what each now says it is. */
export async function setParams(
  ctx: ToolContext,
  key: string,
  name: string,
  given: Record<string, unknown>,
): Promise<ToolResult> {
  const all = await paramsOf(ctx, key);
  const done: string[] = [];
  for (const [k, v] of Object.entries(given)) {
    const value = Number(v);
    if (!Number.isFinite(value) || value < 0 || value > 1)
      throw new ToolError(`${k}: an installed plugin's parameter is 0 to 1 (fx params shows each with its own text)`);
    const p =
      all.find((x) => x.name === k) ??
      all.find((x) => x.name.toLowerCase() === k.toLowerCase()) ??
      all.find((x) => x.id === k);
    if (!p) throw new ToolError(`${name} has no parameter "${k}" (fx params lists them; "search" narrows)`);
    await ctx.api.pluginCommand({ key, op: 'set', args: { index: p.index, value } });
    const t = await ctx.api.pluginCommand({ key, op: 'text', args: { index: p.index, value } }).catch(() => null);
    done.push(`${p.name} = ${value}${t?.result?.text ? ` (${String(t.result.text)})` : ''}`);
  }
  return {
    text: `${name}: ${done.join(', ')}. Its sound is kept with the song a moment later, one step you can undo.`,
    progress: `${name} set`,
  };
}

/**
 * fx "window" on an installed plugin: open (on its computer's screen, in front), close, look (a
 * picture of it), click / scroll / type in it (x, y in the picture's pixels). After a click or typing
 * it looks again, so what changed is seen.
 */
export async function windowAction(ctx: ToolContext, key: string, name: string, args: Args): Promise<ToolResult> {
  const what = str(args, 'window') ?? 'look';
  if (what === 'open') {
    await ctx.api.pluginCommand({ key, op: 'open' });
    return { text: `${name}'s window is open on its computer, in front.`, progress: `${name} opened` };
  }
  if (what === 'close') {
    await ctx.api.pluginCommand({ key, op: 'close' });
    return { text: `${name}'s window is closed. Its sound is kept with the song.` };
  }
  if (what === 'click' || what === 'scroll' || what === 'type' || what === 'key') {
    const x = num(args, 'x');
    const y = num(args, 'y');
    if ((what === 'click' || what === 'scroll') && (x === undefined || y === undefined))
      throw new ToolError('Where: x and y, in the pixels of the picture window "look" gave');
    const at = { x: Math.round(x ?? 0), y: Math.round(y ?? 0) };
    const send = (input: Record<string, unknown>) => ctx.api.pluginCommand({ key, op: 'input', args: input });
    if (what === 'click') {
      await send({ kind: 'move', ...at });
      for (let i = 0; i < (num(args, 'clicks') === 2 ? 2 : 1); i++) {
        await send({ kind: 'down', ...at, button: 0 });
        await send({ kind: 'up', ...at, button: 0 });
      }
    } else if (what === 'scroll') {
      await send({ kind: 'move', ...at });
      // (down the list for a positive amount, as a wheel turned toward you)
      const n = Math.round(num(args, 'amount') ?? 3);
      for (let i = 0; i < Math.min(20, Math.abs(n)); i++) await send({ kind: 'wheel', ...at, dy: Math.sign(n) });
    } else if (what === 'type') await send({ kind: 'text', key: str(args, 'text') ?? '' });
    else {
      const k = str(args, 'text') ?? 'Return';
      await send({ kind: 'key-down', key: k });
      await send({ kind: 'key-up', key: k });
    }
    // (a moment for it to draw what it does)
    await new Promise((r) => setTimeout(r, 400));
  }
  const r = await ctx.api.pluginCommand({ key, op: 'look', args: { quality: 80 } });
  const res = r.result ?? {};
  if (typeof res.jpeg !== 'string')
    return { text: `${name}'s window couldn't be seen${typeof res.error === 'string' ? `: ${res.error}` : ''}.` };
  const image: Image = { mime: 'image/jpeg', data: res.jpeg };
  const w = Number(res.width);
  const h = Number(res.height);
  return {
    text: `${name}'s window (${w}×${h}; click, scroll and type at x, y in these pixels)${what !== 'look' ? `, after the ${what}` : ''}.`,
    images: [image],
  };
}

/** What fx's installed-plugin settings are, as its args give them. */
export const paramsArg = (args: Args): Record<string, unknown> => obj(args, 'params') ?? {};
