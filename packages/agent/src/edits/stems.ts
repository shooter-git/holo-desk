/**
 * A song's stems: the split lives with the build that experiences carry (`@holo/music`'s stems.ts),
 * so a project's own pinned build makes its layers exactly as the studio's stems are made.
 */
export {
  isStemsBy,
  type Stem,
  type StemFormat,
  type StemsBy,
  stemSongs,
  stemTracks,
  stemWarnings,
} from '@holo/music';
