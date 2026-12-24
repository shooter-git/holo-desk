/**
 * `holo link …` and `holo unlink`: sharing this computer's experiences with a studio on another. It
 * stays connected in the background (link-keeper.ts, started at sign-in by @holo/host/link-service), so
 * there's no window to keep open; `--here` keeps it to this window instead, as does a computer that
 * can't do it in the background (a container, Linux without systemd).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installKind } from '@holo/host/install-kind';
import { layout } from '@holo/host/layout';
import {
  type LinkCommand,
  lingerHint,
  linkServiceOn,
  linkServiceWorks,
  removeLinkService,
  startLinkService,
} from '@holo/host/link-service';
import { RotatingLog } from '@holo/host/logs';
import { runnerPath } from '@holo/host/paths';
import { joinStudio, linkStatus, linksFile, readLinks, shareLine, startLink, stopSharing, unlink } from './link.ts';
import { keeperNow, keepLinks, logFile, stopKeeper } from './link-keeper.ts';
import { readCreation } from './music-send.ts';

const say = (line: string) => console.log(line);
const HERE = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(HERE), '../../..');

/** What starts the background link: an installed copy's own `holo`, which finds its version; else this checkout. */
export function linkCommandOf(file: string, env: NodeJS.ProcessEnv = process.env): LinkCommand {
  const args = ['link', 'run', '--file', file];
  if (installKind(env) === 'installer' && env.HOLO_HOME)
    return { exe: join(layout(env.HOLO_HOME).bin, process.platform === 'win32' ? 'holo.cmd' : 'holo'), args };
  return {
    exe: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', join(REPO, 'packages/cli/src/main.ts'), ...args],
  };
}

/** The version of HO[LO] here now (an update moves it under a link that's running). */
function versionNow(env: NodeJS.ProcessEnv = process.env): string {
  try {
    if (installKind(env) === 'installer' && env.HOLO_HOME)
      return readFileSync(layout(env.HOLO_HOME).current, 'utf8').split(' ')[0] ?? '';
    return (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    // (being replaced: as it was, until it can be read)
    return started;
  }
}
let started = '';

/** Whether it can stay connected in the background here. */
const canStay = () => installKind() !== 'docker' && linkServiceWorks();

/** The background link set to start at sign-in, and running. */
async function stay(file: string): Promise<void> {
  const running = keeperNow(file);
  // (one from another version, or that isn't set to start again: started anew, as this one)
  const again = !!running && running.version !== versionNow();
  if (running && !again && linkServiceOn(dirname(file))) return;
  if (running) await stopKeeper(file);
  startLinkService(linkCommandOf(file), dirname(file), !!running);
  const end = Date.now() + 20_000;
  while (!keeperNow(file)) {
    if (Date.now() > end) throw new Error(`It didn't start in the background: ${logFile(file)} says why`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** The background link stopped, and not started at sign-in any more. */
async function stayNoMore(file: string): Promise<void> {
  // (asked first: on Windows nothing else stops it, and elsewhere it ends what it's writing)
  const stopped = await stopKeeper(file);
  removeLinkService(dirname(file));
  if (!stopped) throw new Error('The link running in the background didn’t stop: sign out and in again');
}

interface Self {
  connected: boolean;
  creations: { id: string; title: string; state?: string; waiting?: number }[];
}

/** Waits until the studio says what this computer shares is connected: what it shares, or null (not yet). */
async function untilConnected(file: string, base: string, ms = 25_000): Promise<Self | null> {
  const end = Date.now() + ms;
  for (;;) {
    const held = readLinks(file)[base];
    const v = held?.token
      ? await fetch(`${base}/api/links/self`, { headers: { authorization: `Bearer ${held.token}` } })
          .then((r) => (r.ok ? (r.json() as Promise<Self>) : null))
          .catch(() => null)
      : null;
    const ids = Object.keys(held?.folders ?? {});
    // (one stopped in the studio, or whose folder isn't there, isn't waited for)
    const there = (id: string) =>
      ['connected', 'stopped', 'missing'].includes(v?.creations.find((c) => c.id === id)?.state ?? '');
    if (v?.connected && ids.every(there)) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** `holo link` and `holo unlink`: the exit code. */
export async function linkCommand(
  command: 'link' | 'unlink',
  words: string[],
  roots: string[],
  o: { here: boolean; file?: string },
): Promise<number> {
  const file = o.file ?? linksFile(REPO);
  if (command === 'unlink') {
    // (one experience shared no more, or the whole link)
    if (roots.length > 1) throw new Error('holo unlink takes one --creation at a time');
    const code = roots[0] ? await stopSharing(file, words[0], roots[0], say) : await unlink(file, words[0], say);
    // nothing left to keep connected
    if (!code && !Object.values(readLinks(file)).some((l) => l.token) && linkServiceOn(dirname(file)))
      await stayNoMore(file);
    return code;
  }
  switch (words[0]) {
    case 'run': {
      // the background one: what it says goes to its log
      process.env.PATH = runnerPath();
      const log = new RotatingLog(logFile(file));
      console.log = (...a: unknown[]) => log.line(a.map(String).join(' '));
      console.error = console.log;
      started = versionNow();
      // (nothing it leaves open holds it up: it's started again, or it's over)
      process.exit(await keepLinks({ file, version: () => versionNow(), log: (line) => log.line(line) }));
      break;
    }
    case 'on': {
      if (!canStay())
        throw new Error('This computer can’t keep it going in the background: holo link URL --here, in a window');
      if (!Object.values(readLinks(file)).some((l) => l.token))
        throw new Error('This computer shares nothing yet: holo link URL, in an experience’s folder');
      await stay(file);
      say('On: what this computer shares stays connected in the background, and connects again when you sign in.');
      const hint = lingerHint();
      if (hint) say(hint);
      return 0;
    }
    case 'off':
      await stayNoMore(file);
      say(
        'Off: nothing here is connected in the background now. Its studios keep their songs, and what they send waits.',
      );
      say('holo link on connects everything again.');
      return 0;
    case 'status': {
      const code = await linkStatus(file, say);
      if (Object.keys(readLinks(file)).length) {
        const now = keeperNow(file);
        say(
          now
            ? `In the background: running (its log: ${logFile(file)})`
            : canStay()
              ? 'In the background: off (holo link on)'
              : 'In the background: not on this computer; holo link URL --here stays connected while its window is open',
        );
      }
      return code;
    }
  }
  const url = words[0];
  if (!url || !/^https?:\/\//.test(url))
    throw new Error("holo link URL [--creation DIR]…: URL is the studio's address (http://… or https://…)");
  const base = url.replace(/\/+$/, '');
  // (none given: the folder it's run in, when that's an experience's; and those shared before, always)
  const given = roots.length ? roots : readCreation(resolve('.')) ? ['.'] : [];
  if (o.here || !canStay()) {
    const link = await startLink({ base, roots: given, file });
    process.on('SIGINT', () => {
      link.stop();
      process.exit(0);
    });
    try {
      await link.ready;
    } catch {
      return 1;
    }
    say('Connected while this window is open (Ctrl C ends it: run holo link again any time to connect again).');
    await link.done;
    return 1;
  }
  await joinStudio({ base, roots: given, file });
  await stay(file);
  const v = await untilConnected(file, base);
  if (!v) {
    say(
      `Shared, but ${base} isn't answering yet. It goes on trying in the background, and connects as soon as it can (holo link status says how it stands).`,
    );
    return 0;
  }
  say(`Shared with ${base}:`);
  const folders = readLinks(file)[base]?.folders ?? {};
  for (const c of v.creations.filter((c) => folders[c.id])) say(`  ${c.title}: ${shareLine(c as never, true)}`);
  say('You can close this window: it stays connected, and connects again by itself when you sign in to this computer.');
  const hint = lingerHint();
  if (hint) say(hint);
  return 0;
}
