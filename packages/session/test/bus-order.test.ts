import { describe, expect, it } from 'vitest';
import {
  applyOp,
  applyOps,
  busRoles,
  describeChanges,
  describeProject,
  groupsFirst,
  newBus,
  newProject,
  newTrack,
  type Op,
  type Project,
  parseProject,
  shownBuses,
} from '../src/index.ts';

/**
 * Two reverbs made first (Hall, Plate), then two groups (Drums, a stack's; Keys, a track plays into
 * it), and a delay made last: each named by its id's end.
 */
function song(): Project {
  const p = newProject('Buses');
  const bus = (name: string) => ({ ...newBus(name), id: `bus_${name.toLowerCase()}` });
  p.buses = [bus('Hall'), bus('Plate'), bus('Drums'), bus('Keys'), bus('Delay')];
  const track = (name: string, output: string) => {
    const t = { ...newTrack(name, { type: 'synth', preset: 'Soft Keys' }), id: `trk_${name.toLowerCase()}` };
    t.channel.output = output;
    t.channel.sends = [{ bus: 'bus_hall', level: -12, pre: false }];
    return t;
  };
  p.tracks = [track('Kick', 'bus_drums'), track('Snare', 'bus_drums'), track('Piano', 'bus_keys')];
  p.tracks[0] = { ...(p.tracks[0] as Project['tracks'][number]), stack: 'stk_drums' };
  p.tracks[1] = { ...(p.tracks[1] as Project['tracks'][number]), stack: 'stk_drums' };
  p.stacks = [{ id: 'stk_drums', name: 'Drums', bus: 'bus_drums' }];
  return p;
}

const shown = (p: Project) => shownBuses(p).map((b) => b.id.replace('bus_', ''));
const move = (p: Project, bus: string, at: Omit<Extract<Op, { op: 'moveBus' }>, 'op' | 'bus'>) =>
  applyOp(p, { op: 'moveBus', bus: `bus_${bus}`, ...at });

describe("the buses' order in the mixer", () => {
  it('is the order they were made in until one is moved', () => {
    const p = song();
    expect(shown(p)).toEqual(['hall', 'plate', 'drums', 'keys', 'delay']);
    expect(p.busOrder).toBeUndefined();
  });

  it('moves a bus to an index, before a bus or after one', () => {
    const p = song();
    expect(shown(move(p, 'drums', { index: 0 }))).toEqual(['drums', 'hall', 'plate', 'keys', 'delay']);
    expect(shown(move(p, 'hall', { index: 4 }))).toEqual(['plate', 'drums', 'keys', 'delay', 'hall']);
    // (a place past either end is the end)
    expect(shown(move(p, 'hall', { index: 99 }))).toEqual(['plate', 'drums', 'keys', 'delay', 'hall']);
    expect(shown(move(p, 'delay', { index: -3 }))).toEqual(['delay', 'hall', 'plate', 'drums', 'keys']);
    expect(shown(move(p, 'keys', { before: 'bus_hall' }))).toEqual(['keys', 'hall', 'plate', 'drums', 'delay']);
    expect(shown(move(p, 'hall', { after: 'bus_keys' }))).toEqual(['plate', 'drums', 'keys', 'hall', 'delay']);
    expect(shown(move(p, 'delay', { after: 'bus_hall' }))).toEqual(['hall', 'delay', 'plate', 'drums', 'keys']);
  });

  it('changes where buses are shown and nothing else: the list, routing and every channel stay as they were', () => {
    const p = song();
    p.buses[0]?.channel.inserts.push({ id: 'fx_verb', type: 'reverb', bypass: false, params: { mix: 100 } });
    const q = applyOps(p, [
      { op: 'moveBus', bus: 'bus_drums', index: 0 },
      { op: 'moveBus', bus: 'bus_keys', after: 'bus_drums' },
    ]);
    expect(shown(q)).toEqual(['drums', 'keys', 'hall', 'plate', 'delay']);
    const { busOrder, ...rest } = q;
    expect(busOrder).toEqual(['bus_drums', 'bus_keys', 'bus_hall', 'bus_plate', 'bus_delay']);
    expect(rest).toEqual(p);
  });

  it('keeps no order when the buses are shown as listed again', () => {
    const p = move(move(song(), 'delay', { index: 0 }), 'delay', { index: 4 });
    expect(shown(p)).toEqual(['hall', 'plate', 'drums', 'keys', 'delay']);
    expect('busOrder' in p).toBe(false);
  });

  it('takes a whole order, the buses it leaves out after it in the order they were shown', () => {
    const p = move(song(), 'delay', { index: 0 });
    const q = applyOp(p, { op: 'orderBuses', buses: ['bus_keys', 'bus_drums'] });
    expect(shown(q)).toEqual(['keys', 'drums', 'delay', 'hall', 'plate']);
  });

  it("refuses what it can't do, with the reason", () => {
    const p = song();
    expect(() => move(p, 'nope', { index: 0 })).toThrow('No bus "bus_nope"');
    expect(() => move(p, 'hall', {})).toThrow('moveBus takes one of "index"');
    expect(() => move(p, 'hall', { index: 1, before: 'bus_keys' })).toThrow('moveBus takes one of "index"');
    expect(() => move(p, 'hall', { before: 'bus_nope' })).toThrow('No bus "bus_nope"');
    expect(() => move(p, 'hall', { after: 'bus_hall' })).toThrow("can't go before or after itself");
    expect(() => move(p, 'hall', { index: Number.NaN })).toThrow('A bus\'s "index"');
    expect(() => applyOp(p, { op: 'orderBuses', buses: ['bus_hall', 'bus_nope'] })).toThrow('No bus "bus_nope"');
    expect(() => applyOp(p, { op: 'orderBuses', buses: ['bus_hall', 'bus_hall'] })).toThrow('twice');
  });

  it('puts a new bus at the end, and forgets a removed one', () => {
    const p = move(song(), 'delay', { index: 0 });
    const added = applyOp(p, { op: 'addBus', bus: { ...newBus('Room'), id: 'bus_room' } });
    expect(shown(added)).toEqual(['delay', 'hall', 'plate', 'drums', 'keys', 'room']);
    const removed = applyOp(added, { op: 'removeBus', bus: 'bus_hall' });
    expect(shown(removed)).toEqual(['delay', 'plate', 'drums', 'keys', 'room']);
    expect(removed.busOrder).not.toContain('bus_hall');
    // the one that was moved removed: the rest are as listed, and no order is kept
    expect('busOrder' in applyOp(p, { op: 'removeBus', bus: 'bus_delay' })).toBe(false);
  });

  it('is kept in the song file, mended to the buses it has', () => {
    const p = move(song(), 'keys', { index: 0 });
    expect(shown(parseProject(JSON.parse(JSON.stringify(p))))).toEqual(['keys', 'hall', 'plate', 'drums', 'delay']);
    // an id it doesn't have, one twice, one left out, and a word that isn't an id at all
    const odd = parseProject({ ...p, busOrder: ['bus_gone', 'bus_delay', 'bus_delay', 7, 'bus_plate'] });
    expect(odd.busOrder).toEqual(['bus_delay', 'bus_plate', 'bus_hall', 'bus_drums', 'bus_keys']);
    // as listed: no order at all
    expect('busOrder' in parseProject({ ...p, busOrder: ['bus_hall', 'bus_plate'] })).toBe(false);
  });
});

describe('group buses and returns', () => {
  it("calls a bus a stack's header controls, or one something plays into, a group; the rest returns", () => {
    const roles = busRoles(song());
    expect(Object.fromEntries(roles)).toEqual({
      bus_hall: 'return',
      bus_plate: 'return',
      bus_drums: 'group',
      bus_keys: 'group',
      bus_delay: 'return',
    });
    // a bus played into by another bus's output is a group too
    const p = applyOp(song(), { op: 'updateChannel', target: 'bus_keys', patch: { output: 'bus_plate' } });
    expect(busRoles(p).get('bus_plate')).toBe('group');
  });

  it('puts the groups first and the returns after them, each as they were shown', () => {
    const p = move(song(), 'delay', { index: 0 });
    const order = groupsFirst(p);
    expect(order).toEqual(['bus_drums', 'bus_keys', 'bus_delay', 'bus_hall', 'bus_plate']);
    const q = applyOp(p, { op: 'orderBuses', buses: order });
    expect(shown(q)).toEqual(['drums', 'keys', 'delay', 'hall', 'plate']);
    // (twice is once)
    expect(groupsFirst(q)).toEqual(order);
  });
});

describe('the buses as the agent reads them', () => {
  it("lists them in the mixer's order, each a group or a return", () => {
    const text = describeProject(applyOp(song(), { op: 'orderBuses', buses: groupsFirst(song()) }));
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.startsWith("Buses, in the mixer's order"));
    expect(lines.slice(at + 1, at + 6).map((l) => l.trim().split(':')[0])).toEqual([
      'Drums [bus_drums] group',
      'Keys [bus_keys] group',
      'Hall [bus_hall] return',
      'Plate [bus_plate] return',
      'Delay [bus_delay] return',
    ]);
  });

  it('says when their order changed', () => {
    const p = song();
    expect(describeChanges(p, move(p, 'delay', { index: 0 }))).toContain(
      "Bus order changed (where they're shown in the mixer)",
    );
    expect(describeChanges(p, p)).not.toContain("Bus order changed (where they're shown in the mixer)");
  });
});
