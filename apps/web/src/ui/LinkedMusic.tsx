/**
 * Settings › Other devices › Linked music: experiences' music folders on other computers, linked here
 * by `holo link` there. Their songs show in Songs under each one's title; Send writes them back on that
 * computer.
 * A device allowed in Settings › Agent approves a link the first time, and can unlink one at once.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  answerLink,
  type LinksList,
  linksChanged,
  loadLinks,
  onLinksChange,
  removeLink,
  titles,
} from '../app/links.ts';
import { toast } from '../app/store.ts';
import { Section } from './settings-parts.tsx';

const copy = (text: string) =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast('Copied'))
    .catch(() => undefined);

/** When something was, in words. */
const when = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function LinkedMusic() {
  const [list, setList] = useState<LinksList | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(() => {
    loadLinks().then(
      (l) => {
        setList(l);
        setError('');
      },
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  }, []);
  useEffect(() => {
    load();
    return onLinksChange(load);
  }, [load]);
  const act = (work: Promise<void>) =>
    work.then(
      () => setError(''),
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        linksChanged();
      },
    );
  const line = `holo link ${location.origin} --creation <the experience's folder>`;
  return (
    <Section
      label="Linked music"
      className="linked-music"
      hint="An experience’s music folder on another computer, made here: its songs show in Songs under its title, and Send writes them back into it there."
    >
      <span className="muted">On the computer with the experience’s music, run:</span>
      <div className="hstack device-line">
        <kbd className="wrap-any">{line}</kbd>
        <button type="button" className="btn" onClick={() => copy(line)}>
          Copy
        </button>
      </div>
      {!list ? (
        <span className="muted">{error || 'Looking…'}</span>
      ) : (
        <>
          {(list.links.length > 0 || (list.requests?.length ?? 0) > 0) && (
            <div className="list boxed agent-devices">
              {list.requests?.map((r) => (
                <div key={r.id} className="list-item agent-ask" style={{ cursor: 'default' }}>
                  <span className="grow">
                    <b>{r.name}</b>{' '}
                    {r.creations.length
                      ? `wants to share the music of ${titles(r.creations)} here`
                      : 'wants to offer its installed plugins to every studio here (HO[LO] Engine)'}
                    , showing <b className="mono">{r.code}</b>
                  </span>
                  <button type="button" className="btn primary" onClick={() => void act(answerLink(r.id, true))}>
                    Approve
                  </button>
                  <button type="button" className="btn ghost" onClick={() => void act(answerLink(r.id, false))}>
                    Deny
                  </button>
                </div>
              ))}
              {list.links.map((l) =>
                removing === l.id ? (
                  <div key={l.id} className="list-item agent-ask" style={{ cursor: 'default' }}>
                    <span className="grow">
                      Unlink <b>{l.name}</b>? Its experiences leave Songs (your songs of them stay), and it can’t send
                      or be sent anything until it’s linked again.
                    </span>
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => {
                        setRemoving(null);
                        void act(removeLink(l.id));
                      }}
                    >
                      Unlink
                    </button>
                    <button type="button" className="btn ghost" onClick={() => setRemoving(null)}>
                      Keep it
                    </button>
                  </div>
                ) : (
                  <div key={l.id} className="list-item linked-item" style={{ cursor: 'default' }}>
                    <span className="vstack grow linked-about">
                      <span>
                        <span className="strong">{l.name}</span>{' '}
                        <span className={l.connected ? 'meta' : 'muted'}>
                          {l.connected ? 'connected' : 'not connected'}
                        </span>
                      </span>
                      <span className="muted">
                        {l.plugins !== undefined
                          ? `${l.plugins} installed plugin${l.plugins === 1 ? '' : 's'}, for every studio here`
                          : titles(l.creations.map((c) => c.title)) || 'No experiences offered yet'}
                        {l.lastSend
                          ? ` · last Send: ${l.lastSend.piece} into ${l.lastSend.creation}, ${when(l.lastSend.at)}`
                          : ''}
                      </span>
                    </span>
                    {list.canApprove && (
                      <button
                        type="button"
                        className="btn ghost"
                        aria-label={`Unlink ${l.name}`}
                        onClick={() => setRemoving(l.id)}
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                ),
              )}
            </div>
          )}
          {!list.canApprove && (
            <span className="muted">
              A device allowed in Settings › Agent approves a computer that asks to link, and can unlink one.
            </span>
          )}
        </>
      )}
      {list && error && <span className="agent-error">{error}</span>}
    </Section>
  );
}
