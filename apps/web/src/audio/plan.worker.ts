/// <reference lib="webworker" />
/**
 * Planning parts off the page's thread (planner.ts): a long Glass or Performance part takes seconds,
 * and it's planned again whenever its notes change.
 */
import { planTrack } from '@holo/engine';
import type { PlanJob, PlanReply } from './planner.ts';

self.onmessage = (e: MessageEvent<PlanJob & { id: number }>) => {
  const { id, part, song, segments, rate, perf, arts } = e.data;
  let reply: PlanReply;
  try {
    reply = { id, plans: planTrack(part, song, segments, rate, perf, arts) };
  } catch (err) {
    reply = { id, error: err instanceof Error ? err.message : String(err) };
  }
  (self as unknown as Worker).postMessage(reply);
};
