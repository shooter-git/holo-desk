/**
 * How clearly a take was heard (docs/agent.md, "Voice requests", "How clearly it was heard"): what in it
 * may make its melodies read wrong, said plainly, for the user to send it anyway or record it again, and
 * for the agent to pass on when it puts a melody in the song.
 *
 * Read from the take itself and the note detection's curves (engine notes/detect.ts), whose 10 ms frames
 * say how loud each moment is and whether it has a pitch:
 *
 * - **Quiet**: the voice (the frames with a pitch, at their median; with none, the loudest twentieth of
 *   the take) under `QUIET` dBFS.
 * - **Noisy**: the voice less than `CLEAR` dB over the background (the quietest twentieth of its frames,
 *   where the microphone didn't cut out). Notes are found where the voice is 12 dB over it, so a take near
 *   that loses notes. (A made recording's digital silence is no background: it's never noisy.)
 * - **Rumble**: what's under 60 Hz (wind, traffic, a fan, the microphone handled) within `RUMBLE` dB of the
 *   voice above 90 Hz, through the take (a sung note's lowest is over 60 Hz).
 * - **A headset's microphone**: the take's background (its quietest frames) falls `NARROW_DROP` dB or more
 *   across 8 kHz, as a Bluetooth headset's (or a call's) sound does. Said only as the likely reason for
 *   one of the above.
 * - **Cut out**: exact digital silence with sound either side, `CUT_OUT` s or more of it in a stretch
 *   that's mostly silence (silences under `CUT_JOIN` s apart are one: a microphone that stalls gives a
 *   scrap of sound now and then). The microphone gave nothing: the screen locked, another app took it, a
 *   Bluetooth link faltered. A microphone's own background never falls silent; a made recording's
 *   shorter silences (between its notes, before its words) aren't one.
 * - **Too loud**: `CLIPPED` s or more at full scale.
 * - **Thin**, in a take with any of the above: a melody with fewer than `THIN_NOTES` notes, or one with a
 *   pitch for less than half of it; or no melody at all. (In a take heard clearly, what's found is what
 *   was sung: a short melody is meant.)
 */
import type { VoiceCurves, VoiceNote } from '@holo/score';

/** The voice's level (dBFS of its mean power) under which a take is quiet. */
export const QUIET = -45;
/** How far over the background (dB) the voice has to be to be heard clearly. */
export const CLEAR = 20;
/** Rumble this close to the voice (dB) or closer is said. */
export const RUMBLE = -20;
/** A cut-out this long (s) or longer is said. */
export const CUT_OUT = 1;
/**
 * Silences closer than this (s) are one cut-out, if `CUT_SHARE` of it is silent; one shorter than
 * `CUT_PIECE` s is a sound's own.
 */
const CUT_JOIN = 0.5;
const CUT_SHARE = 0.7;
const CUT_PIECE = 0.02;
/** This long at full scale (s) is said. */
export const CLIPPED = 0.02;
/** A melody with fewer notes than this is thin. */
export const THIN_NOTES = 6;
/** The background's fall across 8 kHz (dB) from which the take is a headset's. */
const NARROW_DROP = 20;

export type TakeIssueKind = 'cut-out' | 'quiet' | 'noisy' | 'rumble' | 'headset' | 'clipped' | 'thin';

/** One thing that may make the take's melodies read wrong; `melody`: the one it's about. */
export interface TakeIssue {
  kind: TakeIssueKind;
  melody?: number;
  /** Said plainly, lower case, to go in a sentence ("very quiet"). */
  text: string;
}

export interface TakeQuality {
  /** Its loudest sample, dBFS. */
  peak: number;
  /** The voice: the median power of the frames with a pitch (dBFS; null: none had one, and the take's loudest stands for it). */
  voice: number | null;
  /** The background: the quietest twentieth of its frames (dBFS; null: digital silence, a made recording's). */
  room: number | null;
  /** The rumble under 60 Hz against the voice above 90 Hz (dB; 0: as loud). */
  rumble: number | null;
  /** Whether its background falls away above 8 kHz, as a headset microphone's does. */
  narrow: boolean;
  /** Where the microphone gave nothing (exact silence), [start, end] s. */
  cutOut: [number, number][];
  /** How long it's at full scale (s). */
  clipped: number;
  /** What may make its melodies read wrong, in the order they're said (none: heard clearly). */
  issues: TakeIssue[];
  /** The issues said as a sentence or two (`qualityWords`; empty: heard clearly). */
  words: string;
}

/** A melody of the take, as the split found it. */
export interface QualityMelody {
  index?: number;
  start: number;
  end: number;
  notes: number;
}

const db = (power: number) => (power > 0 ? 10 * Math.log10(power) : Number.NEGATIVE_INFINITY);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** A length said as a clock: 0:07, 1:24. */
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The value at a share (0–1) of the way up the sorted values. */
function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))] ?? 0;
}

/** An in-place radix-2 FFT of `re`/`im` (length a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a);
    const wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k;
        const q = p + len / 2;
        const tr = (re[q] as number) * cr - (im[q] as number) * ci;
        const ti = (re[q] as number) * ci + (im[q] as number) * cr;
        re[q] = (re[p] as number) - tr;
        im[q] = (im[p] as number) - ti;
        re[p] = (re[p] as number) + tr;
        im[p] = (im[p] as number) + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** The mean power spectrum of frames of `size` samples starting at `starts` (Hann window). */
function spectrum(x: Float32Array, starts: readonly number[], size: number): Float64Array {
  const out = new Float64Array(size / 2);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (const s of starts) {
    for (let i = 0; i < size; i++) {
      re[i] = (x[s + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < size / 2; k++) out[k] = (out[k] as number) + (re[k] as number) ** 2 + (im[k] as number) ** 2;
  }
  if (starts.length) for (let k = 0; k < out.length; k++) out[k] = (out[k] as number) / starts.length;
  return out;
}

/** The power of a spectrum between two frequencies (Hz). */
function band(s: Float64Array, rate: number, size: number, from: number, to: number): number {
  let sum = 0;
  for (let k = Math.max(1, Math.ceil((from * size) / rate)); k <= Math.floor((to * size) / rate) && k < s.length; k++)
    sum += s[k] as number;
  return sum;
}

/** At most `most` of the values, evenly spread. */
const spread = <T>(values: readonly T[], most: number): T[] =>
  values.length <= most
    ? values.slice()
    : Array.from({ length: most }, (_, i) => values[Math.floor((i * values.length) / most)] as T);

/**
 * Where the microphone gave nothing and came back: its exact silences of `CUT_PIECE` s or
 * more, those under `CUT_JOIN` s apart joined, each stretch kept when `CUT_OUT` s or more and `CUT_SHARE` of
 * it is silent
 * ([start, end] s).
 */
function cutOuts(x: Float32Array, rate: number): [number, number][] {
  const piece = Math.round(CUT_PIECE * rate);
  const runs: [number, number][] = [];
  // (a microphone's first moments are often silent as it starts, and a take may be stopped after its
  // sound has gone: neither is a cut-out)
  let i = 0;
  while (i < x.length && x[i] === 0) i++;
  while (i < x.length) {
    if (x[i] !== 0) {
      i++;
      continue;
    }
    const from = i;
    while (i < x.length && x[i] === 0) i++;
    if (i - from >= piece) runs.push([from, i]);
  }
  const out: [number, number][] = [];
  let open: { from: number; to: number; silent: number } | null = null;
  const close = () => {
    if (open && open.to < x.length && open.silent >= CUT_OUT * rate && open.silent >= CUT_SHARE * (open.to - open.from))
      out.push([r1(open.from / rate), r1(open.to / rate)]);
    open = null;
  };
  for (const [a, b] of runs) {
    if (open && a - open.to < CUT_JOIN * rate) {
      open.to = b;
      open.silent += b - a;
    } else {
      close();
      open = { from: a, to: b, silent: b - a };
    }
  }
  close();
  return out;
}

/** What makes a take faint: the notes in it lost, what's thin said. */
const FAINT = new Set<TakeIssueKind>(['quiet', 'noisy', 'rumble']);

/** Whether a take was heard poorly: faint, or the microphone cut out. (Distortion alone loses no notes.) */
export const heardPoorly = (q: Pick<TakeQuality, 'issues'>): boolean =>
  q.issues.some((i) => FAINT.has(i.kind) || i.kind === 'cut-out');

/**
 * How clearly a take was heard: its levels, and what in the take as a whole may make what's read from it
 * wrong (`withMelodies` and `withLine` add what's thin). `samples` is the take (one channel), `curves` the
 * note detection's (`notesAndCurves`).
 */
export function takeQuality(samples: Float32Array, rate: number, curves: VoiceCurves): TakeQuality {
  let peak = 0;
  let full = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i] as number);
    if (a > peak) peak = a;
    if (a >= 0.999) full++;
  }
  const clipped = Math.round((full / rate) * 1000) / 1000;
  const cutOut = cutOuts(samples, rate);

  // the voice and the background, from the detection's frames (a twentieth: a recording that's all
  // singing has a breath here and there, and little else that's quiet), where the microphone didn't cut out
  const voiced: number[] = [];
  const sounding: number[] = [];
  const background: number[] = [];
  for (let i = 0; i < curves.power.length; i++) {
    const p = curves.power[i] as number;
    const t = curves.t0 + i * curves.step;
    if (!Number.isFinite(p) || cutOut.some(([a, b]) => t >= a && t < b)) continue;
    background.push(p > 0 ? p : 0);
    if (!(p > 0)) continue;
    sounding.push(p);
    if (Number.isFinite(curves.midi[i] as number)) voiced.push(p);
  }
  const voice = voiced.length ? r1(db(quantile(voiced, 0.5))) : null;
  // (no pitch anywhere: what's loudest in it stands for the voice, that wasn't heard)
  const level = voice ?? (sounding.length ? r1(db(quantile(sounding, 0.95))) : null);
  const quietest = background.length ? quantile(background, 0.05) : 0;
  const room = quietest > 0 ? r1(db(quietest)) : null;

  // the rumble and the top, from spectra of the frames with a pitch and of the whole take
  const size = rate >= 32000 ? 4096 : 2048;
  const frameAt = (i: number) => Math.round((curves.t0 + i * curves.step) * rate - size / 2);
  const ok = (s: number) => s >= 0 && s + size <= samples.length;
  const voicedStarts: number[] = [];
  const allStarts: number[] = [];
  const quietStarts: number[] = [];
  const hush = sounding.length ? quantile(sounding, 0.3) : 0;
  // (quiet all through its window, within 6 dB: no sound's start in it, whose click reaches every pitch)
  const reach = Math.ceil(size / 2 / rate / curves.step);
  const quietAround = (i: number) => {
    for (let j = Math.max(0, i - reach); j <= Math.min(curves.power.length - 1, i + reach); j++)
      if ((curves.power[j] as number) > hush * 4) return false;
    return true;
  };
  let lastV = Number.NEGATIVE_INFINITY;
  let lastA = Number.NEGATIVE_INFINITY;
  let lastQ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < curves.power.length; i++) {
    const s = frameAt(i);
    const p = curves.power[i] as number;
    if (!ok(s) || !(p > 0)) continue;
    // (frames half overlapping at most)
    if (s - lastA >= size / 2) {
      allStarts.push(s);
      lastA = s;
    }
    if (p <= hush && s - lastQ >= size / 2 && quietAround(i)) {
      quietStarts.push(s);
      lastQ = s;
    }
    if (Number.isFinite(curves.midi[i] as number) && s - lastV >= size / 2) {
      voicedStarts.push(s);
      lastV = s;
    }
  }
  let rumble: number | null = null;
  let narrow = false;
  if (allStarts.length) {
    const sa = spectrum(samples, spread(allStarts, 200), size);
    const sv = voicedStarts.length ? spectrum(samples, spread(voicedStarts, 200), size) : sa;
    const low = band(sa, rate, size, 20, 60);
    const sung = band(sv, rate, size, 90, 4000);
    if (sung > 0) rumble = r1(low > 0 ? db(low / sung) : -120);
    // the background's top: a headset's falls away above 8 kHz, a phone's or a computer's own hiss goes on
    if (rate >= 24000 && quietStarts.length) {
      const sq = spectrum(samples, spread(quietStarts, 100), size);
      const below = band(sq, rate, size, 6000, 7500);
      const above = band(sq, rate, size, 8500, 10500);
      narrow = below > 0 && (above <= 0 || db(below / above) >= NARROW_DROP);
    }
  }

  const issues: TakeIssue[] = [];
  if (cutOut.length) {
    const lost = cutOut.reduce((s, [a, b]) => s + b - a, 0);
    const first = cutOut[0] as [number, number];
    // (0.4 s, 1.5 s, 12 s, 1:36)
    const long = lost < 10 ? `${Math.round(lost * 10) / 10} s` : lost < 60 ? `${Math.round(lost)} s` : clock(lost);
    issues.push({
      kind: 'cut-out',
      text:
        cutOut.length === 1
          ? `the microphone cut out for ${long} from ${clock(first[0])}`
          : `the microphone cut out ${cutOut.length} times (${long} in all)`,
    });
  }
  if (level !== null && level < QUIET) issues.push({ kind: 'quiet', text: 'very quiet' });
  if (level !== null && room !== null && level - room < CLEAR) issues.push({ kind: 'noisy', text: 'noisy' });
  if (rumble !== null && rumble > RUMBLE) issues.push({ kind: 'rumble', text: 'a low rumble' });
  if (clipped >= CLIPPED) issues.push({ kind: 'clipped', text: 'distorted (too loud)' });
  if (narrow && issues.some((i) => FAINT.has(i.kind)))
    issues.push({
      kind: 'headset',
      text: 'sounds like a Bluetooth or headset microphone',
    });
  return {
    peak: r1(db(peak * peak)),
    voice,
    room,
    rumble,
    narrow,
    cutOut,
    clipped,
    issues,
    words: qualityWords(issues),
  };
}

const withIssues = (q: TakeQuality, more: TakeIssue[]): TakeQuality => {
  const issues = [...q.issues.filter((i) => i.kind !== 'thin'), ...more];
  return { ...q, issues, words: qualityWords(issues) };
};

/**
 * A take's quality with what's thin among the melodies found in it (a voice request's): in a take heard
 * poorly, a melody with fewer than `THIN_NOTES` notes, or with a pitch for less than half of it; or no
 * melody at all. In a take heard clearly, what's found is what was sung (a short melody is meant).
 */
export function withMelodies(
  q: TakeQuality,
  notes: readonly VoiceNote[],
  melodies: readonly QualityMelody[],
): TakeQuality {
  if (!heardPoorly(q)) return withIssues(q, []);
  const pitched = notes.filter((n): n is VoiceNote & { p: number } => n.p !== null && Number.isFinite(n.p));
  const thin: TakeIssue[] = [];
  for (const [k, m] of melodies.entries()) {
    const melody = m.index ?? k + 1;
    const length = m.end - m.start;
    const heard = pitched
      .filter((n) => n.t < m.end && n.t + n.d > m.start)
      .reduce((s, n) => s + Math.min(m.end, n.t + n.d) - Math.max(m.start, n.t), 0);
    if (m.notes < THIN_NOTES) thin.push({ kind: 'thin', melody, text: notesWords(m.notes) });
    else if (length > 0 && heard / length < 0.5)
      thin.push({ kind: 'thin', melody, text: 'its pitch came through in less than half of it' });
  }
  if (!melodies.length) thin.push({ kind: 'thin', text: 'no melody came through' });
  return withIssues(q, thin);
}

/**
 * A recording's quality with what's thin in it read as one line (a melody brought into the song): in a
 * recording heard poorly, fewer than `THIN_NOTES` notes.
 */
export function withLine(q: TakeQuality, notes: readonly VoiceNote[]): TakeQuality {
  const count = notes.filter((n) => n.p !== null && Number.isFinite(n.p)).length;
  return withIssues(
    q,
    heardPoorly(q) && count < THIN_NOTES
      ? [{ kind: 'thin', text: count ? notesWords(count) : 'no notes came through' }]
      : [],
  );
}

const notesWords = (n: number) => `only ${n} note${n === 1 ? '' : 's'} came through`;

/**
 * What was heard poorly, short enough for a phone: "Hard to hear: very quiet, noisy and a low rumble. Sounds
 * like a Bluetooth or headset microphone. Melody 1: only 5 notes came through." Empty when it was
 * heard clearly.
 */
export function qualityWords(issues: readonly TakeIssue[]): string {
  const take = issues.filter((i) => i.kind !== 'headset' && i.kind !== 'thin');
  const headset = issues.find((i) => i.kind === 'headset');
  const whole = issues.filter((i) => i.kind === 'thin' && i.melody === undefined);
  const melodies = issues.filter((i) => i.kind === 'thin' && i.melody !== undefined);
  const list = (xs: string[]) =>
    xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const out: string[] = [];
  if (take.length) out.push(`Hard to hear: ${list(take.map((i) => i.text))}.`);
  if (headset) out.push(`${cap(headset.text)}.`);
  for (const i of whole) out.push(`${cap(i.text)}.`);
  for (const i of melodies) out.push(`Melody ${i.melody}: ${i.text}.`);
  return out.join(' ');
}
