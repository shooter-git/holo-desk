/**
 * A song's stems: the split lives with the build that experiences carry (`@holo/music`'s stems.ts),
 * so a project's own pinned build makes its layers exactly as the studio's stems are made. Read from
 * that module alone: the rest of the build reads files, which a browser can't.
 */
export {
  isStemsBy,
  type Stem,
  type StemFormat,
  type StemsBy,
  stemSongs,
  stemTracks,
  stemWarnings,
} from '@holo/music/stems';
