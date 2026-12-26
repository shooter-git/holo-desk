/**
 * What was copied last: notes (the Piano Roll's or the Score's) or regions. Each has its own
 * clipboard, and Paste takes from the one used last, whichever editor is open.
 */
let last: { what: 'notes' | 'regions'; paste: () => boolean } | null = null;

export function copied(what: 'notes' | 'regions', paste: () => boolean): void {
  last = { what, paste };
  if (what === 'notes') inEditor = true;
}

/**
 * The studio was last worked in on what's open under the tracks (an editor, the Mixer): Ctrl X there never
 * takes a region off its track. Regions selected all together or pasted are worked on in the tracks again.
 */
let inEditor = false;
export const pressedIn = (editor: boolean): void => {
  inEditor = editor;
};
export const worksInEditor = (): boolean => inEditor;

/** The open Score's own Copy and Cut, whose notes its Ctrl V pastes (null: it isn't open). */
let score: ((cut: boolean) => boolean) | null = null;
export const setScoreCopy = (fn: typeof score): void => {
  score = fn;
};
export const copyScoreNotes = (cut: boolean): boolean => score?.(cut) ?? false;

export const lastCopied = (): 'notes' | 'regions' | null => last?.what ?? null;

/** Paste what was copied last (the bar's Paste). False with nothing copied. */
export const pasteLast = (): boolean => last?.paste() ?? false;
