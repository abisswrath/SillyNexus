/** What the app shows about an OpenCode Go subscription: its limits, what each reply used of them, and when models cost more. */
import type { RoundInfo } from './types.ts';

/** `none`: the workspace has no Go subscription. */
export type GoPlan = 'go' | 'go-plus' | 'go-teams' | 'none';
export const planName = (plan: string | null | undefined): string => (plan === 'go-plus' ? 'Go Plus' : plan === 'go-teams' ? 'Go Teams' : 'Go');

export interface GoMeter { percent: number | null; limited: boolean; resetsAt: string | null }
export interface GoLimits { rolling: GoMeter; weekly: GoMeter; monthly: GoMeter; plan: GoPlan | null; workspace: string | null }
export const GO_WINDOWS = [['rolling', '5 hours', '5 h'], ['weekly', 'Week', 'week'], ['monthly', 'Month', 'month']] as const;

export interface GoLimitsState {
  enabled: boolean;
  loading: boolean;
  data: GoLimits | null;
  /** When `data` was read. */
  at: number | null;
  /** The latest check's failure; earlier data stays visible. */
  error: string | null;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** "42% used · resets Mon, Dec 28, 5:30 PM". An unused limit has no real reset time yet. */
export const meterText = (m: GoMeter): string =>
  `${m.percent === null ? 'unknown' : `${m.percent}% used`}${m.limited ? ' · limit reached' : ''}${m.percent && m.resetsAt ? ` · resets ${when(m.resetsAt)}` : ''}`;

/** The limit that would stop play first. */
export function tightest(limits: GoLimits): { name: string; meter: GoMeter } {
  const all = GO_WINDOWS.map(([key, , name]) => ({ name, meter: limits[key] }));
  const rank = (m: GoMeter) => (m.limited ? 1000 : m.percent ?? -1);
  return all.reduce((a, b) => (rank(b.meter) > rank(a.meter) ? b : a));
}

export function goLimitsTitle(s: GoLimitsState): string {
  const lines = [`OpenCode ${planName(s.data?.plan)}${s.data?.workspace ? ` · ${s.data.workspace}` : ''}`];
  if (s.data) {
    for (const [key, label] of GO_WINDOWS) lines.push(`${label}: ${meterText(s.data[key])}`);
    if (s.at !== null) lines.push(`Checked at ${new Date(s.at).toLocaleTimeString('en-US')}.`);
  }
  if (s.error) lines.push(`${s.data ? 'The latest check failed' : 'Not available'}: ${s.error}`);
  else if (!s.data && s.loading) lines.push('Checking…');
  return lines.join('\n');
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

export interface GoBill {
  /** Part of the month's allowance this used, from 0 to 1. Null when OpenCode or its model list did not say. */
  month: number | null;
  /** Some of it was charged to the balance because the subscription did not cover it. */
  balance: boolean;
}

/**
 * What a reply used of the subscription. OpenCode reports each request at list price, and a model's monthly limit says how much of that
 * the plan covers: $1.50 on a model with a $15 limit is a tenth of the month (https://opencode.ai/docs/console/go/#usage-limits).
 */
export function goBill(rounds: readonly Pick<RoundInfo, 'usage'>[]): GoBill | null {
  let month: number | null = null, balance = false, any = false;
  for (const { usage } of rounds) {
    const d = obj(usage?.diagnostics), monthly = obj(obj(d?.x_opencode)?.monthly), bill = obj(obj(d?.usage)?.opencode);
    if (!monthly || !bill) continue;
    any = true;
    const limit = monthly[String(bill.billing_source)], list = bill.list_cost;
    if (bill.billing_source === 'balance') balance = true;
    else if (typeof limit === 'number' && limit > 0 && typeof list === 'number' && list >= 0) month = (month ?? 0) + list / limit;
  }
  return any ? { month, balance } : null;
}

/** The 5-hour limit is a fifth of the month, and the one a session of play runs into. */
export function ofFiveHours(month: number): string {
  const pct = month * 5 * 100, digits = pct < 1 ? 100 : pct < 10 ? 10 : 1;
  return pct > 0 && pct < 0.01 ? '<0.01%' : `${Math.round(pct * digits) / digits}%`;
}

/** Hours when a model costs `factor` times as much, in UTC. */
export interface PeakHours { factor: number; weekdays: boolean; hours: [from: string, to: string][] }

const HOUR = /^([01]\d|2[0-4]):[0-5]\d$/;
/** Reads the price rule OpenCode uses for DeepSeek. Another kind of rule is not guessed at. */
export function peakHours(multipliers: unknown): PeakHours | null {
  const rule = obj(Array.isArray(multipliers) && multipliers.length === 1 ? multipliers[0] : null), at = obj(rule?.when), days = obj(at?.utc_days)?.in;
  if (typeof rule?.factor !== 'number' || !Array.isArray(at?.any)) return null;
  const hours = at.any.map((slot): [string, string] => {
    const bounds = Object.assign({}, ...(Array.isArray(obj(slot)?.all) ? obj(slot)!.all as unknown[] : []).map((b) => obj(obj(b)?.utc_hours))) as { gte?: unknown; lt?: unknown };
    return [String(bounds.gte), String(bounds.lt)];
  });
  if (!hours.length || hours.some((h) => !h.every((t) => HOUR.test(t)))) return null;
  return { factor: rule.factor, weekdays: Array.isArray(days) && days.length < 7, hours };
}

/** The hours on the reader's own clock. The days stay OpenCode's, which are UTC. */
export function peakText({ factor, weekdays, hours }: PeakHours, now = new Date()): string {
  const local = (time: string) => {
    const d = new Date(now), [h, m] = time.split(':').map(Number);
    d.setUTCHours(h!, m!, 0, 0);
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  };
  return `Costs ×${factor} at peak hours: ${hours.map(([a, b]) => `${local(a)}–${local(b)}`).join(' and ')} your time${weekdays ? ', Monday to Friday (UTC)' : ''}.`;
}
