/**
 * Where the mix's sound goes: each channel plays into its output (Stereo Out or a bus) and sends to
 * buses (its stage's seats too). Tracks are fed by nothing, so only buses can make a loop, and a loop
 * has no order to be mixed in (the engine mixes each bus once a block, after whatever feeds it): the
 * operations refuse one (ops.ts), and the studio doesn't offer one.
 */
import type { Bus, Channel } from './types.ts';

/** The buses a channel's sound goes on to: its output's and its sends' (its stage's seats' too). */
export function channelFeeds(channel: Channel): string[] {
  const out: string[] = [];
  if (channel.output && channel.output !== 'master') out.push(channel.output);
  for (const s of channel.sends) out.push(s.bus);
  if (channel.stage)
    for (const seat of [channel.stage.near, channel.stage.far]) for (const s of seat.sends) out.push(s.bus);
  return out;
}

/**
 * The way the sound of bus `from` reaches bus `to` through outputs and sends, as bus ids from `from`
 * to `to` (`from` twice when they're the same: a loop); null when it never does.
 */
export function busPath(buses: readonly Bus[], from: string, to: string): string[] | null {
  const byId = new Map(buses.map((b) => [b.id, b]));
  const came = new Map<string, string>();
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i] as string;
    for (const next of channelFeeds(byId.get(at)?.channel ?? NO_CHANNEL)) {
      if (next === to) {
        const path = [to, at];
        for (let back = at; back !== from; ) {
          back = came.get(back) as string;
          path.push(back);
        }
        return path.reverse();
      }
      if (next === from || came.has(next) || !byId.has(next)) continue;
      came.set(next, at);
      queue.push(next);
    }
  }
  return null;
}

/** Whether `from` (a track's or a bus's id) playing into bus `to` would make a loop: `to` is it, or feeds it. */
export function feedsBack(buses: readonly Bus[], from: string, to: string): boolean {
  return from === to || busPath(buses, to, from) !== null;
}

/** A loop through bus `bus` (its id first and last), or null. */
export function busLoop(buses: readonly Bus[], bus: string): string[] | null {
  return busPath(buses, bus, bus);
}

const NO_CHANNEL: Channel = {
  volume: 0,
  pan: 0,
  mute: false,
  solo: false,
  inserts: [],
  sends: [],
  output: 'master',
};
