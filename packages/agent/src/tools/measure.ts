/**
 * Measuring what the song sounds like (docs/agent.md, "Measuring"): a vocal or a solo's pitch, timing
 * and loudness note by note, the mix's loudness, peaks and balance, each track's level, what a plugin
 * does, the studio's meters while it plays, a bounce or an attached recording. HO[LO] measures; this
 * says the numbers in a few plain lines for the model to read.
 *
 * Rendering is slow (slower than the song plays), so a measurement that renders may not be done within
 * a call: the call answers how far it has got, and the same call again picks it up.
 */
import { letterOf, spellInKey } from '@holo/score';
import {
  bpmAt,
  type KeyPoint,
  keyAt,
  keysOf,
  type MiddleC,
  noteName,
  type Project,
  tickToBarBeat,
} from '@holo/session';
import type {
  DepthMeasure,
  MeasureAnswer,
  MeasureBody,
  MeasureResult,
  MeasureWhat,
  MetersMeasure,
  MixMeasure,
  PluginMeasure,
  StereoBandMeasure,
  StereoMeasure,
  TakeMeasure,
  TracksMeasure,
  UnplayableMeasure,
} from '../api.ts';
import { readingWords } from '../edits/match-recording.ts';
import {
  barsText,
  channelRef,
  num as numArg,
  plural,
  position,
  str,
  type Tool,
  type ToolContext,
  ToolError,
  trackRef,
  UNITS,
  unitTicks,
} from './common.ts';
import { GUIDE_TOPICS, type GuideTopic, guide } from './guide.ts';
import { albumOf, levelsText, onSong, SONG_ARG } from './other-songs.ts';
import { recordingRef } from './regions.ts';
import { streamingLines } from './streaming.ts';

const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const THIRDS = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
  5000, 6300, 8000, 10000, 12500, 16000, 20000,
];

const hz = (v: number) => (v >= 1000 ? `${Number((v / 1000).toFixed(2))}k` : `${v}`);
const hzUnit = (v: number) => (v >= 1000 ? `${Number((v / 1000).toFixed(2))} kHz` : `${v} Hz`);
const num = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined ? 'silent' : v.toFixed(digits);
const signed = (v: number, digits = 0) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** A tick as bar.beat.sixteenth. */
function pos(song: Project, tick: number): string {
  const p = tickToBarBeat(song.meter, tick);
  return `${p.bar}.${p.beat}.${p.div}`;
}

/**
 * A note's name as the song's key spells it there (B♭ in D minor, A♯ in B major; sharps with no key),
 * named the studio's way (middle C is C4 or C3).
 */
export function keyName(pitch: number, key: KeyPoint | null, middleC: MiddleC): string {
  if (!key) return noteName(pitch, middleC);
  const s = spellInKey(Math.round(pitch), key.fifths, key.mode);
  const accidental = s.alter > 0 ? '#'.repeat(s.alter) : 'b'.repeat(-s.alter);
  return `${letterOf(s.step)}${accidental}${s.octave - (middleC === 'C3' ? 1 : 0)}`;
}

/** A channel's name by id. */
function channelName(song: Project, id: string): string {
  if (id === 'master') return 'the master';
  return song.tracks.find((t) => t.id === id)?.name ?? song.buses.find((b) => b.id === id)?.name ?? id;
}

/** Bands as "125 -24, 250 -22, …" (those within `within` dB of the loudest). */
function bandsText(centers: readonly number[], levels: readonly (number | null)[], within = 60): string {
  const top = Math.max(...levels.filter((v): v is number => v !== null));
  return centers
    .map((c, i) => [c, levels[i]] as const)
    .filter(([, v]) => v !== null && v !== undefined && v >= top - within)
    .map(([c, v]) => `${hz(c)} ${(v as number).toFixed(0)}`)
    .join(', ');
}

/** The octave band where most of a track's sound is, as "around 125 Hz". */
function loudest(levels: readonly (number | null)[]): string {
  let best = -1;
  levels.forEach((v, i) => {
    if (v !== null && (best < 0 || v > (levels[best] as number))) best = i;
  });
  return best < 0 ? '' : `around ${hzUnit(OCTAVES[best] as number)}`;
}

// ---- what each measurement says ----

/** "A", "A and B", "A, B and C". */
const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** What a render left silent, or out, because it plays a pack that isn't installed here. */
function unplayableLines(u: UnplayableMeasure | undefined, song: Project): string[] {
  if (!u) return [];
  const out: string[] = [];
  const packs = (list: { pack: string }[]) => listed([...new Set(list.map((m) => m.pack))]);
  if (u.tracks.length) {
    const one = u.tracks.length === 1;
    out.push(
      `${listed(u.tracks.map((t) => t.name))} ${one ? 'plays a pack' : 'play packs'} that ${one ? "isn't" : "aren't"} installed here (${packs(u.tracks)}), so ${one ? "it's" : "they're"} silent in this measurement, as in the studio.`,
    );
  }
  if (u.plugins.length) {
    const one = u.plugins.length === 1;
    const names = listed(u.plugins.map((p) => `the ${p.name} on ${channelName(song, p.channel)}`));
    out.push(
      `${names.charAt(0).toUpperCase()}${names.slice(1)} ${one ? 'plays a sound' : 'play sounds'} from a pack that isn't installed here (${packs(u.plugins)}), so ${one ? "it's" : "they're"} left out of this measurement.`,
    );
  }
  return out;
}

function takeText(r: TakeMeasure, song: Project, middleC: MiddleC): string {
  const s = r.summary;
  const notes = r.notes;
  const first = notes[0];
  const last = notes[notes.length - 1];
  const where = (n: { tick: number | null; at: number }) =>
    n.tick !== null ? pos(song, n.tick) : `${n.at.toFixed(2)} s`;
  const span =
    first && last && first.tick !== null
      ? barsText(song, first.tick, last.end ?? first.tick + 1)
      : `${r.seconds} s of recording`;
  const against =
    r.against.kind === 'key'
      ? `the key (${r.against.keys.join(', then ')}): each note against its nearest scale tone`
      : r.against.kind === 'track'
        ? `the notes ${channelName(song, r.against.track)} plays`
        : `the nearest semitone${song.key ? '' : ' (the song has no key)'}`;
  const gridName = Object.entries({ '1/4': 960, '1/8': 480, '1/16': 240, '1/32': 120, '1/8T': 320, '1/16T': 160 }).find(
    ([, t]) => t === r.grid,
  )?.[0];
  const through = r.through
    ? r.through.plugins.length
      ? ` as it comes out of its plugins (${r.through.plugins.map((p) => `${p.name}${p.bypass ? ', bypassed' : ''}`).join(' → ')}), rendered,`
      : ' as it comes out of its plugins (it has none: this is its recording as it is),'
    : '';
  const lines = [
    `${r.name}, ${span}${r.regions.length > 1 ? ` (${plural(r.regions.length, 'region')})` : ''}:${through} measured against ${against}.`,
  ];
  lines.push(...unplayableLines(r.unplayable, song));
  if (r.through?.errors.length) lines.push(`The render reported: ${r.through.errors.join('; ')}`);
  if (r.clicks) {
    const c = r.clicks;
    lines.push(
      c.length
        ? `Clicks the note edits make: ${c
            .slice(0, 8)
            .map(
              (k) =>
                `${pos(song, k.tick)} (${k.kind === 'burst' ? `a burst ${k.size.toFixed(0)} dB over the recording's` : `the level jumping by ${Math.round(k.size * 100)}%`}, at ${k.level} dB)`,
            )
            .join('; ')}${c.length > 8 ? `; … ${c.length - 8} more` : ''}.`
        : 'No clicks in what the note edits change.',
    );
  }
  if (!notes.length) {
    lines.push(
      'No notes were heard: it may be silent there, too quiet, or more than one line at a time (only one voice or instrument is measured).',
    );
    return lines.join('\n');
  }
  const worst = [...notes]
    .filter((n) => Math.abs(n.cents) > 25)
    .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))
    .slice(0, 5)
    .map((n) => `${where(n)} ${signed(n.cents)}c`);
  lines.push(
    `${plural(s.notes, 'note')}. Pitch: ${s.meanAbs.toFixed(0)} cents off on average${
      Math.abs(s.bias) >= 3 ? `, leaning ${Math.abs(s.bias).toFixed(0)} cents ${s.bias > 0 ? 'sharp' : 'flat'}` : ''
    }; ${pct(s.within10)} within ±10 cents, ${pct(s.within25)} within ±25; ${s.sharp} sharp and ${s.flat} flat by more than 25${
      worst.length ? ` (${worst.join(', ')})` : ''
    }.`,
  );
  if (s.timing)
    lines.push(
      `Timing against the ${gridName ?? `${r.grid}-tick`} grid: ${
        Math.abs(s.timing.mean) < 3
          ? 'on it on average'
          : `${Math.abs(s.timing.mean).toFixed(0)} ms ${s.timing.mean > 0 ? 'late' : 'early'} on average`
      }, spread ±${s.timing.spread.toFixed(0)} ms; ${s.timing.late} more than 30 ms late, ${s.timing.early} more than 30 ms early.`,
    );
  const extra: string[] = [];
  if (s.vibrato)
    extra.push(
      `Vibrato on ${plural(s.vibrato.notes, 'note')} (${s.vibrato.rate.toFixed(1)} Hz, ±${s.vibrato.depth.toFixed(0)} cents on average)`,
    );
  if (s.drifting)
    extra.push(
      `${plural(s.drifting, 'note')} ${s.drifting === 1 ? "drifts 15 cents or more as it's" : "drift 15 cents or more as they're"} held`,
    );
  if (extra.length) lines.push(`${extra.join('. ')}.`);
  if (r.phrases.length) {
    const levels = r.phrases.map((p) => p.db).sort((a, b) => a - b);
    const mid = levels[Math.floor(levels.length / 2)] as number;
    const phrase = r.phrases.slice(0, 16).map((p) => {
      const at =
        p.tick !== null && p.end !== null ? `${pos(song, p.tick)}–${pos(song, p.end)}` : `${p.at.toFixed(1)} s`;
      const off = p.db - mid;
      return `${at} ${p.db.toFixed(1)} dB${Math.abs(off) >= 3 && r.phrases.length > 2 ? ` (${Math.abs(off).toFixed(1)} dB ${off < 0 ? 'under' : 'over'} the rest)` : ''}`;
    });
    lines.push(
      `Phrases (RMS level): ${phrase.join('; ')}${r.phrases.length > 16 ? `; … ${r.phrases.length - 16} more` : ''}.`,
    );
  }
  const MOST = 40;
  // each note named as the key spells it where it is (an attached recording: as its measurement's key)
  const keys = keysOf(song);
  const keyOf = (n: { tick: number | null }) => (n.tick !== null ? keyAt(keys, n.tick) : (keys[0] ?? null));
  lines.push('Notes (where, note, cents, start against the grid, level):');
  for (const n of notes.slice(0, MOST)) {
    const key = keyOf(n);
    const parts = [where(n), keyName(n.target, key, middleC), `${signed(n.cents)}c`];
    if (n.inKey === false) parts.push('(not in the key)');
    if (n.ref === null) parts.push(`(${channelName(song, (r.against as { track: string }).track)} plays nothing here)`);
    else if (n.ref !== undefined && Math.round(n.target) % 12 !== Math.round(n.ref) % 12)
      parts.push(`(it plays ${keyName(n.ref, key, middleC)})`);
    if (n.grid !== null) parts.push(`${signed(n.grid)} ms`);
    parts.push(`${n.db.toFixed(0)} dB`);
    if (n.vibrato) parts.push(`vibrato ${n.vibrato[0].toFixed(1)} Hz ±${n.vibrato[1].toFixed(0)}c`);
    if (Math.abs(n.drift) >= 10) parts.push(`drifts ${signed(n.drift)}c`);
    lines.push(parts.join(' '));
  }
  if (notes.length > MOST)
    lines.push(`… ${plural(notes.length - MOST, 'more note')}: measure fewer bars ("from", "to") to see each.`);
  return lines.join('\n');
}

function loudnessLines(l: MixMeasure['loudness']): string[] {
  const out = [
    `Integrated ${num(l.integrated)} LUFS; loudest 3 s ${num(l.shortTermMax)} LUFS, loudest 400 ms ${num(l.momentaryMax)} LUFS; loudness range ${num(l.range)} LU.`,
  ];
  const plr =
    l.truePeak !== null && l.integrated !== null
      ? ` Peak to loudness ratio ${(l.truePeak - l.integrated).toFixed(1)} dB (true peak minus integrated).`
      : '';
  out.push(
    `True peak ${num(l.truePeak)} dBTP, sample peak ${num(l.samplePeak)} dBFS; ${
      l.over
        ? `${plural(l.over, 'sample')} at full scale in ${plural(l.overRuns, 'place')}: it clips`
        : 'nothing reaches full scale'
    }.${plr}`,
  );
  return out;
}

/** The side against the middle, said: "8 dB under the middle". */
const sideText = (side: number | null) =>
  side === null
    ? 'no side (mono)'
    : `the side ${Math.abs(side).toFixed(1)} dB ${side <= 0 ? 'under' : 'over'} the middle`;

/** Left against right, said, or nothing when they're within 1 dB. */
const balanceText = (b: number | null) =>
  b === null || Math.abs(b) < 1
    ? ''
    : Math.abs(b) >= 60
      ? `all on the ${b > 0 ? 'right' : 'left'}`
      : `the ${b > 0 ? 'right' : 'left'} ${Math.abs(b).toFixed(1)} dB louder`;

/** A band's correlation and side, as "0.97/-21" (or "1.00/mono"). */
const bandPair = (b: StereoBandMeasure) =>
  `${b.correlation === null ? '-' : b.correlation.toFixed(2)}/${b.side === null ? 'mono' : b.side.toFixed(0)}`;

/** The octave bands' stereo picture, as "31.5 1.00/mono, 63 0.99/-28, …" (silent bands left out). */
function stereoBandsText(octaves: readonly StereoBandMeasure[]): string {
  return OCTAVES.map((c, i) => [c, octaves[i]] as const)
    .filter((x): x is readonly [number, StereoBandMeasure] => !!x[1] && x[1].correlation !== null)
    .map(([c, b]) => `${hz(c)} ${bandPair(b)}`)
    .join(', ');
}

/** What only an engineer would flag, objectively: lows out of phase or wide, a big loss in mono. */
function stereoFlags(
  st: Pick<StereoMeasure, 'correlation' | 'monoLoss'> & { octaves?: StereoBandMeasure[] },
): string[] {
  const out: string[] = [];
  const lows = (st.octaves ?? []).slice(0, 3).map((b, i) => [OCTAVES[i] as number, b] as const);
  const flipped = lows.filter(([, b]) => b.correlation !== null && b.correlation < 0);
  if (flipped.length)
    out.push(
      `Out of phase in the lows (${flipped.map(([c, b]) => `correlation ${b.correlation?.toFixed(2)} at ${hzUnit(c)}`).join(', ')}): it cancels when summed to mono.`,
    );
  else {
    const wide = lows.slice(1).filter(([, b]) => b.side !== null && b.side > -10);
    if (wide.length)
      out.push(
        `The lows are wide (${wide.map(([c, b]) => `${sideText(b.side)} at ${hzUnit(c)}`).join(', ')}): lows usually stay in mono, below about 120 Hz (guide: low-end).`,
      );
  }
  if (st.correlation !== null && st.correlation < 0)
    out.push(
      `Correlation ${st.correlation.toFixed(2)} overall: the sides are more opposite than alike, so much of it cancels in mono.`,
    );
  if (st.monoLoss !== null && st.monoLoss < -3)
    out.push(
      `Summed to mono it loses ${Math.abs(st.monoLoss).toFixed(1)} LU: something wide or out of phase drops on a phone or a single speaker (guide: width).`,
    );
  return out;
}

/** The mix's stereo picture: overall, by octave band, where the lows are least alike, and the flags. */
function stereoLines(st: StereoMeasure | null | undefined, song: Project): string[] {
  if (st === undefined) return [];
  if (st === null) return ['Stereo: one channel, or silent: no stereo picture.'];
  const lean = balanceText(st.balance);
  const lines = [
    `Stereo: correlation ${num(st.correlation, 2)} (1 is mono, 0 unrelated sides, below 0 out of phase); ${sideText(st.side)}; summed to mono ${
      st.monoLoss === null
        ? 'silent'
        : Math.abs(st.monoLoss) < 0.1
          ? 'as loud'
          : `${Math.abs(st.monoLoss).toFixed(1)} LU ${st.monoLoss < 0 ? 'quieter' : 'louder'}`
    }; ${lean || 'left and right even (within 1 dB)'}.`,
  ];
  const bands = stereoBandsText(st.octaves);
  if (bands) lines.push(`Stereo by octave band (correlation/side against the middle, dB): ${bands}.`);
  const w = st.lowWorst;
  if (w && w.correlation < 0.5) {
    const where =
      w.tick !== null && w.tick !== undefined && w.end !== null && w.end !== undefined
        ? barsText(song, w.tick, w.end)
        : `${clock(w.at)}–${clock(w.at + w.length)}`;
    lines.push(`Below 250 Hz the sides are least alike at ${where} (correlation ${w.correlation.toFixed(2)}).`);
  }
  lines.push(...stereoFlags(st));
  return lines;
}

/** "4.2 LU louder", "1.1 dB quieter", "about the same": the mix against the reference. */
function than(d: number, unit: string, more: string, less: string, close = 0.5): string {
  return Math.abs(d) < close ? 'about the same' : `${Math.abs(d).toFixed(1)} ${unit} ${d > 0 ? more : less}`;
}

/** The mix against its reference: loudness, dynamics, balance at the same loudness, width, streaming. */
function referenceLines(r: MixMeasure): string[] {
  const ref = r.reference;
  if (!ref) return [];
  const a = r.loudness;
  const b = ref.loudness;
  const lines = [`Against the reference "${ref.name}" (${clock(b.seconds)}${ref.mono ? ', one channel' : ''}):`];
  const pair = (x: number | null, y: number | null, unit: string) =>
    `${num(x)} against ${num(y)} ${unit}${x !== null && y !== null ? ` (the mix ${than(x - y, unit === 'LUFS' ? 'LU' : unit, 'more', 'less')})` : ''}`;
  const plr = (l: typeof a) => (l.truePeak !== null && l.integrated !== null ? l.truePeak - l.integrated : null);
  lines.push(
    `Loudness: integrated ${pair(a.integrated, b.integrated, 'LUFS')}; loudest 3 s ${num(a.shortTermMax)} against ${num(b.shortTermMax)}; loudness range ${num(a.range)} against ${num(b.range)} LU; peak to loudness ratio ${num(plr(a))} against ${num(plr(b))} dB${
      plr(a) !== null && plr(b) !== null && Math.abs((plr(a) as number) - (plr(b) as number)) >= 2
        ? (plr(a) as number) > (plr(b) as number)
          ? ' (the reference is pushed harder)'
          : ' (the mix is pushed harder)'
        : ''
    }.`,
  );
  const apart = ref.ranges.filter((x) => x.db !== null && Math.abs(x.db) >= 1.5);
  lines.push(
    apart.length
      ? `Balance at the same loudness, where they differ by 1.5 dB or more: ${apart
          .map((x) => `${x.name} ${than(x.db as number, 'dB', 'more in the mix', 'less in the mix')}`)
          .join('; ')}.`
      : 'Balance at the same loudness: within 1.5 dB in every range, close to the reference.',
  );
  const bands = THIRDS.map((c, i) => [c, ref.balance[i]] as const).filter(
    (x): x is readonly [number, number] => x[1] !== null && x[1] !== undefined,
  );
  if (bands.length)
    lines.push(
      `By third-octave band (the mix against the reference, dB): ${bands.map(([c, v]) => `${hz(c)} ${signed(v, 1)}`).join(', ')}.`,
    );
  const s = r.stereo;
  const t = ref.stereo;
  if (s && t) {
    const sides = s.side !== null && t.side !== null ? s.side - t.side : null;
    lines.push(
      `Width: correlation ${num(s.correlation, 2)} against ${num(t.correlation, 2)}; side against the middle ${num(s.side)} against ${num(t.side)} dB${
        sides !== null && Math.abs(sides) >= 2 ? ` (the mix ${sides > 0 ? 'wider' : 'narrower'})` : ''
      }; summed to mono ${num(s.monoLoss)} against ${num(t.monoLoss)} LU.`,
    );
    const lowSide = (x: StereoMeasure) => {
      const v = [x.octaves[1]?.side, x.octaves[2]?.side].filter((y): y is number => y !== null && y !== undefined);
      return v.length ? Math.max(...v) : null;
    };
    const ls = lowSide(s);
    const lt = lowSide(t);
    if (ls !== null && lt !== null && ls - lt >= 6)
      lines.push(
        `Below 125 Hz the mix is wider than the reference (side ${ls.toFixed(0)} against ${lt.toFixed(0)} dB).`,
      );
  } else if (ref.mono) lines.push('The reference has one channel: its width says nothing.');
  if (b.integrated !== null)
    lines.push(
      `On streaming services both play at about the same loudness: ${streamingLines(
        b.integrated,
        b.truePeak,
        'the reference',
      )[0]
        ?.replace(/^On streaming services \(each plays songs at about one loudness, in LUFS\): /, '')
        .replace(/\.$/, '')}, so what's left between them is balance and dynamics.`,
    );
  return lines;
}

/** The Listen stand-ins, as said. */
const DEVICE_WORDS: Record<string, string> = {
  phone: "a phone's speaker",
  laptop: "a laptop's speakers",
  earbuds: 'earbuds',
  car: 'a car',
  mono: 'one speaker (mono)',
};

/** What's left of the mix through each stand-in, and what that says. */
function deviceLines(devices: MixMeasure['devices']): string[] {
  if (!devices?.length) return [];
  const each = devices
    .filter((d) => d.lufs !== null)
    .map(
      (d) =>
        `${DEVICE_WORDS[d.mode] ?? d.mode} ${signed(d.lufs as number, 1)} LU${d.lows !== null && d.mode !== 'mono' ? ` (lows ${signed(d.lows, 0)} dB)` : ''}`,
    );
  const out = [
    `Through rough stand-ins for where it's heard (the studio's Listen; loudness against the full mix, and its lows, 63–250 Hz): ${each.join('; ')}.`,
  ];
  const phone = devices.find((d) => d.mode === 'phone');
  if (phone?.lufs !== null && phone?.lufs !== undefined && phone.lufs < -10)
    out.push(
      `On a phone's speaker it loses ${Math.abs(phone.lufs).toFixed(1)} LU: much of it is under 250 Hz, which a phone doesn't play (guide: translation).`,
    );
  return out;
}

function mixText(r: MixMeasure, song: Project): string {
  const span = r.tick !== null && r.end !== null ? barsText(song, r.tick, r.end) : null;
  const lines: string[] = [];
  if (r.source === 'render' && r.finished)
    lines.push(
      `The mix, rendered${span ? `, ${span}` : ''} (${clock(r.loudness.seconds)}), and finished as its bounces are (to ${r.finished.lufs} LUFS, ceiling ${r.finished.ceiling} dBTP).`,
    );
  else if (r.source === 'render')
    lines.push(`The mix, rendered${span ? `, ${span}` : ''} (${clock(r.loudness.seconds)}), as it plays: unmastered.`);
  else if (r.source === 'bounce') {
    const ago = r.made ? Math.max(0, Math.round((Date.now() - Date.parse(r.made)) / 60000)) : null;
    lines.push(
      `The newest bounce, "${r.name}" (${clock(r.loudness.seconds)}${ago !== null ? `, made ${ago < 1 ? 'just now' : ago < 120 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`}` : ''})${
        r.stale ? ': the song has changed since, so it may not be the song as it is now' : ''
      }.`,
    );
  } else lines.push(`The recording "${r.name}" (${clock(r.loudness.seconds)}).`);
  lines.push(...loudnessLines(r.loudness));
  if (r.sections.length > 1)
    lines.push(
      `By section (integrated LUFS): ${r.sections
        .map((s) => {
          const at =
            s.tick !== null && s.end !== null
              ? barsText(song, s.tick, s.end)
              : `${clock(s.at)}–${clock(s.at + s.length)}`;
          return `${s.name ? `${s.name} (${at})` : at} ${num(s.lufs)}`;
        })
        .join('; ')}.`,
    );
  if (r.octaves.some((v) => v !== null))
    lines.push(
      `Balance (octave bands, dB): ${bandsText(OCTAVES, r.octaves)}${
        r.tilt !== null
          ? `; tilt ${signed(r.tilt, 1)} dB per octave (0 is pink noise; most mixes sit between -1 and -5)`
          : ''
      }.`,
    );
  lines.push(...stereoLines(r.stereo, song));
  lines.push(...deviceLines(r.devices));
  if (r.source === 'render' && song.finish && !r.finished) {
    lines.push(
      `Bounces are mastered on top of this, to ${song.finish.lufs} LUFS with a ${song.finish.ceiling} dBTP ceiling (finish_master).`,
    );
    lines.push(...streamingLines(song.finish.lufs, song.finish.ceiling, 'its bounces'));
  } else lines.push(...streamingLines(r.loudness.integrated, r.loudness.truePeak));
  if (r.reference) lines.push(...referenceLines(r));
  lines.push(...unplayableLines(r.unplayable, song));
  if (r.errors.length) lines.push(`The render reported: ${r.errors.join('; ')}`);
  return lines.join('\n');
}

/** One track in detail: its resonances, and an audio track's esses and plosives. */
function detailLines(t: TracksMeasure['tracks'][number], song: Project, middleC: MiddleC): string[] {
  const out: string[] = [];
  if (t.resonances) {
    const keys = keysOf(song);
    out.push(
      t.resonances.length
        ? `  Resonances (narrow peaks that stay put while it plays): ${t.resonances
            .map((x) => {
              const near = keyName(Math.round(69 + 12 * Math.log2(x.hz / 440)), keyAt(keys, 0), middleC);
              const of =
                x.harmonicOf !== undefined
                  ? `; a harmonic of ${keyName(x.harmonicOf, keyAt(keys, 0), middleC)}, which the part plays a lot: it may be the music`
                  : '';
              return `${hzUnit(x.hz)} ${x.height.toFixed(1)} dB over its neighbours, Q about ${x.q}, ${pct(x.share)} of the time (near ${near}${of})`;
            })
            .join('; ')}.`
        : '  No resonance stands out: no narrow peak stays put while it plays.',
    );
  }
  const at = (b: { tick: number }) => pos(song, b.tick);
  if (t.esses) {
    const loudest = [...t.esses].sort((a, b) => b.level - a.level).slice(0, 6);
    out.push(
      t.esses.length
        ? `  Esses (5–10 kHz bursts over its body, as heard through its plugins): ${plural(t.esses.length, 'ess', 'esses')}, usually ${num(t.essLevel)} dBFS; the loudest at ${loudest
            .map(
              (b) =>
                `${at(b)} (${b.level.toFixed(0)} dBFS, ${b.over >= 0 ? `${b.over.toFixed(0)} dB over` : `${Math.abs(b.over).toFixed(0)} dB under`} its body)`,
            )
            .join(', ')}.`
        : '  Esses: none stand out.',
    );
  }
  if (t.plosives)
    out.push(
      t.plosives.length
        ? `  Plosives (bursts under 150 Hz): ${plural(t.plosives.length, 'pop')}, at ${t.plosives
            .slice(0, 8)
            .map((b) => `${at(b)} (${b.level.toFixed(0)} dBFS)`)
            .join(', ')}${t.plosives.length > 8 ? `, … ${t.plosives.length - 8} more` : ''}.`
        : '  Plosives: none.',
    );
  return out;
}

function tracksText(r: TracksMeasure, song: Project, middleC: MiddleC): string {
  const lines = [
    `Each track alone, ${barsText(song, r.tick, r.end)}, as it reaches the master (its fader, pan and plugins in; its sends and buses out):`,
  ];
  for (const t of r.tracks) {
    const parts: string[] = [];
    if (t.missing) parts.push(`silent (it plays ${t.missing}, a pack that isn't installed here)`);
    else if (t.silent) parts.push('nothing plays there');
    else {
      parts.push(`${num(t.lufs)} LUFS, peak ${num(t.peak)} dBFS`);
      if (t.truePeak !== null && t.lufs !== null) parts.push(`peak to loudness ${(t.truePeak - t.lufs).toFixed(1)} dB`);
      const where = loudest(t.octaves);
      if (where) parts.push(`loudest ${where}`);
      const st = t.stereo;
      if (st) {
        const mono = st.side === null || st.side < -40;
        const lean = balanceText(st.balance);
        parts.push(
          mono
            ? `mono${lean ? `, ${lean}` : ''}`
            : `stereo: correlation ${num(st.correlation, 2)}, ${sideText(st.side)}, mono ${
                st.monoLoss === null ? '-' : `${signed(st.monoLoss, 1)} LU`
              }${lean ? `, ${lean}` : ''}`,
        );
      }
    }
    if (t.muted) parts.push('muted in the mix');
    if (t.output !== 'master') parts.push(`goes to ${t.output} in the mix`);
    if (t.source) parts.push(`its recordings ${num(t.source.lufs)} LUFS, peak ${num(t.source.peak)} dBFS`);
    lines.push(`${t.name}: ${parts.join('; ')}.`);
    if (t.thirds) lines.push(`  Third-octave bands (dB): ${bandsText(THIRDS, t.thirds, 40)}.`);
    if (t.stereo?.octaves && t.stereo.side !== null && t.stereo.side >= -40) {
      const bands = stereoBandsText(t.stereo.octaves);
      if (bands) lines.push(`  Stereo by octave band (correlation/side against the middle, dB): ${bands}.`);
    }
    if (t.stereo) for (const f of stereoFlags(t.stereo)) lines.push(`  ${f}`);
    lines.push(...detailLines(t, song, middleC));
  }
  if (r.masking) {
    const a = channelName(song, r.masking.a);
    const b = channelName(song, r.masking.b);
    lines.push(
      r.masking.bands.length
        ? `${a} and ${b} compete at ${r.masking.bands
            .map(
              (m) =>
                `${hzUnit(m.hz)} (both sound there within 10 dB of each other ${pct(m.overlap)} of the time; ${
                  Math.abs(m.diff) < 0.5
                    ? 'about level'
                    : `${a} ${m.diff > 0 ? 'louder' : 'quieter'} by ${Math.abs(m.diff).toFixed(1)} dB`
                })`,
            )
            .join(', ')}.`
        : `${a} and ${b} hardly compete: no band has both sounding together a quarter of the time.`,
    );
  }
  // a part that nearly vanishes on a phone's speaker, against the others
  const phones = r.tracks.map((t) => t.phone).filter((v): v is number => v !== null && v !== undefined);
  if (phones.length) {
    const sorted = [...phones].sort((a, b) => a - b);
    const typical = phones.length >= 3 ? (sorted[Math.floor(sorted.length / 2)] as number) : -6;
    const gone = r.tracks.filter(
      (t) => t.phone !== null && t.phone !== undefined && t.phone < typical - 6 && t.phone < -12,
    );
    if (gone.length)
      lines.push(
        `On a phone's speaker ${listed(gone.map((t) => `${t.name} (${signed(t.phone as number, 0)} LU)`))} ${gone.length === 1 ? 'all but vanishes' : 'all but vanish'}: ${gone.length === 1 ? 'its' : 'their'} sound is mostly under 250 Hz. Harmonics carry it there (a little Saturation or Tape Warmth; guide: low-end).`,
      );
  }
  // (each silent track says so on its own line)
  lines.push(...unplayableLines(r.unplayable && { ...r.unplayable, tracks: [] }, song));
  if (r.errors.length) lines.push(`The render reported: ${r.errors.join('; ')}`);
  return lines.join('\n');
}

/** A match's band, said: "Low Shelf 120 Hz -2.4 dB (Q 0.7)". */
const MATCH_KIND = { lowshelf: 'Low Shelf', peak: 'Bell', highshelf: 'High Shelf' } as const;

function matchLines(r: PluginMeasure, song: Project): string[] {
  const m = r.match;
  if (!m) return [];
  const where = channelName(song, r.channel);
  const lines = [
    `Matching the ${r.plugin.name} (${r.plugin.id}) on ${where} to "${m.reference}", ${barsText(song, m.tick, m.end)}: the sound it gets is ${m.before.toFixed(1)} dB from the reference's balance (across the bands, at the same loudness).`,
  ];
  if (!m.bands.length) {
    lines.push(
      'No broad band would bring it closer: its balance already follows the reference, or differs only in narrow places.',
    );
    return lines;
  }
  lines.push(
    `${plural(m.bands.length, 'band')} bring it to ${m.after.toFixed(1)} dB: ${m.bands
      .map((b) => `${MATCH_KIND[b.kind]} ${hzUnit(b.freq)} ${signed(b.gain, 1)} dB (Q ${b.q})`)
      .join(', ')}.`,
  );
  lines.push(
    `All of it, as this EQ's params (fx "set"): ${JSON.stringify(m.full)}. Half of it, often enough and gentler on a master: ${JSON.stringify(m.half)}.`,
  );
  lines.push(
    "Setting them replaces the EQ's bands. Its output stays as it is: measure the level after, and judge the result against the reference again.",
  );
  return lines;
}

function pluginText(r: PluginMeasure, song: Project): string {
  if (r.method === 'match') return [...matchLines(r, song), ...unplayableLines(r.unplayable, song)].join('\n');
  const head = `${r.plugin.name} (${r.plugin.id}) on ${channelName(song, r.channel)}${r.plugin.bypass ? ', bypassed in the mix' : ''}`;
  const lines: string[] = [];
  if (r.method === 'response' && r.response) {
    const g = r.response;
    lines.push(`${head}: its response to an impulse, as set now (automation aside).`);
    const bands = THIRDS.map((c, i) => [c, g.thirds[i]] as const).filter(
      (x): x is readonly [number, number] => x[1] !== null && x[1] !== undefined && x[0] >= 20 && x[0] <= 20000,
    );
    const changed = bands.filter(([, v]) => Math.abs(v) >= 1);
    lines.push(
      changed.length
        ? `Gain by third-octave band (dB, where it's 1 dB or more): ${changed.map(([c, v]) => `${hz(c)} ${signed(v, 1)}`).join(', ')}.`
        : 'It leaves every band within 1 dB.',
    );
    if (bands.length) {
      const up = bands.reduce((a, b) => (b[1] > a[1] ? b : a));
      const down = bands.reduce((a, b) => (b[1] < a[1] ? b : a));
      if (up[1] >= 1) lines.push(`Most boost: ${signed(up[1], 1)} dB around ${hzUnit(up[0])}.`);
      if (down[1] <= -1) lines.push(`Most cut: ${signed(down[1], 1)} dB around ${hzUnit(down[0])}.`);
    }
    if (g.side) {
      const side = THIRDS.map((c, i) => [c, g.side?.[i]] as const).filter(
        (x): x is readonly [number, number] => x[1] !== null && x[1] !== undefined && x[0] >= 20 && x[0] <= 20000,
      );
      const moved = side.filter(([, v]) => Math.abs(v) >= 1);
      lines.push(
        `That is the middle (what both sides share). On the side (what differs between left and right): ${
          moved.length
            ? `gain by third-octave band (dB, where it's 1 dB or more): ${moved.map(([c, v]) => `${hz(c)} ${signed(v, 1)}`).join(', ')}`
            : 'every band within 1 dB'
        }.`,
      );
    }
    if (g.decay !== undefined)
      lines.push(
        `Decay (RT60) ${g.decay === null ? 'not measurable' : `${g.decay.toFixed(1)} s`}${g.predelay !== null && g.predelay !== undefined ? `, pre-delay ${g.predelay.toFixed(0)} ms` : ''}.`,
      );
    if (g.echoes)
      lines.push(
        g.echoes.length
          ? `Echoes at ${g.echoes.map(([ms, d]) => `${ms.toFixed(0)} ms (${signed(d, 1)} dB)`).join(', ')}.`
          : 'No echoes stand out.',
      );
    if (g.latency) lines.push(`It delays the sound by ${g.latency} frames (the mixer makes up for it).`);
  } else if (r.signal) {
    const s = r.signal;
    lines.push(`${head}, ${barsText(song, s.tick, s.end)}, on the sound it gets there (as set now, automation aside):`);
    if (s.gr) {
      lines.push(
        s.gr.active > 0
          ? `Gain reduction while the track plays: working ${pct(s.gr.active)} of the time; typically ${s.gr.median.toFixed(1)} dB, ${s.gr.p90.toFixed(1)} dB at the 90th percentile, ${s.gr.max.toFixed(1)} dB at most.`
          : 'It hardly works: under 0.5 dB of gain reduction all the way through.',
      );
    }
    lines.push(
      `In ${num(s.in.lufs)} LUFS (peak ${num(s.in.peak)} dBFS), out ${num(s.out.lufs)} LUFS (peak ${num(s.out.peak)} dBFS).`,
    );
    const deltas = OCTAVES.map((c, i) => {
      const a = s.octavesIn[i];
      const b = s.octavesOut[i];
      return a !== null && a !== undefined && b !== null && b !== undefined && a > -90 ? ([c, b - a] as const) : null;
    }).filter((x): x is readonly [number, number] => x !== null);
    const moved = deltas.filter(([, d]) => Math.abs(d) >= 1);
    if (moved.length)
      lines.push(`Change by octave band (dB): ${moved.map(([c, d]) => `${hz(c)} ${signed(d, 1)}`).join(', ')}.`);
  }
  lines.push(...unplayableLines(r.unplayable, song));
  if (r.errors.length) lines.push(`The render reported: ${r.errors.join('; ')}`);
  return lines.join('\n');
}

function metersText(r: MetersMeasure, song: Project): string {
  if (!r.channels.length)
    return r.playing
      ? 'The song is playing but no channel has sounded yet: measure the meters again in a few seconds.'
      : "The meters have nothing to show: the song hasn't played since the studio opened it. Start it (transport play), let it run a few seconds, then measure the meters again.";
  const pair = (p: [number | null, number | null]) => `${num(p[0])}/${num(p[1])}`;
  const covered = Math.round(r.covered);
  const watched = Math.round(r.seconds);
  const lines = [
    `The studio's meters, ${r.playing ? 'still playing' : 'stopped'}: they cover the last ${plural(covered, 'second')} of play${
      watched > covered ? ` (of ${watched} s watched since play started)` : ''
    }. Peaks left/right in dBFS over those seconds, then (max) since play started.`,
  ];
  if (covered < 3)
    lines.push(
      `That's only ${plural(covered, 'second')} of the song: play it longer, or a louder part, before judging it all.`,
    );
  for (const c of r.channels) {
    const parts = [`${pair(c.peak)} (${pair(c.max)} max)`];
    if (c.grMax !== null)
      parts.push(
        `gain reduction ${c.gr === null ? '0' : Math.abs(c.gr).toFixed(1)} dB (${Math.abs(c.grMax).toFixed(1)} max)`,
      );
    if (c.clipped) parts.push('CLIPPED (went past full scale)');
    const name = channelName(song, c.id);
    lines.push(`${name.charAt(0).toUpperCase()}${name.slice(1)}: ${parts.join('; ')}.`);
  }
  return lines.join('\n');
}

/** Note values, in quarter notes, and their names. */
const NOTE_VALUES: [number, string][] = [
  [1 / 16, 'a 1/64 note'],
  [1 / 8, 'a 1/32 note'],
  [1 / 4, 'a 1/16 note'],
  [1 / 3, 'an eighth-note triplet'],
  [1 / 2, 'an eighth'],
  [2 / 3, 'a quarter-note triplet'],
  [3 / 4, 'a dotted eighth'],
  [1, 'a quarter'],
  [3 / 2, 'a dotted quarter'],
  [2, 'a half note'],
  [3, 'a dotted half'],
  [4, 'a whole note'],
];

/** A time (ms) as the song's tempo counts it: "a dotted eighth", "about 1.7 beats". */
export function noteValue(ms: number, bpm: number): string {
  const quarters = ms / (60000 / bpm);
  const off = (v: number) => Math.abs(Math.log(v / quarters));
  const near = NOTE_VALUES.reduce((a, b) => (off(b[0]) < off(a[0]) ? b : a));
  if (off(near[0]) < Math.log(1.06)) return near[1];
  return quarters < 1 / 16 ? 'under a 1/64 note' : `about ${quarters.toFixed(quarters < 2 ? 2 : 1)} beats`;
}

function depthText(r: DepthMeasure, song: Project): string {
  const bpm = bpmAt(song.tempo, r.tick);
  const lines = [
    `Where each track sits, ${barsText(song, r.tick, r.end)}, front to back: what its sends add against its dry sound (the strongest cue), then its top end and how sharp its attacks are (each track alone, as it reaches the master):`,
  ];
  const playing = r.tracks.filter((t) => !t.silent);
  // closest first: no sends, or the least wet; then the loudest
  const order = [...playing].sort((a, b) => (a.wet ?? -99) - (b.wet ?? -99) || (b.lufs ?? -99) - (a.lufs ?? -99));
  for (const t of order) {
    const parts: string[] = [];
    if (t.wet === null)
      parts.push(t.sends.length ? `its sends (to ${listed(t.sends)}) add next to nothing` : 'dry: no sends');
    else
      parts.push(
        `its sends (to ${listed(t.sends)}) ${t.wet >= 0 ? `${t.wet.toFixed(1)} LU over` : `${Math.abs(t.wet).toFixed(1)} LU under`} its dry sound${
          t.wet > -6 ? ' (far back)' : t.wet > -12 ? ' (in the room)' : ' (close, a touch of space)'
        }`,
      );
    if (t.inserts.length) parts.push(`${listed(t.inserts)} on its own chain`);
    if (t.top !== null) parts.push(`top end ${signed(t.top, 1)} dB against its body`);
    if (t.plr !== null) parts.push(`peak to loudness ${t.plr.toFixed(1)} dB`);
    parts.push(`${num(t.lufs)} LUFS`);
    lines.push(`${t.name}: ${parts.join('; ')}.`);
  }
  for (const t of r.tracks.filter((x) => x.silent))
    lines.push(
      `${t.name}: ${t.missing ? `silent (it plays ${t.missing}, a pack that isn't installed here)` : 'nothing plays there'}.`,
    );
  if (r.spaces.length) {
    lines.push(`The spaces the sends reach (at ${Math.round(bpm)} BPM a beat is ${Math.round(60000 / bpm)} ms):`);
    for (const sp of r.spaces) {
      const bits: string[] = [];
      if (sp.decay !== undefined)
        bits.push(
          sp.decay === null
            ? 'decay not measurable'
            : `decays in ${sp.decay.toFixed(1)} s (${((sp.decay * bpm) / 60).toFixed(1)} beats)`,
        );
      if (sp.predelay !== undefined && sp.predelay !== null)
        bits.push(`pre-delay ${sp.predelay.toFixed(0)} ms (${noteValue(sp.predelay, bpm)})`);
      if (sp.echoes)
        bits.push(
          sp.echoes.length
            ? `echoes at ${sp.echoes
                .slice(0, 4)
                .map(([ms, d]) => `${ms.toFixed(0)} ms (${noteValue(ms, bpm)}, ${signed(d, 1)} dB)`)
                .join(', ')}`
            : 'no echoes stand out',
        );
      lines.push(`  ${sp.bus}: ${sp.name} (${sp.plugin}), ${bits.join('; ')}.`);
    }
  }
  if (r.reacting.length)
    lines.push(
      `${listed(r.reacting)} ${r.reacting.length === 1 ? 'has' : 'have'} a plugin that reacts to level: here it hears one track at a time, so in the mix those sends may sit a little differently.`,
    );
  lines.push(...unplayableLines(r.unplayable && { ...r.unplayable, tracks: [] }, song));
  if (r.errors.length) lines.push(`The render reported: ${r.errors.join('; ')}`);
  return lines.join('\n');
}

function resultText(r: MeasureResult, song: Project, middleC: MiddleC): string {
  switch (r.kind) {
    case 'take':
      return takeText(r, song, middleC);
    case 'mix':
      return mixText(r, song);
    case 'tracks':
      return tracksText(r, song, middleC);
    case 'plugin':
      return pluginText(r, song);
    case 'meters':
      return metersText(r, song);
    case 'notes':
      // (audio_notes says a recording's notes; this only names them)
      return `${plural(r.notes.n.length, 'note')} found in ${r.name}.`;
    case 'melody':
      // (import as notes reads them as a melody; this only counts them)
      return `${plural(r.notes.filter((n) => n.p !== null).length, 'note')} found in ${r.name}.`;
    case 'tempo':
      return `${r.name}: ${readingWords(r)}`;
    case 'depth':
      return depthText(r, song);
    // (said by the Mixing playbook's own tool: playbook.ts)
    case 'check':
      return '';
  }
}

export function pendingText(a: Extract<MeasureAnswer, { done: false }>, what: string): string {
  const left =
    a.eta === null ? '' : a.eta < 90 ? `, about ${a.eta} s left` : `, about ${Math.round(a.eta / 60)} min left`;
  return [
    `Still measuring ${what}: ${pct(a.progress)} done${left} (${a.stage}).`,
    "It goes on in HO[LO]: call measure again with the same arguments to get the result (each call waits up to 40 s). Meanwhile carry on with other work, or tell the user it is on its way; don't call it over and over.",
  ].join('\n');
}

// ---- the song's references ----

/** A region of a track by id, name, or "selected" (the studio's selection). */
async function regionRef(ctx: ToolContext, song: Project, trackId: string, text: string): Promise<string> {
  const track = song.tracks.find((t) => t.id === trackId);
  if (!track) throw new ToolError('No such track');
  if (text.toLowerCase() === 'selected') {
    const sel = (await ctx.api.state()).selection?.regions ?? [];
    const found = track.regions.find((r) => sel.includes(r.id));
    if (!found) throw new ToolError(`No region of ${track.name} is selected`);
    return found.id;
  }
  const lower = text.toLowerCase();
  const found = track.regions.find((r) => r.id === text) ?? track.regions.filter((r) => r.name.toLowerCase() === lower);
  if (!Array.isArray(found)) return found.id;
  if (found.length === 1) return (found[0] as { id: string }).id;
  if (found.length > 1)
    throw new ToolError(`${track.name} has ${found.length} regions called "${text}": say which by id`);
  throw new ToolError(
    `No region "${text}" on ${track.name}. Its regions: ${track.regions.map((r) => `${r.name} (${r.id})`).join(', ') || 'none'}`,
  );
}

/** A plugin on a channel by id, type or name ("compressor"), or the nth of a type ("compressor#2"). */
function pluginRef(channel: { name: string; channel: Project['master'] }, text: string): string {
  const inserts = channel.channel.inserts;
  const exact = inserts.find((p) => p.id === text);
  if (exact) return exact.id;
  const m = /^(.+?)(?:#(\d+))?$/.exec(text.trim().toLowerCase());
  const type = (m?.[1] ?? '').replace(/\s+/g, '');
  const nth = Number(m?.[2] ?? 1);
  const same = inserts.filter((p) => p.type.toLowerCase() === type);
  if (same.length > 1 && !m?.[2])
    throw new ToolError(`${channel.name} has ${same.length} ${type} plugins: say "${type}#1" or "${type}#2", or an id`);
  const found = same[nth - 1];
  if (found) return found.id;
  throw new ToolError(
    `No plugin "${text}" on ${channel.name}. Its plugins: ${inserts.map((p) => `${p.type} (${p.id})`).join(', ') || 'none'}`,
  );
}

const WHAT: (MeasureWhat | 'levels' | 'guide')[] = [
  'take',
  'mix',
  'tracks',
  'plugin',
  'meters',
  'file',
  'tempo',
  'depth',
  'levels',
  'guide',
];

export const measure: Tool = {
  name: 'measure',
  kind: 'see',
  summary:
    'Measure how the song sounds, before judging it. "what": "take" (an audio track\'s recording, one line such as a vocal: each note\'s pitch in cents against the song\'s key, or against a track\'s notes with "against", its drift and vibrato, its start against the "grid", and each phrase\'s level; quick; with "through": "effects", as it comes out of its track\'s plugins, rendered: measure that to check a Pitch Correction or an effect, never claim what one did without measuring it), "mix" (the mix\'s loudness in LUFS, true peak, clipping, each section\'s loudness, its balance across octave bands and its stereo picture: correlation, width, what mono loses; rendered, or "source": "bounce" for the newest bounce, or "finished" as its bounces are; with "attachment" (a recording) or "against" (an audio track) a reference: the two compared at the same loudness), "tracks" (each track alone: its loudness, peak, where its sound sits and its stereo picture; with "track" one track in detail, and with "against" a second track: where the two mask each other), "plugin" (what a plugin on "track" does: an EQ\'s or a reverb\'s response, or a compressor\'s gain reduction on the track\'s own sound; a Parametric EQ with a reference, "attachment" or "against": the settings that match the sound it gets to the reference), "meters" (the studio\'s meters while the song plays: peaks, gain reduction, clipping; start playback first, then measure the meters: they cover the last "seconds" of playing, 8 unless you say, up to 30, and the studio waits until it has played that long), "file" (an attached recording, or the newest bounce), "tempo" (what a recording says of itself: its tempo and how steady, where its first bar begins, its key and its tuning; of a "region" or "track" of the song, or an "attachment": read it before writing parts to a recording, and regions "match" sets the song to it), "depth" (where each track sits front to back: what its sends add against its dry sound, its top end and attacks, and each reverb\'s decay and pre-delay and each delay\'s echoes as note values; "track" for one), "levels" (an album\'s songs side by side: each one\'s loudness as it plays and as its bounces are, who stands apart; "album" names an album, an artist or an experience, or "all"; this song\'s own when left out), "guide" (where engineers start: the targets for these numbers and the steps of a mixing and a mastering pass; with "topic" one topic; read it before mixing or mastering). "song" measures another of the user\'s songs. "from" and "to" limit it to some bars. Rendering is slower than the song plays: a call waits up to 40 s and otherwise says how far it got; call again with the same arguments for the result. Example: {"what": "take", "track": "Vocals", "from": "17", "to": "25"}.',
  args: [
    { name: 'what', type: 'enum', values: WHAT, describe: 'What to measure', required: true },
    SONG_ARG,
    {
      name: 'album',
      type: 'string',
      describe: 'levels: an album, an artist or an experience, by name, or "all"',
      maxLength: 120,
    },
    {
      name: 'track',
      type: 'string',
      describe: 'A track (take: the recording; tracks: one track), or for plugin the track, bus or "master" it is on',
    },
    { name: 'region', type: 'string', describe: 'take, tempo: one region of the track, by name or id, or "selected"' },
    { name: 'plugin', type: 'string', describe: 'plugin: which, by id, type ("compressor") or the nth ("eq#2")' },
    { name: 'from', type: 'string', describe: 'Where to start, e.g. "17" (bar 17) or "17.3"' },
    { name: 'to', type: 'string', describe: 'Where to stop (not included), e.g. "25"' },
    {
      name: 'against',
      type: 'string',
      describe:
        'take: "key" (each note against its nearest scale tone; the default), "none" (the nearest semitone) or a track whose notes it should match; tracks: a second track, to see where the two mask each other; mix: an audio track playing a reference recording, to compare the mix with (left out of the mix); plugin: the same, to match a Parametric EQ to',
    },
    {
      name: 'grid',
      type: 'enum',
      values: UNITS,
      describe: 'take: the grid starts are measured against',
      default: '1/16',
    },
    {
      name: 'through',
      type: 'enum',
      values: ['recording', 'effects'],
      describe:
        'take: "effects" measures it as it comes out of its track\'s plugins (rendered, so not at once): to check what a Pitch Correction or another effect did; "recording" (the default) measures the recording as it is',
    },
    {
      name: 'source',
      type: 'enum',
      values: ['render', 'bounce', 'finished'],
      describe:
        'mix: render it as it plays (the default), read the newest bounce, or render it finished as its bounces are (the whole song, with its finish)',
    },
    {
      name: 'attachment',
      type: 'string',
      describe:
        'take or file: an attached recording, by id (att_…); mix: a reference to compare the mix with; plugin: a reference to match a Parametric EQ to',
    },
    {
      name: 'seconds',
      type: 'number',
      describe: 'meters: how many seconds of playing they cover, the last of it (8 by default)',
      min: 1,
      max: 30,
    },
    {
      name: 'topic',
      type: 'enum',
      values: [...GUIDE_TOPICS],
      describe: 'guide: one topic; without it, what the guide covers and the two passes',
    },
  ],
  async run(own, args) {
    const asked = str(args, 'what') as MeasureWhat | 'levels' | 'guide';
    if (asked === 'guide') return { text: guide(str(args, 'topic') as GuideTopic | undefined) };
    if (asked === 'levels') {
      const songs = await own.api.songs();
      const album = albumOf(songs, str(args, 'album')?.trim());
      const rows = await own.api.measureLevels(album.songs.map((s) => s.id));
      return { text: levelsText(album.name, rows, songs.find((s) => s.here)?.id) };
    }
    const ctx = await onSong(own, args);
    const what: MeasureWhat = asked;
    if (what === 'meters') {
      const seconds = numArg(args, 'seconds');
      const a = await ctx.api.measure({ what, ...(seconds !== undefined ? { seconds } : {}) });
      const song = await ctx.api.song();
      return { text: a.done ? resultText(a.result, song, ctx.middleC) : pendingText(a, 'the meters') };
    }
    const song = await ctx.api.song();
    const body: MeasureBody = { what };
    const from = str(args, 'from');
    const to = str(args, 'to');
    if (from) body.from = position(song, from, '"from"');
    if (to) body.to = position(song, to, '"to"');
    if (body.from !== undefined && body.to !== undefined && body.to <= body.from)
      throw new ToolError('"to" must come after "from"');
    const trackText = str(args, 'track')?.trim();
    const against = str(args, 'against')?.trim();
    const attachment = str(args, 'attachment')?.trim();
    let label: string = what === 'mix' ? 'the mix' : what;
    switch (what) {
      case 'take': {
        const through = str(args, 'through');
        if (attachment) {
          if (through === 'effects')
            throw new ToolError('An attached recording has no effects: "through" is for a track\'s take');
          body.attachment = attachment;
          if (against && against !== 'key' && against !== 'none')
            throw new ToolError('An attached recording is measured against "key" or "none"');
          if (against) body.against = against;
          label = 'the recording';
          break;
        }
        const audio = song.tracks.filter((t) => t.kind === 'audio');
        const track = trackText
          ? trackRef(song, trackText)
          : audio.length === 1
            ? (audio[0] as Project['tracks'][number])
            : null;
        if (!track)
          throw new ToolError(
            `Say which "track": ${audio.length ? `the audio tracks are ${audio.map((t) => `"${t.name}"`).join(', ')}` : 'the song has no audio tracks (a take is a recording on one)'}`,
          );
        if (track.kind !== 'audio') throw new ToolError(`${track.name} isn't an audio track: a take is a recording`);
        body.track = track.id;
        const region = str(args, 'region')?.trim();
        if (region) body.region = await regionRef(ctx, song, track.id, region);
        if (against && against !== 'key' && against !== 'none') {
          const ref = trackRef(song, against);
          if (ref.kind !== 'instrument')
            throw new ToolError(`"against" is "key", "none" or an instrument track with notes`);
          body.against = ref.id;
        } else if (against) body.against = against;
        body.grid = unitTicks(str(args, 'grid') ?? '1/16');
        label = `the take on ${track.name}`;
        if (through === 'effects') {
          body.through = 'effects';
          label = `the take on ${track.name} through its effects`;
        }
        break;
      }
      case 'mix': {
        const source = str(args, 'source');
        if (source === 'render' || source === 'bounce' || source === 'finished') body.source = source;
        if (body.source === 'bounce') label = 'the bounce';
        // against a reference: an attached recording, or an audio track of the song playing one
        if (attachment && against)
          throw new ToolError(
            'Compare with one reference: an attached recording ("attachment") or a track ("against")',
          );
        if (attachment) body.attachment = attachment;
        else if (against) {
          const ref = trackRef(song, against);
          if (ref.kind !== 'audio')
            throw new ToolError(
              `${ref.name} isn't an audio track: a reference is a recording (a released song in WAV, FLAC or AIFF)`,
            );
          body.against = ref.id;
        }
        if (body.attachment || body.against) label = `${label} against the reference`;
        break;
      }
      case 'tracks': {
        if (trackText) body.track = trackRef(song, trackText).id;
        if (against) {
          if (!body.track) throw new ToolError('Say which "track" to compare with the "against" track');
          body.against = trackRef(song, against).id;
        }
        label = body.track ? 'the track' : 'each track';
        break;
      }
      case 'plugin': {
        if (!trackText) throw new ToolError('Say which "track" (or bus, or "master") the plugin is on');
        const ch = channelRef(song, trackText);
        const pluginText = str(args, 'plugin')?.trim();
        if (!pluginText)
          throw new ToolError(
            `Say which "plugin": on ${ch.name}, ${ch.channel.inserts.map((p) => `${p.type} (${p.id})`).join(', ') || 'there are none'}`,
          );
        body.track = ch.id;
        body.plugin = pluginRef(ch, pluginText);
        label = `the plugin on ${ch.name}`;
        // a Parametric EQ matched to a reference: an attached recording, or an audio track playing one
        if (attachment && against)
          throw new ToolError('Match one reference: an attached recording ("attachment") or a track ("against")');
        if (attachment || against) {
          const p = ch.channel.inserts.find((x) => x.id === body.plugin);
          if (p?.type !== 'peq')
            throw new ToolError(
              'A reference is matched with a Parametric EQ (peq): add one where it should go, then measure it against the reference',
            );
          if (attachment) body.attachment = attachment;
          else if (against) {
            const ref = trackRef(song, against);
            if (ref.kind !== 'audio')
              throw new ToolError(
                `${ref.name} isn't an audio track: a reference is a recording (a released song in WAV, FLAC or AIFF)`,
              );
            body.against = ref.id;
          }
          label = `the match on ${ch.name}`;
        }
        break;
      }
      case 'depth': {
        if (trackText) body.track = trackRef(song, trackText).id;
        label = body.track ? 'where the track sits' : 'where each track sits';
        break;
      }
      case 'tempo': {
        label = 'the tempo and key';
        if (attachment) {
          body.attachment = attachment;
          break;
        }
        const found = await recordingRef(ctx, song, str(args, 'region')?.trim(), trackText);
        body.track = found.track.id;
        body.region = found.region.id;
        break;
      }
      case 'file': {
        if (attachment) body.attachment = attachment;
        else body.source = 'bounce';
        label = attachment ? 'the recording' : 'the bounce';
        break;
      }
    }
    const answer = await ctx.api.measure(body);
    if (!answer.done) return { text: pendingText(answer, label) };
    return { text: resultText(answer.result, song, ctx.middleC) };
  },
};

export const measureTools: Tool[] = [measure];
