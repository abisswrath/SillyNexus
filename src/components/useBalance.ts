import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { fetchBalance, fetchOpenCodeUsage, fetchOpenRouterCredits } from '../api.ts';
import { BALANCE_OFF, OPENROUTER_BALANCE_OFF } from '../core/balance.ts';
import type { Balance, OpenRouterBalanceState } from '../core/balance.ts';
import type { GoLimits } from '../core/openCode.ts';

/** OpenRouter's accounting is not documented as instant, so the check waits a little longer after a spend. */
const OR_AFTER_SPEND_MS = 3000;

/** NanoGPT settles a charge shortly after the reply, so the check waits this long after the last recorded spend. */
const AFTER_SPEND_MS = 1500;
/** OpenCode knows the cost before it updates the limits. */
const GO_AFTER_SPEND_MS = 3000;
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

interface Reading<T> { enabled: boolean; loading: boolean; data: T | null; at: number | null; error: string | null }
interface Reader<T> { state: Reading<T>; refresh: (force?: boolean) => void; afterSpend: () => void }

/**
 * An account figure read through the SillyNexus server, which uses the typed key or what it has saved.
 * Checked when it becomes available, after spending, on return to the tab and on request: never on a timer,
 * and never with a model request. `revision` changes when another account is connected, so its predecessor's figures do not linger.
 */
function useReading<T extends object>(enabled: boolean, apiKey: string, revision: number, afterSpendMs: number, read: (apiKey: string) => Promise<({ ok: true } & T) | { ok: false; message: string }>, failed: string): Reader<T> {
  const [state, setState] = useState<Reading<T>>(BALANCE_OFF as Reading<T>);
  const seq = useRef(0);
  const timer: Timer = useRef(null);
  const lastAsk = useRef(0);
  const shown = useRef(revision);
  const mounted = useRef(true);
  const live = useRef({ enabled, apiKey });
  live.current = { enabled, apiKey };

  const check = useCallback(async () => {
    cancel(timer);
    if (!mounted.current || !live.current.enabled) return;
    const id = ++seq.current;
    lastAsk.current = Date.now();
    setState((s) => ({ ...s, enabled: true, loading: true }));
    let r: ({ ok: true } & T) | { ok: false; message: string };
    try { r = await read(live.current.apiKey.trim()); } catch { r = { ok: false, message: failed }; }
    if (!mounted.current || id !== seq.current || !live.current.enabled) return;
    if (r.ok) {
      const { ok: _ok, ...data } = r;
      setState({ enabled: true, loading: false, data: data as unknown as T, at: Date.now(), error: null });
    } else {
      const { message } = r;
      setState((s) => ({ ...s, enabled: true, loading: false, error: message }));
    }
  }, [read, failed]);
  const later = useCallback((ms: number) => {
    if (!mounted.current || !live.current.enabled) return;
    cancel(timer);
    timer.current = setTimeout(() => void check(), ms);
  }, [check]);

  useEffect(() => {
    if (!enabled || shown.current !== revision) {
      shown.current = revision;
      seq.current++;
      cancel(timer);
      setState(BALANCE_OFF as Reading<T>);
    }
    if (enabled) later(apiKey ? TYPED_KEY_MS : 0);
  }, [enabled, apiKey, revision, later]);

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
  const afterSpend = useCallback(() => later(afterSpendMs), [later, afterSpendMs]);
  return { state, refresh, afterSpend };
}

export const useBalance = (enabled: boolean, apiKey: string): Reader<Balance> =>
  useReading(enabled, apiKey, 0, AFTER_SPEND_MS, fetchBalance, 'Could not read the balance.');

/** How much of an OpenCode Go subscription is used. */
export const useGoLimits = (enabled: boolean, apiKey: string, revision: number): Reader<GoLimits> =>
  useReading(enabled, apiKey, revision, GO_AFTER_SPEND_MS, fetchOpenCodeUsage, 'Could not read the usage limits.');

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
