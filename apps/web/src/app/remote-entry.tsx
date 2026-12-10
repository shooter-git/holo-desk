/** HO[LO] Remote entry point: mounts only the remote UI and connects its channel. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Remote } from '../ui/Remote.tsx';
import { device } from './device.ts';
import { connectRemote } from './remote.ts';

export function startRemote(root: HTMLElement | null): void {
  if (root) {
    createRoot(root).render(
      <StrictMode>
        <Remote />
      </StrictMode>,
    );
  }
  connectRemote(`Remote (${device().replace(/ on an? /, ', ')})`);
}
