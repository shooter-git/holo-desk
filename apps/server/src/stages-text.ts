/**
 * The song's stages as text, after its description (the agent's song_show and `holo show`): which tracks
 * and buses are on one, their distance between the seats, and each seat's depth and rooms. Kept here,
 * beside the routes that describe a song, so the description itself (session code, part of HO[LO]
 * Engine's fingerprint) stays as it is.
 */
import type { Channel, Project, Seat } from '@holo/session';

const percent = (v: number) => `${Math.round(v * 100)}%`;
const db = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;

function seatText(project: Project, which: string, seat: Seat): string {
  const name = (id: string) => project.buses.find((b) => b.id === id)?.name ?? id;
  const rooms = seat.sends.map((s) => `${name(s.bus)} ${db(s.level)}`).join(', ');
  return `${which} seat ${percent(seat.depth)} back${rooms ? ` → ${rooms}` : ', no rooms'}`;
}

/** "\nStages:\n  Piano: distance 40%; near seat 12% back → Room -10.0 dB; …", or "" when nothing is on one. */
export function stagesText(project: Project): string {
  const on: [string, Channel][] = [
    ...project.tracks.map((t): [string, Channel] => [t.name, t.channel]),
    ...project.buses.map((b): [string, Channel] => [`bus ${b.name}`, b.channel]),
  ].filter(([, c]) => c.stage);
  if (!on.length) return '';
  const lines = on.map(([name, c]) => {
    const s = c.stage as NonNullable<Channel['stage']>;
    const moves = c.automation?.some((l) => l.param === 'distance' && l.mode !== 'off') ? ' (automated)' : '';
    return `  ${name}: distance ${percent(s.distance)}${moves}; ${seatText(project, 'near', s.near)}; ${seatText(project, 'far', s.far)}`;
  });
  return `\nStages (track_set "stage"):\n${lines.join('\n')}`;
}
