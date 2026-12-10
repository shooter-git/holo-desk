/** Pure track/instrument subtitle labels shared by the live channel and the tracks/mixer views. */
import type { Instrument, Track } from '@holo/session';
import { library } from '../audio/samples.ts';

export function instrumentLabel(i: Instrument): string {
  if (i.type === 'sampler' || i.type === 'performance') {
    const pack = library.packs.find((p) => p.id === i.pack);
    const title = pack?.instruments.find((x) => x.name === i.name)?.title ?? i.name;
    // played as its creation plays it: a whole part, planned
    return i.type === 'performance' ? `${title} (Performance)` : title;
  }
  if (i.type === 'synth') return i.preset;
  if (i.type === 'glass') return i.line ? 'Glass Line' : 'Glass';
  return 'No instrument';
}

/** "Input 1", "Input 1-2". */
export function inputLabel(track: Track): string {
  const i = track.audioInput ?? { input: 0, channels: 1 };
  return i.channels === 2 ? `Input ${i.input + 1}-${i.input + 2}` : `Input ${i.input + 1}`;
}
