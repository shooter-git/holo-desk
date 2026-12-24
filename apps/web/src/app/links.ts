/**
 * Linked music (Settings › Other devices): experiences' music folders on other computers, linked to this
 * HO[LO] by `holo link` there. Anyone sees the links; only a device allowed in Settings › Agent sees
 * who asks, approves them and unlinks them (its token goes with each call).
 */
import { readToken } from './agent.ts';
import type { ShareState } from './shares.ts';

/** A link as the host lists it: the computer, its creations, whether it's connected, its last Send. */
export interface LinkView {
  id: string;
  name: string;
  added: number;
  seen: number | null;
  connected: boolean;
  /** It connects again by itself when its computer starts again; one that doesn't lasts as long as its window. */
  stays: boolean;
  creations: {
    id: string;
    name: string;
    title: string;
    layout: 'public' | 'private';
    state: ShareState;
    /** Songs waiting to be sent into it. */
    waiting: number;
  }[];
  lastSend: { piece: string; creation: string; at: number; commit: string | null } | null;
  /** A plugin host (HO[LO] Engine --serve), connected: how many installed plugins it offers. */
  plugins?: number;
}

/** An experience whose computer was unlinked, and which it was. */
export interface PastShare {
  id: string;
  title: string;
  computer: string;
}

export interface LinksList {
  links: LinkView[];
  past: PastShare[];
  /** Links asking (to an allowed device only): the computer, the code it shows, its creations' titles. */
  requests?: { id: string; name: string; code: string; created: number; creations: string[] }[];
  /** This device may approve and unlink. */
  canApprove: boolean;
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string): Promise<T> {
  const token = readToken();
  const res = await fetch(path, {
    method,
    headers: {
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The host answered ${res.status}`);
  return data;
}

export const loadLinks = () => call<LinksList>('GET', '/api/links');

export async function answerLink(id: string, approve: boolean): Promise<void> {
  await call('POST', `/api/links/requests/${encodeURIComponent(id)}/${approve ? 'approve' : 'deny'}`);
  linksChanged();
}

export async function removeLink(id: string): Promise<void> {
  await call('DELETE', `/api/links/${encodeURIComponent(id)}`);
  linksChanged();
}

/** One experience's sharing stopped, or started again: the others its computer shares stay as they are. */
export async function setSharing(link: string, creation: string, on: boolean): Promise<void> {
  await call(
    'POST',
    `/api/links/${encodeURIComponent(link)}/creations/${encodeURIComponent(creation)}/${on ? 'share' : 'stop'}`,
  );
  linksChanged();
}

const listeners = new Set<() => void>();

/** Told when the links or their requests change (the host says so, or this device changed them). */
export function onLinksChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function linksChanged(): void {
  for (const fn of listeners) fn();
}

/** "Harbour", "Harbour and Reef", "Harbour, Reef and Tide". */
export function titles(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}
