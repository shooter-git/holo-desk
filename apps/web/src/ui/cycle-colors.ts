/**
 * The cycle's colours on the canvases, as app.css has them for the Cycle button (--cycle, --cycle-top):
 * yellow, or teal where Play starts at the cycle's top on this device.
 */
import type { CycleFrom } from '../app/store.ts';

/** "r, g, b", for rgba() with the strip's or the band's alpha. */
export function cycleRgb(from: CycleFrom): string {
  return from === 'top' ? '62, 214, 198' : '246, 196, 83';
}

/** The dark ink that reads on the lit strip (a section's name over it). */
export function cycleInk(from: CycleFrom): string {
  return from === 'top' ? '#03211d' : '#1c1505';
}
