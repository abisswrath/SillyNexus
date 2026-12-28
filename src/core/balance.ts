import { goLimitsTitle, tightest, type GoLimitsState } from './openCode.ts';
import { fmtUsd } from './spend.ts';

/** The NanoGPT account state returned by the SillyNexus server's /api/balance. */
export interface Balance {
  usd: number | null;
  usdSpendable: number | null;
  usdPending: number | null;
  nano: number | null;
  subscription: { active: boolean; state: string | null; weeklyUsed: number | null; weeklyRemaining: number | null } | null;
}

/** What the app currently knows about the balance. */
export interface BalanceState {
  /** True for the NanoGPT preset when a typed or saved key is available. */
  enabled: boolean;
  loading: boolean;
  data: Balance | null;
  /** When `data` was read. */
  at: number | null;
  /** The latest check's failure; earlier data stays visible. */
  error: string | null;
}

export const BALANCE_OFF: BalanceState = { enabled: false, loading: false, data: null, at: null, error: null };

/** The figure for the header: USD balance, "…" during the first check, "—" when unknown. */
export function balanceText(s: BalanceState): string {
  const usd = s.data?.usd;
  if (typeof usd === 'number' && Number.isFinite(usd)) return fmtUsd(usd);
  return s.loading ? '…' : '—';
}

/** OpenRouter account credits (USD), as reported by GET /api/v1/credits. Remaining is total credits minus total usage. */
export interface OpenRouterCredits {
  totalCredits: number;
  totalUsage: number;
  remaining: number;
}

export interface OpenRouterBalanceState {
  enabled: boolean;
  loading: boolean;
  data: OpenRouterCredits | null;
  at: number | null;
  error: string | null;
}

export const OPENROUTER_BALANCE_OFF: OpenRouterBalanceState = { enabled: false, loading: false, data: null, at: null, error: null };

export const OPENROUTER_DELAY_NOTE = 'Provider accounting can lag behind a request; the figure is as of the last check.';

/** Header figure: remaining USD, "…" during the first check, "—" when unknown. Never 0 for unknown. */
export function openRouterBalanceText(s: OpenRouterBalanceState): string {
  if (s.data) return fmtUsd(s.data.remaining);
  return s.loading ? '…' : '—';
}

export function openRouterBalanceTitle(s: OpenRouterBalanceState): string {
  const lines = ['OpenRouter account balance (USD).'];
  if (s.data) {
    lines.push(`Remaining: ${fmtUsd(s.data.remaining)}`, `Total credits: ${fmtUsd(s.data.totalCredits)}`, `Total usage: ${fmtUsd(s.data.totalUsage)}`);
    if (s.at !== null) lines.push(`Checked at ${new Date(s.at).toLocaleTimeString('en-US')}.`);
  }
  if (s.error) lines.push(`${s.data ? 'The latest check failed; showing the last known value' : 'Not available'}: ${s.error}`);
  else if (!s.data && s.loading) lines.push('Checking…');
  lines.push(OPENROUTER_DELAY_NOTE);
  return lines.join('\n');
}

/** What the header shows about the connected account: "…" during the first check, "—" when unknown. */
export interface AccountFigure { label: string; name: string; text: string; title: string }
export const nanoFigure = (s: BalanceState): AccountFigure => ({ label: 'balance', name: 'NanoGPT balance', text: balanceText(s), title: balanceTitle(s) });
export const openRouterFigure = (s: OpenRouterBalanceState): AccountFigure => ({ label: 'OR balance', name: 'OpenRouter account balance', text: openRouterBalanceText(s), title: openRouterBalanceTitle(s) });
/** The limit that would stop play first. */
export function goFigure(s: GoLimitsState): AccountFigure {
  const top = s.data && tightest(s.data), percent = top?.meter.percent;
  return {
    label: `Go ${top?.name ?? 'limits'}`, name: `OpenCode Go limits${top ? `, ${top.name}` : ''}`,
    text: top?.meter.limited ? 'used up' : typeof percent === 'number' ? `${percent}%` : s.loading ? '…' : '—', title: goLimitsTitle(s),
  };
}

export function balanceTitle(s: BalanceState): string {
  const lines = ['NanoGPT account balance (USD).'];
  if (s.data) {
    lines.push(`Balance: ${fmtUsd(s.data.usd)}`);
    if (s.data.usdSpendable !== null) lines.push(`Spendable: ${fmtUsd(s.data.usdSpendable)}`);
    if (s.data.usdPending !== null) lines.push(`Pending usage: ${fmtUsd(s.data.usdPending)}`);
    if (s.at !== null) lines.push(`Checked at ${new Date(s.at).toLocaleTimeString('en-US')}.`);
  }
  if (s.error) lines.push(`${s.data ? 'The latest check failed' : 'Not available'}: ${s.error}`);
  else if (!s.data && s.loading) lines.push('Checking…');
  return lines.join('\n');
}
