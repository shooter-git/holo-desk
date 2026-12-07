/**
 * Settings › Agent › Voice: what writes out the words of a request spoken into the bar's mic (voice-rows.ts
 * says what each line shows). Laid out as the harnesses are: a line each, what picks it, its name, at its end
 * where it stands or what can be done, and what opens it. HO[LO]'s own engine is set up only when asked (it
 * asks first: about 700 MB on HO[LO]'s computer), with how far it's got while it downloads, and Stop; a
 * service takes the user's own key, in the same field the harnesses' keys go in, kept on HO[LO]'s computer.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  addSpeechKey,
  cancelSpeech,
  chooseSpeech,
  installSpeech,
  loadSpeech,
  removeSpeech,
  removeSpeechKey,
  type SpeechService,
  type SpeechView,
} from '../app/speech.ts';
import { canAddKeyHere } from './harness-keys.ts';
import { SERVICES, type VoiceRow, voiceProblem, voiceRows } from './voice-rows.ts';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function VoiceSettings() {
  const [view, setView] = useState<SpeechView | null>(null);
  const [error, setError] = useState('');
  // asked again soon: while it downloads, and for a little while after a key was handed over
  const [watchUntil, setWatchUntil] = useState(0);
  const load = useCallback(
    () =>
      loadSpeech().then(
        (v) => {
          setView(v);
          setError('');
        },
        (err: unknown) => setError(message(err)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const installing = view?.state?.state === 'installing';
  // (looked at again on each render: every answer is one, so a watch that's over stops by itself)
  const watching = installing || Date.now() < watchUntil;
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => void load(), installing ? 1000 : 1500);
    return () => window.clearInterval(timer);
  }, [watching, installing, load]);

  const act = (work: () => Promise<SpeechView | undefined>, watch = 0) => {
    setError('');
    void work().then(
      (v) => {
        if (v) setView(v);
        if (watch) setWatchUntil(Date.now() + watch);
      },
      (err: unknown) => setError(message(err)),
    );
  };

  const rows = view ? voiceRows(view) : [];
  const problem = view ? voiceProblem(view) : null;
  return (
    <>
      <div className="agent-harness-head">
        <span className="label">Voice</span>
      </div>
      <span className="muted voice-intro">
        What writes out the words of a request spoken into the bar’s mic. A melody hummed in it is read on HO[LO]’s
        computer, whichever is picked.
      </span>
      {problem && (
        <div className="agent-error" role="status">
          {problem}
        </div>
      )}
      {error && (
        <div className="agent-error" role="alert">
          {error}
        </div>
      )}
      {!view ? (
        !error && <span className="muted">Reading voice’s settings…</span>
      ) : (
        <div className="agent-harnesses voice-engines" role="radiogroup" aria-label="Voice">
          {rows.map((r) => (
            <VoiceLine key={r.id} row={r} view={view} act={act} />
          ))}
        </div>
      )}
    </>
  );
}

function VoiceLine({
  row: r,
  view,
  act,
}: {
  row: VoiceRow;
  view: SpeechView;
  act: (work: () => Promise<SpeechView | undefined>, watch?: number) => void;
}) {
  // opened or folded, once that's asked: until then the one in use is open
  const [asked, setAsked] = useState<boolean | null>(null);
  const [confirm, setConfirm] = useState<null | 'install' | 'remove'>(null);
  const [adding, setAdding] = useState(false);
  const open = asked ?? r.chosen;
  const service = r.id === 'host' ? null : (r.id as SpeechService);
  const installing = r.end?.kind === 'progress';
  const ready = r.id === 'host' && view.state?.state === 'ready';
  return (
    <div className={`agent-harness voice-engine${r.chosen ? ' current' : ''}${open ? ' open' : ''}`}>
      <label className="harness-pick" title={r.pickable ? undefined : r.why}>
        <input
          type="radio"
          className="harness-radio"
          aria-label={`Write out words ${r.id === 'host' ? 'on this computer' : `with ${r.name}`}`}
          checked={r.chosen}
          disabled={!r.chosen && !r.pickable}
          onChange={() => act(() => chooseSpeech(r.id))}
        />
      </label>
      <div className="harness-line">
        <span className="harness-name">{r.name}</span>
        {r.chosen && <span className="harness-inuse">In use</span>}
        <span className="harness-end">
          {/* (a key's end said once: opened, by its own line under) */}
          {r.end?.kind === 'text' && !(open && r.key) && (
            <span className={`harness-brief muted${r.key ? ' mono' : ''}`}>{r.end.text}</span>
          )}
          {r.end?.kind === 'progress' && (
            <span className="harness-brief">
              <span className="usage-bar voice-bar" role="progressbar" aria-valuenow={Math.round(r.end.fraction * 100)}>
                <span className="usage-fill" style={{ width: `${r.end.fraction * 100}%` }} />
              </span>
              <span className="usage-left">{r.end.text}</span>
            </span>
          )}
          {installing && (
            <button type="button" className="btn" onClick={() => act(cancelSpeech)}>
              Stop
            </button>
          )}
          {r.end?.kind === 'action' && (
            <button
              type="button"
              className="btn"
              disabled={confirm !== null || adding}
              onClick={() =>
                r.end?.kind === 'action' && r.end.action === 'install' ? setConfirm('install') : setAdding(true)
              }
            >
              {r.end.label}
            </button>
          )}
        </span>
      </div>
      <button
        type="button"
        className="btn ghost icon harness-more"
        aria-expanded={open}
        aria-label={`${open ? 'Less' : 'More'} of ${r.name}`}
        onClick={() => setAsked(!open)}
      >
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
      </button>
      {open && (
        <div className="harness-under vstack voice-about muted">
          {r.about.map((line) => (
            <span key={line}>{line}</span>
          ))}
          {service && (
            <span>
              Billed by {SERVICES[service].name} for each minute it hears: see{' '}
              <a href={SERVICES[service].prices} target="_blank" rel="noopener noreferrer">
                its prices
              </a>
              .
            </span>
          )}
        </div>
      )}
      {r.note && <span className={`harness-under ${r.note.error ? 'agent-error' : 'muted'}`}>{r.note.text}</span>}
      {open && ready && confirm === null && (
        <div className="harness-under harness-key-line">
          <span className="muted">The engine and its model</span>
          <span className="harness-key-acts">
            <button type="button" className="btn ghost" onClick={() => setConfirm('remove')}>
              Remove
            </button>
          </span>
        </div>
      )}
      {confirm === 'install' && (
        <div className="harness-under harness-ask hstack agent-confirm" role="alertdialog" aria-label="Set up voice?">
          <span className="grow">
            Download the speech engine and its model to HO[LO]’s computer
            {view.sizes ? ` (about ${Math.round(view.sizes.download / 1_000_000)} MB)` : ''} and keep them there? What’s
            said is then written out there, and goes nowhere else.
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setConfirm(null);
              act(installSpeech);
            }}
          >
            Set up
          </button>
          <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
            Not now
          </button>
        </div>
      )}
      {confirm === 'remove' && (
        <div className="harness-under harness-ask hstack agent-confirm" role="alertdialog" aria-label="Remove it?">
          <span className="grow">
            Remove the speech engine and its model from HO[LO]’s computer? Voice requests then need it set up again, or
            a key.
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setConfirm(null);
              act(removeSpeech);
            }}
          >
            Remove
          </button>
          <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
            Not now
          </button>
        </div>
      )}
      {service && (open || adding) && (
        <ServiceKey service={service} view={view} adding={adding} setAdding={setAdding} act={act} />
      )}
    </div>
  );
}

/**
 * A service's key, as a harness's is (AgentSettings' HarnessKey): the one kept, by its last four characters,
 * with Replace and Remove; or Add a key, opening a field for it with where the service makes keys. A page
 * that didn't come over https or from HO[LO]'s own computer, or a runner that reaches HO[LO] where a key could
 * be read on the way, says to add it on HO[LO]'s computer instead.
 */
function ServiceKey({
  service,
  view,
  adding,
  setAdding,
  act,
}: {
  service: SpeechService;
  view: SpeechView;
  adding: boolean;
  setAdding: (on: boolean) => void;
  act: (work: () => Promise<SpeechView | undefined>, watch?: number) => void;
}) {
  const [typed, setTyped] = useState('');
  const [removing, setRemoving] = useState(false);
  const s = SERVICES[service];
  const kept = view.keys[service]?.ends;
  // (handed over: the field closes once the runner says it kept it)
  useEffect(() => {
    if (kept && adding && !typed) setAdding(false);
  }, [kept, adding, typed, setAdding]);
  const here = canAddKeyHere() && view.keysWelcome;
  const save = () => {
    const key = typed.trim();
    if (!key) return;
    setTyped('');
    act(() => addSpeechKey(service, key), 10_000);
  };
  return (
    <>
      {kept && !adding && (
        <div className="harness-under harness-key-line">
          <span className="usage-group-name">API key</span>
          <span className="mono muted">…{kept}</span>
          <span className="harness-key-acts">
            <button type="button" className="btn ghost" disabled={removing} onClick={() => setAdding(true)}>
              Replace
            </button>
            <button type="button" className="btn ghost" disabled={removing} onClick={() => setRemoving(true)}>
              Remove
            </button>
          </span>
        </div>
      )}
      {removing && (
        <div className="harness-under harness-ask hstack agent-confirm" role="alertdialog" aria-label="Remove the key?">
          <span className="grow">
            Forget the {s.name} key on HO[LO]’s computer?
            {view.engine === service ? ' Voice requests then go unwritten until another is chosen.' : ''}
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setRemoving(false);
              act(() => removeSpeechKey(service), 10_000);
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
            <label className="muted" htmlFor={`speech-key-${service}`}>
              Your {s.name} API key
            </label>
            <div className="hstack harness-key-field">
              {/* as the harnesses' key field: not a password field, shown as dots all the same */}
              <input
                id={`speech-key-${service}`}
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
                onChange={(e) => setTyped(e.target.value)}
              />
              <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={!typed.trim()}>
                Save
              </button>
            </div>
            <span className="muted harness-key-note">
              Make one in{' '}
              <a href={s.keys} target="_blank" rel="noopener noreferrer">
                {s.name}’s API keys
              </a>
              , and set a spending limit there. It’s kept on HO[LO]’s computer and goes nowhere but {s.name}: HO[LO]
              never shows it again.
            </span>
          </form>
        ) : (
          <div className="harness-under harness-ask hstack agent-confirm">
            <span className="grow">
              {view.keysWelcome
                ? 'Add a key from the computer HO[LO] runs on, or over Tailscale: from here it could be read on the way.'
                : `HO[LO]’s runner reaches it where a key could be read on the way: add it on HO[LO]’s computer instead (holo speech key set ${service}).`}
            </span>
            <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
              OK
            </button>
          </div>
        ))}
      {adding && view.keyError && <span className="harness-under agent-error">{view.keyError}</span>}
    </>
  );
}
