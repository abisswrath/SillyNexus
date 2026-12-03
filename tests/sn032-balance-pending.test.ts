import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A minimal hook runner: synthetic only, no DOM and no network.
type Slot = { v?: unknown; deps?: unknown[]; cleanup?: (() => void) | void };
const h = vi.hoisted(() => ({ slots: [] as unknown[], i: 0, effects: [] as (() => void)[], rerender: () => {} }));
const gate = vi.hoisted(() => ({ calls: 0, waiting: [] as ((r: unknown) => void)[] }));

vi.mock('react', () => {
  const slot = () => (h.slots[h.i] ??= {} as Slot) as Slot;
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  return {
    useRef: (init: unknown) => { const s = slot(); h.i++; return (s.v ??= { current: init }); },
    useState: (init: unknown) => {
      const s = slot(); h.i++;
      if (!('v' in s)) s.v = init;
      return [s.v, (n: unknown) => { s.v = typeof n === 'function' ? (n as (p: unknown) => unknown)(s.v) : n; }];
    },
    useCallback: (fn: unknown, deps: unknown[]) => {
      const s = slot(); h.i++;
      if (!same(s.deps, deps)) { s.v = fn; s.deps = deps; }
      return s.v;
    },
    useEffect: (fn: () => (() => void) | void, deps: unknown[]) => {
      const s = slot(); h.i++;
      if (same(s.deps, deps)) return;
      s.deps = deps;
      h.effects.push(() => { if (typeof s.cleanup === 'function') s.cleanup(); s.cleanup = fn(); });
    },
  };
});

vi.mock('../src/api.ts', () => ({
  fetchBalance: vi.fn(),
  fetchOpenRouterCredits: vi.fn(() => { gate.calls++; return new Promise((res) => gate.waiting.push(res)); }),
}));

const { useOpenRouterBalance } = await import('../src/components/useBalance.ts');

type Hook = ReturnType<typeof useOpenRouterBalance>;
let hook: Hook;
const render = (enabled: boolean, revision: number) => {
  h.i = 0;
  hook = useOpenRouterBalance(enabled, revision);
  const run = h.effects.splice(0);
  run.forEach((e) => e());
  return hook;
};
const ok = (remaining: number) => ({ ok: true, totalCredits: 20, totalUsage: 20 - remaining, remaining, checkedAt: 0 });
const settle = async (r: unknown) => { gate.waiting.shift()!(r); await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => {
  vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: () => {}, removeEventListener: () => {} });
  vi.useFakeTimers();
  h.slots = [];
  h.effects = [];
  gate.calls = 0;
  gate.waiting = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('OpenRouter balance: refresh intent during an in-flight check', () => {
  it('runs exactly one follow-up after events that arrive while a check is in flight', async () => {
    render(true, 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.calls).toBe(1);
    hook.afterSpend();
    await vi.advanceTimersByTimeAsync(3000);
    hook.afterSpend();
    await vi.advanceTimersByTimeAsync(3000);
    expect(gate.calls).toBe(1);
    await settle(ok(7));
    expect(gate.calls).toBe(2);
    await settle(ok(6));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gate.calls).toBe(2);
  });

  it('does not drain when nothing arrived during the check', async () => {
    render(true, 0);
    await vi.advanceTimersByTimeAsync(0);
    await settle(ok(7));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gate.calls).toBe(1);
  });

  it('waits for the retry-after window before the pending follow-up', async () => {
    render(true, 0);
    await vi.advanceTimersByTimeAsync(0);
    hook.afterSpend();
    await vi.advanceTimersByTimeAsync(3000);
    await settle({ ok: false, message: 'Rate limited.', retryAfterSeconds: 30 });
    expect(gate.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(gate.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(gate.calls).toBe(2);
  });

  it('drops the pending follow-up and the stale result on a revision change', async () => {
    render(true, 0);
    await vi.advanceTimersByTimeAsync(0);
    hook.afterSpend();
    await vi.advanceTimersByTimeAsync(3000);
    render(true, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.calls).toBe(2);
    await settle(ok(1));
    expect(gate.calls).toBe(2);
    await settle(ok(5));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gate.calls).toBe(2);
  });

  it('drops the pending follow-up when disabled', async () => {
    render(true, 0);
    await vi.advanceTimersByTimeAsync(0);
    hook.afterSpend();
    await vi.advanceTimersByTimeAsync(3000);
    render(false, 0);
    await settle(ok(7));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gate.calls).toBe(1);
  });
});
