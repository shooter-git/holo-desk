/**
 * Settings › Other devices › Linked music: experiences' music folders on other computers, linked here
 * by `holo link` there. Their songs show in Songs under each one's title; Send writes them back on that
 * computer.
 * Each experience a computer has shared says how it stands (ShareStatus.tsx).
 * A device allowed in Settings › Agent approves a link the first time, can stop sharing one experience
 * (and share it again), and can unlink a computer at once.
 */
import { useCallback, useEffect, useId, useState } from 'react';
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
import { ShareHelp, ShareStatus, TerminalLine, WhatToDo, whenSeen } from './ShareStatus.tsx';
import { InfoButton, Section } from './settings-parts.tsx';

/** How many songs wait to go to a computer. */
const waitingFor = (l: LinkView) => l.creations.reduce((n, c) => n + c.waiting, 0);

/** Connected, but no longer than the window it runs in there. */
const onlyForNow = (l: LinkView) => l.connected && !l.stays && l.creations.length > 0;

/** How a computer stands, in a word or two. */
const computerSays = (l: LinkView): string =>
  [
    !l.connected ? 'offline' : onlyForNow(l) ? 'connected while its window is open' : 'connected',
    l.plugins !== undefined ? `${l.plugins} plugin${l.plugins === 1 ? '' : 's'}` : '',
    !l.creations.length && l.plugins === undefined && l.connected ? 'nothing shared yet' : '',
  ]
    .filter(Boolean)
    .join(' · ');

export function LinkedMusic() {
  const [list, setList] = useState<LinksList | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  // the experience (its link's id and its own) whose Stop sharing was pressed: it's asked first
  const [stopping, setStopping] = useState<string | null>(null);
  // how to share from another computer, and the computer whose details are unfolded
  const [howTo, setHowTo] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const id = useId();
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
  const unfold = (link: string) => setDetails((d) => (d === link ? null : link));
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
                      <span className="grow linked-about">
                        <span className="strong">{l.name}</span> <span className="muted">{computerSays(l)}</span>
                      </span>
                      {!l.connected && l.creations.length > 0 ? (
                        <WhatToDo open={details === l.id} controls={`${id}-${l.id}`} onClick={() => unfold(l.id)} />
                      ) : (
                        (l.lastSend || onlyForNow(l)) && (
                          <InfoButton
                            open={details === l.id}
                            about={l.name}
                            controls={`${id}-${l.id}`}
                            onClick={() => unfold(l.id)}
                          />
                        )
                      )}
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
                    {details === l.id && (
                      <div id={`${id}-${l.id}`} className="linked-details">
                        {!l.connected && l.seen && <span className="muted">Last here {whenSeen(l.seen)}.</span>}
                        {!l.connected && l.creations.length > 0 && (
                          <ShareHelp
                            id={`${id}-${l.id}-help`}
                            share={{ state: 'offline', title: '', on: l.name }}
                            mayShare={list.canApprove}
                          />
                        )}
                        {onlyForNow(l) && (
                          <>
                            <span>
                              To keep it connected when that window closes, run this there once, in any folder:
                            </span>
                            <TerminalLine line={`holo link ${location.origin}`} />
                          </>
                        )}
                        {l.lastSend && (
                          <span className="muted">
                            Last sent: {l.lastSend.piece} into {l.lastSend.creation}, {whenSeen(l.lastSend.at)}.
                          </span>
                        )}
                      </div>
                    )}
                    {l.creations.map((c) => {
                      const key = `${l.id}/${c.id}`;
                      const shared = c.state === 'connected' || c.state === 'offline';
                      return (
                        <div key={key} className="linked-share">
                          {stopping === key ? (
                            <div className="share-line agent-ask">
                              <span className="share-words grow">
                                Stop sharing <b>{c.title}</b>? Its songs stay here, and you can share it again any time.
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
                              listed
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
      <div className="hstack">
        <button
          type="button"
          className="btn"
          aria-expanded={howTo}
          aria-controls={`${id}-share`}
          onClick={() => setHowTo((o) => !o)}
        >
          Share from another computer
        </button>
      </div>
      {howTo && (
        <div id={`${id}-share`} className="share-steps">
          <span>On that computer, open a terminal in the experience’s folder and run:</span>
          <TerminalLine line={`holo link ${location.origin}`} />
          <span className="muted">You approve it here the first time. From then on it connects by itself.</span>
        </div>
      )}
    </Section>
  );
}
