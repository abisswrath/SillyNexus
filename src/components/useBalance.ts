import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { fetchBalance, fetchOpenRouterCredits } from '../api.ts';
import { BALANCE_OFF, OPENROUTER_BALANCE_OFF } from '../core/balance.ts';
import type { BalanceState, OpenRouterBalanceState } from '../core/balance.ts';

/** OpenRouter's accounting is not documented as instant, so the check waits a little longer after a spend. */
const OR_AFTER_SPEND_MS = 3000;

/** NanoGPT settles a charge shortly after the reply, so the check waits this long after the last recorded spend. */
const AFTER_SPEND_MS = 1500;
/** Coming back to the tab checks again at most this often. */
const ON_RETURN_MS = 60_000;
/** Opening the cost views checks again at most this often. */
const ON_DEMAND_MS = 5_000;
/** A typed key is checked once typing pauses. */
const TYPED_KEY_MS = 800;

type Timer = MutableRefObject<ReturnType<typeof setTimeout> | null>;
const cancel = (t: Timer) => {
  if (t.current !== null) clearTimeout(t.current);
  t.current = null;
};

/**
 * The NanoGPT account balance, read through the SillyNexus server, which uses the typed key or its saved key.
 * Checked when it becomes available, after spending, on return to the tab and on request: never on a timer,
 * and never with a model request.
 */
export function useBalance(enabled: boolean, apiKey: string): { state: BalanceState; refresh: (force?: boolean) => void; afterSpend: () => void } {
  const [state, setState] = useState<BalanceState>(BALANCE_OFF);
  const seq = useRef(0);
  const timer: Timer = useRef(null);
  const lastAsk = useRef(0);
  const mounted = useRef(true);
  const live = useRef({ enabled, apiKey });
  live.current = { enabled, apiKey };

  const check = useCallback(async () => {
    cancel(timer);
    if (!mounted.current || !live.current.enabled) return;
    const id = ++seq.current;
    lastAsk.current = Date.now();
    setState((s) => ({ ...s, enabled: true, loading: true }));
    try {
      const r = await fetchBalance(live.current.apiKey.trim());
      if (!mounted.current || id !== seq.current || !live.current.enabled) return;
      if (r.ok) {
        const data = { usd: r.usd, usdSpendable: r.usdSpendable, usdPending: r.usdPending, nano: r.nano, subscription: r.subscription };
        setState({ enabled: true, loading: false, data, at: Date.now(), error: null });
      } else {
        setState((s) => ({ ...s, enabled: true, loading: false, error: r.message }));
      }
    } catch {
      if (!mounted.current || id !== seq.current || !live.current.enabled) return;
      setState((s) => ({ ...s, enabled: true, loading: false, error: 'Could not read the balance.' }));
    }
  }, []);
  const later = useCallback((ms: number) => {
    if (!mounted.current || !live.current.enabled) return;
    cancel(timer);
    timer.current = setTimeout(() => void check(), ms);
  }, [check]);

  useEffect(() => {
    if (!enabled) {
      seq.current++;
      cancel(timer);
      setState(BALANCE_OFF);
      return;
    }
    later(apiKey ? TYPED_KEY_MS : 0);
  }, [enabled, apiKey, later]);

  useEffect(() => {
    mounted.current = true;
    const onReturn = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAsk.current > ON_RETURN_MS) later(0);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      mounted.current = false;
      seq.current++;
      document.removeEventListener('visibilitychange', onReturn);
      cancel(timer);
    };
  }, [later]);

  const refresh = useCallback((force = false) => {
    if (force || Date.now() - lastAsk.current > ON_DEMAND_MS) later(0);
  }, [later]);
  const afterSpend = useCallback(() => later(AFTER_SPEND_MS), [later]);
  return { state, refresh, afterSpend };
}

/**
 * The OpenRouter account balance, read with the server's saved management key. Same event-driven lifecycle as
 * the NanoGPT balance (availability, after spending, return to the tab, on request); never periodic.
 * `revision` changes whenever the management key is saved, replaced or removed, so figures of the old key never linger.
 */
export function useOpenRouterBalance(enabled: boolean, revision: number): { state: OpenRouterBalanceState; refresh: (force?: boolean) => void; afterSpend: () => void } {
  const [state, setState] = useState<OpenRouterBalanceState>(OPENROUTER_BALANCE_OFF);
  const seq = useRef(0);
  const timer: Timer = useRef(null);
  const lastAsk = useRef(0);
  const blockedUntil = useRef(0);
  const busy = useRef(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  const live = useRef(enabled);
  live.current = enabled;

  const check = useCallback(async () => {
    cancel(timer);
    if (!mounted.current || !live.current) return;
    if (busy.current) {
      pending.current = true;
      return;
    }
    const wait = blockedUntil.current - Date.now();
    if (wait > 0) {
      timer.current = setTimeout(() => void check(), wait);
      return;
    }
    const id = ++seq.current;
    busy.current = true;
    lastAsk.current = Date.now();
    setState((s) => ({ ...s, enabled: true, loading: true }));
    try {
      const r = await fetchOpenRouterCredits();
      if (!mounted.current || id !== seq.current) return;
      busy.current = false;
      if (!live.current) {
        pending.current = false;
        return;
      }
      if (r.ok) {
        setState({ enabled: true, loading: false, data: { totalCredits: r.totalCredits, totalUsage: r.totalUsage, remaining: r.remaining }, at: Date.now(), error: null });
      } else {
        if (r.retryAfterSeconds) blockedUntil.current = Date.now() + r.retryAfterSeconds * 1000;
        setState((s) => ({ ...s, enabled: true, loading: false, error: r.message }));
      }
      if (pending.current) {
        pending.current = false;
        void check();
      }
    } catch {
      if (!mounted.current || id !== seq.current) return;
      busy.current = false;
      pending.current = false;
      if (!live.current) return;
      setState((s) => ({ ...s, enabled: true, loading: false, error: 'Could not read the OpenRouter balance.' }));
    }
  }, []);
  const later = useCallback((ms: number) => {
    if (!mounted.current || !live.current) return;
    cancel(timer);
    timer.current = setTimeout(() => void check(), ms);
  }, [check]);

  useEffect(() => {
    seq.current++;
    busy.current = false;
    pending.current = false;
    blockedUntil.current = 0;
    cancel(timer);
    setState(enabled ? { ...OPENROUTER_BALANCE_OFF, enabled: true } : OPENROUTER_BALANCE_OFF);
    if (enabled) later(0);
  }, [enabled, revision, later]);

  useEffect(() => {
    mounted.current = true;
    const onReturn = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAsk.current > ON_RETURN_MS) later(0);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      mounted.current = false;
      seq.current++;
      busy.current = false;
      pending.current = false;
      document.removeEventListener('visibilitychange', onReturn);
      cancel(timer);
    };
  }, [later]);

  const refresh = useCallback((force = false) => {
    if (force || Date.now() - lastAsk.current > ON_DEMAND_MS) later(0);
  }, [later]);
  const afterSpend = useCallback(() => later(OR_AFTER_SPEND_MS), [later]);
  return { state, refresh, afterSpend };
}
