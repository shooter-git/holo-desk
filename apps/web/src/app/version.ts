import type { Install } from '@holo/host/words';
import { useEffect, useState } from 'react';

interface Health {
  version?: string;
  install?: string;
}

let asked: Promise<Health | null> | null = null;
/** How HO[LO] was installed on its host: a checkout's words until the host has said. */
let install: Install = 'checkout';
const heard = new Set<() => void>();

/** The host's /api/health: asked once, and again only if the host didn't answer. */
function health(): Promise<Health | null> {
  asked ??= fetch('/api/health')
    .then((r) => r.json() as Promise<Health>)
    .then((h) => {
      if (h.install === 'installer' || h.install === 'docker' || h.install === 'checkout') {
        install = h.install;
        for (const f of heard) f();
      }
      return h;
    })
    .catch(() => {
      asked = null;
      return null;
    });
  return asked;
}

/** This studio's version, as its host gives it. */
export function studioVersion(): Promise<string | null> {
  return health().then((h) => h?.version ?? null);
}

/**
 * How HO[LO] was installed on its host (the installer's copy, Docker, a checkout), for what the studio
 * tells people to run there (`holo …` or `pnpm …`): a checkout's until the host has said.
 */
export function studioInstall(): Install {
  void health();
  return install;
}

/** The studio's version for a view to show (null until the host has said). */
export function useVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void studioVersion().then((v) => {
      if (live) setVersion(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return version;
}

/** How HO[LO] was installed on its host, for a view (it changes once, when the host has said). */
export function useInstall(): Install {
  const [kind, setKind] = useState<Install>(install);
  useEffect(() => {
    const update = () => setKind(install);
    heard.add(update);
    void health().then(update);
    return () => {
      heard.delete(update);
    };
  }, []);
  return kind;
}
