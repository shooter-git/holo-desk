/**
 * Comments: plain words people keep with a track ("recorded with an SM-57, the room had high
 * ceilings") or with the song. They're never heard. A track that has some shows a small mark after
 * its name; the words are typed here, opened from its menu, the Inspector or the mark itself.
 */
import { COMMENT_MAX, type Track } from '@holo/session';
import { MessageSquareText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { updateTrack } from '../app/actions.ts';
import { isTouch } from '../app/layout.ts';
import { store, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

/** A comment's first line, for a tip or a row: the words alone, cut short when long. */
export function commentLine(text: string | undefined, max = 60): string {
  const first = (text ?? '').trim().split('\n')[0]?.trim() ?? '';
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/** The mark after a track's name while it has comments: its tip is their start, pressing it opens them. */
export function CommentMark({ track }: { track: Track }) {
  if (!track.comment?.trim()) return null;
  return (
    <button
      type="button"
      className="comment-mark"
      title={`${commentLine(track.comment, 120)}\n(comments: click to read or edit)`}
      aria-label={`${track.name}’s comments`}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        openTrackComments(track.id);
      }}
    >
      <MessageSquareText aria-hidden="true" />
    </button>
  );
}

export function openTrackComments(track: string): void {
  store.set({ comments: { track } });
}

/** The comments being read or typed: whose, from the store (gone, it shows nothing). */
export function CommentsDialog() {
  const open = useApp((s) => s.comments);
  const project = useApp((s) => s.project);
  if (!open || !project) return null;
  const track = project.tracks.find((t) => t.id === open.track);
  if (!track) return null;
  return (
    <CommentsBox
      key={track.id}
      title={`${track.name}: comments`}
      text={track.comment ?? ''}
      placeholder="What’s worth remembering about this track: the microphone, the room, the take, what’s still to do…"
      onSave={(text) => updateTrack(track.id, { comment: text }, 'Track Comments')}
    />
  );
}

/** The box itself, a track's or the song's: what's typed is kept, as one undo step, when it closes. */
export function CommentsBox({
  title,
  text,
  placeholder,
  onSave,
}: {
  title: string;
  text: string;
  placeholder: string;
  onSave: (text: string) => void;
}) {
  const [value, setValue] = useState(text);
  const done = useRef(false);
  const close = () => {
    if (done.current) return;
    done.current = true;
    const next = value.replace(/\s+$/, '');
    if (next !== text.replace(/\s+$/, '')) onSave(next);
    store.set({ comments: null });
  };
  return (
    <Dialog
      title={title}
      className="comments-dialog"
      onClose={close}
      footer={
        <button type="button" className="btn primary" onClick={close}>
          Done
        </button>
      }
    >
      <CommentsText label={title} value={value} placeholder={placeholder} onChange={setValue} />
    </Dialog>
  );
}

/**
 * The words themselves. A keyboard's caret is put after them at once; a finger's isn't while there
 * are words to read (a phone's keyboard would cover them): a tap puts it there.
 */
export function CommentsText({
  label,
  value,
  placeholder,
  disabled = false,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  disabled?: boolean;
  onChange: (text: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = field.current;
    if (disabled || !el || (isTouch() && el.value.trim())) return;
    // (a frame on: the box around it takes the keyboard for itself first, useFocusInside)
    const frame = requestAnimationFrame(() => {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [disabled]);
  return (
    <textarea
      ref={field}
      className="input comments-text"
      aria-label={label}
      value={value}
      disabled={disabled}
      maxLength={COMMENT_MAX}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      // (the studio's keys stay out of it; Escape still closes the box)
      onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}
    />
  );
}
