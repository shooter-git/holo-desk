/**
 * The song put back as a request found it, between one version and the next: its mix (every channel's
 * plugins, sends, automation and faders), its tracks (instruments, MIDI effects, regions, frozen or not), the
 * tracks and buses the request made, and the song's own settings (tempo, markers, chords, how bounces end).
 */
import {
  applyOps,
  type Bus,
  type Channel,
  type Op,
  type Project,
  type ProjectPatch,
  type Track,
  type TrackPatch,
} from '@holo/session';

/** A track's own settings that go back; those a track needn't have, and what stands for none of it. */
const OF_TRACK = ['name', 'color', 'instrument', 'articulations', 'midiFx', 'score'] as const;
const OR_NONE = { icon: '', comment: '', inactive: false } as const;
/** The song's: always there, and those it needn't have (`null` takes them away). */
const OF_SONG = ['tempo', 'meter', 'markers', 'chords', 'key'] as const;
const OF_SONG_OR_NONE = ['keys', 'form', 'finish', 'loop', 'warmth', 'score'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A channel's changes from `now` to `then`: its plugins in their order, then all that isn't one. */
function channelOps(target: string, now: Channel, then: Channel): Op[] {
  if (same(now, then)) return [];
  const out: Op[] = [];
  if (!same(now.inserts, then.inserts)) {
    for (const p of now.inserts) out.push({ op: 'removePlugin', target, plugin: p.id });
    for (const p of then.inserts) out.push({ op: 'addPlugin', target, slot: 'inserts', plugin: p });
  }
  const { inserts: _i, stage, automation = [], ...rest } = then;
  out.push({ op: 'updateChannel', target, patch: { ...rest, stage: stage ?? null } });
  for (const l of now.automation ?? [])
    if (!automation.some((x) => x.param === l.param))
      out.push({ op: 'setAutomation', target, param: l.param, points: [] });
  for (const l of automation)
    out.push({
      op: 'setAutomation',
      target,
      param: l.param,
      points: l.points,
      mode: l.mode,
      curve: l.curve ?? 'linear',
    });
  return out;
}

/** What takes the song from `now` back to `then`. */
export function backOps(now: Project, then: Project): Op[] {
  const out: Op[] = [];
  const had = new Map<string, Track>(then.tracks.map((t) => [t.id, t]));
  const buses = new Map<string, Bus>(then.buses.map((b) => [b.id, b]));
  for (const b of then.buses) if (!now.buses.some((x) => x.id === b.id)) out.push({ op: 'addBus', bus: b });
  for (const t of now.tracks) {
    const was = had.get(t.id);
    if (!was) {
      out.push({ op: 'removeTrack', track: t.id });
      continue;
    }
    for (const r of t.regions)
      if (
        !same(
          r,
          was.regions.find((x) => x.id === r.id),
        )
      )
        out.push({ op: 'removeRegion', track: t.id, region: r.id });
    for (const r of was.regions)
      if (
        !same(
          r,
          t.regions.find((x) => x.id === r.id),
        )
      )
        out.push({ op: 'addRegion', track: t.id, region: r });
    out.push(...channelOps(t.id, t.channel, was.channel));
    const patch: Record<string, unknown> = {};
    for (const k of OF_TRACK) if (was[k] !== undefined && !same(t[k], was[k])) patch[k] = was[k];
    for (const k of Object.keys(OR_NONE) as (keyof typeof OR_NONE)[])
      if ((t[k] ?? OR_NONE[k]) !== (was[k] ?? OR_NONE[k])) patch[k] = was[k] ?? OR_NONE[k];
    if (Object.keys(patch).length) out.push({ op: 'updateTrack', track: t.id, patch: patch as TrackPatch });
  }
  const song: Record<string, unknown> = {};
  for (const k of OF_SONG) if (!same(now[k], then[k])) song[k] = then[k];
  for (const k of OF_SONG_OR_NONE) if (!same(now[k], then[k])) song[k] = then[k] ?? null;
  if (Object.keys(song).length) out.push({ op: 'setProject', patch: song as ProjectPatch });
  then.tracks.forEach((t, index) => {
    if (!now.tracks.some((x) => x.id === t.id)) out.push({ op: 'addTrack', track: t, index });
  });
  for (const b of now.buses) {
    const was = buses.get(b.id);
    if (was) out.push(...channelOps(b.id, b.channel, was.channel));
  }
  out.push(...channelOps('master', now.master, then.master));
  // (last: what was sent to them no longer is)
  for (const b of now.buses) if (!buses.has(b.id)) out.push({ op: 'removeBus', bus: b.id });
  // (and then the renders: one fits again only once its track is as it was rendered)
  for (const t of now.tracks) {
    const was = had.get(t.id);
    if (!was || t.frozen?.file === was.frozen?.file) continue;
    const files = (then.files ?? []).filter((f) => was.frozen && JSON.stringify(was.frozen).includes(f.id));
    const op: Op = { op: 'setFrozen', track: t.id, frozen: was.frozen ?? null, ...(files.length ? { files } : {}) };
    try {
      applyOps(now, [...out, op]);
      out.push(op);
    } catch {
      // (it plays live instead: the same sound)
    }
  }
  return out;
}

/** The channels that still differ once `ops` are applied, by name: none when it's whole again. */
export function stillOff(now: Project, then: Project, ops: Op[]): string[] {
  const p = applyOps(now, ops);
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : 1))
              .map(([k, x]) => [k, canon(x)]),
          )
        : v;
  const lane = (l: NonNullable<Channel['automation']>[number]) => ({
    ...l,
    curve: l.curve ?? 'linear',
    mode: l.mode ?? 'read',
  });
  const key = (c: Channel) =>
    JSON.stringify(
      canon({
        ...c,
        automation: [...(c.automation ?? [])].map(lane).sort((x, y) => (x.param < y.param ? -1 : 1)),
        stage: c.stage ?? null,
      }),
    );
  const off: string[] = [];
  if (key(p.master) !== key(then.master)) off.push('master');
  for (const [a, b] of [
    [p.tracks, then.tracks],
    [p.buses, then.buses],
  ] as const) {
    for (const x of b) {
      const y = (a as readonly (Track | Bus)[]).find((z) => z.id === x.id);
      if (!y || key(y.channel) !== key(x.channel)) off.push(x.name);
      else if ('regions' in x && 'regions' in y && OF_TRACK.some((k) => x[k] !== undefined && !same(x[k], y[k])))
        off.push(x.name);
    }
    for (const y of a) if (!(b as readonly (Track | Bus)[]).some((x) => x.id === y.id)) off.push(y.name);
  }
  return off;
}
