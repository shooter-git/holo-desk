/**
 * Effects and chains copied and pasted in the studio: a plugin's Copy, Paste and Paste over in its
 * slot's menu, a chain's Copy chain and Paste chain. The clipboard is this device's and lasts the
 * session (sessionStorage), so a vocal chain copied in last week's song pastes into today's. The copy
 * and the paste are the shared edit the agent's `fx copy` and `holo fx copy` make (edits/copy.ts);
 * a paste is one undo step. A Wow & Flutter curve's recording from another song comes along: it's
 * copied into this song's files first.
 */
import { type CopiedPlugins, copyPlugins, movePluginOps, type PasteOptions, pasteOps } from '@holo/agent/edits';
import { type AudioFile, type Op, pluginDef } from '@holo/session';
import { apply } from './actions.ts';
import { store, toast } from './store.ts';

const KEY = 'holo:fx-clipboard';

/** What's on the clipboard, if anything. */
export function fxClipboard(): CopiedPlugins | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as CopiedPlugins) : null;
  } catch {
    return null;
  }
}

/** What the clipboard holds, in words for a menu ("Compressor", "Vocal's chain"). */
export function clipboardWords(c: CopiedPlugins): string {
  if (c.chain) return `${c.from}’s ${c.slot === 'midiFx' ? 'MIDI effects' : 'chain'}`;
  return c.plugins.map((p) => pluginDef(p.type)?.name ?? p.type).join(', ');
}

/** A plugin, or a chain of a slot (`ids` null), onto the clipboard. */
export function copyFx(target: string, ids: string[] | null, slot?: 'inserts' | 'midiFx'): void {
  const p = store.get().project;
  if (!p) return;
  try {
    const copied = copyPlugins(p, target, ids, slot);
    sessionStorage.setItem(KEY, JSON.stringify(copied));
    toast(`Copied ${clipboardWords(copied)}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/** Whether what's on the clipboard can go in a slot (audio effects in inserts, MIDI effects on tracks). */
export function pastesInto(c: CopiedPlugins | null, slot: 'inserts' | 'midiFx'): c is CopiedPlugins {
  return !!c && c.slot === slot;
}

const EXT: Record<string, string> = {
  'audio/wav': '.wav',
  'audio/flac': '.flac',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/aiff': '.aiff',
};

/** A recording copied from another song into this one: its new file, called `called` where it has a name. */
export async function bringFile(from: string, to: string, file: string, called?: string): Promise<AudioFile> {
  const got = await fetch(`/api/projects/${from}/files/${file}`);
  if (!got.ok) throw new Error(`its recording couldn’t be read from the other song (${got.status})`);
  // (named by what the host sent: it keeps a file by its kind)
  const type = (got.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
  const name = `${(called ?? file).replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 100)}${EXT[type] ?? '.wav'}`;
  const res = await fetch(`/api/projects/${to}/files?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-holo-audio' },
    body: await got.arrayBuffer(),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<AudioFile> & { error?: string };
  if (!res.ok || !body.id) throw new Error(body.error ?? `its recording wasn’t kept (${res.status})`);
  return { id: body.id, name, seconds: body.seconds ?? 0, rate: body.rate ?? 48000, channels: body.channels ?? 1 };
}

/** The clipboard pasted onto a channel, as one undo step. */
export async function pasteFx(target: string, options: PasteOptions = {}): Promise<void> {
  const c = fxClipboard();
  const p = store.get().project;
  if (!c || !p) return;
  let pasted: ReturnType<typeof pasteOps>;
  try {
    pasted = pasteOps(p, c, target, options);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return;
  }
  const ops: Op[] = [...pasted.ops];
  const notes = [...pasted.notes];
  // (a Wow & Flutter curve's recording, from another song: copied into this one, the curve on it)
  for (const f of pasted.files) {
    try {
      const file = await bringFile(c.song, p.id, f.file);
      ops.unshift({ op: 'addFile', file });
      for (const o of ops)
        if (o.op === 'addPlugin' && o.plugin.id === f.plugin)
          o.plugin = { ...o.plugin, settings: { ...o.plugin.settings, curve: file.id } };
    } catch (err) {
      notes.push(`Wow & Flutter’s curve stayed behind: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const label = options.mode === 'replace' ? 'Paste Chain' : options.mode === 'over' ? 'Paste Over' : 'Paste Plugin';
  if (apply(ops, label) && notes.length) toast(`${notes.join('; ')}.`.replace(/^./, (x) => x.toUpperCase()));
}

/** What a plugin dragged on a computer carries (dataTransfer), and its kind. */
export const PLUGIN_DRAG = 'application/x-holo-plugin';
export interface PluginDrag {
  target: string;
  plugin: string;
  slot: 'inserts' | 'midiFx';
}

/** A plugin dropped on a strip: moved there (its id and automation with it), or copied with Alt. */
export function dropPlugin(drag: PluginDrag, to: string, index: number | undefined, copy: boolean): void {
  const p = store.get().project;
  if (!p) return;
  try {
    if (copy) {
      const pasted = pasteOps(p, copyPlugins(p, drag.target, [drag.plugin]), to, { index });
      if (apply(pasted.ops, 'Copy Plugin') && pasted.notes.length) toast(`${pasted.notes.join('; ')}.`);
      return;
    }
    const moved = movePluginOps(p, drag.target, drag.plugin, to, index);
    if (apply(moved.ops, 'Move Plugin') && moved.notes.length) toast(`${moved.notes.join('; ')}.`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}
