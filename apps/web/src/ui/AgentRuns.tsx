/**
 * In the page's field: the picker, a button with the mark of the company behind the model, its name and the effort the
 * song's conversation runs with, and what's left of the account's usage where it fits, which its border says too (plain from half up, then yellow, then red from a
 * fifth down; an API key has no such share, so it says API and stays plain), and the menu it opens: the
 * harness's models, its efforts, its plan or its API key, the other harnesses that are ready, and "As in
 * Settings". What's picked is the song's own from then on, at once. The words and the rules are the
 * chooser's (ui/agent-chooser.ts), which still opens under a request that failed, to carry it on, and
 * from its command. On a phone the menu is a sheet from the foot of the screen, in the keyboard's place.
 */
import { Check, ChevronDown } from 'lucide-react';
import { type CSSProperties, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Auth, conversation, serverNow, setChoice, useAgent } from '../app/agent.ts';
import { byDefault, MODEL, useHarnessesKnown } from './AgentChooser.tsx';
import {
  choiceOf,
  findModels,
  leftBeside,
  modelListed,
  type Offer,
  offers,
  runsLine,
  runsNow,
  runsPick,
  toPick,
} from './agent-chooser.ts';
import { type Company, CompanyMark, companyOf } from './CompanyMark.tsx';
import { takesKey } from './harness-keys.ts';
import { choices, effortsFor, runsWith, shown } from './harness-row.ts';
import { swallowClick } from './menu.tsx';
import { useSwipeToClose } from './page-swipe.ts';

/**
 * What's left, as the picker says it beside its model and effort: in full, or its figure alone, or not (its
 * border says it still): the first of these that leaves the model's name whole.
 */
const SAYS = ['usage', 'usage-short', ''];

/** Say as much as the picker has room for: measured as its words or its width change (data-says, styles/app.css). */
function useSaysWhatFits(ref: RefObject<HTMLButtonElement | null>, words: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured afresh as the words change, read from the page
  useLayoutEffect(() => {
    const el = ref.current;
    const model = el?.querySelector<HTMLElement>('.runs-model');
    if (!el || !model) return;
    const fit = () => {
      for (const says of SAYS) {
        el.dataset.says = says;
        if (model.scrollWidth <= model.clientWidth && el.scrollWidth <= el.clientWidth) return;
      }
    };
    fit();
    // (its width is the row's to give, never its words': what it says can't change it)
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    document.fonts?.addEventListener('loadingdone', fit);
    return () => {
      watch.disconnect();
      document.fonts?.removeEventListener('loadingdone', fit);
    };
  }, [words]);
}

/** The picker. Nothing until the host has said what it runs with; not while a request works, when nothing of it can change. */
export function RunsPicker({
  project,
  busy,
  open,
  onPress,
  ref,
}: {
  project: string;
  busy: boolean;
  open: boolean;
  onPress: () => void;
  ref: RefObject<HTMLButtonElement | null>;
}) {
  const a = useAgent((s) => s);
  useHarnessesKnown();
  const runs = runsNow(a, project);
  const p =
    runs && runsPick(runs, { now: serverNow() }, conversation(a, project).at(-1) ?? null, a.settings?.usage?.keys);
  useSaysWhatFits(ref, p ? [p.label, p.usage?.text, p.stop].join('|') : '');
  if (!runs || !p) return null;
  return (
    <button
      ref={ref}
      type="button"
      className="runs-pick"
      data-tone={p.tone}
      title={p.title}
      aria-label={`What this song’s conversation runs with: ${p.title}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={busy}
      onClick={onPress}
    >
      <CompanyMark company={companyOf(runs.id, `${runs.model} ${p.short}`)} />
      {/* (short of room even so, the model's name gives way: its effort, and API, stay whole) */}
      <span className="runs-model">{p.short}</span>
      <span className="runs-rest">{p.label.slice(p.short.length)}</span>
      {p.usage && (
        <span className="runs-usage" data-left={p.usage.level ?? undefined}>
          <span className="long">{p.usage.text}</span>
          <span className="short">{p.usage.short}</span>
        </span>
      )}
      {p.stop && <span className="runs-stop">{p.stop}</span>}
      <ChevronDown aria-hidden="true" />
    </button>
  );
}

const PRESSED = 'button:not(:disabled), input';

/** The menu, over the field (`sheet`: a phone's, from the foot of the screen). */
export function RunsMenu({
  project,
  sheet,
  onClose,
}: {
  project: string;
  sheet: boolean;
  /** `back`: the keyboard goes back to the picker (not when a press elsewhere closed it). */
  onClose: (back: boolean) => void;
}) {
  const a = useAgent((s) => s);
  const c = { now: serverNow() };
  const spend = a.settings?.usage?.keys;
  const root = useRef<HTMLDivElement>(null);
  // what was just picked, until the host has it: shown at once, and kept here while something's still
  // to choose (a harness with no defaults)
  const [draft, setDraft] = useState<Offer | null>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const sending = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);

  const o = offers(a, project, null, c);
  const runs = runsNow(a, project);
  const ready = runs ? o.ready.find((r) => r.h.id === runs.id) : undefined;
  const now: Offer | null =
    ready && runs ? { ...ready, model: runs.model, effort: runs.effort, auth: runs.auth } : null;
  const pick = draft ?? now;
  const missing = pick ? toPick(pick) : null;
  const line = runs
    ? runsLine(
        draft
          ? { ...runs, id: draft.h.id, info: draft.h, model: draft.model, effort: draft.effort, auth: draft.auth }
          : runs,
        c,
        draft ? null : (conversation(a, project).at(-1) ?? null),
        spend,
      )
    : null;

  const close = useRef(onClose);
  close.current = onClose;
  // (a phone's sheet: swiped down, as the page is)
  useSwipeToClose(root, root, 'down', { on: sheet, close: () => close.current(false) });
  useLayoutEffect(() => {
    const el = root.current;
    const start =
      el?.querySelector<HTMLElement>('[aria-checked="true"]') ?? el?.querySelector<HTMLElement>('.runs-row');
    start?.focus({ preventScroll: true });
    start?.scrollIntoView({ block: 'nearest' });
  }, []);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      // a press outside closes it and goes no further, as the studio's menus' does
      e.preventDefault();
      e.stopPropagation();
      swallowClick();
      close.current(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // (the page stays open)
        e.preventDefault();
        e.stopPropagation();
        close.current(true);
        return;
      }
      if (!root.current?.contains(document.activeElement)) return;
      const all = [...root.current.querySelectorAll<HTMLElement>(PRESSED)];
      const i = all.indexOf(document.activeElement as HTMLElement);
      const typing = document.activeElement instanceof HTMLInputElement;
      const by =
        e.key === 'ArrowDown' || (e.key === 'ArrowRight' && !typing)
          ? 1
          : e.key === 'ArrowUp' || (e.key === 'ArrowLeft' && !typing)
            ? -1
            : e.key === 'Tab'
              ? e.shiftKey
                ? -1
                : 1
              : 0;
      if (!by) return;
      e.preventDefault();
      e.stopPropagation();
      all[(i + by + all.length) % all.length]?.focus();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, []);

  /** Sent in the order picked, one at a time; the last one's answer puts the draft away. */
  const send = (picked: Offer | 'settings') => {
    const mine = ++latest.current;
    setError('');
    sending.current = sending.current
      .then(() => setChoice(project, choiceOf(picked)))
      .then(
        () => undefined,
        (err: unknown) => {
          if (mine === latest.current) setError((err as Error).message);
        },
      )
      .then(() => {
        if (mine === latest.current) setDraft(null);
      });
  };
  const choose = (next: Offer) => {
    setFind('');
    setDraft(next);
    if (!toPick(next)) send(next);
  };

  const h = pick?.h;
  const efforts = h && pick ? effortsFor(h, pick.model) : undefined;
  // the effort it runs at: the one chosen, or its model's own default. Choosing that default follows it
  const standard = h && pick ? runsWith(h, pick.model, '').effort : null;
  const levels = efforts && h && !standard && !h.mustChoose ? ['', ...efforts] : (efforts ?? []);
  const effort = pick ? pick.effort || standard || '' : '';
  // (whose each model is, where the harness runs more than one company's)
  // (a harness with more than a few models has a field to find one by its name)
  const all = h?.models?.length
    ? choices(h.models, pick?.model ?? '', h.aliases).map((m) => ({ ...m, label: modelListed(h, m) }))
    : [];
  const many = all.length > 12;
  const found = many ? findModels(all, find) : all;
  const mixed = new Set(h?.models?.map((m) => companyOf(h.id, m))).size > 1;
  const both = pick && takesKey(pick.h) && pick.h.key ? pick : null;
  // (why the one it runs with can't is said at the head)
  const notes = o.notes.filter((n) => pick || !runs?.info || !n.startsWith(`${runs.info.name} `));
  const others = o.ready.filter((r) => r.h.id !== (pick?.h.id ?? runs?.id));

  const menu = (
    <div
      ref={root}
      className={`runs-menu${sheet ? ' sheet' : ''}`}
      role="dialog"
      aria-label="What this song’s conversation runs with"
    >
      {/* (it stays as the rest scrolls: a sheet's Done is always in reach) */}
      {sheet && <span className="talk-grip" aria-hidden="true" />}
      <div className="runs-head">
        <span>{h?.name ?? runs?.info?.name ?? 'The agent'}</span>
        {line?.usage && <span className={line.usage.warn ? 'warn' : undefined}>{line.usage.text}</span>}
        {sheet && (
          <button type="button" className="btn ghost runs-done" onClick={() => close.current(false)}>
            Done
          </button>
        )}
      </div>
      <div className="runs-body">
        {pick && h && (
          <>
            {many && (
              <input
                type="search"
                className="input runs-typed"
                aria-label="Find a model"
                placeholder={`Find one of ${all.length} models`}
                value={find}
                autoComplete="off"
                onChange={(e) => setFind(e.target.value)}
              />
            )}
            {many && !found.length && <div className="runs-note">No model by that name</div>}
            {h.models?.length ? (
              <div className="runs-models" role="radiogroup" aria-label="Model">
                {!h.mustChoose && !find && (
                  <Row
                    on={pick.model === ''}
                    label={byDefault(h.defaultModel, `${h.name}’s default`)}
                    onClick={() => choose({ ...pick, model: '', effort: keepsEffort(h, '', pick.effort) })}
                  />
                )}
                {found.map((m) => (
                  <Row
                    key={m.value}
                    on={pick.model === m.value}
                    mark={mixed ? companyOf(h.id, m.value) : undefined}
                    label={m.label}
                    // an effort the new model doesn't take goes with the old one
                    onClick={() => choose({ ...pick, model: m.value, effort: keepsEffort(h, m.value, pick.effort) })}
                  />
                ))}
              </div>
            ) : (
              <TypedModel key={h.id} offer={pick} onModel={(model) => choose({ ...pick, model })} onError={setError} />
            )}
            {!!efforts?.length && (
              <>
                <div className="runs-title">Effort</div>
                <div
                  className="seg runs-seg"
                  role="radiogroup"
                  aria-label="Effort"
                  data-many={levels.length > 5 || undefined}
                  style={{ '--across': Math.ceil(levels.length / 2) } as CSSProperties}
                >
                  {levels.map((e) => (
                    // biome-ignore lint/a11y/useSemanticElements: the studio's own segmented buttons, not a form's radios
                    <button
                      key={e}
                      type="button"
                      role="radio"
                      aria-checked={effort === e}
                      className={`btn${effort === e ? ' on' : ''}`}
                      title={e && e === standard ? `${shown(e)}: this model’s default` : undefined}
                      onClick={() => choose({ ...pick, effort: e === standard ? '' : e })}
                    >
                      {e ? shown(e) : 'Default'}
                    </button>
                  ))}
                </div>
              </>
            )}
            {both && (
              <>
                <div className="runs-title">Pay with</div>
                <div className="seg runs-seg" role="radiogroup" aria-label="Pay with">
                  {(['plan', 'key'] as Auth[]).map((auth) => (
                    // biome-ignore lint/a11y/useSemanticElements: as the efforts
                    <button
                      key={auth}
                      type="button"
                      role="radio"
                      aria-checked={both.auth === auth}
                      className={`btn${both.auth === auth ? ' on' : ''}`}
                      disabled={!both.can[auth]}
                      onClick={() => choose({ ...both, auth })}
                    >
                      {auth === 'key' ? 'API key' : 'Plan'}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {missing && <div className="runs-note">{missing}</div>}
        {error && (
          <div className="runs-note warn" role="alert">
            {error}
          </div>
        )}
        {others.length > 0 && (
          <>
            <div className="runs-sep" />
            <div className="runs-title">Switch to</div>
            {others.map((r) => (
              <Row
                key={r.h.id}
                mark={companyOf(r.h.id, '')}
                label={r.h.name}
                hint={leftBeside(r, c)}
                onClick={() => choose(r)}
              />
            ))}
          </>
        )}
        {notes.length > 0 && <div className="runs-note">{notes.join('. ')}.</div>}
        {o.settings && (
          <>
            <div className="runs-sep" />
            <Row
              on={!o.own && !draft}
              label="As in Settings"
              hint={o.settings.text}
              onClick={() => {
                setDraft(null);
                send('settings');
              }}
            />
          </>
        )}
      </div>
    </div>
  );
  if (!sheet) return menu;
  return (
    <>
      <div className="runs-scrim" />
      {menu}
    </>
  );
}

/** The effort kept as the model changes, where the new one takes it. */
const keepsEffort = (h: Offer['h'], model: string, effort: string) =>
  !effort || effortsFor(h, model)?.includes(effort) ? effort : '';

/** A row of the menu: `on` given, one of a choice (ticked); else something to switch to. */
function Row({
  on,
  mark,
  label,
  hint,
  onClick,
}: {
  on?: boolean;
  mark?: Company;
  label: string;
  hint?: string | null;
  onClick: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-checked goes with the radio role, set when `on` is given
    <button
      type="button"
      className="runs-row"
      role={on === undefined ? undefined : 'radio'}
      aria-checked={on}
      onClick={onClick}
    >
      {/* (something to switch to has its mark where a choice has its tick) */}
      {on !== undefined && <span className="mark">{on && <Check size={14} aria-hidden="true" />}</span>}
      {mark && <CompanyMark company={mark} />}
      <span className="name">{label}</span>
      {hint && <span className="hint">{hint}</span>}
    </button>
  );
}

/** A harness that lists no models takes a name typed in: Enter, or leaving the field, picks it. */
function TypedModel({
  offer,
  onModel,
  onError,
}: {
  offer: Offer;
  onModel: (model: string) => void;
  onError: (why: string) => void;
}) {
  const { h, model } = offer;
  const [typed, setTyped] = useState(model);
  const take = () => {
    const next = typed.trim();
    if (next === model) return;
    if (next && !MODEL.test(next)) onError('That isn’t a model’s name');
    else onModel(next);
  };
  return (
    <input
      className="input runs-typed"
      aria-label="Model"
      placeholder={h.mustChoose ? 'Type a model’s name' : byDefault(h.defaultModel, `${h.name}’s default`)}
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={take}
      onKeyDown={(e) => e.key === 'Enter' && take()}
    />
  );
}
