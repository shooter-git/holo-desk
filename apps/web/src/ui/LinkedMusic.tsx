/**
 * Settings › Other devices › Linked music: experiences' music folders on other computers, linked here
 * by `holo link` there. Their songs show in Songs under each one's title; Send writes them back on that
 * computer.
 * Each experience a computer has shared says how it stands (ShareStatus.tsx).
 * A device allowed in Settings › Agent approves a link the first time, can stop sharing one experience
 * (and share it again), and can unlink a computer at once.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  answerLink,
  type LinksList,
  type LinkView,
  linksChanged,
  loadLinks,
  onLinksChange,
  removeLink,
  setSharing,
  titles,
} from '../app/links.ts';
import { ShareStatus, TerminalLine, whenSeen } from './ShareStatus.tsx';
import { Section } from './settings-parts.tsx';

/** How many songs wait to go to a computer. */
const waitingFor = (l: LinkView) => l.creations.reduce((n, c) => n + c.waiting, 0);

export function LinkedMusic() {
  const [list, setList] = useState<LinksList | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  // the experience (its link's id and its own) whose Stop sharing was pressed: it's asked first
  const [stopping, setStopping] = useState<string | null>(null);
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
  return (
    <Section
      label="Linked music"
      className="linked-music"
      hint={`An experience’s music folder on another computer, made here: its songs show in Songs under its title, and Send writes them back into it there. Sharing one more never changes the others, and a song you send while its computer is away waits for it.${list && !list.canApprove ? ' A device allowed in Settings › Agent approves a computer that asks, and can stop sharing or unlink one.' : ''}`}
    >
      <span className="muted">
        To share an experience’s music, open a terminal in its folder, on the computer it’s on, and run this. You
        approve it here the first time; from then on it connects by itself.
      </span>
      <TerminalLine line={`holo link ${location.origin}`} />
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
                      Unlink <b>{l.name}</b>? Your songs stay here.{' '}
                      {l.creations.length > 0 && 'Nothing goes to or from it until it’s linked and approved again. '}
                      {waitingFor(l) > 0 &&
                        `${waitingFor(l) === 1 ? 'The song' : `The ${waitingFor(l)} songs`} waiting to go there won’t be sent.`}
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
                    <div className="hstack linked-head">
                      <span className="vstack grow linked-about">
                        <span>
                          <span className="strong">{l.name}</span>{' '}
                          <span className={l.connected ? 'meta' : 'muted'}>
                            {l.connected ? 'connected' : `offline${l.seen ? `, last here ${whenSeen(l.seen)}` : ''}`}
                          </span>
                        </span>
                        {l.connected && !l.stays && l.creations.length > 0 && (
                          <span className="muted">
                            Connected only while a window is open there. To keep it connected, run the line above there
                            once.
                          </span>
                        )}
                        {(l.plugins !== undefined || l.lastSend || !l.creations.length) && (
                          <span className="muted">
                            {l.plugins !== undefined
                              ? `${l.plugins} installed plugin${l.plugins === 1 ? '' : 's'}, for every studio here`
                              : l.lastSend
                                ? `Last sent: ${l.lastSend.piece} into ${l.lastSend.creation}, ${whenSeen(l.lastSend.at)}`
                                : 'Nothing shared yet'}
                          </span>
                        )}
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
                    {l.creations.map((c) => {
                      const key = `${l.id}/${c.id}`;
                      const shared = c.state === 'connected' || c.state === 'offline';
                      return (
                        <div key={key} className="linked-share">
                          <span className="strong">{c.title}</span>
                          {stopping === key ? (
                            <div className="share-line agent-ask">
                              <span className="share-words grow">
                                Stop sharing {c.title}? Its songs stay here and still play, and what you send waits. You
                                can share it again here any time.
                              </span>
                              <button
                                type="button"
                                className="btn danger"
                                onClick={() => {
                                  setStopping(null);
                                  void act(setSharing(l.id, c.id, false));
                                }}
                              >
                                Stop sharing
                              </button>
                              <button type="button" className="btn ghost" onClick={() => setStopping(null)}>
                                Keep sharing
                              </button>
                            </div>
                          ) : (
                            <ShareStatus
                              share={{ state: c.state, title: c.title, on: l.name, seen: l.seen, waiting: c.waiting }}
                              onShare={list.canApprove ? () => void act(setSharing(l.id, c.id, true)) : null}
                            >
                              {shared && list.canApprove && (
                                <button
                                  type="button"
                                  className="btn ghost"
                                  aria-label={`Stop sharing ${c.title}`}
                                  onClick={() => setStopping(key)}
                                >
                                  Stop sharing
                                </button>
                              )}
                            </ShareStatus>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ),
              )}
            </div>
          )}
        </>
      )}
      {list && error && <span className="agent-error">{error}</span>}
    </Section>
  );
}
