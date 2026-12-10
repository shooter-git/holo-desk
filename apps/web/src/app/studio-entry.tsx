/** HO[LO] Desk studio entry point: mounts the studio UI and starts its engine, keys and live channel. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../ui/App.tsx';
import { findCompanion, startup } from './actions.ts';
import { installKeys } from './keys.ts';
import { connectLive } from './live.ts';

export function startStudio(root: HTMLElement | null): void {
  if (root) {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  }
  installKeys();
  // the live channel and HO[LO] Engine need no song: they're looked for while it loads
  connectLive();
  findCompanion();
  void startup();
}
