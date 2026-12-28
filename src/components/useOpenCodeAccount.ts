import { useCallback, useEffect, useRef, useState } from 'react';
import { disconnectOpenCode, openCodeAccount } from '../api.ts';
import type { OpenCodeAccountInfo } from '../api.ts';

const ASK_MS = 2000;

export interface OpenCodeAccountState {
  /** Undefined until it is first read. Null when it cannot be read. */
  info: OpenCodeAccountInfo | null | undefined;
  busy: boolean;
  /** What the last action led to. */
  note: { text: string; warn?: boolean } | null;
  /** Reads it again for a panel that has just opened. */
  open: () => void;
  start: () => void;
  cancel: () => void;
  disconnect: () => void;
}

/**
 * The OpenCode account signed in on the server. It belongs to the app and not to a panel, because the approval happens in another
 * tab: it may arrive when Settings is closed. `enabled` means the server can be asked, and `inUse` that OpenCode is the connection.
 * `onChange` is told when another account or workspace takes over, or none is left.
 */
export function useOpenCodeAccount(enabled: boolean, inUse: boolean, onChange: (connected: boolean) => void): OpenCodeAccountState {
  const [info, setInfo] = useState<OpenCodeAccountInfo | null>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<OpenCodeAccountState['note']>(null);
  const change = useRef(onChange);
  change.current = onChange;
  /** Which sign-in was shown last. */
  const known = useRef<string | null>(null);
  const actions = useRef(0);

  const run = useCallback(async (action: 'read' | 'start' | 'cancel') => {
    if (action !== 'read') actions.current++;
    const at = actions.current, r = await openCodeAccount(action);
    // Asked before something else was pressed, so it is out of date.
    if (at !== actions.current) return;
    if (!r.ok) {
      if (action !== 'read') setNote({ text: r.message, warn: true });
      return setInfo((now) => now ?? null);
    }
    const next = r.account, who = next?.connected ? `${next.email} ${next.workspace}` : '', first = known.current === null;
    setInfo(next);
    // While it waits, an account that is about to be replaced is still the old one.
    if (!next || known.current === who || (next.signIn && !first)) return;
    known.current = who;
    if (!first) change.current(next.connected);
  }, []);
  useEffect(() => { if (enabled && inUse) void run('read'); }, [enabled, inUse, run]);

  const waiting = enabled && !!info?.signIn;
  useEffect(() => {
    if (!waiting) return;
    let timer = 0, stopped = false;
    const seen = () => document.visibilityState === 'visible';
    const ask = async () => {
      if (seen()) await run('read');
      if (!stopped) timer = window.setTimeout(() => void ask(), ASK_MS);
    };
    // Coming back from the OpenCode tab shows the result at once.
    const back = () => { if (seen()) void run('read'); };
    timer = window.setTimeout(() => void ask(), ASK_MS);
    document.addEventListener('visibilitychange', back);
    return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [waiting, run]);

  const press = async (action: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    await action();
    setBusy(false);
  };
  return {
    info, busy, note,
    open: useCallback(() => { setNote(null); void run('read'); }, [run]),
    start: () => void press(() => run('start')),
    cancel: () => void press(() => run('cancel')),
    disconnect: () => void press(async () => {
      actions.current++;
      const r = await disconnectOpenCode();
      setNote(!r.ok ? { text: r.message, warn: true } : { text: r.told ? 'Disconnected.' : 'Disconnected here, but OpenCode could not be told. The sign-in ends there by itself, because nothing renews it.' });
      await run('read');
    }),
  };
}
