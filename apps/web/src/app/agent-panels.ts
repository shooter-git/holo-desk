/**
 * The panels a reply's view has (ui/AgentView.tsx draws them), and finding one again by typing: each
 * panel with a title, and each bank of faders, is a row among the studio's commands (ui/command-field.tsx)
 * that opens the message it's in, scrolled to it. Nothing of them stays on the screen: a panel lives in
 * the reply that made it.
 */
import { type Action, type Block, checkView, type View } from '@holo/agent/view';
import { type Project, pluginDef } from '@holo/session';
import { type Command, PANELS } from './commands.ts';

/** Whether a slider is drawn as a knob: asked to be, and not one that travels as a fader. */
export const asKnob = (b: Block): boolean =>
  'slider' in b && !!b.knob && b.slider.param !== 'volume' && !b.slider.param.startsWith('send:');

/** The track everything in these blocks is about (what they set, and the bars they draw), when it's one; else null. */
export function trackOf(blocks: readonly Block[]): string | null {
  const ids = new Set<string>();
  const act = (a: Action | undefined) => a && 'set' in a && ids.add(a.set.track);
  const walk = (b: Block | string | number): void => {
    if (typeof b !== 'object') return;
    if ('row' in b) b.row.forEach(walk);
    else if ('group' in b) b.group.forEach(walk);
    else if ('table' in b) b.table.rows.flat().forEach(walk);
    else if ('list' in b) for (const it of b.list) act(it.do);
    else if ('choice' in b) for (const o of b.choice) act(o.do);
    else if ('button' in b) act(b.do);
    else if ('slider' in b) ids.add(b.slider.track);
    else if ('toggle' in b) ids.add(b.toggle.track);
    else if ('select' in b) ids.add(b.select.track);
    else if ('faders' in b) for (const id of b.faders) ids.add(id);
    else if ('notes' in b) ids.add(b.notes.track);
    else if ('wave' in b) ids.add(b.wave.track);
  };
  blocks.forEach(walk);
  return ids.size === 1 ? ([...ids][0] as string) : null;
}

/** Blocks in turn, the knobs among them side by side, and so the switches; `top`, a view's own: its settings in turn share a panel. */
export function inTurn(
  blocks: readonly Block[],
  top: boolean,
): { knobs?: true; switches?: true; panel?: true; from: number; blocks: Block[] }[] {
  const out: { knobs?: true; switches?: true; panel?: true; from: number; blocks: Block[] }[] = [];
  blocks.forEach((b, i) => {
    const kind =
      top && ('slider' in b || 'toggle' in b || 'select' in b || 'faders' in b)
        ? 'panel'
        : asKnob(b)
          ? 'knobs'
          : 'toggle' in b
            ? 'switches'
            : null;
    const last = out[out.length - 1];
    if (kind && last?.[kind]) last.blocks.push(b);
    else out.push({ ...(kind ? { [kind]: true as const } : {}), from: i, blocks: [b] });
  });
  return out;
}

// ---- finding one again ----

/** A panel of a reply: the turn it's in, its place there (its element's data-panel), and what it's found by. */
export interface MadePanel {
  turn: string;
  at: string;
  title: string;
  /** When its turn was asked. */
  when: number;
  /** What it's about, in the song's words: its channels and its settings. */
  words: string;
  /** Its one track's colour, when it's about one. */
  color?: string;
}

/** The channels and settings in a panel, as the song names them now. */
function wordsOf(blocks: readonly Block[], song: Project): string {
  const out = new Set<string>();
  const channel = (id: string) => {
    const ch = song.tracks.find((t) => t.id === id) ?? song.buses.find((b) => b.id === id);
    out.add(ch ? ch.name : id === 'master' ? 'Stereo Out master' : '');
    return ch?.channel ?? (id === 'master' ? song.master : undefined);
  };
  const setting = (b: { track: string; param: string }, label?: string) => {
    const ch = channel(b.track);
    if (label) out.add(label);
    const [kind, plugin] = b.param.split(':');
    if (kind === 'listen') out.add('side chain sidechain listens');
    const type = ch?.inserts.find((p) => p.id === plugin)?.type;
    out.add((type && pluginDef(type)?.name) || (plugin ? '' : (kind ?? '')));
  };
  const walk = (b: Block | string | number): void => {
    if (typeof b !== 'object') return;
    if ('row' in b) b.row.forEach(walk);
    else if ('group' in b) {
      if (b.title) out.add(b.title);
      b.group.forEach(walk);
    } else if ('table' in b) b.table.rows.flat().forEach(walk);
    else if ('slider' in b) setting(b.slider, b.label);
    else if ('toggle' in b) setting(b.toggle, b.label);
    else if ('select' in b) setting(b.select, b.label);
    else if ('faders' in b) {
      out.add('faders mixer balance levels volume');
      b.faders.forEach(channel);
    } else if ('choice' in b) for (const o of b.choice) act(o.do);
    else if ('button' in b) act(b.do);
    else if ('notes' in b) channel(b.notes.track);
    else if ('wave' in b) channel(b.wave.track);
  };
  const act = (a: Action) => 'set' in a && setting(a.set);
  blocks.forEach(walk);
  return [...out].filter(Boolean).join(' ');
}

/** The names of a bank of faders, for one the agent gave no title. */
function bankTitle(ids: readonly string[], song: Project): string | null {
  const names = ids.flatMap((id) =>
    id === 'master' ? ['Stereo Out'] : ([...song.tracks, ...song.buses].find((c) => c.id === id)?.name ?? []),
  );
  if (!names.length) return null;
  return `Faders: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;
}

/** A view's blocks once they've passed the check (kept: a list is made as each letter is typed). */
const checked = new WeakMap<View, readonly Block[]>();
function blocksOf(view: View): readonly Block[] {
  let blocks = checked.get(view);
  if (!blocks) {
    const r = checkView(view.blocks, true);
    blocks = r.ok ? r.blocks : [];
    checked.set(view, blocks);
  }
  return blocks;
}

/**
 * The panels the agent has made in a song's conversation, the newest first. One it made again under the
 * same title is listed once, where it was last made.
 */
export function madePanels(
  talk: readonly { job: string | null; at: number; view: View | null }[],
  song: Project,
): MadePanel[] {
  const out: MadePanel[] = [];
  const had = new Set<string>();
  for (const ex of [...talk].reverse()) {
    if (!ex.view || !ex.job) continue;
    for (const run of inTurn(blocksOf(ex.view), true)) {
      const first = run.blocks[0];
      const bank = run.blocks.find((b) => 'faders' in b);
      const title =
        first && 'group' in first ? first.title : bank && 'faders' in bank ? bankTitle(bank.faders, song) : null;
      if (!title || had.has(title.toLowerCase())) continue;
      had.add(title.toLowerCase());
      const track = trackOf(run.blocks);
      const color = song.tracks.find((t) => t.id === track)?.color;
      out.push({
        turn: ex.job,
        at: String(run.from),
        title,
        when: ex.at,
        words: wordsOf(run.blocks, song),
        ...(color ? { color } : {}),
      });
    }
  }
  return out;
}

/** The panels as rows of the command list. */
export function panelCommands(
  panels: readonly MadePanel[],
  when: (at: number) => string,
  open: (p: MadePanel) => void,
): Command[] {
  return panels.map((p) => ({
    id: `panel-${p.turn}-${p.at}`,
    title: p.title,
    group: PANELS,
    also: p.words,
    note: when(p.when),
    lamp: p.color ?? '',
    keepOpen: true,
    run: () => open(p),
  }));
}
