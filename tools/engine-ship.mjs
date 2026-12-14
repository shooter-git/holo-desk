// `node tools/engine-ship.mjs`: HO[LO]'s engine pinned for experiences, as this checkout's last commit has
// it, for a copy of HO[LO] that can't pin it itself (no git, no rolldown): written to
// packages/music/shipped/ (packages/cli/src/shipped.ts says what's there). CI runs it before building the
// studio's Docker image, and `pnpm run up` before building one here, so `holo init` works in the image;
// tools/bundle.mjs pins the same into each release's bundle itself.
import { join, resolve } from 'node:path';
import { SHIPPED_DIR, shipEngine } from '../packages/cli/src/shipped.ts';
import { engineLabel } from '../packages/music/src/identity.ts';

const root = resolve(import.meta.dirname, '..');
const shipped = await shipEngine({ repo: root, dir: join(root, SHIPPED_DIR) });
console.log(
  `Engine ${engineLabel(shipped.engine)} pinned for experiences in ${SHIPPED_DIR} ` +
    `(its renderer's sha256 ${shipped.sha256.slice(0, 12)}…, Node.js ${shipped.node})`,
);
