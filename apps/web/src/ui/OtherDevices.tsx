/**
 * Settings › Other devices: HO[LO] on the person's laptop, tablet and phone, through Tailscale (only
 * devices signed in to their Tailscale reach it, over HTTPS, which MIDI and the audio need there). It
 * walks through what's needed on the computer HO[LO] runs on, one step at a time, as the runner there
 * finds it (host-devices.ts on the server), then shows the address and a code to scan. Turning it on
 * or off works only in a browser on that computer.
 */
import type { HostDevices, TailnetState } from '@holo/host/tailnet-state';
import { TAILSCALE_INSTALL_LINE, tailscaleDownload } from '@holo/host/tailnet-state';
import { startRunner } from '@holo/host/words';
import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { api } from '../app/api.ts';
import { gettingCertificate, STEPS, signInWay, stepOf, useHostDevices } from '../app/host-devices.ts';
import { toast } from '../app/store.ts';
import { QrCode } from './QrCode.tsx';
import { Explained, Section, useFolded } from './settings-parts.tsx';

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="btn" href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);

/** What the page asks the runner to do: turn HO[LO] on or off, start a sign-in, or stop waiting. */
type Change = { on: boolean } | { login: true } | { cancel: true };

const copy = (text: string) =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast('Copied'))
    .catch(() => undefined);

/** What Tailscale said when it refused, after `lead` (another device isn't told: it may hold a link). */
const said = (lead: string, what: string) => (what ? `${lead}: ${what}` : `${lead}.`);

/** A line for a terminal, and a button that copies it. */
const TerminalLine = ({ line }: { line: string }) => (
  <div className="hstack device-line">
    <kbd className="wrap-any">{line}</kbd>
    <button type="button" className="btn" onClick={() => copy(line)}>
      Copy
    </button>
  </div>
);

export function OtherDevices() {
  const { devices, error, set } = useHostDevices();
  const [asking, setAsking] = useState(false);
  const folded = useFolded();
  const change = async (c: Change) => {
    setAsking(true);
    try {
      set(await api.hostTailnet(c));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAsking(false);
    }
  };
  return (
    <Section
      label={folded ? 'Through Tailscale' : 'Other devices'}
      className="other-devices"
      hint="Open HO[LO] on your laptop, tablet or phone through Tailscale: only devices signed in to your Tailscale reach it, over HTTPS, which MIDI and the audio need there. Your songs stay on this computer."
    >
      {devices ? (
        <Steps devices={devices} asking={asking} change={(c) => void change(c)} />
      ) : (
        <span className="muted">{error ?? 'Looking…'}</span>
      )}
    </Section>
  );
}

/** This page can't turn it on now: said in a line, why and what to do behind its ⓘ. */
function NotFromHere({ children }: { children: ReactNode }) {
  return (
    <Explained about="turning this on" hint={children}>
      <span className="muted">Can’t be turned on from this page yet</span>
    </Explained>
  );
}

function Steps({ devices: d, asking, change }: { devices: HostDevices; asking: boolean; change: (c: Change) => void }) {
  const installed = d.install === 'installer';
  if (!d.runner && (d.runnerState === 'old' || d.runnerState === 'no-key' || d.runnerState === 'wrong-key'))
    return (
      <NotFromHere>
        {d.runnerState === 'old'
          ? 'The runner on the computer HO[LO] runs on is older than this studio, and doesn’t do this yet: '
          : 'The runner on the computer HO[LO] runs on can’t prove it runs there (the runner key), so it isn’t asked: '}
        {installed ? 'restart HO[LO] there (holo host restart).' : 'start it again there (pnpm runner).'}
      </NotFromHere>
    );
  if (!d.runner)
    return installed ? (
      <NotFromHere>No runner is connected, and it’s what turns this on: {startRunner(d.install)}.</NotFromHere>
    ) : (
      <NotFromHere>
        On the computer HO[LO] runs on, <kbd>pnpm tailnet on</kbd> turns it on and prints the address (
        <kbd>pnpm holo tailnet status</kbd> says what’s in the way). With the runner connected (<kbd>pnpm runner</kbd>),
        this page does it.
      </NotFromHere>
    );
  if (!d.tailnet) return <span className="muted">Looking…</span>;
  const s = d.tailnet;
  // on: the steps are all done, and only the way in matters
  if (s.state === 'on') return <Reach devices={d} url={s.url} asking={asking} change={change} />;
  const at = stepOf(s);
  return (
    <>
      <ol className="device-steps">
        {STEPS.map((title, i) => (
          <li key={title} className={i < at ? 'done' : i === at ? 'now' : 'later'}>
            {i < at ? (
              <span className="device-step-mark" role="img" aria-label="Done:">
                <Check size={13} strokeWidth={2.6} aria-hidden="true" />
              </span>
            ) : (
              <span className="device-step-mark" aria-hidden="true">
                {i + 1}
              </span>
            )}
            <div className="vstack device-step">
              <span className="device-step-title">{title}</span>
              {i === at && <Now devices={d} state={s} asking={asking} change={change} />}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

/** The step it's at: what's needed, and the way to do it. */
function Now({
  devices: d,
  state: s,
  asking,
  change,
}: {
  devices: HostDevices;
  state: TailnetState;
  asking: boolean;
  change: (c: Change) => void;
}) {
  const linux = d.platform === 'linux';
  const elsewhere = d.here ? null : (
    <span className="muted">
      {d.install === 'installer' ? (
        <>Do this at the computer HO[LO] runs on (this page there, or holo tailnet on).</>
      ) : (
        <>
          Do this at the computer HO[LO] runs on (this page there, or <kbd>pnpm tailnet on</kbd>).
        </>
      )}
    </span>
  );
  const problem = d.problem ? (
    <p className="device-problem">
      {d.problem.state === 'operator' ? (
        <>
          Tailscale lets only an administrator change what it serves here. Once, in a terminal on this computer:{' '}
          <kbd className="wrap-any">{d.problem.command}</kbd>, then turn it on again.
        </>
      ) : (
        said('Tailscale refused', d.problem.said)
      )}
    </p>
  ) : null;
  switch (s.state) {
    case 'not-installed':
      return (
        <>
          <span>Install Tailscale on the computer HO[LO] runs on. It needs an administrator, once.</span>
          {linux && (
            <>
              <span className="muted">In a terminal there:</span>
              <TerminalLine line={TAILSCALE_INSTALL_LINE} />
            </>
          )}
          <div className="hstack">
            <Link href={tailscaleDownload(d.platform ?? 'linux')}>Get Tailscale</Link>
          </div>
        </>
      );
    case 'not-running':
      return linux ? (
        <span>
          Tailscale is installed but not running. Start it: <kbd>sudo systemctl enable --now tailscaled</kbd>
        </span>
      ) : (
        <span>Tailscale is installed but not running: open the Tailscale app.</span>
      );
    case 'stopped':
      return linux ? (
        <span>
          Tailscale is turned off on this computer. Turn it on: <kbd>tailscale up</kbd>
        </span>
      ) : (
        <span>Tailscale is turned off on this computer: turn it on in the Tailscale app.</span>
      );
    case 'starting':
      return <span className="muted">Tailscale is starting…</span>;
    case 'signed-out': {
      const way = signInWay(d, s.url, s.expired === true);
      return (
        <>
          {s.expired && (
            <span>Tailscale’s sign-in on this computer has expired, or it was removed from your tailnet.</span>
          )}
          {way.link ? (
            <div className="hstack">
              <Link href={way.link}>Sign in to Tailscale</Link>
            </div>
          ) : way.command ? (
            <span>
              Sign in {s.expired ? 'again' : 'once'}, in a terminal: <kbd className="wrap-any">{way.command}</kbd> (it
              also lets HO[LO] turn this on and off).
            </span>
          ) : way.waiting ? (
            <span className="muted">{way.waiting}</span>
          ) : way.button ? (
            <div className="hstack">
              <button type="button" className="btn primary" disabled={asking} onClick={() => change({ login: true })}>
                Sign in
              </button>
            </div>
          ) : null}
          {way.byHand && <span className="muted">{way.byHand}</span>}
          {/* (a link shown: it started after all) */}
          {d.problem?.state === 'failed' && !way.link && (
            <p className="device-problem">{said('Signing in didn’t start', d.problem.said)}</p>
          )}
          <span className="muted">Use the same Tailscale account on your other devices.</span>
        </>
      );
    }
    case 'needs-approval':
      return (
        <>
          <span>Your tailnet’s admin needs to approve this computer.</span>
          <div className="hstack">
            <Link href="https://login.tailscale.com/admin/machines">Tailscale’s admin console</Link>
          </div>
        </>
      );
    case 'other-user':
      return <span>Tailscale on this computer is signed in by another of its users. Sign in to it as yourself.</span>;
    case 'no-https':
      return (
        <>
          <span>
            Your tailnet gives its devices HTTPS certificates only once that’s turned on (once, for the whole tailnet).
          </span>
          {d.working === 'on' ? (
            <>
              {d.link ? (
                <div className="hstack">
                  <Link href={d.link}>Turn on HTTPS certificates</Link>
                  <span className="muted">HO[LO] waits, then turns on.</span>
                </div>
              ) : (
                <span className="muted">
                  {d.here ? 'Asking Tailscale…' : 'Waiting for them to be turned on, at the computer HO[LO] runs on.'}
                </span>
              )}
              {d.here && (
                <div className="hstack">
                  <button type="button" className="btn" disabled={asking} onClick={() => change({ cancel: true })}>
                    Stop waiting
                  </button>
                </div>
              )}
            </>
          ) : d.here ? (
            <div className="hstack">
              <button type="button" className="btn primary" disabled={asking} onClick={() => change({ on: true })}>
                Turn it on
              </button>
              <span className="muted">Tailscale gives a link to turn them on.</span>
            </div>
          ) : (
            <div className="hstack">
              <Link href="https://login.tailscale.com/admin/dns">Tailscale’s admin console (DNS)</Link>
            </div>
          )}
          {problem}
          {elsewhere}
        </>
      );
    case 'port-taken':
      return (
        <span>
          Port {new URL(s.url).port} of your tailnet already serves {s.serves}. Set HOLO_TAILNET_HTTPS in{' '}
          {d.install === 'installer' ? 'holo.env' : '.env'} to a free port, then restart HO[LO].
        </span>
      );
    case 'off':
      return (
        <>
          <span>
            Your devices will open <b className="mono wrap-any">{s.url}</b>
          </span>
          {d.working === 'on' ? (
            <span className="muted">Turning on…</span>
          ) : d.here ? (
            <div className="hstack">
              <button type="button" className="btn primary" disabled={asking} onClick={() => change({ on: true })}>
                Turn it on
              </button>
            </div>
          ) : null}
          {problem}
          {elsewhere}
        </>
      );
    case 'on':
      return null;
  }
}

/**
 * On: the address, a code to scan, and what each other device needs. Just turned on, Tailscale may still
 * be getting the certificate (some seconds, once): said until it has it.
 */
function Reach({
  devices: d,
  url,
  asking,
  change,
}: {
  devices: HostDevices;
  url: string;
  asking: boolean;
  change: (c: Change) => void;
}) {
  return (
    <div className="hstack device-reach">
      <QrCode text={url} size={168} />
      <div className="vstack" style={{ gap: 8, flex: '1 1 240px', minWidth: 0 }}>
        {gettingCertificate(d) ? (
          <span className="muted">Getting this computer’s certificate…</span>
        ) : (
          <span className="hstack device-on">
            <Check size={14} strokeWidth={2.6} aria-hidden="true" />
            HO[LO] is on your tailnet, at
          </span>
        )}
        <b className="mono wrap-any">{url}</b>
        <ol className="device-how">
          <li>On each device, install the Tailscale app and sign in with the same account.</li>
          <li>Open this address there, or scan the code with a phone’s camera.</li>
          <li>On an iPhone or iPad: Share › Add to Home Screen, and it opens like an app.</li>
        </ol>
        {d.problem && (
          <p className="device-problem">
            {d.problem.state === 'operator' ? (
              <>
                Tailscale lets only an administrator change what it serves here. Once, in a terminal on this computer:{' '}
                <kbd className="wrap-any">{d.problem.command}</kbd>, then turn it off again.
              </>
            ) : (
              said('Tailscale refused', d.problem.said)
            )}
          </p>
        )}
        <div className="hstack" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => copy(url)}>
            Copy the address
          </button>
          {d.here &&
            (d.working === 'off' ? (
              <span className="muted">Turning off…</span>
            ) : (
              <button type="button" className="btn" disabled={asking} onClick={() => change({ on: false })}>
                Turn it off
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
