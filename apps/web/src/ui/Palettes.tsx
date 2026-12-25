/**
 * The Library's palettes: packs of ready-made sounds, each an instrument with its effects, room and
 * level. A click installs the packs a sound plays (one at a time, showing how far it has got) and
 * adds it as a new track. A sound that needs a synth, an effect or a pack this HO[LO] doesn't have yet
 * shows as coming.
 */
import type { Preset, TrackData } from '@holo/agent/edits';
import { checkSound, type PackSound, SOUND_FAMILIES, soundPacks, soundSampler } from '@holo/session';
import { Download, Palette } from 'lucide-react';
import { memo, useEffect, useMemo, useSyncExternalStore } from 'react';
import { addSound } from '../app/actions.ts';
import { diskSize } from '../app/disk-size.ts';
import { store } from '../app/store.ts';
import { addYourSound, deletePreset, renamePreset, usePresets } from '../app/your-presets.ts';
import { type AvailablePack, installs, useInstalls } from '../audio/installs.ts';
import { library, type PackSummary } from '../audio/samples.ts';
import { useHold } from './hold.ts';
import { openMenu } from './menu.tsx';
import { type Field, rank, WEIGHT, words } from './search.ts';
import { soundFamilyIcon } from './track-icons.tsx';

/** A palette as the Library shows it: from the pinned maps, or (offline) as it was installed. */
interface PaletteView {
  id: string;
  name: string;
  description?: string;
  sounds: PackSound[];
  requires: string[];
}

export type SoundState =
  | { kind: 'ready' }
  /** Its packs aren't installed yet: what a click installs, and the room they take. */
  | { kind: 'install'; ids: string[]; bytes: number }
  /** It needs something this HO[LO] doesn't have yet. */
  | { kind: 'coming'; why: string };

/** Whether a sound can play here: everything it needs is installed, can be, or isn't in this HO[LO] yet. */
export function soundState(
  sound: PackSound,
  installed: Map<string, PackSummary>,
  available: Map<string, AvailablePack>,
): SoundState {
  const { missing, problems } = checkSound(sound);
  if (missing.length) return { kind: 'coming', why: `Needs ${missing.join(' and ')}, coming to HO[LO]` };
  if (problems.length) return { kind: 'coming', why: problems.join('; ') };
  const sampler = soundSampler(sound);
  const ids: string[] = [];
  let bytes = 0;
  for (const id of soundPacks(sound)) {
    const have = installed.get(id);
    const pinned = available.get(id);
    if (!have && !pinned) return { kind: 'coming', why: `Plays the "${id}" pack, coming to HO[LO]` };
    if (sampler?.pack === id) {
      const names = (have ?? pinned)?.instruments.map((i) => i.name) ?? [];
      if (!names.includes(sampler.name))
        return { kind: 'coming', why: `Plays ${sampler.name}, which ${(have ?? pinned)?.name} doesn't have yet` };
    }
    if (!have) {
      ids.push(id);
      bytes += pinned?.bytes ?? 0;
    }
  }
  return ids.length ? { kind: 'install', ids, bytes } : { kind: 'ready' };
}

function useInstalledPacks() {
  return useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
}

/** Add a sound: its packs installed first when they aren't. */
async function pickSound(palette: PaletteView, sound: PackSound, state: SoundState, overlay: boolean) {
  if (state.kind === 'coming') return;
  if (state.kind === 'install') {
    const ok = await installs.install(state.ids, `${palette.id}/${sound.name}`);
    if (!ok) return;
  }
  addSound(sound);
  // on a tablet the Library slides over the tracks: the choice made, it slides away
  if (overlay) store.set({ library: false });
}

/** The palettes, or what a search finds in them. (Memoized, as Your sounds is: neither shows the selected track, which the Library does.) */
export const Palettes = memo(function Palettes({ query, overlay }: { query: string; overlay: boolean }) {
  const { packs, job, queue } = useInstalls();
  const installedPacks = useInstalledPacks();
  // the pinned maps (More packs asks for them too; whichever comes first fills both)
  useEffect(() => {
    if (!installs.state.packs) void installs.load();
  }, []);

  const installed = useMemo(() => new Map(installedPacks.map((p) => [p.id, p])), [installedPacks]);
  const available = useMemo(() => new Map((packs ?? []).map((p) => [p.id, p])), [packs]);
  const palettes = useMemo(() => {
    const out = new Map<string, PaletteView>();
    // as installed (what plays offline), then as pinned now
    for (const p of [...installedPacks, ...(packs ?? [])]) {
      const sounds = (p as { sounds?: PackSound[] }).sounds;
      if (!sounds?.length) continue;
      const description = (p as { description?: string }).description;
      out.set(p.id, {
        id: p.id,
        name: p.name,
        ...(description ? { description } : {}),
        sounds,
        requires: (p as { requires?: string[] }).requires ?? [],
      });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [installedPacks, packs]);

  const q = words(query);
  const shown = palettes.map((p) => ({ palette: p, sounds: q.length ? [] : p.sounds })).filter((x) => x.sounds.length);
  // while searching, every palette's sounds are one list, best match first
  const found = useMemo(
    () =>
      rank(
        words(query),
        palettes.flatMap((palette) => palette.sounds.map((sound) => ({ palette, sound }))),
        ({ palette, sound }): Field[] => [
          { text: sound.name, weight: WEIGHT.title },
          { text: sound.family, weight: WEIGHT.category },
          { text: palette.name, weight: WEIGHT.source },
          { text: sound.note ?? '', weight: WEIGHT.note },
        ],
      ).map((r) => r.item),
    [palettes, query],
  );
  if (!shown.length && !found.length) return null;
  const busy = !!queue || job?.state === 'running';
  const row = (palette: PaletteView, s: PackSound, where?: string) => {
    const st = soundState(s, installed, available);
    const waiting = queue?.label === `${palette.id}/${s.name}`;
    return (
      <SoundRow
        key={`${palette.id}/${s.name}`}
        palette={palette}
        sound={s}
        state={st}
        waiting={waiting}
        progress={waiting ? Math.round(((job?.done ?? 0) / Math.max(1, job?.total ?? 1)) * 100) : 0}
        busy={busy}
        available={available}
        where={where}
        overlay={overlay}
      />
    );
  };

  return (
    <details className="disclosure palettes">
      <summary>
        Palettes{' '}
        <span className="meta muted pack-license">
          {q.length ? `${found.length} found` : `${palettes.length} sets of sounds`}
        </span>
      </summary>
      <div className="muted palettes-hint">
        Ready-made sounds: a click adds a new track with the sound’s effects and room, installing what it plays first.
      </div>
      {q.length > 0 && (
        <div className="list">
          {found.map(({ palette, sound }) => row(palette, sound, `${palette.name} · ${sound.family}`))}
        </div>
      )}
      <div className="palette-list">
        {shown.map(({ palette, sounds }) => {
          const mine = queue?.label.startsWith(`${palette.id}/`) ? queue : null;
          const ready = sounds.filter((s) => soundState(s, installed, available).kind !== 'coming').length;
          const families = [
            ...SOUND_FAMILIES.filter((f) => sounds.some((s) => s.family === f)),
            ...new Set(sounds.map((s) => s.family).filter((f) => !(SOUND_FAMILIES as readonly string[]).includes(f))),
          ];
          return (
            <details key={palette.id} className="palette">
              <summary>
                <Palette size={14} className="muted" />
                <span>{palette.name}</span>
                <span className="meta muted">
                  {ready === sounds.length ? '' : `${ready} of `}
                  {sounds.length} sound{sounds.length === 1 ? '' : 's'}
                </span>
              </summary>
              {palette.description && <div className="muted palette-about">{palette.description}</div>}
              {mine && (
                <div className="palette-progress" role="status">
                  <div className="muted">
                    {mine.label.slice(palette.id.length + 1)}: installing{' '}
                    {installs.pack(mine.ids[mine.at] ?? '')?.name ?? mine.ids[mine.at]}
                    {mine.ids.length > 1 ? ` (${mine.at + 1} of ${mine.ids.length})` : ''}
                  </div>
                  <progress
                    max={Math.max(1, job?.total ?? 1)}
                    value={job?.state === 'running' ? job.done : 0}
                    aria-label={`Installing for ${mine.label.slice(palette.id.length + 1)}`}
                  />
                  {job?.state === 'running' && <span className="muted">{job.line}</span>}
                </div>
              )}
              {families.map((family) => (
                <div key={family}>
                  <div className="label category">{family}</div>
                  <div className="list">{sounds.filter((s) => s.family === family).map((s) => row(palette, s))}</div>
                </div>
              ))}
            </details>
          );
        })}
      </div>
    </details>
  );
});

/** A palette's sound: a click adds it (installing what it plays first), or why it can't be yet. */
function SoundRow({
  palette,
  sound: s,
  state: st,
  waiting,
  progress,
  busy,
  available,
  where,
  overlay,
}: {
  palette: PaletteView;
  sound: PackSound;
  state: SoundState;
  /** its packs are installing now, `progress` percent of the way */
  waiting: boolean;
  progress: number;
  busy: boolean;
  available: Map<string, AvailablePack>;
  /** where it comes from (a search's results are one list): its palette and family */
  where?: string | undefined;
  overlay: boolean;
}) {
  const Icon = soundFamilyIcon(s.family);
  const meta =
    st.kind === 'coming' ? 'coming' : waiting ? `${progress}%` : st.kind === 'install' ? diskSize(st.bytes) : '';
  const title =
    st.kind === 'coming'
      ? st.why
      : st.kind === 'install'
        ? `${s.note ? `${s.note} ` : ''}A click installs ${st.ids
            .map((id) => available.get(id)?.name ?? id)
            .join(' and ')} (${diskSize(st.bytes)}) first.`
        : s.note;
  return (
    <button
      type="button"
      className={`list-item sound${st.kind === 'coming' ? ' coming' : ''}`}
      disabled={st.kind === 'coming' || (busy && st.kind === 'install')}
      title={title}
      onClick={() => void pickSound(palette, s, st, overlay)}
    >
      <Icon size={14} className="muted" />
      <span className="sound-text">
        <span>{s.name}</span>
        {where && <span className="muted item-where">{where}</span>}
        {s.note && <span className="muted sound-note">{s.note}</span>}
      </span>
      {meta && (
        <span className="meta">
          {st.kind === 'install' && !waiting && <Download size={11} />} {meta}
        </span>
      )}
    </button>
  );
}

/**
 * Your sounds: tracks and instruments you saved as sounds (a track's menu, or `holo sound save`), kept
 * on the host for every song and device, by family. A click adds one as a new track, as a palette's
 * sound is added (its room's bus reused or made); its menu renames or deletes it.
 */
export const YourSounds = memo(function YourSounds({ query, overlay }: { query: string; overlay: boolean }) {
  const all = [...usePresets('track'), ...usePresets('sound')];
  const q = words(query);
  const shown = q.length ? all.filter((p) => q.every((w) => `${p.name} ${p.type}`.toLowerCase().includes(w))) : all;
  if (!all.length || (q.length && !shown.length)) return null;
  const familyOf = (p: Preset) => (p.kind === 'track' ? (p.data as TrackData).family : 'Instruments');
  const families = [...new Set(shown.map(familyOf))].sort(
    (a, b) =>
      (SOUND_FAMILIES as readonly string[]).indexOf(a) - (SOUND_FAMILIES as readonly string[]).indexOf(b) ||
      a.localeCompare(b),
  );
  return (
    <details className="disclosure palettes your-sounds" open={q.length > 0 || undefined}>
      <summary>
        Your sounds <span className="meta muted pack-license">{shown.length}</span>
      </summary>
      <div className="muted palettes-hint">
        Tracks and instruments you saved: a click adds one as a new track. Hold or right-click one to rename or delete
        it.
      </div>
      {families.map((family) => (
        <div key={family}>
          <div className="label category">{family}</div>
          <div className="list">
            {shown
              .filter((p) => familyOf(p) === family)
              .map((p) => (
                <YourSoundRow key={p.id} preset={p} family={familyOf(p)} overlay={overlay} />
              ))}
          </div>
        </div>
      ))}
    </details>
  );
});

/** One of your sounds: a click (or a tap) adds it; a right-click or a finger held on it renames or deletes it. */
function YourSoundRow({ preset: p, family, overlay }: { preset: Preset; family: string; overlay: boolean }) {
  const hold = useHold();
  const Icon = soundFamilyIcon(family);
  const menu = (x: number, y: number) =>
    openMenu(x, y, [
      { heading: p.name },
      { label: 'Rename…', onSelect: () => void renamePreset(p) },
      { label: 'Delete', danger: true, onSelect: () => void deletePreset(p) },
    ]);
  return (
    <button
      type="button"
      className="list-item sound"
      title={p.kind === 'track' ? 'With its effects and room' : 'Its instrument'}
      onPointerDown={(e) => hold.down(e, menu)}
      onContextMenu={(e) => hold.context(e, menu)}
      onClick={() => {
        if (hold.opened) return;
        addYourSound(p);
        if (overlay) store.set({ library: false });
      }}
    >
      <Icon size={14} className="muted" />
      <span className="sound-text">
        <span>{p.name}</span>
        <span className="muted sound-note">{p.kind === 'track' ? 'a track: its effects and room' : p.type}</span>
      </span>
    </button>
  );
}
