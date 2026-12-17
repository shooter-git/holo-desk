/**
 * Settings' pages. A wider screen has them as tabs, in order (the arrows, Home and End move between
 * them, as a tab strip's do); a phone lists them in groups and opens one at a time.
 */
import type { SettingsTab } from '../app/store.ts';

/** The tabs on a wider screen: Bounces and Storage are parts of Audio there. */
export const SETTINGS_TABS: readonly [SettingsTab, string][] = [
  ['general', 'General'],
  ['audio', 'Audio'],
  ['midi', 'MIDI'],
  ['metronome', 'Metronome'],
  ['view', 'View'],
  ['plugins', 'Plugins'],
  ['devices', 'Other devices'],
  ['agent', 'Agent'],
];

/** A phone's list of pages: groups (the first without a heading), each page with its name. */
export const SETTINGS_GROUPS: readonly [string, readonly [SettingsTab, string][]][] = [
  [
    '',
    [
      ['general', 'General'],
      ['view', 'View'],
      ['metronome', 'Metronome'],
    ],
  ],
  [
    'Sound',
    [
      ['audio', 'Audio'],
      ['bounce', 'Bounces'],
      ['storage', 'Storage'],
    ],
  ],
  [
    'Connections',
    [
      ['midi', 'MIDI'],
      ['plugins', 'Plugins'],
      ['devices', 'Other devices'],
      ['agent', 'Agent'],
    ],
  ],
];

/** A page's name, its title on a phone. */
export function pageName(page: SettingsTab): string {
  for (const [, pages] of SETTINGS_GROUPS) for (const [p, name] of pages) if (p === page) return name;
  return 'Settings';
}

/** The tab a page is on where there are tabs: Bounces and Storage are on Audio. */
export function tabOf(page: SettingsTab): SettingsTab {
  return page === 'bounce' || page === 'storage' ? 'audio' : page;
}

const IDS = SETTINGS_TABS.map(([id]) => id);

/** The tab a key moves to from `tab` (Left and Right go round the ends), or null for a key that doesn't move. */
export function tabForKey(tab: SettingsTab, key: string): SettingsTab | null {
  const at = Math.max(0, IDS.indexOf(tabOf(tab)));
  const n = IDS.length;
  if (key === 'ArrowRight') return IDS[(at + 1) % n] ?? null;
  if (key === 'ArrowLeft') return IDS[(at + n - 1) % n] ?? null;
  if (key === 'Home') return IDS[0] ?? null;
  if (key === 'End') return IDS[n - 1] ?? null;
  return null;
}
