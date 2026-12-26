/**
 * Controller lanes as levels that stand: a value written once holds until the next. Where the song goes
 * back (a repeat's next time, a cycle, a loop), what stands is what was played last, so each lane is put
 * back to what it has at that place as written (form.ts for a repeat, the engine for a cycle).
 */

/**
 * Whether a controller is a level that stands. Bank select, data entry, the parameter numbers and the
 * channel's mode messages are an instruction each time: they're never sent again by themselves.
 */
export function laneStands(lane: string | number): boolean {
  const n = Number(lane);
  return !(n >= 120 || (n >= 96 && n <= 101) || n === 0 || n === 32 || n === 6 || n === 38);
}

/** Pedals up, the bend in the middle, no pressure: so on any instrument. */
const UP: Readonly<Record<string, number>> = { '64': 0, '66': 0, '67': 0, pb: 0, at: 0 };
/** And HO[LO]'s own instruments, as each starts (engine/instrument.ts): the mod wheel down, volume and expression full. */
const REST: Readonly<Record<string, number>> = { ...UP, '1': 0, '7': 127, '11': 127 };

/**
 * What a lane stands at before anything is written on it; undefined where that isn't known (an installed
 * plugin's own volume, expression or mod wheel: it's left alone rather than guessed).
 */
export const laneRest = (lane: string, plugin: boolean): number | undefined => (plugin ? UP : REST)[lane];
