import type { Story } from '../core/types.ts';
import { SA_NOTE, emptySession, fmtSA, fmtTotal, ledgerTotal } from '../core/spend.ts';
import type { SessionSpend } from '../core/spend.ts';
import { balanceText, balanceTitle, openRouterBalanceText, openRouterBalanceTitle } from '../core/balance.ts';
import type { BalanceState, OpenRouterBalanceState } from '../core/balance.ts';
import { fmtPct, fmtTokens, hasModelRequests, statsOf } from './stats.ts';

const Glyph = () => (
  <svg className="m-glyph" viewBox="0 0 12 12" width="9" height="9" aria-hidden="true" focusable="false">
    <path d="M6 1l1.6 3.4L11 6 7.6 7.6 6 11 4.4 7.6 1 6l3.4-1.6z" fill="currentColor" />
  </svg>
);

const comboV = (v: string) => (v === 'unknown' ? '—' : v.replace(/^(≥ )?(.*?)( SA)?$/, '$1$2'));

/** The NanoGPT balance as a meter cell; "…" and "—" read as not yet known. */
const BalanceCell = ({ state, openRouter = false }: { state: BalanceState | OpenRouterBalanceState; openRouter?: boolean }) => {
  const text = openRouter ? openRouterBalanceText(state as OpenRouterBalanceState) : balanceText(state as BalanceState);
  return (
    <span className={`m-cell m-balance${text === '—' || text === '…' ? ' unknown' : ''}`} data-testid="balance-cell">
      <span className="m-l">{openRouter ? 'OR balance' : 'balance'}</span>
      <span className="m-v">{text}</span>
    </span>
  );
};

/** The balance on screens without the story meter (the library). Pressing it checks again. */
export function BalancePill({ state, onRefresh, openRouter = false }: { state: BalanceState | OpenRouterBalanceState; onRefresh: () => void; openRouter?: boolean }) {
  const text = openRouter ? openRouterBalanceText(state as OpenRouterBalanceState) : balanceText(state as BalanceState);
  const title = openRouter ? openRouterBalanceTitle(state as OpenRouterBalanceState) : balanceTitle(state as BalanceState);
  const spoken = text === '—' ? 'unknown' : text === '…' ? 'checking' : text;
  return (
    <button type="button" className="meter bar-balance" onClick={onRefresh} title={`${title}\nPress to check again.`} aria-label={`${openRouter ? 'OpenRouter account' : 'NanoGPT'} balance: ${spoken}. Check again.`}>
      <BalanceCell state={state} openRouter={openRouter} />
    </button>
  );
}

/** Compact header readout: last reply, this session and the story total in SillyArcane, the NanoGPT balance, plus context and cache. Opens the inspector. */
export function HeaderMeter({ story, session = emptySession(), balance = null, orBalance = null, onOpen }: { story: Story; session?: SessionSpend; balance?: BalanceState | null; orBalance?: OpenRouterBalanceState | null; onOpen: () => void }) {
  const last = [...story.turns].reverse().find(hasModelRequests);
  const s = last ? statsOf(last) : null;
  const total = ledgerTotal(story.spend);
  const lastSa = fmtSA(s?.costUsd ?? null);
  const sessionSa = fmtTotal(session);
  const totalSa = fmtTotal(total);
  const title = [
    `${SA_NOTE}. Amounts are shown only when the provider reported USD.`,
    `Last reply: ${lastSa}`,
    `This session: ${sessionSa} (this tab since the story was opened)`,
    `Story total: ${totalSa}${total.unknown ? ` (${total.unknown} of ${total.requests} requests had no reported cost)` : ''}`,
    `Context: prompt ${fmtTokens(s?.contextTokens ?? null)} tokens, cache ${fmtPct(s?.cacheRatio ?? null)}`,
    ...(balance ? [balanceTitle(balance)] : []),
    ...(orBalance ? [openRouterBalanceTitle(orBalance)] : []),
    'Click to open the request inspector.',
  ].join('\n');
  const cell = (label: string, value: string, cls = '') => (
    <span className={`m-cell ${cls}${value === 'unknown' ? ' unknown' : ''}`}>
      <span className="m-l">{label}</span>
      <span className="m-v">{value === 'unknown' ? '—' : value}</span>
    </span>
  );
  return (
    <button type="button" className="meter" onClick={onOpen} title={title} aria-label={`Usage. ${title.replace(/\n\s*/g, ' ')}`}>
      {cell('ctx', fmtTokens(s?.contextTokens ?? null), 'm-opt')}
      {cell('cache', fmtPct(s?.cacheRatio ?? null), 'm-opt')}
      {cell('last', lastSa, 'm-last')}
      {cell('session', sessionSa, 'm-session')}
      <span className="m-cell m-total">
        <span className="m-l"><Glyph /> total</span>
        <span className="m-v">{totalSa}</span>
      </span>
      <span className="m-cell m-combo">
        <span className="m-l">session · <Glyph /> total</span>
        <span className="m-v">{comboV(sessionSa)} · <b>{comboV(totalSa)}</b>{sessionSa.endsWith(' SA') || totalSa.endsWith(' SA') ? ' SA' : ''}</span>
      </span>
      {balance && <BalanceCell state={balance} />}
      {orBalance && <BalanceCell state={orBalance} openRouter />}
    </button>
  );
}
