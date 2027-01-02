/**
 * The song's parts, section by section (`measure` `parts`, with the Mixing playbook on): who plays where,
 * how each part moves, which play the same notes, which sections are the same, and what the faders already
 * do. Read from the song alone, at once. It says what is there; what should change is the person's.
 */
import { meterAt, PPQ, type Project, ticksPerBar, tickToBarBeat } from '@holo/session';

/** A bar's length where a tick is. */
const barAt = (song: Project, tick: number) => ticksPerBar(meterAt(song.meter, tick));

const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const named = (p: number) => `${NOTE[p % 12]}${Math.floor(p / 12) - 1}`;
const REST = -40;

interface Part {
  id: string;
  name: string;
  group: string;
  drum: boolean;
  notes: { t: number; d: number; p: number }[];
  /** Audio: where its recordings play. */
  spans: [number, number][];
  fader: (tick: number) => number;
}

function faderOf(t: Project['tracks'][number]): (tick: number) => number {
  const lane = t.channel.automation?.find((a) => a.param === 'volume' && a.mode !== 'off');
  const pts = (lane?.points ?? []) as [number, number][];
  if (!pts.length) return () => t.channel.volume;
  return (tick) => {
    let was = pts[0] as [number, number];
    if (tick <= was[0]) return was[1];
    for (const p of pts) {
      if (p[0] > tick) return was[1] + ((p[1] - was[1]) * (tick - was[0])) / Math.max(1, p[0] - was[0]);
      was = p;
    }
    return was[1];
  };
}

export function partsText(song: Project): string {
  const bar = (tick: number) => tickToBarBeat(song.meter, tick).bar;
  const buses = new Map(song.buses.map((b) => [b.id, b.name]));
  const parts: Part[] = song.tracks
    .filter((t) => !t.inactive && !t.channel.mute && t.regions.some((r) => !r.muted))
    .map((t) => ({
      id: t.id,
      name: t.name,
      group: buses.get(t.channel.output) ?? 'master',
      drum: /drum|tom|kick|snare|hat|cymbal|crash|rim|clap|perc|riser/i.test(
        `${t.name} ${buses.get(t.channel.output) ?? ''}`,
      ),
      notes: t.regions
        .filter((r) => !r.muted)
        .flatMap((r) => r.notes.map((n) => ({ t: r.start + n.t, d: n.d, p: n.p })))
        .sort((x, y) => x.t - y.t),
      spans:
        t.kind === 'audio'
          ? t.regions.filter((r) => !r.muted).map((r) => [r.start, r.start + r.length] as [number, number])
          : [],
      fader: faderOf(t),
    }));
  const end = Math.max(
    0,
    ...song.tracks.filter((t) => !t.inactive).flatMap((t) => t.regions.map((r) => r.start + r.length)),
  );
  const marks = [...song.markers].filter((m) => m.tick < end).sort((x, y) => x.tick - y.tick);
  const sections = (marks.length ? marks : [{ name: 'Song', tick: 0 }]).map((m, i, all) => ({
    name: m.name,
    from: m.tick,
    to: all[i + 1]?.tick ?? end,
  }));
  const bars = (s: { from: number; to: number }) => Math.max(1, (s.to - s.from) / barAt(song, s.from));
  /** How much of a section a part sounds (0–1), with its fader up; and its notes a bar. */
  const plays = (p: Part, s: { from: number; to: number }) => {
    const step = 480;
    let on = 0;
    let all = 0;
    const own = p.notes.filter((n) => n.t < s.to && n.t + n.d > s.from);
    for (let t = s.from; t < s.to; t += step) {
      all++;
      const sounding = p.spans.length
        ? p.spans.some(([a, b]) => t >= a && t < b)
        : own.some((n) => n.t < t + step && n.t + n.d > t);
      if (sounding && p.fader(t + step / 2) > REST) on++;
    }
    return { share: on / Math.max(1, all), rate: own.filter((n) => n.t >= s.from).length / bars(s) };
  };
  const grid = parts.map((p) => sections.map((s) => plays(p, s)));
  const here = (i: number, k: number) => (grid[i]?.[k]?.share ?? 0) > (parts[i]?.drum ? 0.02 : 0.12);
  const out: string[] = [
    `The parts of "${song.title}", ${parts.length} in all, by section (share of the section each sounds in; · rests). Nothing here was rendered; it's what is written and where the faders are.`,
    '',
  ];
  out.push(
    `Sections: ${sections.map((s, k) => `${k + 1} ${s.name} (bars ${bar(s.from)}–${bar(s.to)}): ${parts.filter((p, i) => !p.drum && here(i, k)).length} parts + ${parts.filter((p, i) => p.drum && here(i, k)).length} drums`).join('; ')}.`,
    '',
  );
  const kind = (p: Part) => {
    if (!p.notes.length) return 'recording';
    const long = p.notes.reduce((t, n) => t + n.d, 0) / p.notes.length / 960;
    const starts = new Set(p.notes.map((n) => Math.round(n.t / 60))).size;
    const chord = p.notes.length / Math.max(1, starts);
    return `${chord > 1.8 ? `chords of ${Math.round(chord)}` : 'a line'}, ${long >= 3 ? 'held' : long >= 0.9 ? 'moving' : 'quick'}`;
  };
  for (const g of [...new Set(parts.map((p) => p.group))]) {
    out.push(`${g}:`);
    parts.forEach((p, i) => {
      if (p.group !== g) return;
      const ps = p.notes.map((n) => n.p).sort((x, y) => x - y);
      const range =
        ps.length && !p.drum
          ? `${named(ps[Math.floor(ps.length * 0.05)] as number)}–${named(ps[Math.floor(ps.length * 0.95)] as number)}; `
          : '';
      out.push(
        `  ${p.name}: ${p.drum ? '' : `${range}${kind(p)}; `}${sections.map((_, k) => `${k + 1}:${here(i, k) ? `${Math.round(100 * (grid[i]?.[k]?.share ?? 0))}%` : '·'}`).join(' ')}`,
      );
    });
  }
  // sections with the same people in them
  const sets = sections.map((_, k) => new Set(parts.flatMap((p, i) => (here(i, k) ? [p.id] : []))));
  const same: string[] = [];
  sections.forEach((s, k) => {
    for (let j = 0; j < k; j++) {
      const a = sets[j] as Set<string>;
      const b = sets[k] as Set<string>;
      const shared = [...a].filter((x) => b.has(x)).length;
      const all = new Set([...a, ...b]).size;
      if (all && shared / all >= 0.85)
        same.push(
          `${sections[j]?.name} (${bar(sections[j]?.from ?? 0)}) and ${s.name} (${bar(s.from)}): ${shared} of ${all} parts the same`,
        );
    }
  });
  out.push('', same.length ? `The same parts play in: ${same.join('; ')}.` : 'No two sections have the same parts.');
  // parts that play the same notes
  const tonal = parts.filter((p) => !p.drum && p.notes.length > 7);
  const twins: string[] = [];
  for (const p of tonal)
    for (const q of tonal) {
      if (p === q || p.notes.length > q.notes.length || (p.notes.length === q.notes.length && p.id > q.id)) continue;
      const at = new Map<number, Set<number>>();
      for (const n of q.notes)
        for (const k of [Math.floor(n.t / 120), Math.floor(n.t / 120) + 1])
          at.set(k, (at.get(k) ?? new Set()).add(n.p % 12));
      const hit = p.notes.filter((n) => at.get(Math.floor((n.t + 60) / 120))?.has(n.p % 12)).length / p.notes.length;
      if (hit >= 0.85) twins.push(`${p.name} plays what ${q.name} plays (${Math.round(hit * 100)}%)`);
    }
  out.push(twins.length ? `Doubles: ${twins.slice(0, 16).join('; ')}.` : 'No part doubles another.');
  // (a fade that ends before its phrase is theirs: only one this request draws is ever said, by the check)
  const pumped = drawnPumping(song);
  if (pumped.length)
    out.push(
      `Pumping drawn into the fader: ${pumped.map((x) => `${x.name}, ${x.n} quick drops, bars ${bar(x.from)}–${bar(x.to)}`).join('; ')}.`,
    );
  return out.join('\n');
}

/** Faders drawn to pump: a track with many quick drops of 2 dB and more, and where they run. */
export function drawnPumping(song: Project): { name: string; n: number; from: number; to: number }[] {
  return song.tracks
    .filter((t) => !t.inactive && !t.channel.mute)
    .map((t) => {
      const lane = t.channel.automation?.find((a) => a.param === 'volume' && a.mode !== 'off');
      const pts = (lane?.points ?? []) as [number, number][];
      const drops = pts.filter((x, i) => {
        const was = pts[i - 1];
        return was !== undefined && was[1] - x[1] >= 2 && x[0] - was[0] < PPQ / 2 + 20;
      });
      return { name: t.name, n: drops.length, from: drops[0]?.[0] ?? 0, to: drops.at(-1)?.[0] ?? 0 };
    })
    .filter((x) => x.n > 12);
}

/** A part taken away before its phrase is over. */
export interface Cut {
  name: string;
  tick: number;
  /** Where its phrase ends. */
  phrase: number;
}

/**
 * Where faders cut phrases: a part's phrases run in fours from where its section begins (or to a rest of a
 * beat or more in what it plays). One that falls 12 dB while its phrase still has sound in it is cut short.
 */
export function cutPhrases(song: Project): Cut[] {
  const out: Cut[] = [];
  const starts = [0, ...song.markers.map((m) => m.tick)].sort((a, b) => a - b);
  for (const t of song.tracks) {
    if (t.inactive || t.channel.mute) continue;
    if (/drum|tom|kick|snare|hat|cymbal|crash|rim|clap|perc|riser|swell/i.test(t.name)) continue;
    const lane = t.channel.automation?.find((a) => a.param === 'volume' && a.mode !== 'off');
    const pts = (lane?.points ?? []) as [number, number][];
    if (pts.length < 2) continue;
    const at = faderOf(t);
    const notes = t.regions
      .filter((r) => !r.muted)
      .flatMap((r) => (r.audio ? [] : r.notes.map((n) => [r.start + n.t, r.start + n.t + n.d] as [number, number])))
      .sort((a, b) => a[0] - b[0]);
    if (!notes.length) continue;
    /** The end of the phrase a tick is in: the next four bars' end, or the last note before a rest of a beat. */
    const phraseEnd = (tick: number) => {
      const s = starts.filter((x) => x <= tick + 60).at(-1) ?? 0;
      const bar = barAt(song, s);
      const four = s + Math.ceil((tick + 60 - s) / (4 * bar)) * 4 * bar;
      let end = tick;
      for (const [a, b] of notes) {
        if (a >= four) break;
        if (b <= tick) continue;
        if (a > end + 960) break;
        end = Math.max(end, Math.min(b, four));
      }
      return end;
    };
    const step = 120;
    const last = Math.max(...notes.map((n) => n[1]));
    for (let x = step; x < last; x += step) {
      const now = at(x);
      const was = at(x - step);
      if (was > REST && was - now > 0.5) {
        // a fall: where it starts, and how far it goes within two bars
        let low = now;
        for (let y = x; y < x + 2 * barAt(song, x); y += step) low = Math.min(low, at(y));
        if (was - low < 12) continue;
        const end = phraseEnd(x - step);
        if (end - (x - step) > 240) out.push({ name: t.name, tick: x - step, phrase: end });
        while (x < last && at(x) > low + 1) x += step;
      }
    }
  }
  return out;
}
