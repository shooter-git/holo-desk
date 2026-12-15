/**
 * Where a device's bounces are made, and what they're written as (Settings › Audio, kept on the device). A studio renders its own
 * bounce in the page, every instrument's samples loaded there as floats: fine on a computer, more
 * than a phone's browser holds for a big song. The host has the same engine and the same files, and
 * makes the same file.
 */

/** Automatic: the host on a phone or a tablet, this device elsewhere. */
export type BounceOn = 'auto' | 'device' | 'host';

/** Whether a bounce is asked of the host (anything but the three choices counts as Automatic). */
export function bouncesOnHost(choice: unknown, touch: boolean): boolean {
  if (choice === 'host') return true;
  if (choice === 'device') return false;
  return touch;
}

/**
 * What a device's bounces (and the stems it exports, to begin with) are written as: a 24-bit WAV, or a
 * 24-bit FLAC of the very same samples in about half the room. WAV unless the device chose FLAC.
 */
export type BounceAs = 'wav' | 'flac';

/** The format a choice means (anything but FLAC is a WAV). */
export const bounceFormat = (choice: unknown): BounceAs => (choice === 'flac' ? 'flac' : 'wav');

/** What a bounce of this format is, in a few words: "24-bit WAV", "24-bit FLAC". */
export const formatWords = (format: BounceAs): string => (format === 'flac' ? '24-bit FLAC' : '24-bit WAV');
