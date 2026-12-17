/**
 * Installed plugins in the studio: picking one (a track's instrument, an insert), its window in
 * HO[LO] (every parameter by name, with the plugin's own words for its value, and a button for its own
 * window), and Settings › Plugins (what's on this computer, what was set aside and why, where to look).
 */
import type { CatalogEntry } from '@holo/engine/companion';
import type { HostedPlugin, Op, Plugin, PluginInstrument, Project } from '@holo/session';
import { instrumentKey, newBus } from '@holo/session';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { apply } from '../app/actions.ts';
import { store, toast, useApp } from '../app/store.ts';
import { companion } from '../audio/companion.ts';
import {
  formatName,
  type HostedSnapshot,
  type HostedStatus,
  hosted,
  NET_PAIRS,
  type PluginComputer,
  type PluginEntry,
} from '../audio/hosted.ts';
import type { MenuEntry } from './menu.tsx';
import { Section, useFolded } from './settings-parts.tsx';
import { Floating } from './window.tsx';

export function useHosted(): HostedSnapshot {
  return useSyncExternalStore(hosted.subscribe, hosted.snapshot);
}

/**
 * The installed plugins of a kind, as menu entries (instruments for a track; effects for a slot): this
 * computer's, then each plugin host's, each by vendor. `on` is the computer it's on.
 */
export function installedMenu(
  kind: 'instrument' | 'effect' | 'midi',
  onPick: (e: PluginEntry, on: PluginComputer) => void,
): MenuEntry[] {
  const snap = hosted.snapshot();
  const out: MenuEntry[] = [];
  const offered = hosted.offered(kind);
  // (this computer's catalog not come yet: said so, where its plugins will be)
  if (snap.host && !snap.known && !offered[0]?.plugins.length)
    out.push(
      { heading: 'Installed plugins' },
      { label: 'Looking for plugins on this computer…', disabled: true, onSelect: () => {} },
    );
  for (const { computer, plugins } of offered) {
    if (!plugins.length) continue;
    out.push({ heading: `Installed plugins on ${computer.name}` });
    const vendors = [...new Set(plugins.map((c) => c.vendor || 'Other'))].sort((a, b) => a.localeCompare(b));
    for (const v of vendors)
      for (const c of plugins.filter((x) => (x.vendor || 'Other') === v).sort((a, b) => a.name.localeCompare(b.name)))
        out.push({ label: c.name, hint: `${v} · ${formatName(c.format)}`, onSelect: () => onPick(c, computer) });
  }
  return out;
}

/** Where an installed plugin plays, in words ("on this computer", "on the studio PC"). */
export function hostWords(h: HostedPlugin, snap: HostedSnapshot): string {
  if (snap.host && h.host === snap.host.id) return 'on this computer';
  return h.hostName ? `on ${h.hostName}` : 'on another computer';
}

/**
 * What plays here instead of an installed plugin that can't: its track's render (current or not), or,
 * without one, nothing (its instrument, a MIDI effect) or the strip without it (an insert).
 */
export function insteadWords(project: Project | null, owner: string, slot: HostedAt['slot']): string {
  const t = project?.tracks.find((x) => x.id === owner);
  if (t?.frozen && project?.files?.some((f) => f.id === t.frozen?.file)) return 'its render plays here';
  return !t || slot === 'insert' ? 'it’s left out here' : 'it’s silent here until it’s frozen';
}

/**
 * How it's doing, in a few words, for a slot's title and a track's header (`instead`: what plays here
 * when it can't, insteadWords).
 */
export function statusWords(
  h: HostedPlugin,
  s: HostedStatus | undefined,
  snap: HostedSnapshot,
  instead = 'its render plays here',
): string {
  const remote = hosted.remoteOf(h);
  const lead = hosted.liveLead(h);
  if (remote) {
    if (!s) return `on ${remote.name}: starting there; ${instead}`;
    if (s.status === 'ready' && lead !== null)
      return `on ${remote.name}, played live: what you play is heard ${lead} ms late`;
    // (not played live here: its render, which a freeze there brings up to date, or nothing yet)
    if (s.status === 'ready')
      return `on ${remote.name}: ${instead}${instead.startsWith('its render') ? ' (freeze it to hear changes)' : ''}`;
    return `on ${remote.name}: ${s.status === 'missing' ? 'isn’t installed there' : (s.error ?? s.status)}`;
  }
  if (!hosted.plays(h)) {
    // (this computer's own, but not among its plugins now)
    if (snap.host && h.host === snap.host.id) return `isn’t installed on this computer: ${instead}`;
    // (its computer: a plugin host gone from HO[LO], another computer's Engine, or one this studio
    // doesn't play live)
    return `plays ${hostWords(h, snap)}, which isn’t connected: ${instead}`;
  }
  if (!s) return 'starting';
  if (s.status === 'ready') return s.latency ? `delays its sound ${s.latency} frames` : 'playing';
  if (s.status === 'loading') return 'loading';
  if (s.status === 'missing') return 'isn’t installed here';
  if (s.status === 'crashed') return 'crashed';
  return s.error ?? 'didn’t start';
}

/** Where an installed plugin is in the song: the key HO[LO] Engine knows it by, and how to change it. */
export interface HostedAt {
  key: string;
  hosted: HostedPlugin;
  /** The track it's the instrument of, or the strip (track, bus, master) its slot is on. */
  owner: string;
  slot: 'instrument' | 'insert' | 'midiFx';
}

export function hostedAt(project: Project, owner: string, id: string | null): HostedAt | null {
  if (id === null) {
    const t = project.tracks.find((x) => x.id === owner);
    return t?.instrument.type === 'plugin'
      ? { key: instrumentKey(t.id), hosted: t.instrument, owner, slot: 'instrument' }
      : null;
  }
  const lists =
    owner === 'master'
      ? [project.master.inserts]
      : (() => {
          const b = project.buses.find((x) => x.id === owner);
          if (b) return [b.channel.inserts];
          const t = project.tracks.find((x) => x.id === owner);
          return t ? [t.midiFx, t.channel.inserts] : [];
        })();
  for (const list of lists) {
    const p = list.find((x) => x.id === id);
    if (p?.type === 'hosted' && p.hosted)
      return { key: p.id, hosted: p.hosted, owner, slot: list === lists[0] && lists.length > 1 ? 'midiFx' : 'insert' };
  }
  return null;
}

/** It plays on this computer from now (the song says so: one undo step). */
export function playHere(project: Project, at: HostedAt): void {
  const host = hosted.snapshot().host;
  if (!host) return;
  const h: HostedPlugin = { ...at.hosted, host: host.id, hostName: host.name };
  if (at.slot === 'instrument') {
    const t = project.tracks.find((x) => x.id === at.owner);
    if (t?.instrument.type !== 'plugin') return;
    apply(
      [{ op: 'updateTrack', track: t.id, patch: { instrument: { ...(t.instrument as PluginInstrument), ...h } } }],
      'Play here',
    );
  } else apply([{ op: 'updatePlugin', target: at.owner, plugin: at.key, patch: { hosted: h } }], 'Play here');
}

/**
 * A plugin instrument's stereo outputs after its first (pair 1 on): their names, as the computer it
 * plays on says them (its catalog entry, or a plugin host's list).
 */
export function otherOutputs(entry: { caps?: Pick<CatalogEntry['caps'], 'outs'> } | null): string[] {
  if (!entry?.caps) return [];
  const names: string[] = [];
  let pair = 0;
  for (const bus of entry.caps.outs) {
    for (let c = 0; c < bus.channels; c += 2) {
      if (pair > 0) names.push(bus.channels > 2 ? `${bus.name} ${c / 2 + 1}` : bus.name || `Out ${pair + 1}`);
      pair++;
    }
  }
  return names.slice(0, 31);
}

/**
 * A plugin instrument's other outputs each into a bus of its own (made, named after the output), or
 * (`off`) back into the track alone: one step you can undo. The buses stay when they're taken off.
 */
export function routeOutputs(project: Project, trackId: string, names: string[], off = false): void {
  const t = project.tracks.find((x) => x.id === trackId);
  if (t?.instrument.type !== 'plugin') return;
  const inst = t.instrument;
  if (off) {
    const { outputs: _o, ...rest } = inst;
    apply(
      [{ op: 'updateTrack', track: t.id, patch: { instrument: rest } }],
      `${inst.plugin.name}: its outputs in ${t.name}`,
    );
    return;
  }
  const ops: Op[] = [];
  const outputs = names.map((name, i) => {
    const bus = newBus(`${t.name} ${name}`, t.color);
    ops.push({ op: 'addBus', bus });
    return { pair: i + 1, bus: bus.id };
  });
  ops.push({ op: 'updateTrack', track: t.id, patch: { instrument: { ...inst, outputs } } });
  apply(ops, `${inst.plugin.name}: its outputs into buses`);
}

/** Keys sent to a plugin's window by name (as browsers name them); others go as the text they type. */
const NAMED_KEYS = new Set([
  'Enter',
  'Escape',
  'Backspace',
  'Tab',
  'Delete',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * A plugin's own window on a plugin host, seen here: a picture of it, taken again a few times a
 * second while shown, and clicks, drags, the wheel and keys on it sent to it there, as a hand would.
 */
function RemoteView({ at, title }: { at: HostedAt; title: string }) {
  const [shown, setShown] = useState(false);
  const [pic, setPic] = useState<{ src: string; w: number; h: number; dialog?: string } | null>(null);
  // (why it can't be seen: said instead of the picture)
  const [why, setWhy] = useState('');
  // (a button held there: let go of when the pointer's let go anywhere, or this goes)
  const held = useRef<{ x: number; y: number } | null>(null);
  const moving = useRef(false);
  useEffect(
    () => () => {
      const h = held.current;
      if (h) void hosted.ask(at.key, 'input', { kind: 'up', ...h, button: 0 }).catch(() => {});
      held.current = null;
    },
    [at.key],
  );
  useEffect(() => {
    if (!shown) return;
    let gone = false;
    const look = async () => {
      // (its window opened there first: only an open window can be seen; it stays where it was put)
      const opened = await hosted
        .ask(at.key, 'open', { title })
        .then(() => '')
        .catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (gone) return;
      setWhy(opened);
      while (!gone) {
        const r: Record<string, unknown> = await hosted
          .ask(at.key, 'look', { quality: 75 })
          .catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
        if (gone) return;
        if (typeof r.jpeg === 'string') {
          // (a dialog or a menu of the plugin's own open over its window: that's the picture, and what's clicked)
          setPic({
            src: `data:image/jpeg;base64,${r.jpeg}`,
            w: Number(r.width),
            h: Number(r.height),
            ...(typeof r.dialog === 'string' && r.dialog ? { dialog: r.dialog } : {}),
          });
          setWhy('');
        } else if (typeof r.error === 'string') setWhy(r.error);
        await new Promise((d) => setTimeout(d, 400));
      }
    };
    void look();
    return () => {
      gone = true;
    };
  }, [shown, at.key, title]);
  const at2 = (e: { currentTarget: HTMLImageElement; clientX: number; clientY: number }) => {
    const r = e.currentTarget.getBoundingClientRect();
    const w = pic?.w ?? r.width;
    const h = pic?.h ?? r.height;
    return { x: Math.round(((e.clientX - r.left) / r.width) * w), y: Math.round(((e.clientY - r.top) / r.height) * h) };
  };
  const input = (args: Record<string, unknown>) => void hosted.ask(at.key, 'input', args).catch(() => {});
  if (!shown)
    return (
      <button type="button" className="btn" onClick={() => setShown(true)}>
        See its window here
      </button>
    );
  return (
    <div className="hosted-remote-view">
      {pic?.dialog && (
        <div className="dim">
          {pic.dialog === 'a menu' ? 'Its menu is open' : `Its own window “${pic.dialog}” is open`} over it: that’s what
          you see and click until it’s closed.
        </div>
      )}
      {pic ? (
        // (focused, it takes the keys for the plugin: a text field of its, its own shortcuts)
        <div
          role="application"
          aria-label="Its window: clicks, drags, the wheel and keys go to it"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the picture takes the keyboard for the plugin once pressed
          tabIndex={0}
          className="hosted-remote-pic"
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // (the plugin's, not the studio's shortcuts)
            e.preventDefault();
            e.stopPropagation();
            if (NAMED_KEYS.has(e.key)) input({ kind: 'key-down', key: e.key });
            else if (e.key.length === 1) input({ kind: 'text', key: e.key });
          }}
          onKeyUp={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            e.stopPropagation();
            if (NAMED_KEYS.has(e.key)) input({ kind: 'key-up', key: e.key });
          }}
        >
          <img
            src={pic.src}
            alt="Its window"
            draggable={false}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              e.currentTarget.parentElement?.focus();
              const p = at2(e);
              held.current = p;
              input({ kind: 'move', ...p });
              input({ kind: 'down', ...p, button: 0 });
            }}
            onPointerMove={(e) => {
              // (a drag: its moves, one at a time on their way)
              if (!held.current || moving.current) return;
              const p = at2(e);
              held.current = p;
              moving.current = true;
              void hosted
                .ask(at.key, 'input', { kind: 'move', ...p })
                .catch(() => {})
                .finally(() => {
                  moving.current = false;
                });
            }}
            onPointerUp={(e) => {
              if (!held.current) return;
              held.current = null;
              input({ kind: 'up', ...at2(e), button: 0 });
            }}
            onLostPointerCapture={() => {
              const h = held.current;
              if (!h) return;
              held.current = null;
              input({ kind: 'up', ...h, button: 0 });
            }}
            onWheel={(e) => input({ kind: 'wheel', ...at2(e), dy: Math.sign(e.deltaY) })}
          />
        </div>
      ) : (
        <span className="dim">{why ? `Its window can’t be seen: ${why}` : 'Looking at its window…'}</span>
      )}
      <button
        type="button"
        className="btn"
        onClick={() => {
          // (its window closed there too: nobody may be at that computer to close it)
          setShown(false);
          setPic(null);
          void hosted.ask(at.key, 'close').catch(() => {});
        }}
      >
        Stop seeing it
      </button>
    </div>
  );
}

/** A plugin instrument's other outputs: into buses of their own, or back in its track. */
function OutputsRow({ at }: { at: HostedAt }) {
  const project = useApp((s) => s.project);
  const profile = useProfile(at.hosted.plugin);
  // (the names its profile gives its outputs, over the plugin's own; on a plugin host, as many as
  // are heard from it live)
  const remote = hosted.remoteOf(at.hosted) !== null;
  const names = otherOutputs(hosted.entryOf(at.hosted))
    .slice(0, remote ? NET_PAIRS - 1 : undefined)
    .map((n, i) => profile?.outputs?.[String(i + 1)] ?? n);
  const t = project?.tracks.find((x) => x.id === at.owner);
  const routed = t?.instrument.type === 'plugin' ? (t.instrument.outputs?.length ?? 0) : 0;
  // (its computer away: those already in buses can still go back in the track)
  if (!project || !t || t.instrument.type !== 'plugin' || (!names.length && !routed)) return null;
  return (
    <div className="hstack wrap">
      <span className="dim">
        {routed
          ? `${routed} of its ${Math.max(names.length, routed) + 1} outputs play through buses of their own`
          : `${names.length + 1} outputs: the first plays in ${t.name}`}
      </span>
      <button type="button" className="btn" onClick={() => routeOutputs(project, t.id, names, routed > 0)}>
        {routed ? 'All in this track again' : 'Each into a bus of its own'}
      </button>
    </div>
  );
}

/** What's known of a plugin (its profile, data/plugin-profiles on the host), fetched once a window opens. */
interface Profile {
  macros?: Record<string, string>;
  outputs?: Record<string, string>;
  realtime?: boolean;
  notes?: string;
}
const profiles = new Map<string, Promise<Profile | null>>();
function useProfile(p: { format: string; uid: string }): Profile | null {
  const key = `${p.format}|${p.uid}`;
  const [got, setGot] = useState<Profile | null>(null);
  useEffect(() => {
    let had = profiles.get(key);
    if (!had) {
      had = fetch(`/api/plugin-profiles?${new URLSearchParams({ format: p.format, uid: p.uid })}`)
        .then((r) => (r.ok ? (r.json() as Promise<{ profile: Profile | null }>) : { profile: null }))
        .then((r) => r.profile)
        .catch(() => null);
      profiles.set(key, had);
    }
    let live = true;
    void had.then((x) => {
      if (live) setGot(x);
    });
    return () => {
      live = false;
    };
  }, [key, p.format, p.uid]);
  return got;
}

interface Sound {
  id: string;
  name: string;
}

/** Its sounds kept under names (on the host, for any song): one used here, or the one it has now kept. */
function SoundsRow({ at }: { at: HostedAt }) {
  const project = useApp((s) => s.project);
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const p = at.hosted.plugin;
  const q = `?${new URLSearchParams({ format: p.format, uid: p.uid })}`;
  const load = useCallback(
    () =>
      fetch(`/api/plugin-sounds${q}`)
        .then((r) => r.json() as Promise<{ sounds?: Sound[] }>)
        .then((r) => setSounds(r.sounds ?? []))
        .catch(() => setSounds([])),
    [q],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!project) return null;
  const use = async (id: string) => {
    const s = sounds?.find((x) => x.id === id);
    const r = await fetch(`/api/plugin-sounds/${id}/use${q}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: project.id }),
    });
    if (!r.ok) return toast('That sound couldn’t be used', 'error');
    const state = (await r.json()) as { file: string; sha256: string; bytes: number };
    const now = store.get().project;
    const at2 = now ? hostedAt(now, at.owner, at.slot === 'instrument' ? null : at.key) : null;
    if (!now || !at2) return;
    apply(
      at.slot === 'instrument'
        ? [
            {
              op: 'updateTrack',
              track: at.owner,
              patch: { instrument: { ...(at2.hosted as PluginInstrument), state } },
            },
          ]
        : [{ op: 'updatePlugin', target: at.owner, plugin: at.key, patch: { hosted: { ...at2.hosted, state } } }],
      `${p.name}: the sound "${s?.name ?? ''}"`,
    );
  };
  const keep = async (name: string) => {
    // (the state the song keeps of it now; on its own default sound so far, it's asked for one first)
    let file = hostedAt(store.get().project as Project, at.owner, at.slot === 'instrument' ? null : at.key)?.hosted
      .state?.file;
    if (!file) {
      await hosted.ask(at.key, 'state').catch(() => null);
      for (let i = 0; i < 30 && !file; i++) {
        await new Promise((d) => setTimeout(d, 200));
        file = hostedAt(store.get().project as Project, at.owner, at.slot === 'instrument' ? null : at.key)?.hosted
          .state?.file;
      }
    }
    if (!file) return toast('Its sound couldn’t be read from it', 'error');
    const r = await fetch('/api/plugin-sounds', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: project.id, file, name }),
    });
    if (!r.ok) return toast('That sound couldn’t be kept', 'error');
    toast(`Kept as "${name}": any ${p.name} can use it`, 'info');
    void load();
  };
  return (
    <div className="hstack wrap hosted-sounds">
      {sounds?.length ? (
        <select
          className="input"
          value=""
          aria-label="Use a kept sound"
          onChange={(e) => {
            if (e.target.value) void use(e.target.value);
          }}
        >
          <option value="">Use a kept sound…</option>
          {sounds.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      ) : null}
      {naming === null ? (
        <button type="button" className="btn" onClick={() => setNaming('')}>
          Keep this sound…
        </button>
      ) : (
        <form
          className="hstack"
          onSubmit={(e) => {
            e.preventDefault();
            const name = naming.trim();
            setNaming(null);
            if (name) void keep(name);
          }}
        >
          <input
            className="input"
            placeholder="Its name"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            // biome-ignore lint/a11y/noAutofocus: the name is what's asked for next
            autoFocus
          />
          <button type="submit" className="btn primary">
            Keep
          </button>
        </form>
      )}
    </div>
  );
}

/** Its own window, on this computer's screen. */
export function openOwnWindow(at: HostedAt, title: string): void {
  hosted
    .openWindow(at.key, title)
    .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error'));
}

/**
 * HO[LO]'s window for an installed plugin: who it is and where it plays, a button for its own window,
 * and every parameter by name (what the agent and the lanes use too).
 */
export function HostedPluginWindow({
  at,
  title,
  phone,
  onClose,
}: {
  at: HostedAt;
  title: string;
  phone: boolean;
  onClose: () => void;
}) {
  const snap = useHosted();
  const project = useApp((x) => x.project);
  const s = snap.status[at.key];
  const macros = useProfile(at.hosted.plugin)?.macros ?? {};
  // (on a plugin host linked here: its parameters and its window are reached through the server)
  const remote = hosted.remoteOf(at.hosted);
  const here = hosted.plays(at.hosted) || !!remote;
  const [filter, setFilter] = useState('');
  const [values, setValues] = useState<Record<number, { value: number; text: string }>>({});
  const params = useMemo(() => {
    const all = (s?.params ?? []).filter((p) => !p.hidden);
    const f = filter.trim().toLowerCase();
    return f ? all.filter((p) => p.name.toLowerCase().includes(f) || (p.group ?? '').toLowerCase().includes(f)) : all;
  }, [s?.params, filter]);
  const set = (index: number, value: number) => {
    setValues((v) => ({ ...v, [index]: { value, text: v[index]?.text ?? '' } }));
    hosted
      .ask(at.key, 'set', { index, value })
      .then((r) => setValues((v) => ({ ...v, [index]: { value, text: String(r.text ?? '') } })))
      .catch(() => {});
  };
  const p = at.hosted.plugin;
  return (
    <Floating
      width={440}
      phone={phone}
      className="hosted-plugin"
      label={`${p.name}, ${title}`}
      header={
        <>
          <span className="grow">{p.name}</span>
          <span className="dim">{title}</span>
        </>
      }
      onClose={onClose}
    >
      <div className="vstack hosted-body">
        <div className="dim">
          {[p.vendor, formatName(p.format), p.version].filter(Boolean).join(' · ')} · {hostWords(at.hosted, snap)}
        </div>
        <div className="hstack wrap">
          <span className={`hosted-state ${s?.status ?? ''}`}>
            {statusWords(at.hosted, s, snap, insteadWords(project, at.owner, at.slot))}
          </span>
          {here && s?.status === 'ready' && s.editor !== false && (
            <button type="button" className="btn" onClick={() => openOwnWindow(at, `${title} · ${p.name}`)}>
              {s.window
                ? 'Bring its window to the front'
                : remote
                  ? `Open its window on ${remote.name}`
                  : 'Open its window'}
            </button>
          )}
          {here && (s?.status === 'crashed' || s?.status === 'error') && (
            <button type="button" className="btn" onClick={() => void hosted.ask(at.key, 'restart').catch(() => {})}>
              Restart
            </button>
          )}
          {!here && hosted.installed(p) && snap.host && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                const project = store.get().project;
                if (project) playHere(project, at);
              }}
            >
              Play it on this computer
            </button>
          )}
        </div>
        {at.slot === 'instrument' && <OutputsRow at={at} />}
        {here && <SoundsRow at={at} />}
        {remote && s?.status === 'ready' && s.editor !== false && remote.windows && (
          <RemoteView at={at} title={`${title} · ${at.hosted.plugin.name}`} />
        )}
        {here && s?.params && (
          <>
            <input
              type="search"
              className="input"
              placeholder={`Find among ${s.params.length} parameters`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="hosted-params">
              {/* (its macros first, by the names its profile gives them) */}
              {[...params]
                .sort((a, b) => (macros[b.index] ? 1 : 0) - (macros[a.index] ? 1 : 0))
                .slice(0, 400)
                .map((q) => {
                  const shown = values[q.index] ?? { value: q.value, text: q.text };
                  const macro = macros[q.index];
                  return (
                    <label key={q.index} className={`hosted-param${macro ? ' macro' : ''}`}>
                      <span className="name" title={q.group ? `${q.group}: ${q.name}` : q.name}>
                        {macro ?? q.name}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={q.steps ? 1 / q.steps : 0.001}
                        value={shown.value}
                        disabled={q.readonly}
                        onChange={(e) => set(q.index, Number(e.target.value))}
                      />
                      <span className="value">{shown.text || q.text}</span>
                    </label>
                  );
                })}
              {params.length > 400 && <div className="dim">…and {params.length - 400} more: find one by name</div>}
            </div>
          </>
        )}
        {!here && (
          <div className="dim">
            Its sound is kept with the song; where it plays, the song plays it. Here,{' '}
            {insteadWords(project, at.owner, at.slot) === 'its render plays here'
              ? 'its track plays the render it was frozen to.'
              : at.slot === 'insert'
                ? 'its strip plays without it.'
                : 'its track is silent until it’s frozen there.'}
          </div>
        )}
      </div>
    </Floating>
  );
}

/** Settings › Plugins: what's on this computer, what was set aside, and where to look. */
export function PluginsSettings() {
  const snap = useHosted();
  const engine = useSyncExternalStore(companion.subscribe, companion.snapshot);
  const [folders, setFolders] = useState<Record<string, string>>({});
  // (a phone's Audio page has no HO[LO] Engine to point to: it can't run one)
  const folded = useFolded();
  if (!engine.version)
    return (
      <Section label="Installed plugins">
        <span className="muted">
          Your VST3, CLAP, Audio Unit and LV2 plugins play through HO[LO] Engine, on the computer they’re installed on.{' '}
          {folded
            ? 'Start HO[LO] Engine on that computer and they’re found by themselves.'
            : 'Start HO[LO] Engine on this computer (Audio settings say how) and they’re found by themselves.'}
        </span>
      </Section>
    );
  if (!snap.host)
    return (
      <Section label="Installed plugins">
        <span className="muted">
          This HO[LO] Engine is from before installed plugins: download the newest from Audio settings.
        </span>
      </Section>
    );
  const byFormat = new Map<string, number>();
  for (const c of snap.catalog) byFormat.set(c.format, (byFormat.get(c.format) ?? 0) + 1);
  return (
    <div className="vstack plugins-settings">
      <Section
        label={`Installed plugins on ${snap.host.name}`}
        hint="Each plays in a process of its own: one that crashes takes only itself with it."
      >
        <span className="muted">
          {snap.scanning
            ? 'Looking for plugins…'
            : `${snap.catalog.length} found${[...byFormat].length ? `: ${[...byFormat].map(([f, n]) => `${n} ${formatName(f)}`).join(', ')}` : ''}.`}
        </span>
        <div className="hstack" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => companion.scanPlugins()}>
            Look for new ones
          </button>
          <button type="button" className="btn" onClick={() => companion.scanPlugins({ all: true })}>
            Look at every plugin again
          </button>
        </div>
      </Section>
      {snap.blocked.length > 0 && (
        <Section label="Set aside" hint="These crashed or hung while they were looked at, so they aren’t offered.">
          {snap.blocked.map((b) => (
            <div key={`${b.format}|${b.file}`} className="hstack blocked-plugin">
              <span className="grow">
                {b.file}{' '}
                <span className="dim">
                  ({formatName(b.format)}): {b.reason}
                </span>
              </span>
              <button type="button" className="btn" onClick={() => companion.scanPlugins({ retry: [b.file] })}>
                Try again
              </button>
            </div>
          ))}
        </Section>
      )}
      <Section label="Where to look" hint="Besides each format’s usual folders: one folder a line.">
        {snap.formats
          .filter((f) => f !== 'au')
          .map((f) => (
            <label key={f} className="vstack">
              <span className="muted">{formatName(f)}</span>
              <textarea
                className="input"
                rows={2}
                value={folders[f] ?? (snap.folders[f] ?? []).join('\n')}
                onChange={(e) => setFolders((x) => ({ ...x, [f]: e.target.value }))}
                onBlur={() => {
                  const v = folders[f];
                  if (v === undefined) return;
                  companion.setPluginFolders(
                    f,
                    v
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean),
                  );
                }}
              />
            </label>
          ))}
      </Section>
    </div>
  );
}

/** A hosted insert's name in its slot. */
export function hostedSlotName(p: Plugin): string {
  return p.hosted?.plugin.name ?? 'Plugin';
}
