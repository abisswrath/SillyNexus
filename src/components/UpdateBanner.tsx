import { useEffect, useState } from 'react';
import { runningEntry, servedEntry } from '../core/appUpdate.ts';

const MIN_GAP_MS = 60_000;
const EVERY_MS = 10 * 60_000;

/**
 * True once the server serves a different build than this tab runs. Checks whenever the tab becomes visible
 * (the moment an old tab is picked up again), on focus at most once a minute, and every ten minutes while
 * visible: one small same-origin request each time, never more than one at once.
 */
export function useAppUpdate(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const running = runningEntry();
    if (!running) return;
    let stopped = false;
    let inFlight = false;
    let last = 0;
    const check = async (force: boolean) => {
      if (stopped || inFlight || document.visibilityState !== 'visible') return;
      if (!force && Date.now() - last < MIN_GAP_MS) return;
      inFlight = true;
      last = Date.now();
      try {
        const served = await servedEntry();
        if (!stopped && served && served !== running) {
          stopped = true;
          setReady(true);
        }
      } catch {
        // offline or the server is restarting: the next check retries
      } finally {
        inFlight = false;
      }
    };
    const onVisible = () => void check(true);
    const onFocus = () => void check(false);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(onFocus, EVERY_MS);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, []);
  return ready;
}

interface Props {
  /** A reply is being written; reloading stops it. */
  busy: boolean;
  /** Saves pending changes before the reload. */
  beforeReload: () => Promise<unknown>;
}

export function UpdateBanner({ busy, beforeReload }: Props) {
  const [reloading, setReloading] = useState(false);
  const reload = async () => {
    setReloading(true);
    // save anything pending first, but never let a slow save block the reload
    await Promise.race([beforeReload().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
    window.location.reload();
  };
  return (
    <div className="newer-banner" role="status" data-testid="update-banner">
      <span>SillyNexus has been updated. Reload to use the new version.{busy ? ' Reloading stops the reply being written.' : ''}</span>
      <button type="button" className="ghost" disabled={reloading} onClick={() => void reload()}>{reloading ? 'Reloading…' : 'Reload'}</button>
    </div>
  );
}
