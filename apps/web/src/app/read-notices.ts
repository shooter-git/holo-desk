/**
 * The agent's notices outside HO[LO] that this device still lists (sw-template.js shows them, one per
 * song), taken off once their song's reply has been read on any device. A phone can't be told while
 * HO[LO] is shut there (an iPhone allows no silent pushes), so this runs as HO[LO] opens and hears how
 * every song stands (`agent-signs`), and as a song is read anywhere while it's open (`agent-seen`).
 * A bounce's notice (no `project` in its data) stays: it's read by saving the bounce.
 */
export function closeReadNotices(stillUnread: (project: string) => boolean): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistration()
    .then((reg) => reg?.getNotifications())
    .then((shown) => {
      for (const n of shown ?? []) {
        const project = (n.data as { project?: unknown } | null)?.project;
        if (typeof project === 'string' && !stillUnread(project)) n.close();
      }
    })
    .catch(() => undefined);
}
