/**
 * On the agent's page, under the song's conversation: the requests that wait on the song behind the one
 * that works, in the order they'll start. Each starts by itself when the one before it is done. After
 * one that failed or was stopped they wait for Send, on the first; behind a reply that asks for the
 * user's OK they wait for the answer, or for Send, which passes the question over. Each
 * has a ⋯ menu: a place sooner or later, its words changed (by the device that sent it) or copied, or
 * taken out (any allowed device may move one or take it out).
 */
import { ArrowDown, ArrowUp, Copy, Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type Queued, queued, useAgent } from '../app/agent.ts';
import { closeMenu, type MenuEntry, openMenu } from './menu.tsx';

function Row({
  q,
  project,
  mine,
  send,
  first,
  last,
}: {
  q: Queued;
  project: string;
  mine: boolean;
  send: boolean;
  first: boolean;
  last: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const act = (what: Parameters<typeof queued>[2]) => {
    // (one press at a time: a second Send would find it gone)
    if (busy) return Promise.resolve();
    setBusy(true);
    return queued(project, q.id, what)
      .then(
        () => {
          setText(null);
          setFailed('');
        },
        (err: unknown) => setFailed((err as Error).message),
      )
      .finally(() => setBusy(false));
  };
  // its menu goes as it starts, is taken out or moves (from another device too): what it offered is past
  const open = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: put away as its place changes, and as it goes
  useEffect(
    () => () => {
      if (open.current) closeMenu();
    },
    [first, last],
  );
  const menu = (): MenuEntry[] => [
    // (one alone has nowhere to go)
    ...(first && last
      ? []
      : ([
          {
            label: 'Move up',
            icon: <ArrowUp size={14} />,
            disabled: first,
            onSelect: () => void act({ move: -1 }),
          },
          {
            label: 'Move down',
            icon: <ArrowDown size={14} />,
            disabled: last,
            onSelect: () => void act({ move: 1 }),
          },
          'sep',
        ] satisfies MenuEntry[])),
    ...(mine ? [{ label: 'Edit', icon: <Pencil size={14} />, onSelect: () => setText(q.text) }] : []),
    // (a page served over plain http on the network may not write to the clipboard)
    ...(navigator.clipboard
      ? [
          {
            label: 'Copy',
            icon: <Copy size={14} />,
            onSelect: () => void navigator.clipboard.writeText(q.text).catch(() => undefined),
          },
        ]
      : []),
    'sep',
    { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: () => void act({ remove: true }) },
  ];
  if (text !== null)
    return (
      <div className="talk-queued editing">
        <textarea
          className="input"
          aria-label="The request"
          value={text}
          rows={2}
          maxLength={4000}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="btns">
          <button type="button" className="btn ghost" onClick={() => setText(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !text.trim()}
            onClick={() => void act({ text: text.trim() })}
          >
            Save
          </button>
        </div>
        {failed && (
          <div className="talk-queue-note" role="alert">
            {failed}
          </div>
        )}
      </div>
    );
  return (
    <div className="talk-queued">
      <span className="grow you">{q.text}</span>
      {send && (
        <button type="button" className="btn small primary" disabled={busy} onClick={() => void act({ send: true })}>
          Send
        </button>
      )}
      <button
        type="button"
        className="btn icon ghost"
        title="More"
        aria-label={`More for “${q.text.slice(0, 40)}”`}
        aria-haspopup="menu"
        disabled={busy}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openMenu(r.left, r.bottom + 4, menu(), () => {
            open.current = false;
          });
          open.current = true;
        }}
      >
        <Ellipsis />
      </button>
      {failed && (
        <div className="talk-queue-note" role="alert">
          {failed}
        </div>
      )}
    </div>
  );
}

/** How the page says what waits, over its rows: going on by itself, held, or behind a reply's question. */
export function queueTitle(t: { held: boolean; asks: boolean }): string {
  if (t.asks) return 'Waiting for your answer above: or Send, to go on without it';
  return t.held ? 'Waiting: Send lets them go on' : 'Then';
}

/** `folded`: only how many wait, in a line (a phone on its side, typing: there's no room for the rows). */
export function Queue({ project, folded = false }: { project: string; folded?: boolean }) {
  const thread = useAgent((a) => (a.thread?.project === project ? a.thread : null));
  const me = useAgent((a) => a.me);
  if (!thread?.queue.length) return null;
  if (folded)
    return (
      <div className="talk-queue folded">
        <div className="talk-queue-title">
          {thread.queue.length === 1 ? '1 request waits its turn' : `${thread.queue.length} requests wait their turn`}
        </div>
      </div>
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of the page's own rows, not a form's fieldset
    <div className="talk-queue" role="group" aria-label="Requests waiting">
      <div className="talk-queue-title">{queueTitle(thread)}</div>
      {thread.queue.map((q, i) => (
        <Row
          key={q.id}
          q={q}
          project={project}
          mine={q.device === me}
          send={thread.held && i === 0}
          first={i === 0}
          last={i === thread.queue.length - 1}
        />
      ))}
    </div>
  );
}
