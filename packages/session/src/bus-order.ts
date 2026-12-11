/**
 * Where the buses stand in the mixer. A song lists its buses (`buses`) in the order they were made,
 * which is where the engine starts from as it works out the order to mix them in (each after whatever
 * feeds it). The mixer shows them in `busOrder`'s, once one has been moved: so moving a bus changes
 * where it's shown and nothing that's heard, not one sample of a render.
 */
import type { Bus, Project } from './types.ts';

type Buses = Pick<Project, 'buses' | 'busOrder'>;

/** The buses as the mixer shows them: in `busOrder`'s order, then any it doesn't name, as they're listed. */
export function shownBuses(project: Buses): Bus[] {
  const order = project.busOrder;
  if (!order?.length) return project.buses;
  const byId = new Map(project.buses.map((b) => [b.id, b]));
  const out: Bus[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const b = byId.get(id);
    if (!b || seen.has(id)) continue;
    out.push(b);
    seen.add(id);
  }
  for (const b of project.buses) if (!seen.has(b.id)) out.push(b);
  return out;
}

/**
 * The song with its buses shown in this order (every bus's id, once each): without `busOrder` when
 * that's the order they're listed in, so a song whose buses were never moved reads as before.
 */
export function withBusOrder<T extends Buses>(project: T, ids: readonly string[]): T {
  const listed = ids.length === project.buses.length && ids.every((id, i) => project.buses[i]?.id === id);
  if (!listed) return { ...project, busOrder: [...ids] };
  if (!project.busOrder) return project;
  const { busOrder: _busOrder, ...rest } = project;
  return rest as T;
}

/** `busOrder` kept to the buses the song has, each once and every one; gone where it's their listed order. */
export function tidyBusOrder<T extends Buses>(project: T): T {
  if (!project.busOrder) return project;
  return withBusOrder(
    project,
    shownBuses(project).map((b) => b.id),
  );
}

/**
 * What a bus is for, as a console lays them out: a group plays what's routed into it (a stack's
 * header controls it, or a track's or a bus's output is it); a return only takes sends (a reverb, a
 * delay), or nothing yet.
 */
export type BusRole = 'group' | 'return';

/** Each bus's role, by its id. */
export function busRoles(project: Pick<Project, 'tracks' | 'buses' | 'stacks'>): Map<string, BusRole> {
  const groups = new Set<string>();
  for (const s of project.stacks ?? []) if (s.bus) groups.add(s.bus);
  for (const c of [...project.tracks.map((t) => t.channel), ...project.buses.map((b) => b.channel)])
    if (c.output !== 'master') groups.add(c.output);
  return new Map(project.buses.map((b): [string, BusRole] => [b.id, groups.has(b.id) ? 'group' : 'return']));
}

/** The buses' ids as a console has them: the groups first, then the returns, each kept in the order they're shown. */
export function groupsFirst(project: Pick<Project, 'tracks' | 'buses' | 'busOrder' | 'stacks'>): string[] {
  const roles = busRoles(project);
  const shown = shownBuses(project);
  const groups = shown.filter((b) => roles.get(b.id) === 'group');
  const returns = shown.filter((b) => roles.get(b.id) !== 'group');
  return [...groups, ...returns].map((b) => b.id);
}
