/**
 * Starting an installed copy and waiting for its supervisor to answer (`holo host start`, `holo host open`,
 * the installer): through what the installer registered (the sign-in task), and if that doesn't bring it
 * up in half a minute (a task that can't run here, say: no interactive sign-in), directly. Only Node's
 * own modules here.
 */
import { askHost } from './control.ts';
import { startHost } from './os.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a supervisor that answers says of itself, enough to know it's there. */
interface Answer {
  pid?: number;
}

async function answers(home: string, ms: number): Promise<Answer | null> {
  const end = Date.now() + ms;
  for (;;) {
    const s = (await askHost(home, 'status', 2000)) as Answer | null;
    if (s?.pid) return s;
    if (Date.now() >= end) return null;
    await sleep(500);
  }
}

/** HO[LO] started if it isn't: its supervisor's status, and how it was started; null when it didn't. */
export async function bringUp<T = Answer>(
  home: string,
  ms = 90_000,
  platform: NodeJS.Platform = process.platform,
): Promise<{ status: T; how: 'running' | 'system' | 'direct' } | null> {
  const now = await answers(home, 0);
  if (now) return { status: now as T, how: 'running' };
  const end = Date.now() + ms;
  let how = startHost(home, platform);
  let s = await answers(home, how === 'system' ? Math.min(30_000, ms) : ms);
  if (!s && how === 'system') {
    how = startHost(home, platform, true);
    s = await answers(home, Math.max(0, end - Date.now()));
  }
  return s ? { status: s as T, how } : null;
}
