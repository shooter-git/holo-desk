/**
 * Match… in the Parametric EQ's window: the host measures the sound the EQ gets against a reference
 * track of the song and fits a few broad bands (the agent's `measure plugin` with a reference, as
 * docs/agent.md says), and the studio sets them, all of the match or half, as one undo step.
 */
import type { Op } from '@holo/session';
import { apply } from './actions.ts';
import { store } from './store.ts';

/** What the host's match says: how far from the reference before and after (dB), its bands, the EQ's parameters. */
export interface Matched {
  reference: string;
  before: number;
  after: number;
  bands: { kind: string; freq: number; q: number; gain: number }[];
  full: Record<string, number>;
  half: Record<string, number>;
}

type Answer =
  | { done: true; result: { kind: string; method?: string; match?: Matched } }
  | { done: false; task: string; progress: number; stage: string };

/**
 * The match for a Parametric EQ (`target`: a track's id or "master") against an audio track of the
 * song, measured on the host (it saves the song first). `progress` hears how far it has got.
 */
export async function measureMatch(
  target: string,
  plugin: string,
  against: string,
  progress: (fraction: number) => void = () => {},
): Promise<Matched> {
  const project = store.get().project?.id;
  if (!project) throw new Error('No song is open');
  const ask = async (res: Response): Promise<Answer> => {
    const body = (await res.json().catch(() => ({}))) as Answer & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `The host said ${res.status}`);
    return body;
  };
  let answer = await ask(
    await fetch(`/api/projects/${project}/measure`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ what: 'plugin', track: target, plugin, against }),
    }),
  );
  // a long song is measured on: each ask waits a while, and says how far it has got
  while (!answer.done) {
    progress(answer.progress);
    answer = await ask(await fetch(`/api/projects/${project}/measure/${answer.task}`));
  }
  const match = answer.result.match;
  if (!match) throw new Error('The host found no match');
  return match;
}

/** A match set on the EQ, all of it or half, as one undo step. */
export function setMatch(target: string, plugin: string, match: Matched, amount: 'full' | 'half'): void {
  const params = amount === 'full' ? match.full : match.half;
  apply(
    [{ op: 'updatePlugin', target, plugin, patch: { params } } satisfies Op],
    `Match EQ to ${match.reference}${amount === 'half' ? ' (half)' : ''}`,
  );
}
