import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/app.css';
import { installRightClick } from './app/right-click.ts';

// /remote is HO[LO] Remote (a phone driving the studio on another device); anything else, the studio
const isRemote = /^\/remote\/?$/.test(location.pathname);

installRightClick();

const root = document.getElementById('root');
if (isRemote) {
  void import('./app/remote-entry.tsx').then((m) => m.startRemote(root));
} else {
  void import('./app/studio-entry.tsx').then((m) => m.startStudio(root));
}

// the installed app works offline; a development server never registers it
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
