/** The fader law: about 0 dB at 84% of the travel, +6 dB at the top (the Mixer's faders, MIDI learn's). */
export const faderToDb = (p: number): number => (p <= 0.0005 ? -144 : 20 * Math.log10(2 * p ** 4));
export const dbToFader = (db: number): number => (db <= -144 ? 0 : (10 ** (db / 20) / 2) ** 0.25);
