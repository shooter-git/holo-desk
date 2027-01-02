/**
 * Settings › Agent: Off or On, and, once this device is allowed, Claude Code, Codex, Cursor and
 * Antigravity as the host has them (a line each: the one the agent runs with picked, and what each has
 * left of its account's limits; opened, its version, sign-in, update and usage), its model and effort, what it asks first and never does, whether this device is told of
 * a reply outside HO[LO], and the devices allowed to use it. Off is the default, and then this section
 * is all there is of it.
 *
 * Turning it on from a device that isn't allowed yet: the first device pairs with a code from the host
 * (`pnpm holo pair` prints one any time, with a link that opens this filled in; a keyed runner prints
 * one too); a later one asks to join, and a device that's allowed approves it. With no allowed device
 * at hand, a later one can pair with a code too.
 */

import { pairCommand } from '@holo/host/words';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  AgentError,
  addKey,
  answerRequest,
  askToJoin,
  type HarnessEvent,
  type HarnessInfo,
  harnessAction,
  isOn,
  type KeySpend,
  loadDevices,
  loadSettings,
  loadThread,
  lookAtHarnesses,
  lookForHarnesses,
  pair,
  pollJoin,
  refreshAgent,
  removeDevice,
  removeKey,
  runnerProblem,
  type AgentSettings as Settings,
  sendLoginCode,
  setChoice,
  setSettings,
  setUses,
  startPairing,
  type UsageSum,
  useAgent,
} from '../app/agent.ts';
import { IDLE_MS } from '../app/api.ts';
import { device } from '../app/live.ts';
import {
  getPush,
  type NotifyMode,
  notifySupport,
  type PushView,
  subscribe,
  supportFacts,
  supportHint,
  unsubscribe,
} from '../app/notify.ts';
import { takePairCode } from '../app/pair-link.ts';
import { useApp } from '../app/store.ts';
import { useInstall } from '../app/version.ts';
import { ownChoiceText, runsNow } from './agent-chooser.ts';
import { HarnessUsage, UsageBrief, useMinute } from './HarnessUsage.tsx';
import { aKey, canAddKeyHere, KEY_PROVIDERS, keySpendText, takesKey, type Uses, usesOf } from './harness-keys.ts';
import {
  choices,
  defaultLabel,
  effortsFor,
  harnessRow,
  installQuestion,
  inUse,
  rowStates,
  runsWith,
  runsWithText,
  toChoose,
} from './harness-row.ts';
import { brief, usageView } from './harness-usage.ts';
import { Explained, PageLabel } from './settings-parts.tsx';
import { VoiceSettings } from './VoiceSettings.tsx';

/**
 * Where turning it on has got to, on a device not allowed yet. `code`: a code from the host is asked for
 * (with the request to join it took the place of, withdrawn once paired; `prefill`, a pairing link's).
 * Only `code` and `asking` are on their way: the others light Off.
 */
type Step =
  | { kind: 'idle' }
  | { kind: 'code'; request?: string; prefill?: string }
  | { kind: 'asking'; id: string; secret: string; code: string }
  | { kind: 'off' }
  | { kind: 'denied' }
  | { kind: 'lapsed' }
  | { kind: 'lost' };

const message = (err: unknown) =>
  (err as Error)?.name === 'AbortError'
    ? 'HO[LO]’s host didn’t answer in time: try again (a device whose storage is full can be slow to reach it)'
    : err instanceof Error
      ? err.message
      : String(err);

/** The model and effort names the harnesses take (sent as `--opt=value`, so nothing that reads as more). */
const MODEL = /^[A-Za-z0-9][\w.:\-[\]=]{0,79}$/;

export function AgentSettings() {
  const on = useAgent(isOn);
  const allowed = useAgent((a) => !!a.info?.allowed);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshAgent().then((info) => {
      // opened by a pairing link: its code, ready to pair (a device allowed already has no use for it)
      const code = takePairCode();
      if (code && info && !info.allowed) setStep({ kind: 'code', prefill: code });
    });
  }, []);
  // once on for this device: its settings and devices (the devices list keeps up by itself after)
  useEffect(() => {
    if (!on) return;
    setStep({ kind: 'idle' });
    setError('');
    void loadSettings().catch((err) => setError(message(err)));
    void loadDevices().catch(() => undefined);
  }, [on]);

  // asking to join: the request is looked at 2 s after each answer, until it's answered or lapses
  useEffect(() => {
    if (step.kind !== 'asking') return;
    let timer = 0;
    let stopped = false;
    const look = () => {
      timer = window.setTimeout(async () => {
        try {
          const state = await pollJoin(step.id, step.secret);
          if (stopped) return;
          if (state !== 'pending') {
            setStep(state === 'approved' ? { kind: 'idle' } : { kind: state });
            return;
          }
        } catch {
          // the host is away for a moment (or didn't say yet that this device is in): asked again
        }
        if (!stopped) look();
      }, 2000);
    };
    look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [step]);

  const doing = async (work: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const starting = step.kind === 'code' || step.kind === 'asking';
  const turnOn = () => {
    if (on || starting) return;
    void doing(async () => {
      const info = await refreshAgent(IDLE_MS);
      if (!info) throw new Error('Can’t reach HO[LO]’s host');
      if (info.allowed) await setSettings({ enabled: true });
      else if (info.pairing) {
        // a keyed runner prints a code (one that still works is kept); without one, holo pair does
        await startPairing();
        setStep({ kind: 'code' });
      } else if (info.enabled) {
        const r = await askToJoin(device());
        setStep({ kind: 'asking', ...r });
      } else setStep({ kind: 'off' });
    });
  };

  const turnOff = () => {
    if (allowed) void doing(() => setSettings({ enabled: false }));
    else {
      setStep({ kind: 'idle' });
      setError('');
    }
  };

  return (
    <section className="vstack agent-settings">
      <PageLabel>Agent</PageLabel>
      <div className="hstack" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="seg">
          <button type="button" className={`btn${!on && !starting ? ' on' : ''}`} disabled={busy} onClick={turnOff}>
            Off
          </button>
          <button type="button" className={`btn${on || starting ? ' on' : ''}`} disabled={busy} onClick={turnOn}>
            On
          </button>
        </div>
        {!on && !starting && <span className="muted">Off: no agent, and nothing in HO[LO] mentions one.</span>}
      </div>
      {!on && <Joining step={step} setStep={setStep} doing={doing} busy={busy} />}
      {error && (
        <div className="agent-error" role="alert">
          {error}
        </div>
      )}
      {on && <Allowed />}
    </section>
  );
}

/**
 * Turning it on from a device not allowed yet: a code from the host, or asking an allowed device. With
 * no allowed device at hand (waiting, lapsed, or the agent off), a code is offered quietly too.
 */
function Joining({
  step,
  setStep,
  doing,
  busy,
}: {
  step: Step;
  setStep: (s: Step) => void;
  doing: (work: () => Promise<void>) => Promise<void>;
  busy: boolean;
}) {
  const [code, setCode] = useState('');
  const keyed = useAgent((a) => !!a.info?.runner.keyed);
  const install = useInstall();
  const prefill = step.kind === 'code' ? step.prefill : undefined;
  useEffect(() => {
    if (prefill) setCode(prefill);
  }, [prefill]);
  const codeLink = (request?: string) => (
    <div className="hstack agent-alt">
      <span className="muted">No allowed device at hand?</span>
      <button
        type="button"
        className="btn ghost"
        disabled={busy}
        onClick={() =>
          void doing(async () => {
            await startPairing();
            setCode('');
            setStep(request ? { kind: 'code', request } : { kind: 'code' });
          })
        }
      >
        Use a pairing code
      </button>
    </div>
  );
  if (step.kind === 'code') {
    const send = () =>
      void doing(async () => {
        await pair(code, device());
        // paired instead: the request to join goes from the allowed devices' lists
        if (step.request) await answerRequest(step.request, false).catch(() => undefined);
      });
    return (
      <div className="agent-join">
        <label htmlFor="agent-code">
          {prefill ? 'The code from the pairing link: press Pair' : 'Enter the pairing code from the host'}
        </label>
        <div className="hstack">
          <input
            id="agent-code"
            className="input agent-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && code.length === 6 && !busy) send();
            }}
          />
          <button type="button" className="btn primary" disabled={busy || code.length !== 6} onClick={send}>
            Pair
          </button>
          {keyed && (
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() =>
                void doing(async () => {
                  setCode('');
                  await startPairing(true);
                })
              }
            >
              New code
            </button>
          )}
        </div>
        <span className="muted">
          {prefill ? 'If it has expired: on' : 'On'} the computer HO[LO] runs on, run{' '}
          <span className="mono">{pairCommand(install)}</span>: it prints a code, and a link (with a QR code) that fills
          it in here.{keyed && !prefill ? ' The runner there printed one just now too.' : ''} A code works once, for 10
          minutes.
        </span>
      </div>
    );
  }
  if (step.kind === 'asking') {
    return (
      <div className="agent-join" aria-live="polite">
        <span>
          Waiting for a device that’s allowed to approve this one, in its Settings › Agent. Both show the code{' '}
          <b className="mono agent-pair">{step.code}</b>
        </span>
        <div>
          <button type="button" className="btn ghost" onClick={() => setStep({ kind: 'idle' })}>
            Cancel
          </button>
        </div>
        {codeLink(step.id)}
      </div>
    );
  }
  if (step.kind === 'denied') return <div className="agent-join muted">That device said no.</div>;
  const why =
    step.kind === 'off'
      ? 'The agent is off: turn it on from a device that’s allowed to use it.'
      : step.kind === 'lapsed'
        ? 'The request lapsed: turn it on to ask again.'
        : step.kind === 'lost'
          ? 'It was approved, but the answer didn’t reach this device: turn it on to ask again.'
          : null;
  if (!why) return null;
  return (
    <div className="agent-join">
      <span className="muted">{why}</span>
      {codeLink()}
    </div>
  );
}

/** The agent on, for this device: how it runs, what it may do, and who may use it. */
function Allowed() {
  const settings = useAgent((a) => a.settings);
  const runner = useAgent((a) => a.info?.runner);
  // opened: a runner that looked at its harnesses an hour ago or more looks again, quietly (new
  // versions' models and efforts); what's known shows meanwhile, and the new list comes by itself
  useEffect(() => {
    void lookAtHarnesses().catch(() => undefined);
  }, []);
  if (!settings) return <div className="muted">Reading the agent’s settings…</div>;
  const listed = settings.harnesses;
  const current = inUse(listed, settings.harness);
  // harnesses a runner listed before it went (or one that can't take the agent's jobs connected)
  const problem = listed.length ? runnerProblem(runner) : null;
  return (
    <>
      {problem && (
        <div className="agent-error" role="status">
          {problem}
        </div>
      )}
      <div className="agent-harness-head">
        <span className="label">Harness</span>
        {(listed.length > 0 || runner?.keyed) && <LookAgain />}
      </div>
      <SongChoice />
      {settings.envKeys?.length ? (
        <span className="muted agent-envkeys">
          {settings.envKeys.join(', ')} {settings.envKeys.length === 1 ? 'is' : 'are'} set where HO[LO] runs, and not
          used: a harness runs on its own sign-in, or on an API key added here.
        </span>
      ) : null}
      {listed.length ? (
        <Harnesses
          listed={listed}
          current={current}
          model={settings.model}
          effort={settings.effort}
          usage={settings.usage}
          auths={settings.auths}
        />
      ) : (
        <span className="muted">
          {runner?.keyed ? 'The runner hasn’t said yet which harnesses the host has.' : runnerProblem(runner)}
        </span>
      )}
      <div className="agent-grid">
        {current && (
          <HarnessRows
            harness={current}
            model={settings.model}
            effort={settings.effort}
            onKey={usesOf(current, settings.auths)?.auth === 'key'}
          />
        )}
        <span className="agent-key">Mixing playbook</span>
        <Playbook on={settings.playbook === true} />
        <span className="agent-key">Asks first</span>
        <span>
          Before installing a pack, sending the song to its creation, or using the screen, the camera or the microphone
        </span>
        <span className="agent-key">Never</span>
        <span>HO[LO] Desk’s code, holo-packs, or any other file on this computer</span>
        <span className="agent-key">Tell me outside HO[LO]</span>
        <Notices />
        <span className="agent-key">Devices</span>
        <Devices />
      </div>
      <VoiceSettings />
      <p className="muted agent-foot">
        Runs on this computer as you, with your own sign-in or an API key added here. A key stays on that computer.
        Everything the agent changes in a song can be undone.
      </p>
    </>
  );
}

/** Whether the agent works through a mix or a master by the Mixing playbook: off unless turned on. */
function Playbook({ on }: { on: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = (playbook: boolean) => {
    if (busy || playbook === on) return;
    setError('');
    setBusy(true);
    setSettings({ playbook })
      .catch((err: unknown) => setError(message(err)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="vstack agent-playbook">
      <Explained
        about="the Mixing playbook"
        hint="When you ask for a mix or a master, the agent checks the whole song for faults before and after (distortion, phasing, phrases cut short, bounces that don’t match what you hear), and works from the parts up. The style stays yours: your words, your reference, the song as it is. Takes longer and uses more of your plan. From the next request on."
      >
        <div className="seg">
          <button
            type="button"
            className={`btn${on ? '' : ' on'}`}
            aria-pressed={!on}
            disabled={busy}
            onClick={() => choose(false)}
          >
            Off
          </button>
          <button
            type="button"
            className={`btn${on ? ' on' : ''}`}
            aria-pressed={on}
            disabled={busy}
            onClick={() => choose(true)}
          >
            On
          </button>
        </div>
      </Explained>
      {error && (
        <span className="agent-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * The open song's own choice, when it has one (made in its conversation's chooser): what its requests run
 * with instead of what's picked here, which is for the songs without one, and a press to follow these
 * settings again (the chooser's "As in Settings"). Its conversation is read if the bar hasn't yet.
 */
function SongChoice() {
  const song = useApp((s) => s.project);
  const a = useAgent((s) => s);
  const id = song?.id ?? null;
  const read = a.thread?.project === id;
  useEffect(() => {
    if (id && !read) void loadThread(id, false);
  }, [id, read]);
  const [error, setError] = useState('');
  const what = ownChoiceText(runsNow(a, id));
  if (!song || !id || !what) return null;
  return (
    <div className="agent-song-choice" role="note">
      <span className="grow">
        <b>{song.title || 'This song'}</b> runs with its own choice: <span className="strong">{what}</span>. What’s
        picked here is for the songs without one.
      </span>
      <button
        type="button"
        className="btn small"
        onClick={() =>
          void setChoice(id, null).then(
            () => setError(''),
            (err: unknown) => setError(err instanceof AgentError ? err.message : String(err)),
          )
        }
      >
        Follow these settings
      </button>
      {error && (
        <span className="agent-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Ask the runner to look for the harnesses again (one installed in a terminal, say): a ring turns until it has. */
function LookAgain() {
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState('');
  const look = () => {
    // (not disabled meanwhile: it would lose the keyboard's place)
    if (looking) return;
    setError('');
    setLooking(true);
    void lookForHarnesses()
      .catch((err: unknown) => setError(message(err)))
      .finally(() => setLooking(false));
  };
  return (
    <span className="agent-look-end">
      {error && (
        <span className="agent-error" role="alert">
          {error}
        </span>
      )}
      <button type="button" className="btn ghost agent-look" aria-busy={looking} aria-disabled={looking} onClick={look}>
        {looking && <span className="ring" aria-hidden="true" />}
        {looking ? 'Looking…' : 'Look again'}
      </button>
    </span>
  );
}

/** What the requests of the last days used, every harness's (the settings' `usage`), and on keys this month. */
type Usage = Settings['usage'] | { days: number; rows: readonly UsageSum[] } | undefined;

/**
 * Claude Code, Codex, Cursor and Antigravity, a line each, installed or not, to pick one from: the one
 * the agent runs with is picked, and says so. A line ends with what matters of its harness (what its
 * account has left, or what it lacks) and opens for the rest (HarnessRow).
 */
function Harnesses({
  listed,
  current,
  model,
  effort,
  usage,
  auths,
}: {
  listed: HarnessInfo[];
  current: HarnessInfo | null;
  model: string;
  effort: string;
  usage: Usage;
  auths: Settings['auths'];
}) {
  // the model a request runs with now: its limits lead, where a harness has them by groups of models
  const runs = current ? runsWith(current, model, effort).model : null;
  return (
    <div className="agent-harnesses" role="radiogroup" aria-label="Harness">
      {listed.map((h) => (
        <HarnessRow
          key={h.id}
          harness={h}
          current={h === current}
          chosen={h === current ? model : null}
          runs={h === current ? runs : null}
          usage={usage}
          auths={auths}
        />
      ))}
    </div>
  );
}

/**
 * A harness, plainly (harness-row.ts). Its line: what picks it (the one in use is picked, and says "In
 * use"), its name, then at its end the one thing that matters while it's folded (harness-usage.ts,
 * `brief`: the limit that counts, its plan, or that it's signed out or not installed) and what can be
 * done about it (Install, Sign in, Update), and what opens it. Every one starts folded. Opened: its
 * version, sign-in and update in a line, and its usage in full (HarnessUsage). Install and Update ask
 * first. A question, a sign-in, an update or an install under way, and why one can't be used yet, show
 * under the line whether it's opened or not.
 */
function HarnessRow({
  harness: h,
  current,
  chosen,
  runs,
  usage,
  auths,
}: {
  harness: HarnessInfo;
  current: boolean;
  chosen: string | null;
  runs: string | null;
  usage: Usage;
  auths: Settings['auths'];
}) {
  const event = useAgent((a) => a.harness[h.id]);
  const now = useMinute();
  const [asking, setConfirm] = useState<null | 'update' | 'install'>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  // folded until it's opened
  const [asked, setAsked] = useState(false);
  const v = harnessRow(h, event, current);
  // what Update can install now; its question goes with it (one found not to work while it was asked)
  const newer = v.update && v.update !== 'up-to-date' && !v.update.held ? v.update : null;
  const confirm = asking === 'update' && !newer ? null : asking;
  const u = usageView(h, { now, current, chosen, runs, ...(usage ? { usage } : {}) });
  const open = h.found && asked;
  const uses = usesOf(h, auths);
  const spend = usage && 'keys' in usage ? usage.keys : undefined;
  const short = open ? null : brief(v, u, uses?.auth === 'key' ? { spent: keySpendText(h, spend).short } : null);
  const act = (action: 'login' | 'update' | 'install') => {
    setError('');
    void harnessAction(h.id, action).catch((err: unknown) => setError(message(err)));
  };
  const question = installQuestion(h);
  // another harness takes its own models: theirs start from its default
  const use = () =>
    void setSettings({ harness: h.id, model: '', effort: '' }).catch((err: unknown) => setError(message(err)));
  return (
    <div className={`agent-harness${current ? ' current' : ''}${open ? ' open' : ''}`}>
      <label className="harness-pick">
        <input
          type="radio"
          className="harness-radio"
          aria-label={`Use ${h.name}`}
          checked={current}
          disabled={!current && (v.use !== 'use' || confirm !== null)}
          onChange={use}
        />
      </label>
      <div className="harness-line">
        <span className="harness-name">{h.name}</span>
        {current && <span className="harness-inuse">In use</span>}
        <span className="harness-end">
          {short && <UsageBrief brief={short} />}
          {v.install && (
            <button
              type="button"
              className="btn"
              disabled={v.install.busy || confirm !== null}
              onClick={() => setConfirm('install')}
            >
              {v.install.busy ? 'Installing…' : 'Install'}
            </button>
          )}
          {v.signIn && v.signIn !== 'signed-in' && (
            <button
              type="button"
              className="btn"
              disabled={v.signIn.busy || confirm !== null}
              onClick={() => act('login')}
            >
              Sign in
            </button>
          )}
          {newer && (
            <button
              type="button"
              className="btn"
              aria-label={`Update ${h.name} to ${newer.latest}`}
              disabled={newer.busy || confirm !== null}
              onClick={() => setConfirm('update')}
            >
              {newer.busy ? 'Updating…' : 'Update'}
            </button>
          )}
        </span>
      </div>
      {h.found ? (
        <button
          type="button"
          className="btn ghost icon harness-more"
          aria-expanded={open}
          aria-label={`${open ? 'Less' : 'More'} of ${h.name}`}
          onClick={() => setAsked(!open)}
        >
          {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button>
      ) : (
        <span />
      )}
      {open && (
        <div className="harness-under harness-states muted">
          {rowStates(v).map((s) => (
            <span
              key={s.key}
              className={s.key === 'version' && v.version ? 'mono' : undefined}
              title={s.key === 'signin' ? h.account : undefined}
            >
              {s.text}
            </span>
          ))}
        </div>
      )}
      {v.note && <span className="harness-under muted">{v.note}</span>}
      {confirm === 'install' && (
        <div
          className="harness-under harness-ask hstack agent-confirm"
          role="alertdialog"
          aria-label={`Install ${h.name}?`}
        >
          <span className="grow">
            {question.text} (<code className="mono agent-command">{question.command}</code>).
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setConfirm(null);
              act('install');
            }}
          >
            Install
          </button>
          <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
            Not now
          </button>
        </div>
      )}
      {confirm === 'update' && newer && (
        <div
          className="harness-under harness-ask hstack agent-confirm"
          role="alertdialog"
          aria-label={`Update ${h.name}?`}
        >
          <span className="grow">
            This updates the {h.name} your terminal uses too, to {newer.latest}.
            {newer.untried && ' It’s new: HO[LO] hasn’t been tried with it yet.'}
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setConfirm(null);
              act('update');
            }}
          >
            Update
          </button>
          <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
            Not now
          </button>
        </div>
      )}
      {v.progress?.line && <span className="harness-under muted">{v.progress.line}</span>}
      {v.progress?.error && <span className="harness-under agent-error">{v.progress.error}</span>}
      {error && <span className="harness-under agent-error">{error}</span>}
      {v.signin && (
        <div className="harness-under harness-ask vstack">
          {v.signin.url && (
            <div className="agent-signin">
              <a className="btn" href={v.signin.url} target="_blank" rel="noopener noreferrer">
                Open the sign-in page
              </a>
              <span className="muted">
                {v.signin.code ? (
                  <>
                    and enter <b className="mono">{v.signin.code}</b>
                  </>
                ) : v.signin.askCode ? (
                  'then paste the code it shows here'
                ) : (
                  'on any device'
                )}
              </span>
            </div>
          )}
          {v.signin.askCode && v.signin.waiting && (
            <div className="agent-signin">
              <input
                className="input"
                aria-label="The code the sign-in page showed"
                placeholder="The code the page showed"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <button
                type="button"
                className="btn primary"
                disabled={!code.trim()}
                onClick={() =>
                  void sendLoginCode(h.id, code.trim()).then(
                    () => setCode(''),
                    (err: unknown) => setError(message(err)),
                  )
                }
              >
                Send
              </button>
            </div>
          )}
          {v.signin.line && <span className="muted">{v.signin.line}</span>}
          {v.signin.error && <span className="agent-error">{v.signin.error}</span>}
        </div>
      )}
      {open && uses && <HarnessKey harness={h} uses={uses} event={event} spend={spend} />}
      {open && h.id === 'cursor' && (
        <span className="harness-under muted">
          Runs on your Cursor plan only: Cursor’s program can’t use a key of its own.
        </span>
      )}
      {open && u && <HarnessUsage name={h.name} view={u} />}
    </div>
  );
}

/**
 * A harness's API key, beside its plan (harness-keys.ts): "Uses: Its plan | API key" (the half it can't
 * have greyed), then the key the host keeps for it, by its last four characters, with Replace and Remove and
 * what it spent through HO[LO] this month; or Add a key. Adding one opens a field for it, with where its
 * provider makes keys and a word to set a spending limit there; a page that didn't come over https or from
 * the host's own computer says to add it from one that does instead (the host would refuse it).
 */
function HarnessKey({
  harness: h,
  uses,
  event,
  spend,
}: {
  harness: HarnessInfo;
  uses: Uses;
  event: HarnessEvent | undefined;
  spend: { since: number; rows: readonly KeySpend[] } | undefined;
}) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // how the host's computer said it went: kept, the field closes; refused, it says why
  const said = event?.kind === 'key' ? event : null;
  useEffect(() => {
    if (!said || said.state === 'running') return;
    setBusy(false);
    if (said.state === 'done') {
      setAdding(false);
      setTyped('');
    }
  }, [said]);
  if (!takesKey(h)) return null;
  const p = KEY_PROVIDERS[h.id];
  const here = canAddKeyHere();
  const fail = (err: unknown) => {
    setBusy(false);
    setError(message(err));
  };
  const save = () => {
    if (!typed.trim() || busy) return;
    setError('');
    setBusy(true);
    void addKey(h.id, typed.trim()).catch(fail);
  };
  const uses_ = (auth: 'plan' | 'key') => {
    setError('');
    void setUses(h.id, auth).catch(fail);
  };
  const spent = keySpendText(h, spend);
  return (
    <>
      <div className="harness-under harness-uses">
        <span className="muted">Uses</span>
        <div className="seg">
          <button
            type="button"
            className={`btn${uses.auth === 'plan' ? ' on' : ''}`}
            aria-pressed={uses.auth === 'plan'}
            disabled={!uses.plan}
            title={uses.plan ? undefined : 'Signed out: sign in to use its plan'}
            onClick={() => uses_('plan')}
          >
            Its plan
          </button>
          <button
            type="button"
            className={`btn${uses.auth === 'key' ? ' on' : ''}`}
            aria-pressed={uses.auth === 'key'}
            disabled={!uses.key}
            title={uses.key ? undefined : 'Add a key first'}
            onClick={() => uses_('key')}
          >
            API key
          </button>
        </div>
      </div>
      {h.key ? (
        <div className="harness-under harness-key">
          <div className="harness-key-line">
            <span className="usage-group-name">API key</span>
            <span className="mono muted">…{h.key.ends}</span>
            <span className="harness-key-acts">
              <button type="button" className="btn ghost" disabled={adding || removing} onClick={() => setAdding(true)}>
                Replace
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={adding || removing}
                onClick={() => setRemoving(true)}
              >
                Remove
              </button>
            </span>
          </div>
          <span>
            <span className="usage-left">{spent.line.split(' through ')[0]}</span>
            {spent.line.includes(' through ') && (
              <span className="muted"> through {spent.line.split(' through ')[1]}</span>
            )}
          </span>
          <span className="usage-plain muted">
            {p.provider} doesn’t say what’s left on a key: see{' '}
            <a href={p.usage} target="_blank" rel="noopener noreferrer">
              {p.usageName}
            </a>
          </span>
        </div>
      ) : (
        !adding && (
          <div className="harness-under harness-key-line">
            <span className="muted">API key</span>
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              Add {aKey(p.keyName)}
            </button>
          </div>
        )
      )}
      {removing && (
        <div className="harness-under harness-ask hstack agent-confirm" role="alertdialog" aria-label="Remove the key?">
          <span className="grow">
            Forget {h.name}’s API key on the host? Its requests then run on its plan, where it has one.
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setRemoving(false);
              setError('');
              void removeKey(h.id).catch(fail);
            }}
          >
            Remove
          </button>
          <button type="button" className="btn ghost" onClick={() => setRemoving(false)}>
            Not now
          </button>
        </div>
      )}
      {adding &&
        (here ? (
          <form
            className="harness-under harness-ask vstack harness-key-add"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <label className="muted" htmlFor={`key-${h.id}`}>
              Your {p.keyName} API key
            </label>
            <div className="hstack harness-key-field">
              {/* Not a password field, so no browser offers to save the key in its password manager (and its
                  account's sync): shown as dots all the same (.harness-key-input), and password managers'
                  own extensions are asked to leave it alone. */}
              <input
                id={`key-${h.id}`}
                className="input mono grow harness-key-input"
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore=""
                data-lpignore="true"
                data-bwignore=""
                data-form-type="other"
                value={typed}
                disabled={busy}
                onChange={(e) => setTyped(e.target.value)}
              />
              <button type="button" className="btn ghost" onClick={() => setAdding(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={!typed.trim() || busy}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
            <span className="muted harness-key-note">
              Make one in{' '}
              <a href={p.keys} target="_blank" rel="noopener noreferrer">
                {p.keysName}
              </a>
              , and set a monthly spending limit there. It’s kept on the computer HO[LO] runs on and goes nowhere but{' '}
              {p.provider}: HO[LO] never shows it again.
            </span>
          </form>
        ) : (
          <div className="harness-under harness-ask hstack agent-confirm">
            <span className="grow">
              Add a key from the computer HO[LO] runs on, or over Tailscale: from here it could be read on the way.
            </span>
            <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
              OK
            </button>
          </div>
        ))}
      {said?.state === 'failed' && (
        <span className="harness-under agent-error">{said.error ?? 'The key wasn’t kept'}</span>
      )}
      {error && <span className="harness-under agent-error">{error}</span>}
    </>
  );
}

/**
 * The model and effort the agent runs the harness with: the harness's own lists, as the runner last
 * read them; one saved that it no longer offers shows as such (a run uses its default instead). Each
 * default names what it is when the harness has said, and Requests use says what a run uses now. A
 * harness that lists no defaults (Claude Code) has none to pick: both are chosen, or it doesn't run.
 * Only what needs saying is said: no line under a picker unless what's saved is no longer offered.
 */
function HarnessRows({
  harness: h,
  model,
  effort,
  onKey = false,
}: {
  harness: HarnessInfo;
  model: string;
  effort: string;
  /** Its requests run on its API key: Requests use says so. */
  onKey?: boolean;
}) {
  const [typed, setTyped] = useState(model);
  useEffect(() => setTyped(model), [model]);
  const models = choices(h.models ?? [], model, h.aliases);
  // the efforts of the model a run uses (each model's own, when the harness says them)
  const own = effortsFor(h, model);
  const efforts = choices(own ?? [], effort);
  const modelGone = models.some((c) => c.gone);
  // a model that takes no effort has none to be gone
  const effortGone = !!own?.length && efforts.some((c) => c.gone);
  // offered with other models, not with this one
  const notThisModel = effortGone && !!h.efforts?.includes(effort);
  const must = !!h.mustChoose;
  const modelDefault = must ? 'Choose a model' : defaultLabel(h, h.defaultModel ?? null);
  // the default effort of the model a run uses
  const effortDefault = must ? 'Choose an effort' : defaultLabel(h, runsWith(h, model, '').effort);
  const gone = must
    ? `${h.name} no longer offers it: choose another`
    : `${h.name} no longer offers it, so it uses its default`;
  return (
    <>
      <span className="agent-key">Model</span>
      <div className="hstack" style={{ flexWrap: 'wrap', gap: 10 }}>
        {h.models?.length ? (
          <select
            className="select agent-select"
            aria-label="Model"
            value={model}
            // an effort the new model doesn't take goes with the old one
            onChange={(e) => {
              const next = e.target.value;
              const keeps = !effort || !!effortsFor(h, next)?.includes(effort);
              void setSettings({ model: next, ...(keeps ? {} : { effort: '' }) }).catch(() => undefined);
            }}
          >
            <option value="" disabled={must}>
              {modelDefault}
            </option>
            {models.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            className="input agent-select"
            aria-label="Model"
            placeholder={must ? 'Type a model’s name' : modelDefault}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => {
              const next = typed.trim();
              if (next !== model && (next === '' || MODEL.test(next)))
                void setSettings({ model: next }).catch(() => setTyped(model));
              else setTyped(model);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        )}
        {modelGone && <span className="muted">{gone}</span>}
      </div>
      {own?.length || effortGone ? (
        <>
          <span className="agent-key">Effort</span>
          <div className="hstack" style={{ flexWrap: 'wrap', gap: 10 }}>
            <select
              className="select agent-select"
              aria-label="Effort"
              value={effort}
              onChange={(e) => void setSettings({ effort: e.target.value }).catch(() => undefined)}
            >
              <option value="" disabled={must}>
                {effortDefault}
              </option>
              {efforts.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            {effortGone && (
              <span className="muted">
                {notThisModel
                  ? must
                    ? 'This model doesn’t take it: choose another'
                    : 'This model doesn’t take it, so it uses its own'
                  : gone}
              </span>
            )}
          </div>
        </>
      ) : own ? (
        <>
          <span className="agent-key">Effort</span>
          <span className="muted">Comes with the model</span>
        </>
      ) : null}
      <span className="agent-key">Requests use</span>
      <span aria-live="polite" className={toChoose(h, model, effort) ? 'agent-attention' : undefined}>
        {runsWithText(h, model, effort)}
        {onKey ? `, on ${h.name}’s API key` : ''}
      </span>
    </>
  );
}

const NOTICE_MODES: [NotifyMode, string][] = [
  ['off', 'Off'],
  ['long', 'Long runs'],
  ['every', 'Every reply'],
];

/**
 * This device's notices outside HO[LO] (app/notify.ts): Off, Long runs or Every reply, off until it's
 * chosen here, on each device. The browser asks its permission as one is chosen. Under it, what this
 * browser needs first (HTTPS, the Home Screen on an iPhone), or when they come.
 */
function Notices() {
  const [view, setView] = useState<PushView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const support = notifySupport(supportFacts());
  useEffect(() => {
    void getPush().then(setView, (err: unknown) => setError(message(err)));
  }, []);
  const mode = view?.mode ?? 'off';
  const choose = (next: NotifyMode) => {
    if (busy || next === mode) return;
    setError('');
    setBusy(true);
    // (on the click itself: the browser asks its permission first)
    const work = next === 'off' ? unsubscribe() : subscribe(next, view?.key);
    work
      .then(setView, (err: unknown) => {
        // (turned down for good: the line under the choice says so, and how to allow them)
        if (notifySupport(supportFacts()) !== 'blocked') setError(message(err));
      })
      .finally(() => setBusy(false));
  };
  const hint =
    supportHint(support) ??
    (mode === 'off'
      ? null
      : 'On this device, while you’re at none of your devices (none has HO[LO] in front and used in the last two minutes): when a reply is ready, whichever device asked (Long runs: one that took over a minute), or the agent needs your OK. And when a bounce the host made for this device is done, while HO[LO] isn’t in front here.');
  return (
    <div className="vstack agent-notices">
      <div className="seg">
        {NOTICE_MODES.map(([m, label]) => (
          <button
            key={m}
            type="button"
            className={`btn${mode === m ? ' on' : ''}`}
            aria-pressed={mode === m}
            // (Off always works: a browser that blocked them since still turns them off on the host)
            disabled={busy || !view || (m !== 'off' && support !== 'ok')}
            onClick={() => choose(m)}
          >
            {label}
          </button>
        ))}
      </div>
      {hint && <span className="muted">{hint}</span>}
      {error && (
        <span className="agent-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** The devices allowed to use the agent (this one marked), and those asking to join. */
function Devices() {
  const list = useAgent((a) => a.devices);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (!list) return <span className="muted">…</span>;
  const act = (work: Promise<void>) =>
    work.then(
      () => setError(''),
      (err: unknown) => setError(err instanceof AgentError ? err.message : String(err)),
    );
  return (
    <div className="vstack">
      <div className="list boxed agent-devices">
        {list.devices.map((d) => (
          <div key={d.id} className={`list-item${removing === d.id ? ' agent-ask' : ''}`} style={{ cursor: 'default' }}>
            {removing === d.id ? (
              <>
                <span className="grow">
                  Remove <b>{d.name}</b>? {d.current ? 'This device' : 'It'} can’t use the agent until it’s allowed
                  again.
                </span>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setRemoving(null);
                    void act(removeDevice(d.id));
                  }}
                >
                  Remove
                </button>
                <button type="button" className="btn ghost" onClick={() => setRemoving(null)}>
                  Keep it
                </button>
              </>
            ) : (
              <>
                <span className="strong">{d.name}</span>
                {d.current && <span className="meta">this device</span>}
                <span className="grow" />
                <button
                  type="button"
                  className="btn ghost"
                  aria-label={`Remove ${d.name}`}
                  onClick={() => setRemoving(d.id)}
                >
                  Remove
                </button>
              </>
            )}
          </div>
        ))}
        {list.requests.map((r) => (
          <div key={r.id} className="list-item agent-ask" style={{ cursor: 'default' }}>
            <span className="strong">{r.name}</span>
            <span className="meta">
              asks to join, showing <b className="mono">{r.code}</b>
            </span>
            <span className="grow" />
            <button type="button" className="btn primary" onClick={() => void act(answerRequest(r.id, true))}>
              Approve
            </button>
            <button type="button" className="btn ghost" onClick={() => void act(answerRequest(r.id, false))}>
              Deny
            </button>
          </div>
        ))}
      </div>
      <span className="muted">A new device asks here first.</span>
      {error && <span className="agent-error">{error}</span>}
    </div>
  );
}
