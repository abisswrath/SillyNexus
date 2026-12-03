import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchHealth, fetchUpdateStatus, installUpdate } from '../api.ts';
import type { UpdateStatus } from '../api.ts';

/** Browser-side preferences for release checks. The server still caches GitHub answers for six hours. */
const PREFS_KEY = 'sillynexus.updates.v1';
const RESTART_LIMIT_MS = 10 * 60 * 1000;

interface Prefs { auto: boolean; lastAt: number; dismissed: string | null }

function loadPrefs(): Prefs {
  try {
    const r = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    return { auto: r.auto !== false, lastAt: typeof r.lastAt === 'number' ? r.lastAt : 0, dismissed: typeof r.dismissed === 'string' ? r.dismissed : null };
  } catch {
    return { auto: true, lastAt: 0, dismissed: null };
  }
}

export interface ReleaseCheck {
  /** The server can check for releases (it is reachable, recent enough and has checks on). */
  enabled: boolean;
  status: UpdateStatus | null;
  error: string | null;
  checking: boolean;
  auto: boolean;
  setAuto: (on: boolean) => void;
  check: () => Promise<void>;
  /** Hides the library notice for this version. */
  dismiss: () => void;
  /** The library notice is worth showing. */
  notice: boolean;
  install: () => Promise<void>;
  /** Install progress shown to the user, or null when idle. */
  installing: { text: string; failed?: boolean } | null;
}

/** Checks the project's releases through this app's own server, at most once a day unless asked. */
export function useReleaseCheck(enabled: boolean): ReleaseCheck {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState<ReleaseCheck['installing']>(null);
  const autoDone = useRef(false);

  const save = useCallback((p: Partial<Prefs>) => {
    setPrefs((old) => {
      const next = { ...old, ...p };
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* not critical */ }
      return next;
    });
  }, []);

  const run = useCallback(async (force: boolean) => {
    setChecking(true);
    const r = await fetchUpdateStatus(force);
    setChecking(false);
    if (r.ok) { setStatus(r); setError(null); } else setError(r.message);
    save({ lastAt: Date.now() });
  }, [save]);

  useEffect(() => {
    if (!enabled || autoDone.current) return;
    autoDone.current = true;
    // The server answers from its cache, so a quiet check per page load costs GitHub at most one call per six hours.
    if (prefs.auto) void run(false);
  }, [enabled, prefs.auto, run]);

  const install = useCallback(async () => {
    if (!status?.latest) return;
    const target = status.latest;
    setInstalling({ text: `Downloading SillyNexus ${target}…` });
    const r = await installUpdate();
    if (!r.ok) { setInstalling({ text: r.message, failed: true }); return; }
    setInstalling({ text: `Installed ${target}. SillyNexus is restarting: installing components and rebuilding can take a few minutes. This page reloads by itself.` });
    const until = Date.now() + RESTART_LIMIT_MS;
    await new Promise((res) => setTimeout(res, 3000));
    while (Date.now() < until) {
      const h = await fetchHealth();
      if (h.reachable && h.version === target) { window.location.reload(); return; }
      await new Promise((res) => setTimeout(res, 3000));
    }
    setInstalling({ text: 'SillyNexus has not come back yet. Check the SillyNexus window on the computer that runs it for errors, then reload this page.', failed: true });
  }, [status?.latest]);

  return {
    enabled,
    status,
    error,
    checking,
    auto: prefs.auto,
    setAuto: (auto) => save({ auto }),
    check: () => run(true),
    dismiss: () => { if (status?.latest) save({ dismissed: status.latest }); },
    notice: enabled && prefs.auto && !!status?.newer && status.latest !== prefs.dismissed,
    install,
    installing,
  };
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '');

function InstallRow({ rc }: { rc: ReleaseCheck }) {
  const s = rc.status;
  if (!s?.newer) return null;
  return (
    <>
      {rc.installing ? (
        <p className={rc.installing.failed ? 'warn' : 'hint'} role="status" aria-live="polite">{rc.installing.text}</p>
      ) : s.canInstall ? (
        <p className="hint">Your stories, keys and settings are kept. The app restarts and this page reloads when it is ready.</p>
      ) : (
        s.installNote && <p className="hint">{s.installNote}</p>
      )}
      <div className="row">
        {s.canInstall && (
          <button type="button" disabled={!!rc.installing && !rc.installing.failed} onClick={() => void rc.install()}>
            Install {s.latest} and restart
          </button>
        )}
        {s.url && <a href={s.url} target="_blank" rel="noreferrer">What’s new</a>}
      </div>
    </>
  );
}

/** Settings card: current version, a manual check and the install button. */
export function UpdatesCard({ rc, version }: { rc: ReleaseCheck; version: string | null }) {
  const s = rc.status;
  return (
    <section className="card stack" aria-labelledby="updates-heading">
      <h3 id="updates-heading">Updates</h3>
      {!rc.enabled ? (
        <p className="hint">Update checks are off on this server{version ? ` (SillyNexus ${version})` : ''}. Remove SILLYNEXUS_UPDATES=off from .env.local to turn them on.</p>
      ) : (
        <>
          <p role="status" aria-live="polite">
            {rc.checking ? 'Checking for updates…'
              : rc.error ? <span className="warn-text">{rc.error}</span>
              : s ? (s.newer ? `SillyNexus ${s.latest} is available (you have ${s.current}${s.publishedAt ? `; released ${when(s.publishedAt)}` : ''}).` : `You have the latest version, ${s.current}.`)
              : `You have SillyNexus ${version ?? ''}.`}
          </p>
          <InstallRow rc={rc} />
          <div className="row">
            <button type="button" className="ghost" disabled={rc.checking} onClick={() => void rc.check()}>Check now</button>
          </div>
          <label className="switch">
            <input type="checkbox" checked={rc.auto} onChange={(e) => rc.setAuto(e.target.checked)} />
            <span>Check automatically and tell me in the library when there is a new version</span>
          </label>
          <p className="hint">Checks ask GitHub, through this app’s own server, for the latest release. Nothing about you or your stories is sent.</p>
        </>
      )}
    </section>
  );
}

/** Library notice for a new release, until it is installed or dismissed. */
export function UpdateNotice({ rc }: { rc: ReleaseCheck }) {
  const s = rc.status;
  if (!rc.notice || !s) return null;
  return (
    <section className="card stack update-notice" aria-labelledby="update-notice-heading">
      <h3 id="update-notice-heading">SillyNexus {s.latest} is available</h3>
      <InstallRow rc={rc} />
      {!rc.installing && <div className="row"><button type="button" className="ghost small-btn" onClick={rc.dismiss}>Not now</button></div>}
    </section>
  );
}
