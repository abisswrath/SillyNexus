import { isOpenCodeGo, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL } from '../core/endpoint.ts';
import { GO_WINDOWS, meterText, planName } from '../core/openCode.ts';
import type { GoLimitsState } from '../core/openCode.ts';

export const OPENCODE_PLANS = [
  { id: 'opencode-go', label: 'OpenCode Go or Go Plus (subscription)', url: OPENCODE_GO_BASE_URL },
  { id: 'opencode', label: 'OpenCode (pay as you go)', url: OPENCODE_BASE_URL },
] as const;

/** What OpenCode asks of Go clients. Shown wherever Go can be chosen, before it is used. */
export const GoNote = () => (
  <p className="warn" data-testid="opencode-go-note">
    OpenCode designed Go for coding agents and says its clients should send that kind of traffic. SillyNexus is not a coding agent and always gives its own name, so OpenCode may limit or end your Go access. Its pay-as-you-go documentation does not ask for this.{' '}
    <a href="https://opencode.ai/docs/console/go/#where-can-i-use-it" target="_blank" rel="noreferrer">Read their rules</a>
  </p>
);

/** How much of the subscription is left. */
export function OpenCodeCard({ baseUrl, limits, onRefresh }: { baseUrl: string; limits: GoLimitsState; onRefresh: () => void }) {
  const { data } = limits, go = isOpenCodeGo(baseUrl);
  return (
    <section className="card stack" aria-labelledby="opencode-heading">
      <h3 id="opencode-heading">OpenCode{go ? ` ${planName(data?.plan)}` : ''}</h3>
      {go ? (
        <>
          {data && (
            <dl className="kv" data-testid="opencode-usage">
              {GO_WINDOWS.map(([key, label]) => [<dt key={`${key}-t`}>{label}</dt>, <dd key={`${key}-d`}>{meterText(data[key])}</dd>])}
            </dl>
          )}
          {limits.error && <p className="warn" role="alert">{limits.error}</p>}
          {limits.enabled
            ? <div className="row"><button type="button" disabled={limits.loading} onClick={onRefresh}>{limits.loading ? 'Checking…' : 'Check usage limits'}</button></div>
            : <p className="hint">Sign in or enter a key to see how much of the subscription is left.</p>}
          <p className="hint">The fullest limit is also shown at the top of the screen and checked after each reply. All Go models share these limits. Replies that Go covers cost $0, and each one shows how much of the 5-hour limit it used.</p>
          <p className="hint">If you turned on <strong>Use balance</strong> in OpenCode, it goes on after a limit by charging your balance. SillyNexus tells you when that happens.</p>
        </>
      ) : (
        <p className="hint">Each reply shows what OpenCode charged for it. Add credit and set budgets in the <a href="https://opencode.ai/console" target="_blank" rel="noreferrer">OpenCode Console</a>. Its free models work only inside OpenCode, so they are not listed here.</p>
      )}
      <p className="hint">Some models, such as DeepSeek V4 Pro and LongCat, run outside Europe and the United States, for example in China. They are only listed once an owner or admin of the workspace allows it in the Console, under Settings › Privacy › Regions › <strong>Global</strong>.</p>
    </section>
  );
}
