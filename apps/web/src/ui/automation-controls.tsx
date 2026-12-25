/**
 * Automation on the controls themselves: a track's A button (how it records: Read, Touch, Latch,
 * Write), and what a fader, a pan or a knob shows as the song plays (its lane's value as it moves, or
 * the hand's while it's being recorded, with a red ring).
 */
import { automationTargets, type Channel, findLane, type Track } from '@holo/session';
import { useState } from 'react';
import { apply } from '../app/actions.ts';
import {
  isRecording,
  laneValueNow,
  MODE_LETTER,
  MODE_WORDS,
  pressedMode,
  pressTrackMode,
  type TrackMode,
  trackMode,
  useAutoVersion,
  useRecording,
} from '../app/auto-record.ts';
import { useApp } from '../app/store.ts';
import { useFrame } from './frame.ts';

/** A track's mode now (following its lanes and the passes, and not the rest of the song). */
export function useTrackMode(track: Track | undefined): TrackMode {
  useAutoVersion();
  return useApp((s) => (s.project && track ? trackMode(s.project, track) : 'read'));
}

/**
 * A track's A button: A while it reads, T, L or W while it records (Touch, Latch, Write), a press
 * going on to the next (Write asks once per song). Lit in the record colour while the track records.
 */
export function AutoChip({ track, label }: { track: Track; label?: string }) {
  const mode = useTrackMode(track);
  const song = useApp((s) => s.project?.id ?? '');
  const title = `Automation, ${MODE_WORDS[mode]}. Press for ${MODE_WORDS[pressedMode(song, mode)].split(':')[0]}`;
  return (
    <button
      type="button"
      className={`chip auto mode-${mode}${mode === 'read' ? '' : ' on'}`}
      title={title}
      aria-label={`${label ?? track.name} automation: ${MODE_WORDS[mode].split(':')[0]}`}
      disabled={!!track.inactive}
      onClick={() => pressTrackMode(track.id, mode, apply)}
    >
      {/* (Read is the A of automation: an R beside the record-arm's would read as that) */}
      {mode === 'read' ? 'A' : MODE_LETTER[mode]}
    </button>
  );
}

/**
 * What a track's setting shows: as the song plays, its lane's value as it moves (what's heard), and
 * while it's being recorded the hand's (the value as set); otherwise the value as set. `recording`:
 * it's being recorded now (its red ring). A bus or Stereo Out (`owner` undefined) shows its value.
 */
export function useShown(
  owner: string | undefined,
  channel: Channel | undefined,
  param: string,
  value: number,
): { value: number; recording: boolean } {
  const recording = useRecording(owner, param);
  const playing = useApp((s) => s.playing);
  const laned = !!channel && !!owner && !!findLane(channel, param)?.points.length;
  const active = laned && playing && !recording;
  const [heard, setHeard] = useState<number | null>(null);
  const project = useApp((s) => (active ? s.project : null));
  useFrame(() => {
    if (!active || !channel || !owner) return;
    if (isRecording(owner, param)) return;
    const stepped = param === 'mute' || (project ? stepsOf(project, channel, param) : false);
    const v = laneValueNow(channel, param, stepped);
    setHeard((h) => (h === v ? h : v));
  });
  return { value: active && heard !== null ? heard : value, recording };
}

const stepped = new WeakMap<Channel, Map<string, boolean>>();
function stepsOf(project: Parameters<typeof automationTargets>[0], channel: Channel, param: string): boolean {
  let m = stepped.get(channel);
  if (!m) {
    m = new Map(automationTargets(project, channel).map((t) => [t.param, t.stepped]));
    stepped.set(channel, m);
  }
  return m.get(param) ?? false;
}
