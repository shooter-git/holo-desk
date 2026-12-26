/**
 * What was copied last: notes (the Piano Roll's or the Score's) or regions. Each has its own
 * clipboard, and Paste takes from the one used last, whichever editor is open.
 */
let last: { what: 'notes' | 'regions'; paste: () => boolean } | null = null;

export function copied(what: 'notes' | 'regions', paste: () => boolean): void {
  last = { what, paste };
}

export const lastCopied = (): 'notes' | 'regions' | null => last?.what ?? null;

/** Paste what was copied last (the bar's Paste). False with nothing copied. */
export const pasteLast = (): boolean => last?.paste() ?? false;
