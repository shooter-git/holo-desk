/**
 * A track's look, chosen: its icon (one of TRACK_ICONS, or the one it shows by itself) and its colour;
 * or a stack's colour, which its tracks take shades of. Each choice is a step of its own, and the
 * dialog stays open for the next until it's closed.
 */
import {
  FAMILY_COLORS,
  isTrackColor,
  isTrackIcon,
  newTrackColor,
  type Project,
  type Stack,
  shade,
  stackAutoColor,
  TRACK_ICONS,
  type Track,
} from '@holo/session';
import { type CSSProperties, useEffect, useRef } from 'react';
import { updateTrack } from '../app/actions.ts';
import { setStackColor } from '../app/stack-actions.ts';
import { store, useApp } from '../app/store.ts';
import { libraryLookup } from '../audio/samples.ts';
import { Dialog } from './Dialogs.tsx';
import { autoIcon, ICONS, useLibraryPacks } from './track-icons.tsx';

/** The colours on offer, a column each: the families' (what new tracks take), in hue order, and a grey. */
const HUES: [color: string, name: string, of: string][] = [
  [FAMILY_COLORS.drums, 'Red', 'drums'],
  [FAMILY_COLORS.brass, 'Orange', 'brass'],
  [FAMILY_COLORS.keys, 'Yellow', 'piano and keys'],
  [FAMILY_COLORS.bass, 'Brown', 'bass'],
  [FAMILY_COLORS.guitar, 'Lime', 'guitars'],
  [FAMILY_COLORS.strings, 'Green', 'strings'],
  [FAMILY_COLORS.woodwinds, 'Cyan', 'woodwinds'],
  [FAMILY_COLORS.bells, 'Sky blue', 'bells'],
  [FAMILY_COLORS.pad, 'Blue', 'pads'],
  [FAMILY_COLORS.synth, 'Purple', 'synths'],
  [FAMILY_COLORS.voice, 'Pink', 'voices'],
  ['#8a93a3', 'Grey', ''],
];

/** Each colour lighter, as it is, and darker: three rows. */
const SWATCHES = [14, 0, -14].flatMap((step) =>
  HUES.map(([color, name, of]) => {
    const how = step > 0 ? `Light ${name.toLowerCase()}` : step < 0 ? `Dark ${name.toLowerCase()}` : name;
    return { color: shade(color, step), name: of ? `${how} (${of})` : how };
  }),
);

/** Whose look the dialog chooses, and the song it's in (gone, the dialog shows nothing). */
export function LookPicker() {
  const look = useApp((s) => s.look);
  const project = useApp((s) => s.project);
  if (!look || !project) return null;
  const close = () => store.set({ look: null });
  if ('track' in look) {
    const track = project.tracks.find((t) => t.id === look.track);
    return track ? <TrackLook track={track} project={project} onClose={close} /> : null;
  }
  const stack = project.stacks?.find((s) => s.id === look.stack);
  return stack ? <StackLook stack={stack} project={project} onClose={close} /> : null;
}

function Done({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="btn primary" onClick={onClose}>
      Done
    </button>
  );
}

function TrackLook({ track, project, onClose }: { track: Track; project: Project; onClose: () => void }) {
  const lookup = libraryLookup(useLibraryPacks());
  const auto = autoIcon(track, lookup);
  const chosen = isTrackIcon(track.icon) ? track.icon : null;
  const { Icon: AutoIcon, label: autoLabel } = ICONS[auto];
  // its instrument's colour: the family's, in a shade the other tracks haven't taken
  const own = newTrackColor(
    project.tracks.filter((t) => t.id !== track.id),
    track,
    lookup,
  );
  return (
    <Dialog
      title={`${track.name}: icon and color`}
      className="look-picker"
      onClose={onClose}
      footer={<Done onClose={onClose} />}
    >
      <h3 className="look-heading">Icon</h3>
      <div className="look-icons" style={{ '--c': track.color } as CSSProperties}>
        <button
          type="button"
          className="look-icon auto"
          aria-pressed={!chosen}
          title={`Automatic: ${autoLabel.toLowerCase()}, from what it plays (it follows its instrument)`}
          onClick={() => chosen && updateTrack(track.id, { icon: '' }, 'Track Icon')}
        >
          <AutoIcon aria-hidden="true" />
          <span>Auto</span>
        </button>
        {TRACK_ICONS.map((id) => {
          const { Icon, label } = ICONS[id];
          return (
            <button
              key={id}
              type="button"
              className="look-icon"
              aria-pressed={chosen === id}
              aria-label={label}
              title={label}
              onClick={() => chosen !== id && updateTrack(track.id, { icon: id }, 'Track Icon')}
            >
              <Icon aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <h3 className="look-heading">Color</h3>
      <ColorChoice
        current={track.color}
        auto={{ color: own, title: 'From its instrument: its family’s color' }}
        onPick={(color) => updateTrack(track.id, { color: color ?? own }, 'Track Color')}
      />
    </Dialog>
  );
}

function StackLook({ stack, project, onClose }: { stack: Stack; project: Project; onClose: () => void }) {
  const lookup = libraryLookup(useLibraryPacks());
  const members = project.tracks.filter((t) => t.stack === stack.id);
  const auto = stackAutoColor(members, lookup) ?? '#8a93a3';
  // (a stack with no colour of its own shows its first track's)
  const current = stack.color ?? members[0]?.color ?? auto;
  return (
    <Dialog
      title={`${stack.name}: color`}
      className="look-picker"
      onClose={onClose}
      footer={<Done onClose={onClose} />}
    >
      <p className="look-note">Its tracks take shades of it, lighter to darker from the top.</p>
      <ColorChoice
        current={current}
        auto={{ color: auto, title: 'From its tracks: the color most of them share' }}
        onPick={(color) => setStackColor(stack.id, color)}
      />
    </Dialog>
  );
}

/**
 * The colours to choose from: the automatic one (`null` to `onPick`), the swatches, and any colour of
 * one's own (taken when its picker closes, not at every move in it: one step).
 */
function ColorChoice({
  current,
  auto,
  onPick,
}: {
  current: string;
  auto: { color: string; title: string };
  onPick: (color: string | null) => void;
}) {
  const now = current.toLowerCase();
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const done = () => {
      if (isTrackColor(el.value) && el.value.toLowerCase() !== now) pick.current(el.value.toLowerCase());
    };
    el.addEventListener('change', done);
    return () => el.removeEventListener('change', done);
  }, [now]);
  const listed = SWATCHES.some((s) => s.color === now);
  return (
    <div className="look-colors">
      <button
        type="button"
        className="look-swatch auto"
        style={{ '--c': auto.color } as CSSProperties}
        aria-pressed={now === auto.color.toLowerCase()}
        title={auto.title}
        onClick={() => onPick(null)}
      >
        <span>Auto</span>
      </button>
      <div className="look-swatches">
        {SWATCHES.map((s) => (
          <button
            key={s.color}
            type="button"
            className="look-swatch"
            style={{ '--c': s.color } as CSSProperties}
            aria-pressed={now === s.color}
            aria-label={s.name}
            title={s.name}
            onClick={() => now !== s.color && onPick(s.color)}
          />
        ))}
      </div>
      <label
        className={`look-custom${!listed && now !== auto.color.toLowerCase() ? ' on' : ''}`}
        title="Any color of your own"
      >
        <input ref={input} key={now} type="color" defaultValue={isTrackColor(current) ? now : '#8a93a3'} />
        <span>Custom</span>
      </label>
    </div>
  );
}
