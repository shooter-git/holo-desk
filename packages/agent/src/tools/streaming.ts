/**
 * What streaming services do to a song's loudness as they play it (`measure` `mix`): each plays
 * songs at about one loudness, turning louder ones down and, some of them, quieter ones up.
 *
 * Spotify's values are its own (Spotify for Artists, "Loudness normalization": -14 LUFS, quiet songs
 * raised only until their true peak reaches -1 dB, -2 dBTP advised for masters louder than -14).
 * The others publish no figure; theirs are the values reported by the industry, as of November 2026.
 */

export interface StreamingService {
  name: string;
  /** The loudness it plays songs at, in LUFS. */
  lufs: number;
  /** Whether the figure is the service's own, or reported by others. */
  published: boolean;
  /** How it treats a quieter song: raised until its true peak reaches `headroom` dBTP, or left. */
  raises: 'to-peak' | 'no';
  headroom?: number;
}

export const STREAMING: readonly StreamingService[] = [
  { name: 'Spotify', lufs: -14, published: true, raises: 'to-peak', headroom: -1 },
  { name: 'Apple Music (Sound Check)', lufs: -16, published: false, raises: 'to-peak', headroom: -1 },
  { name: 'YouTube', lufs: -14, published: false, raises: 'no' },
  { name: 'Tidal', lufs: -14, published: false, raises: 'no' },
];

/** The highest true peak a master should have for lossy streaming: -1 dBTP, -2 when louder than -14 LUFS. */
export const streamingCeiling = (lufs: number): number => (lufs > -14 ? -2 : -1);

/** The gain a service plays a song at (dB, negative when it's turned down). */
export function streamingGain(s: StreamingService, lufs: number, truePeak: number | null): number {
  const want = s.lufs - lufs;
  if (want <= 0) return want;
  if (s.raises === 'no') return 0;
  const room = truePeak === null ? want : (s.headroom ?? -1) - truePeak;
  return Math.max(0, Math.min(want, room));
}

const db = (v: number) => Math.abs(v).toFixed(1);

/** One service's line: what it does to a song of this loudness and true peak (`what`: "it", "its bounces"). */
function serviceLine(s: StreamingService, lufs: number, truePeak: number | null, what: string): string {
  const g = streamingGain(s, lufs, truePeak);
  const want = s.lufs - lufs;
  const who = `${s.name} (${s.lufs}, ${s.published ? 'published' : 'reported'})`;
  if (Math.abs(want) < 0.5) return `${who} makes almost no change`;
  if (want < 0) return `${who} turns ${what} down ${db(g)} dB`;
  if (g < 0.05) return `${who} leaves ${what} ${db(want)} dB quieter than most songs there`;
  if (g < want - 0.05)
    return `${who} raises ${what} ${db(g)} dB, ${db(want - g)} dB short of the rest because the peaks reach -1 dBTP`;
  return `${who} raises ${what} ${db(g)} dB`;
}

/**
 * The streaming lines for a song of this integrated loudness and true peak: what each service does,
 * and whether its true peak leaves room for lossy encoding. `what` names whose numbers they are.
 */
export function streamingLines(lufs: number | null, truePeak: number | null, what = 'it'): string[] {
  if (lufs === null) return [];
  const lines = [
    `On streaming services (each plays songs at about one loudness, in LUFS): ${STREAMING.map((s) =>
      serviceLine(s, lufs, truePeak, what),
    ).join('; ')}.`,
  ];
  if (lufs > -14)
    lines.push(
      'Being louder than -14 LUFS gains nothing there: a louder song is turned down to the same level and only loses dynamics.',
    );
  const ceiling = streamingCeiling(lufs);
  if (truePeak !== null && truePeak > ceiling)
    lines.push(
      `True peak ${truePeak.toFixed(1)} dBTP is over ${ceiling} dBTP, the most a master should reach for lossy streaming${ceiling === -2 ? ' when louder than -14 LUFS' : ''}: lossy encoding adds peaks, which then distort.`,
    );
  return lines;
}
