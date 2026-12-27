import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchOpenCodeUsage } from '../api.ts';
import type { OpenCodeMeter, OpenCodeUsage } from '../api.ts';
import { isOpenCodeGo, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL } from '../core/endpoint.ts';

export const OPENCODE_PLANS = [
  { id: 'opencode-go', label: 'OpenCode Go (subscription)', url: OPENCODE_GO_BASE_URL },
  { id: 'opencode', label: 'OpenCode (pay as you go)', url: OPENCODE_BASE_URL },
] as const;

/** What OpenCode asks of Go clients. Shown wherever Go can be chosen, before it is used. */
export const GoNote = () => (
  <p className="warn" data-testid="opencode-go-note">
    OpenCode designed Go for coding agents and says its clients should send that kind of traffic. SillyNexus is not a coding agent and always gives its own name, so OpenCode may limit or end your Go access. Its pay-as-you-go documentation does not ask for this.{' '}
    <a href="https://opencode.ai/docs/console/go/#where-can-i-use-it" target="_blank" rel="noreferrer">Read their rules</a>
  </p>
);

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const LIMITS: readonly (readonly [keyof OpenCodeUsage, string])[] = [['rolling', '5 hours'], ['weekly', 'Week'], ['monthly', 'Month']];
const shown = (m: OpenCodeMeter) => `${m.percent === null ? 'unknown' : `${m.percent}% used`}${m.limited ? ' · limit reached' : ''}${m.percent && m.resetsAt ? ` · resets ${when(m.resetsAt)}` : ''}`;

/** The OpenCode side of the connection page: how much of the subscription is left and where the key comes from. */
export function OpenCodeCard({ baseUrl, apiKey, keyReady }: { baseUrl: string; apiKey: string; keyReady: boolean }) {
  const go = isOpenCodeGo(baseUrl);
  const [usage, setUsage] = useState<OpenCodeUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const typed = apiKey.trim();
  const check = useCallback(async () => {
    setBusy(true);
    const r = await fetchOpenCodeUsage(typed);
    if (!mounted.current) return;
    setBusy(false);
    if (r.ok) { setUsage({ rolling: r.rolling, weekly: r.weekly, monthly: r.monthly }); setError(null); } else { setUsage(null); setError(r.message); }
  }, [typed]);
  // The saved key is read once when the page opens; a key being typed waits for the button.
  useEffect(() => {
    setUsage(null);
    setError(null);
    if (go && keyReady && !typed) void check();
  }, [go, keyReady, typed, check]);

  return (
    <section className="card stack" aria-labelledby="opencode-heading">
      <h3 id="opencode-heading">{go ? 'OpenCode Go' : 'OpenCode'}</h3>
      {go ? (
        <>
          {usage && (
            <dl className="kv" data-testid="opencode-usage">
              {LIMITS.map(([key, label]) => [<dt key={`${key}-t`}>{label}</dt>, <dd key={`${key}-d`}>{shown(usage[key])}</dd>])}
            </dl>
          )}
          {error && <p className="warn" role="alert">{error}</p>}
          {keyReady || typed
            ? <div className="row"><button type="button" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check usage limits'}</button></div>
            : <p className="hint">Enter or save your OpenCode key to see how much of the subscription is left.</p>}
          <p className="hint">Replies covered by Go cost $0. The model list shows list prices: they decide how fast each model uses up your limits.</p>
        </>
      ) : (
        <p className="hint">Each reply shows what OpenCode charged for it. Add credit and set budgets in the <a href="https://opencode.ai/console" target="_blank" rel="noreferrer">OpenCode Console</a>. Its free models work only inside OpenCode, so they are not listed here.</p>
      )}
      <p className="hint">Create the key in the Console under <strong>API keys</strong>. The same key works for both plans if your workspace has them. DeepSeek and a few others also need <strong>Global</strong> under Settings › Privacy › Regions there.</p>
    </section>
  );
}
