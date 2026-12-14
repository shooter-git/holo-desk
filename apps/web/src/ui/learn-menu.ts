/** MIDI learn in a control's menu (a right-click, or a finger held): learn a controller for it, or forget it. */
import { midiMessageWords } from '@holo/session';
import { forget, type LearnTarget, learn, mappingOf } from '../app/midi-learn.ts';
import { store } from '../app/store.ts';
import { type MenuEntry, openMenu } from './menu.tsx';

export function learnEntries(t: LearnTarget): MenuEntry[] {
  const has = mappingOf(store.get().project, t);
  return [
    {
      label: 'Learn MIDI control',
      ...(has ? { hint: midiMessageWords({ ...has, port: '*' }) } : {}),
      onSelect: () => learn(t),
    },
    { label: 'Forget MIDI control', disabled: !has, onSelect: () => forget(t) },
  ];
}

/** A control's own menu: MIDI learn's, after anything it has besides. */
export function openLearnMenu(x: number, y: number, t: LearnTarget, before: MenuEntry[] = []): void {
  openMenu(x, y, before.length ? [...before, 'sep', ...learnEntries(t)] : learnEntries(t));
}
