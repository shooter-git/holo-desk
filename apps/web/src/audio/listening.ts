/**
 * Listen's A/B and streaming level: the song as the engine is given it to play, never as it's saved.
 * B is a reference track (a released song on an audio track, muted so it stays out of the mix) heard
 * alone in place of the mix, past the master's plugins, at a level; A is the mix, its master's fader
 * turned by the streaming level when that's on.
 */
import type { Project } from '@holo/session';

/** Listen's A/B and streaming level: a reference track heard alone at a level (dB), or the mix turned by a gain (dB). */
export interface Listening {
  /** The reference track heard in place of the mix (B), or none (the mix, A). */
  reference: string | null;
  refGain: number;
  mixGain: number;
}

/**
 * The song as the engine is given it for Listen: B, the reference track alone (soloed and unmuted, its
 * own plugins, sends and fader left out, at its level) and the master's plugins bypassed, its fader at
 * unity; A, the mix with the master's fader turned by the streaming level. Only what plays: never saved.
 */
export function listeningCopy(project: Project, l: Listening | null): Project {
  if (!l) return project;
  if (l.reference) {
    const ref = project.tracks.find((t) => t.id === l.reference);
    if (!ref) return project;
    return {
      ...project,
      tracks: project.tracks.map((t) => {
        if (t.id !== ref.id) return { ...t, channel: { ...t.channel, solo: false } };
        const { stage: _stage, ...channel } = t.channel;
        return {
          ...t,
          channel: {
            ...channel,
            mute: false,
            solo: true,
            volume: l.refGain,
            pan: 0,
            output: 'master',
            sends: [],
            inserts: [],
            automation: [],
          },
        };
      }),
      master: {
        ...project.master,
        volume: 0,
        automation: [],
        inserts: project.master.inserts.map((p) => ({ ...p, bypass: true })),
      },
    };
  }
  if (!l.mixGain) return project;
  return { ...project, master: { ...project.master, volume: project.master.volume + l.mixGain } };
}
