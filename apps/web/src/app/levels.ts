/**
 * An album's levels as Songs shows them: what each song's readings are, how far it stands from the rest,
 * and what's left to measure. The host measures and keeps them (apps/server's measure/levels.ts).
 */
import type { Level, LevelRow } from './api.ts';

/** Heard as it plays in the studio, or as its bounces are (finished). */
export type LevelView = 'played' | 'bounced';

/** A song's reading in a view: its bounces' are as it plays when it has no finish. */
export function reading(r: LevelRow, view: LevelView): Level | null {
  if (!r.levels) return null;
  if (view === 'played') return r.levels.played;
  // (a finish set since it was measured: its bounces haven't been)
  return r.levels.bounced ?? (r.finish ? null : r.levels.played);
}

/** The middle of the songs' loudness (null: none measured). */
export function middleOf(rows: readonly LevelRow[], view: LevelView): number | null {
  const v = rows
    .flatMap((r) => {
      const l = reading(r, view)?.lufs;
      return typeof l === 'number' ? [l] : [];
    })
    .sort((a, b) => a - b);
  if (!v.length) return null;
  const half = v.length >> 1;
  return v.length % 2 ? (v[half] as number) : ((v[half - 1] as number) + (v[half] as number)) / 2;
}

/** This far from the middle (LU), a song stands apart. */
export const APART = 1.5;

/** A level as it's shown: one decimal, a true minus; "–" for none. */
export const shown = (v: number | null | undefined): string =>
  v === null || v === undefined ? '–' : v.toFixed(1).replace('-', '−');

/** How far a song is from the middle, signed ("+1.8", "−2.1", "0.0"). */
export function offMiddle(v: number, middle: number): string {
  const d = Math.round((v - middle) * 10) / 10;
  return d > 0 ? `+${d.toFixed(1)}` : shown(d === 0 ? 0 : d);
}

/** The line under a song's name: what it's waiting for, or what to know of its numbers. */
export function levelNote(r: LevelRow): string {
  if (r.state === 'measuring') {
    const left = r.eta ? (r.eta < 90 ? `, about ${r.eta} s left` : `, about ${Math.round(r.eta / 60)} min left`) : '';
    return `Measuring ${Math.round((r.progress ?? 0) * 100)}%${left}`;
  }
  if (r.state === 'waiting') return 'Waiting its turn';
  if (r.error) return `Couldn’t be measured: ${r.error}`;
  if (!r.levels) return 'Not measured';
  return [
    r.stale ? 'Changed since it was measured' : '',
    r.levels.silent.length ? `Without ${r.levels.silent.join(', ')} (its pack isn’t installed)` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The songs a press on Measure would measure: never measured, or changed since. */
export const toMeasure = (rows: readonly LevelRow[]): LevelRow[] =>
  rows.filter((r) => !r.state && (!r.levels || r.stale));

/** The finishes' different loudness aims, loudest first (one or none: nothing to say). */
export function aims(rows: readonly LevelRow[]): { lufs: number; songs: string[] }[] {
  const by = new Map<number, string[]>();
  for (const r of rows) if (r.finish) by.set(r.finish.lufs, [...(by.get(r.finish.lufs) ?? []), r.title]);
  return [...by].map(([lufs, songs]) => ({ lufs, songs })).sort((a, b) => b.lufs - a.lufs);
}
