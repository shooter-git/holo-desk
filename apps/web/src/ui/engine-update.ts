/**
 * What HO[LO] Engine keeping itself up to date has to say in Settings › Audio (its engineUpdate), if
 * anything: what's downloaded and waiting (with a Restart), a download going, a try that failed, or why
 * it can't update itself where it is. Nothing while it's up to date.
 */
import type { EngineUpdate } from '@holo/engine/companion';

export interface EngineUpdateWords {
  text: string;
  /** It has something ready: the studio offers to have it move now. */
  restart: boolean;
  /** Said as a warning (it can't, or it couldn't). */
  warn: boolean;
}

export function engineUpdateWords(u: EngineUpdate | null): EngineUpdateWords | null {
  if (!u) return null;
  const addons = (u.addons ?? []).map((a) => `the ${a.name} add-on ${a.version}`);
  const what = [...(u.version ? [`HO[LO] Engine ${u.version}`] : []), ...addons];
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : (what[0] ?? '');
  switch (u.state) {
    case 'ready':
      if (!list) return null;
      return {
        text: `${list[0]?.toUpperCase()}${list.slice(1)} ${what.length > 1 ? 'are' : 'is'} downloaded and checked. HO[LO] Engine starts again with ${what.length > 1 ? 'them' : 'it'} once nothing plays through it, or now (the sound stops for a few seconds):`,
        restart: true,
        warn: false,
      };
    case 'downloading':
      return {
        text: `Downloading ${u.version ? `HO[LO] Engine ${u.version}` : 'an update'}…`,
        restart: false,
        warn: false,
      };
    case 'failed':
      return {
        text: `HO[LO] Engine couldn’t update itself${u.error ? `: ${u.error}` : ''}. It tries again later.`,
        restart: false,
        warn: true,
      };
    case 'cannot':
      return {
        text: `HO[LO] Engine can’t update itself where it is${u.error ? ` (${u.error})` : ''}: new ones are downloaded by hand.`,
        restart: false,
        warn: true,
      };
    default:
      return null;
  }
}
