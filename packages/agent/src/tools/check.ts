/**
 * The mix check's words (`measure` `check`, with the Mixing playbook on). It judges only what is wrong in
 * any style, and what stands away from a reference the person chose; everything else is said as it is, a
 * choice of theirs. The turn's end waits only for damage this request did itself (`signOff`).
 */
import { type Project, tickToBarBeat } from '@holo/session';
import type { CheckMeasure } from '../api.ts';
import { cutPhrases, drawnPumping } from './parts.ts';

/**
 * FAULT: wrong in any style. OFF: away from the reference they chose. NOTE: how it is, theirs to choose.
 * OK: looked at, nothing to do.
 */
export type CheckState = 'FAULT' | 'OFF' | 'NOTE' | 'OK';
export interface CheckLine {
  key: string;
  state: CheckState;
  text: string;
  /** Made by this request: what the turn's end waits for. */
  own?: boolean;
}
export interface CheckMemory {
  /** The song it's of: another's starts afresh (a terminal's or an app's session may work on several). */
  song: string;
  /** This request's first check of the whole song, and its last. */
  start: CheckMeasure | null;
  last: CheckMeasure | null;
  /** The song was changed after the last check of the whole song. */
  changed: boolean;
  /** How often the turn's end was held back. */
  held: number;
  checks: number;
  /** The faults of this request's own making that the last check of the whole song found. */
  own: string[];
}
export const newCheckMemory = (song = ''): CheckMemory => ({
  song,
  start: null,
  last: null,
  changed: false,
  held: 0,
  checks: 0,
  own: [],
});

const BANDS = [
  '25–45 Hz',
  '45–80 Hz',
  '80–140 Hz',
  '140–250 Hz',
  '250–400 Hz',
  '400–700 Hz',
  '0.7–1.2 kHz',
  '1.2–2.2 kHz',
  '2.2–4 kHz',
  '4–7 kHz',
  '7–11 kHz',
  '11–17 kHz',
];
const OPEN = [
  '60–140 Hz',
  '140–300 Hz',
  '300–600 Hz',
  '0.6–1.2 kHz',
  '1.2–2.5 kHz',
  '2.5–5 kHz',
  '5–10 kHz',
  '10–16 kHz',
];
const SWINGS = ['sub', 'bass', 'low mids', 'mids', 'upper mids', 'highs'];
const s1 = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
const n1 = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
const at = (song: Project, tick: number) => {
  const p = tickToBarBeat(song.meter, tick);
  return `${p.bar}.${p.beat}`;
};

/** How far the tone is from the reference (dB, RMS up to 11 kHz). */
export const toneOff = (c: CheckMeasure): number | null =>
  c.reference ? Math.sqrt(c.reference.bands.slice(0, 11).reduce((s, v) => s + v * v, 0) / 11) : null;
/** The worst quarter second of distortion, as it is or on a phone. */
const worstOf = (c: CheckMeasure) => Math.max(-90, ...c.distortion.worst.flatMap((w) => [w.db, w.phone]));
const isBad = (w: { db: number; phone: number }) => w.db > -25 || w.phone > -24;
const lowSwing = (c: CheckMeasure): number | null =>
  c.reference ? Math.min(c.reference.swing[0] as number, c.reference.swing[1] as number) : null;

/** Who makes a band's sound, the most first: groups, then the tracks in the first of them. */
function makers(c: CheckMeasure, band: number): string {
  const share = (x: (typeof c.shares)[number]) => x.bands[band] ?? -60;
  const top = c.shares
    .filter((x) => !x.into && share(x) > -9)
    .sort((a, b) => share(b) - share(a))
    .slice(0, 2);
  return top
    .map((g) => {
      const inside = c.shares
        .filter((x) => x.into === g.id && !x.bus)
        .sort((a, b) => share(b) - share(a))
        .slice(0, 2)
        .map((x) => x.name);
      return inside.length ? `${g.name}: ${inside.join(', ')}` : g.name;
    })
    .join('; ');
}

/** Ranges where four parts or more sound about as loud as each other: where telling them apart is hardest. */
export function crowded(c: CheckMeasure): { band: number; names: string[] }[] {
  const parts = c.shares.filter((x) => !x.bus);
  return BANDS.map((_, band) => {
    const of = (x: (typeof parts)[number]) => x.bands[band] ?? -60;
    const top = Math.max(-60, ...parts.map(of));
    const near = parts.filter((x) => of(x) > Math.max(-20, top - 6)).sort((x, y) => of(y) - of(x));
    return { band, names: near.map((x) => x.name) };
  })
    .filter((x) => x.names.length >= 4)
    .sort((x, y) => y.names.length - x.names.length);
}

/** Places where the whole mix is turned down for a moment and back (the master's own automation): heard as ducking. */
export function masterDips(song: Project): { tick: number; db: number }[] {
  const out: { tick: number; db: number }[] = [];
  const marks = song.markers.map((m) => m.tick);
  const level = new Set(
    song.master.inserts.flatMap((i) => ['output', 'gain', 'makeup', 'drive'].map((p) => `fx:${i.id}:${p}`)),
  );
  for (const a of song.master.automation ?? []) {
    if (a.mode === 'off' || (a.param !== 'volume' && !level.has(a.param))) continue;
    const pts = a.points as [number, number][];
    for (let i = 1; i < pts.length - 1; i++) {
      const was = (pts[i - 1] as [number, number])[1];
      const [t, v] = pts[i] as [number, number];
      if (was - v < 0.7) continue;
      // (back within two bars or so, and not where a section begins)
      const back = pts.slice(i + 1).find((p) => p[0] - t <= 7680 && p[1] - v > 0.7 * (was - v));
      if (back && !marks.some((m) => Math.abs(m - t) < 480 || Math.abs(m - back[0]) < 480))
        out.push({ tick: t, db: was - v });
    }
  }
  return out.sort((x, y) => y.db - x.db);
}

const apart = (bands: number[]) => Math.sqrt(bands.slice(1, 11).reduce((t, v) => t + v * v, 0) / 10);
/**
 * Whether two stretches can be held against each other at all: this far apart in tone they play other
 * instruments (guitars alone against a full band), which no mix brings together.
 */
const alike = (x: { bands: number[] }) => apart(x.bands) <= 5;

/** What stands apart in one section, against the reference's own kind. */
function ailing(x: { full: boolean; bands: number[]; sides: number[]; blanket: number }): string[] {
  const out: string[] = [];
  if (x.blanket > (x.full ? 1.5 : 3)) out.push(`muffled ${s1(x.blanket)}`);
  if ((x.sides[0] as number) < -8) out.push(`shut in the lows ${s1(x.sides[0] as number)}`);
  const off = apart(x.bands);
  if (off > (x.full ? 2 : 4)) out.push(`tone ${off.toFixed(1)} dB off`);
  return out;
}

/** How far the lead's own tone has moved from how it began, by range (dB), its level aside. */
function moved(a: CheckMeasure, b: CheckMeasure): { k: number; v: number }[] {
  const x = a.lead?.tone;
  const y = b.lead?.tone;
  if (!x || !y || a.lead?.name !== b.lead?.name) return [];
  const d = [3, 4, 5, 6, 7, 8, 9, 10].map((k) => ({ k, v: (y[k] as number) - (x[k] as number) }));
  const mid = [...d].sort((p, q) => p.v - q.v);
  const m = ((mid[3]?.v ?? 0) + (mid[4]?.v ?? 0)) / 2;
  return d.map((p) => ({ k: p.k, v: p.v - m }));
}

/** The lines on the reference they chose: how far each side of the sound stands from it. */
function matchLines(c: CheckMeasure, song: Project, place: string): CheckLine[] {
  const r = c.reference;
  if (!r) return [];
  const out: CheckLine[] = [];
  const line = (key: string, ok: boolean, text: string) => out.push({ key, state: ok ? 'OK' : 'OFF', text });
  const gap = c.loud.lufs - r.loud;
  line(
    'loudness',
    Math.abs(gap) <= 4,
    `Loudness: ${place}, ${n1(c.loud.lufs)} LUFS (loudest 3 s ${n1(c.loud.shortTerm)}); ${r.name}'s loudest 30 s, ${n1(r.loud)} (${n1(r.shortTerm)}): ${Math.abs(gap).toFixed(1)} LU ${gap < 0 ? 'quieter' : 'louder'}. Within 4 is close; go closer only while nothing distorts.`,
  );
  // (the reference may be of another kind altogether: its loudness and space still say something, its tone doesn't)
  if (!alike(r))
    out.push({
      key: 'tone',
      state: 'NOTE',
      text: `Tone: ${(toneOff(c) as number).toFixed(1)} dB from the reference, loud part against loud part: other instruments play there, so no mix brings the two together. Take its loudness and its space, not its tone.`,
    });
  else {
    const edge = (i: number) => (i === 0 || i === 11 ? 3 : 2);
    const over = r.bands.map((v, i) => ({ v, i })).filter((x) => x.v > edge(x.i));
    const under = r.bands.map((v, i) => ({ v, i })).filter((x) => x.v < -edge(x.i));
    line(
      'tone',
      !over.length && !under.length,
      `Tone, loud part against loud part: ${(toneOff(c) as number).toFixed(1)} dB off on average.${over.length ? ` More than it: ${over.map((x) => `${BANDS[x.i]} ${s1(x.v)} (made by ${makers(c, x.i)})`).join('; ')}.` : ''}${under.length ? ` Less than it: ${under.map((x) => `${BANDS[x.i]} ${s1(x.v)}`).join('; ')}.` : ''}${!over.length && !under.length ? ' Every range within 2 dB: leave it.' : ''}`,
    );
  }
  const held = (x: number[], most: number) => x.map((v, k) => ({ v, k })).filter((y) => y.v > most);
  const k0 = held(c.like?.loud.holds ?? [], 3);
  const quiet = c.like?.quiet && alike(c.like.quiet) ? c.like.quiet : null;
  const k1 = held(quiet?.holds ?? [], 6);
  const holds = (l: { v: number; k: number }[]) =>
    l.map((y) => `${OPEN[y.k]} holds ${y.v.toFixed(0)} dB more`).join(', ');
  line(
    'mud',
    !k0.length && !k1.length,
    `Letting go between hits, so parts don't cover each other: ${!k0.length && !k1.length ? 'about as the reference does.' : `${[k0.length ? `loudest part: ${holds(k0)}` : '', k1.length ? `${c.like?.quiet?.name ?? 'the quieter section'}: ${holds(k1)}` : ''].filter(Boolean).join('; ')} than the reference. Turn down or shorten what is held there, or take low notes that double the bass off the other parts.`}`,
  );
  if (c.like) {
    const l = c.like.loud.blanket;
    const q = quiet;
    line(
      'muffled',
      l <= 1.5 && (!q || q.blanket <= 3),
      `Muffled or clear: the weight at 200–500 Hz against 500 Hz–2 kHz is ${Math.abs(l).toFixed(1)} dB ${l > 0 ? 'heavier' : 'lighter'} than the reference's in the loudest part${q ? `, ${Math.abs(q.blanket).toFixed(1)} ${q.blanket > 0 ? 'heavier' : 'lighter'} in ${q.name ?? 'the quieter section'}` : ''} (1.5 is close).${l > 1.5 ? ` Made by ${makers(c, 4)}. Broad moves on the groups that make it, in that section: 2–3 dB out around 300 Hz, 1.5–2.5 in around 1.2 kHz; 2 dB at most on the lead.` : ''}`,
    );
    const same = c.like.every.filter(alike);
    const other = c.like.every.filter((x) => !alike(x));
    const far = same.map((x) => ({ x, why: ailing(x) })).filter((y) => y.why.length);
    const own = other.length
      ? ` Not compared, as other instruments play there than in the reference: ${other.map((x) => `${x.name ?? 'bar'} (${at(song, x.from)})`).join(', ')}.`
      : '';
    if (c.like.every.length)
      line(
        'everywhere',
        !far.length,
        `Every section, each against the reference's own kind: ${far.length ? `${far.map((y) => `${y.x.name ?? `bar ${at(song, y.x.from)}`} (bars ${at(song, y.x.from)}–${at(song, y.x.to)}): ${y.why.join(', ')}`).join('; ')}. A move made for one section belongs in every section of its kind.` : same.length ? 'all close.' : 'none alike.'}${own}`,
      );
    const wide = (x: number[], lo0: number, hi: number) =>
      x.map((v, k) => ({ v, k })).filter((y) => y.k < 7 && (y.v < (y.k ? -5 : lo0) || y.v > hi));
    const w0 = wide(c.like.loud.sides, -8, 4.5);
    const w1 = wide(q?.sides ?? [], -8, 7);
    const said = (x: { v: number; k: number }[]) => x.map((y) => `${OPEN[y.k]} ${s1(y.v)}`).join(', ');
    line(
      'open',
      !w0.length && !w1.length,
      `Openness, what stands at the sides range by range: ${!w0.length && !w1.length ? 'close to the reference everywhere.' : `${[w0.length ? `loudest part ${said(w0)}` : '', w1.length ? `${q?.name ?? 'the quieter section'} ${said(w1)}` : ''].filter(Boolean).join('; ')} dB against the reference. Less of it low down sounds confined: pan pairs apart, and let the upper half of the bass and the low middle of the beds out (Band Spread above about 85 Hz). More of it high up pulls apart.`}`,
    );
    if (q) {
      const off = q.bands.map((v, k) => ({ v, k })).filter((y) => y.k > 0 && y.k < 11 && Math.abs(y.v) > 4);
      const down = c.like.loud.lufs - q.lufs - (r.loud - q.ref);
      line(
        'quiet',
        !off.length && down <= 1.5,
        `The quieter sections (${q.name ?? 'bar'} ${at(song, q.from)}, against the reference's own at ${Math.floor(q.at / 60)}:${String(Math.round(q.at % 60)).padStart(2, '0')}): ${c.like.loud.lufs - q.lufs > 0 ? `${(c.like.loud.lufs - q.lufs).toFixed(1)} LU under the loudest (reference ${(r.loud - q.ref).toFixed(1)})` : 'as loud as the loudest'}${off.length ? `; tone ${off.map((y) => `${BANDS[y.k]} ${s1(y.v)}`).join(', ')}: a move for that section only` : '; its tone is close'}.`,
      );
    }
  }
  const lows = lowSwing(c) as number;
  const low = c.shares.filter((x) => !x.into && Math.max(x.bands[1] ?? -60, x.bands[2] ?? -60) > -13);
  line(
    'punch',
    lows >= -1,
    `Punch in the lows: hits stand ${Math.abs(lows).toFixed(1)} dB ${lows < 0 ? 'less' : 'more'} clear than the reference's. ${low.map((x) => `${x.name} ${n1(Math.max(x.bands[1] ?? -60, x.bands[2] ?? -60))} dB of 45–140 Hz, swing ${n1(x.lowSwing)}`).join('; ')}.${lows < -1 ? ' The part that holds (small swing) covers the part that hits (big swing): turn the holding part down.' : ''}`,
  );
  const dense = [3, 4, 5].map((i) => ({ i, v: r.swing[i] as number })).filter((x) => x.v > 1.2);
  line(
    'density',
    !dense.length,
    `Steadiness above 560 Hz: ${dense.length ? `${dense.map((x) => `${SWINGS[x.i]} ${s1(x.v)} dB jumpier`).join(', ')} than the reference: gentle compression on those groups.` : 'as steady as the reference.'}`,
  );
  const far = r.phoneBands.map((v, i) => ({ v, i })).filter((x) => x.i >= 5 && x.i <= 10 && Math.abs(x.v) > 2.5);
  line(
    'phone',
    !far.length && c.phoneLost >= r.phoneLost - 1.5,
    `On a phone's speaker: it loses ${Math.abs(c.phoneLost).toFixed(1)} LU (reference ${Math.abs(r.phoneLost).toFixed(1)})${far.length ? `; ${far.map((x) => `${BANDS[x.i]} ${s1(x.v)}`).join(', ')} against it` : '; its balance there is close'}.`,
  );
  return out;
}

/** `from`: this request's first check of the whole song. `first`: the song as the request found it. */
export function checkLines(
  c: CheckMeasure,
  song: Project,
  from?: CheckMeasure | null,
  first: Project = song,
): CheckLine[] {
  const out: CheckLine[] = [];
  const line = (key: string, state: CheckState, text: string, own = false) =>
    out.push({ key, state, text, ...(own ? { own } : {}) });
  const place = `${c.loud.name ?? 'the loudest part'}, bars ${at(song, c.loud.from)}–${at(song, c.loud.to)}`;
  const began = from && from !== c ? from : null;

  // ---- wrong in any style ----
  const bad = c.distortion.worst.filter(isBad);
  const worsened = !!began && worstOf(c) > worstOf(began) + 1.5;
  // (a synth's wave stands elsewhere when a render begins later: the same hit comes out a few dB better or worse)
  const close = !c.whole && !bad.length && worstOf(c) > -29;
  line(
    'distortion',
    bad.length ? 'FAULT' : 'OK',
    `Distortion the master adds, a quarter second at a time (over −25 is heard, −24 on a phone): ${(bad.length ? bad : c.distortion.worst.slice(0, 2)).map((w) => `${at(song, w.tick)} ${n1(w.db)} (phone ${n1(w.phone)}${w.playing.length ? `; ${w.playing.join(', ')}` : ''})`).join('; ') || 'none'}.${bad.length ? ` Turn down the one part that is too loud there, for that bar; not the whole mix (heard as ducking), and not by limiting more.${worsened ? '' : ' If the grit is theirs, leave it.'}` : close ? ' Close to the limit: played from the song’s start it can come out a few dB worse, so leave 3 dB more there before you check the whole song.' : ''}`,
    bad.length > 0 && worsened,
  );
  line(
    'peak',
    c.truePeak > 0 ? 'FAULT' : c.truePeak > -0.9 ? 'NOTE' : 'OK',
    `True peak: ${n1(c.truePeak)} dBTP.${c.truePeak > 0 ? ' Over full scale: it clips on the way out. Lower the last limiter’s ceiling, or the master.' : c.truePeak > -0.9 ? ' Over −1, a streaming service’s encoder can clip it.' : ''}`,
    c.truePeak > 0 && !!began && began.truePeak <= 0,
  );
  if (c.whole) {
    const drop = c.finish ? c.finish.lufs - c.integrated : 0;
    const same = Math.abs(drop) <= 0.7;
    line(
      'finish',
      !c.finish ? 'NOTE' : same ? 'OK' : 'FAULT',
      c.finish
        ? `Bounces: the whole song plays at ${n1(c.integrated)} LUFS and its bounces are set to ${n1(c.finish.lufs)}${same ? ', the same.' : `, ${Math.abs(drop).toFixed(1)} dB ${drop < 0 ? 'quieter' : 'louder'} than what they hear. Unless they chose that number, set finish_master lufs to what it plays at.`}`
        : `Bounces: as it plays (${n1(c.integrated)} LUFS).`,
    );
  }
  const combed = c.phase.filter((x) => x.ripple > (x.name === c.lead?.name ? 1 : 3));
  if (c.phase.length) {
    const was = (name: string) => began?.phase.find((x) => x.name === name)?.ripple ?? 0;
    const yours = began ? combed.filter((x) => x.ripple > was(x.name) + 1) : [];
    line(
      'phasing',
      yours.length ? 'FAULT' : combed.length ? 'NOTE' : 'OK',
      `Phasing from copies laid over a sound (0 is clean): ${c.phase
        .slice(0, 4)
        .map((x) => `${x.name} ${n1(x.ripple)} (${x.plugins.join(', ')})`)
        .join(
          '; ',
        )}.${yours.length ? ` You made ${yours.map((x) => x.name).join(', ')} hollow: take that plugin off a lead, use less of it on a bed, and get width from parts that are really two, panned apart.` : combed.length ? ' As you found it: an effect they may want.' : ''}`,
      yours.length > 0,
    );
  }
  const near = (tick: number) => Math.round(tick / 480);
  const dipped = new Set(masterDips(first).map((d) => near(d.tick)));
  const dips = masterDips(song).filter((d) => !dipped.has(near(d.tick)));
  if (dips.length)
    line(
      'steady',
      'FAULT',
      `You turn the whole mix down for a moment at ${dips
        .slice(0, 6)
        .map((d) => `${at(song, d.tick)} (${d.db.toFixed(1)} dB)`)
        .join(
          ', ',
        )}: heard as the song ducking. Take it off the master; turn down the one part that is too loud there.`,
      true,
    );
  const had = new Set(drawnPumping(first).map((x) => x.name));
  const pumps = drawnPumping(song).map((x) => x.name);
  const newPumps = pumps.filter((n) => !had.has(n));
  if (pumps.length)
    line(
      'pumping',
      newPumps.length ? 'FAULT' : 'NOTE',
      newPumps.length
        ? `You drew pumping into ${newPumps.join(', ')}: ease it off, unless they asked for it.`
        : `Pumping is drawn into ${pumps.join(', ')}, as you found it: theirs to keep.`,
      newPumps.length > 0,
    );
  if (c.ducks.length) {
    const was = (name: string) => began?.ducks.find((x) => x.name === name)?.most ?? 0;
    const yours = began ? c.ducks.filter((x) => x.most > 8 && x.most > was(x.name) + 2) : [];
    line(
      'groups',
      yours.length ? 'FAULT' : 'NOTE',
      `The groups' own compressors at their hardest: ${(yours.length ? yours : c.ducks.slice(0, 3)).map((x) => `${x.name} ${x.most.toFixed(0)} dB at ${at(song, x.tick)}`).join(', ')}.${yours.length ? ' You made them work that much harder, heard as pumping or distortion, most of all in fills: raise the threshold or lower the ratio.' : ''}`,
      yours.length > 0,
    );
  }
  const phrase = (x: { name: string; phrase: number }) => `${x.name}@${Math.round(x.phrase / 960)}`;
  const old = new Set(cutPhrases(first).map(phrase));
  const fresh = cutPhrases(song).filter((x) => !old.has(phrase(x)));
  if (fresh.length)
    line(
      'phrases',
      'FAULT',
      `Phrases you cut short (${fresh.length}): ${fresh
        .slice(0, 14)
        .map((x) => `${x.name} falls from ${at(song, x.tick)}, its phrase ends at ${at(song, x.phrase)}`)
        .join('; ')}. Hold each at its level to the end of its phrase, then take it down within half a beat.`,
      true,
    );
  const drift = began ? moved(began, c) : [];
  if (drift.length) {
    const far = drift.filter((p) => Math.abs(p.v) > 3);
    line(
      'voice',
      far.length ? 'FAULT' : 'OK',
      `The lead's own sound: ${far.length ? `${far.map((p) => `${BANDS[p.k]} ${s1(p.v)}`).join(', ')} from how it began. Unless they asked for a new sound on it, take your EQ on it back, track and bus together; clear the parts around it instead.` : 'as it began, within 3 dB.'}`,
      far.length > 0,
    );
  }

  // ---- against the reference they chose ----
  out.push(...matchLines(c, song, place));

  // ---- how it is ----
  if (!c.reference)
    line(
      'loudness',
      'NOTE',
      `Loudness: ${place}, ${n1(c.loud.lufs)} LUFS (loudest 3 s ${n1(c.loud.shortTerm)}${c.whole ? `; the whole song ${n1(c.integrated)}` : ''})${began ? `; ${n1(began.loud.lufs)} when you began` : ''}. How loud it is meant to be is theirs: as loud as you found it, unless they asked.`,
    );
  line(
    'lead',
    'NOTE',
    c.lead
      ? `Lead (${c.lead.name}): ${n1(c.lead.level)} LU against the whole mix${began?.lead ? ` (${n1(began.lead.level)} when you began)` : ''}${c.lead.low ? `; lowest, ${n1(c.lead.low.level)}, at ${at(song, c.lead.low.tick)}` : ''}. In front or sunk in is their choice.`
      : 'Lead: not said. Give "track" (the lead\'s track or bus) to see where it stands.',
  );
  const full = crowded(c);
  line(
    'crowded',
    'NOTE',
    full.length
      ? `Ranges shared by parts about as loud as each other, hard to tell apart: ${full
          .slice(0, 4)
          .map(
            (x) =>
              `${BANDS[x.band]}: ${x.names.slice(0, 6).join(', ')}${x.names.length > 6 ? ` and ${x.names.length - 6} more` : ''}`,
          )
          .join(
            '; ',
          )}. Parts meant to blend (a section, a choir, a wall) are fine so; where they want it clearer, start here.`
      : 'No range is crowded.',
  );
  if (c.reverb !== null)
    line(
      'reverb',
      'NOTE',
      `Reverbs and delays together: ${n1(c.reverb)} LU against the mix${began && began.reverb !== null ? ` (${n1(began.reverb)} when you began)` : ''}.`,
    );
  if (c.side !== null)
    line(
      'width',
      'NOTE',
      `Width: side ${n1(c.side)} dB against the middle${c.reference && c.reference.side !== null ? ` (reference ${n1(c.reference.side)})` : ''}; lows ${c.lowSide === null ? 'mono' : n1(c.lowSide)}; on one speaker it loses ${Math.abs(c.monoLoss ?? 0).toFixed(1)} LU.`,
    );
  if (!c.reference)
    line(
      'phone',
      'NOTE',
      `On a phone's speaker it loses ${Math.abs(c.phoneLost).toFixed(1)} LU: how much of it is lows a phone can't play.`,
    );
  if (c.sections.length > 2)
    line(
      'sections',
      'NOTE',
      `Sections, LUFS: ${c.sections.map((x) => `${x.name ?? `bar ${at(song, x.from)}`} ${n1(x.lufs)}`).join(', ')}.`,
    );
  return out;
}

/** What this request made worse, from its first check to this one. */
export function worse(a: CheckMeasure, b: CheckMeasure): string[] {
  const out: string[] = [];
  if (a.whole !== b.whole) return out;
  const say = (name: string, x: number, y: number) => out.push(`${name} ${n1(x)} → ${n1(y)}`);
  if (worstOf(b) > worstOf(a) + 1.5 && b.distortion.worst.some(isBad))
    say('more distortion at its worst', worstOf(a), worstOf(b));
  const mono = (c: CheckMeasure) => c.monoLoss ?? 0;
  if (mono(b) < mono(a) - 0.8 && mono(b) < -2.5) say('more goes missing on one speaker', mono(a), mono(b));
  // (with no reference, how loud it is was theirs; asked for otherwise, the turn's end says so and goes on)
  const louder = b.loud.lufs - a.loud.lufs;
  if (!b.reference && Math.abs(louder) > 1)
    say(`the loudest part is ${louder < 0 ? 'quieter' : 'louder'} than you found it`, a.loud.lufs, b.loud.lufs);
  // (only against a reference they chose does "further off" mean anything)
  if (a.reference && b.reference) {
    const ta = toneOff(a) as number;
    const tb = toneOff(b) as number;
    if (tb > ta + 0.5) say('the tone is further from the reference', ta, tb);
    const la = lowSwing(a) as number;
    const lb = lowSwing(b) as number;
    if (lb < la - 0.7 && lb < -1) say('less punch in the lows', la, lb);
    if (a.like && b.like) {
      const blanket = (c: CheckMeasure) => c.like?.loud.blanket ?? 0;
      if (blanket(b) > blanket(a) + 0.7 && blanket(b) > 1.5) say('more muffled', blanket(a), blanket(b));
    }
  }
  return out;
}

export function checkText(c: CheckMeasure, song: Project, m: CheckMemory, first: Project = song): string {
  const lines = checkLines(c, song, m.start, first);
  const keys = (s: CheckState) => lines.filter((l) => l.state === s).map((l) => l.key);
  const faults = keys('FAULT');
  const off = keys('OFF');
  if (c.whole) m.own = lines.filter((l) => l.own).map((l) => l.key);
  const out = [
    `Mix check${c.whole ? ' of the whole song' : `, bars ${at(song, c.from)}–${at(song, c.to)}`}: ${faults.length ? `${faults.length} at fault (${faults.join(', ')})` : 'nothing at fault'}${c.reference ? `; ${off.length ? `${off.length} away from the reference (${off.join(', ')})` : 'close to the reference throughout'}` : ''}.`,
    `FAULT is wrong in any style.${c.reference ? ' OFF is away from the reference they chose: bring it closer when they asked to match it.' : ''} NOTE is how it is, a choice of theirs: change it only for what they asked.`,
    ...lines.map((l) => `${l.state} ${l.text}`),
  ];
  // (only moves that bring it clearly closer: a tone that's close already is left alone)
  const gain = c.reference && c.after !== null ? (toneOff(c) as number) - c.after : 0;
  if (c.moves.length && gain >= 0.3 && off.some((k) => ['tone', 'phone', 'muffled', 'everywhere'].includes(k))) {
    out.push(
      `Moves that would bring the tone from ${(toneOff(c) as number).toFixed(1)} to about ${c.after} dB off the reference, solved from each group's own sound (on the loudest part: automate them in the sections that need them; one Parametric EQ a group, the one you put there before if there is one):`,
      ...c.moves.map((x) => {
        const type = { bell: 3, 'low shelf': 2, 'high shelf': 6 } as const;
        const p = x.eq.map(
          (e, i) => `t${i + 1}=${type[e.type]} f${i + 1}=${e.freq} g${i + 1}=${e.gain} q${i + 1}=${e.q}`,
        );
        return `  ${x.name}: ${x.gain ? `${s1(x.gain)} dB` : 'level as it is'}${x.eq.length ? `; ${x.eq.map((e) => `${e.type} ${e.freq} Hz ${s1(e.gain)}`).join(', ')}` : ''}  → peq ${[...(x.gain ? [`output=${x.gain}`] : []), ...p].join(' ')}`;
      }),
    );
  }
  const from = m.start;
  if (from && from !== c && from.whole === c.whole) {
    const w = worse(from, c);
    const before = new Map(checkLines(from, first).map((l) => [l.key, l.state]));
    const fixed = lines
      .filter((l) => l.state === 'OK' && ['FAULT', 'OFF'].includes(before.get(l.key) ?? ''))
      .map((l) => l.key);
    out.push(
      `Since this request's first check: ${fixed.length ? `mended ${fixed.join(', ')}; ` : ''}loudest part ${n1(from.loud.lufs)} → ${n1(c.loud.lufs)} LUFS${c.reference && from.reference ? `, tone ${(toneOff(from) as number).toFixed(1)} → ${(toneOff(c) as number).toFixed(1)} dB off the reference` : ''}. ${w.length ? `WORSE: ${w.join('; ')}. Undo or mend what did that first.` : 'Nothing got worse.'}`,
    );
  }
  if (c.whole && m.checks >= 4)
    out.push(
      `That was check ${m.checks} of the whole song, enough for any mix: unless something is WORSE, finish now and say what is left.`,
    );
  if (c.errors.length) out.push(`The render reported: ${c.errors.join('; ')}`);
  return out.join('\n');
}

/** Why the turn can't end yet, or null: this request did damage it can undo, or changed the song unseen after its last check. */
export function signOff(m: CheckMemory): string | null {
  if (!m.start || !m.last || m.held >= 2) return null;
  if (m.changed)
    return 'the song changed after the last check of the whole song. Run measure "check" once more (no "from" or "to", the same "against" and "track"), then finish';
  if (m.last === m.start) return null;
  const w = worse(m.start, m.last);
  if (m.own.length || w.length)
    return `this request left damage of its own: ${[m.own.join(', '), ...w].filter(Boolean).join('; ')}. Undo or mend that (the check says where), check once more, then finish. If they asked for exactly that, finish and say so`;
  return null;
}
