import type { GenerateResponse, SpendBucket, SpendLedger, Story, Usage } from './types.ts';

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function good(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

const isUsd = (v: unknown) => typeof v === 'string' && v.trim().toUpperCase() === 'USD';

/** The US-dollar cost of one provider response, or null when the provider did not report USD. */
export function usdFromRaw(usage: unknown, pricing: unknown): number | null {
  const u = rec(usage);
  const p = rec(pricing);
  const direct = good(p?.costUsd);
  if (direct !== null) return direct;
  // Server-set OpenRouter or OpenCode marker: usage.cost is the amount charged in USD.
  if (p?.costSource === 'usage.cost' && isUsd(p.currency)) return good(u?.cost);
  if (isUsd(u?.currency)) {
    const c = good(u?.cost);
    if (c !== null) return c;
  }
  if (isUsd(p?.currency)) return good(p?.cost) ?? good(p?.amount);
  return null;
}

/** The pricing block of a response's provider extras: NanoGPT's x_nanogpt_pricing, or the OpenRouter or OpenCode marker. */
export function pricingOf(extras: unknown): unknown {
  const e = rec(extras);
  return e?.x_nanogpt_pricing ?? e?.x_openrouter ?? e?.x_opencode;
}

/** Same as usdFromRaw for a stored Usage, including usage saved before costUsd existed. */
export function usdOf(usage: Usage | null | undefined): number | null {
  if (!usage) return null;
  if (typeof usage.costUsd === 'number') return good(usage.costUsd);
  const d = rec(usage.diagnostics);
  return usdFromRaw(d?.usage, pricingOf(d));
}

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const microdollar = 0.000001;

/** Display provider dollars without rounding a small positive charge to "free". */
export function fmtUsd(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return 'unknown';
  if (usd !== 0 && Math.abs(usd) < microdollar) return usd < 0 ? '>-$0.000001' : '<$0.000001';
  return dollars.format(usd);
}

const bucket = (): SpendBucket => ({ usd: 0, requests: 0, unknown: 0 });

export function emptyLedger(since: number): SpendLedger {
  return { since, backfilled: false, narration: bucket(), media: bucket(), summary: bucket(), sheets: bucket(), tokens: 0 };
}

function rawTokens(usage: unknown): number {
  const u = rec(usage);
  return good(u?.total_tokens) ?? (good(u?.prompt_tokens) ?? 0) + (good(u?.completion_tokens) ?? 0);
}

/** What two stories spent, when one becomes part of the other. */
export function addLedgers(a: SpendLedger | undefined, b: SpendLedger | undefined): SpendLedger | undefined {
  if (!a || !b) return a ?? b;
  const sum = (x = bucket(), y = bucket()): SpendBucket => ({ usd: x.usd + y.usd, requests: x.requests + y.requests, unknown: x.unknown + y.unknown });
  return { since: Math.min(a.since, b.since), backfilled: a.backfilled || b.backfilled, narration: sum(a.narration, b.narration),
    media: sum(a.media, b.media), summary: sum(a.summary, b.summary), sheets: sum(a.sheets, b.sheets), tokens: (a.tokens ?? 0) + (b.tokens ?? 0) };
}

export type SpendKind = 'narration' | 'media' | 'summary' | 'sheets';

export interface SpendRequest {
  response?: GenerateResponse | null;
  purpose?: 'narration' | 'media' | 'sheets' | 'summary' | 'impersonate';
}

function add(b: SpendBucket, usd: number | null): SpendBucket {
  return usd === null
    ? { usd: b.usd, requests: b.requests + 1, unknown: b.unknown + 1 }
    : { usd: b.usd + usd, requests: b.requests + 1, unknown: b.unknown };
}

/** Refused by this server or by the provider before anything was generated. */
const NOT_SENT = new Set(['bad_request', 'no_key', 'invalid_key', 'forbidden', 'unauthorized', 'payload_too_large', 'invalid_endpoint', 'unsupported_media_type', 'rate_limited']);
function refused(res: GenerateResponse | null | undefined): boolean {
  if (!res || res.ok || res.accounting) return false;
  const status = res.error?.upstreamStatus;
  return status === undefined ? NOT_SENT.has(res.error?.code) : status >= 400 && status < 500 && status !== 408 && status !== 499;
}

/** A request may have reported its price before a stream error or cancellation. */
export function requestUsd(r: SpendRequest): number | null {
  const res = r.response;
  if (refused(res)) return 0;
  const evidence = res?.ok ? res : res?.accounting;
  return evidence ? usdFromRaw(evidence.usage, pricingOf(evidence.providerExtras)) : null;
}

/**
 * Returns a new ledger with the requests recorded. A sent request without a usable cost counts as unknown;
 * `inFlight` adds one unknown request for a request that was stopped before its response.
 */
export function recordSpend(ledger: SpendLedger | undefined, since: number, requests: SpendRequest[], inFlight = false, kind?: SpendKind): SpendLedger {
  const base = ledger ?? emptyLedger(since);
  const out: SpendLedger = { ...base, sheets: base.sheets ?? bucket(), tokens: base.tokens ?? 0 };
  for (const r of requests) {
    out.tokens! += rawTokens((r.response?.ok ? r.response : r.response?.accounting)?.usage);
    const k: SpendKind = kind ?? (r.purpose === 'media' ? 'media' : r.purpose === 'sheets' ? 'sheets' : r.purpose === 'summary' ? 'summary' : 'narration');
    out[k] = add(out[k] ?? bucket(), requestUsd(r));
  }
  if (inFlight) {
    const k: SpendKind = kind ?? 'narration';
    out[k] = add(out[k] ?? bucket(), null);
  }
  return out;
}

export function applySpend(story: Story, requests: SpendRequest[], inFlight = false, kind?: SpendKind): Story {
  if (!requests.length && !inFlight) return story;
  return { ...story, spend: recordSpend(story.spend, story.createdAt, requests, inFlight, kind) };
}

export interface SpendTotal {
  usd: number;
  requests: number;
  unknown: number;
}

export function ledgerTotal(l: SpendLedger | undefined): SpendTotal {
  const parts = l ? [l.narration, l.media, l.summary, ...(l.sheets ? [l.sheets] : [])] : [];
  return {
    usd: parts.reduce((a, b) => a + b.usd, 0),
    requests: parts.reduce((a, b) => a + b.requests, 0),
    unknown: parts.reduce((a, b) => a + b.unknown, 0),
  };
}

/** Show a lower bound when some requests did not report a USD cost. */
export function fmtTotal(t: SpendTotal): string {
  if (t.usd === 0 && t.unknown > 0) return 'unknown';
  if (t.unknown && t.usd > 0 && t.usd < microdollar) return '> $0.00';
  return t.unknown > 0 ? `≥ ${fmtUsd(t.usd)}` : fmtUsd(t.usd);
}

/** Session figure: same rule, from the in-memory accumulator. */
export type SessionSpend = SpendTotal;
export const emptySession = (): SessionSpend => ({ usd: 0, requests: 0, unknown: 0 });

export function sessionAdd(s: SessionSpend, requests: SpendRequest[], inFlight = false): SessionSpend {
  const next = { ...s };
  for (const r of requests) {
    const usd = requestUsd(r);
    next.requests++;
    if (usd === null) next.unknown++;
    else next.usd += usd;
  }
  if (inFlight) { next.requests++; next.unknown++; }
  return next;
}

/** Tokens of every stored version of every reply, for stories saved before the ledger counted them. */
export function storedTokens(turns: TurnLike[]): number {
  let n = 0;
  for (const t of turns) {
    for (const { rounds } of t.swipes?.length ? t.swipes : [t]) {
      for (const { usage: u } of rounds ?? []) n += u?.totalTokens ?? (u?.promptTokens ?? 0) + (u?.completionTokens ?? 0);
    }
  }
  return n;
}

interface RoundLike { usage: Usage | null; purpose?: 'narration' | 'media' | 'sheets' }
interface SwipeLike { rounds?: RoundLike[] }
interface TurnLike { source?: string; rounds?: RoundLike[]; swipes?: SwipeLike[] }

/** Spend across every stored version of a reply (selected or not); null when the reply has a single version. */
export function allVersionsTotal(t: TurnLike): SpendTotal | null {
  const swipes = t.swipes ?? [];
  if (swipes.length < 2) return null;
  const out: SpendTotal = { usd: 0, requests: 0, unknown: 0 };
  for (const s of swipes) {
    for (const r of s.rounds ?? []) {
      const usd = usdOf(r.usage);
      out.requests++;
      if (usd === null) out.unknown++;
      else out.usd += usd;
    }
  }
  return out;
}

/**
 * Rebuilds a ledger for a story saved before spending was recorded, from the rounds of every turn and swipe.
 * Chapter summaries, failed requests and deleted replies were never stored, so they are not included.
 */
export function backfillLedger(turns: TurnLike[], createdAt: number): SpendLedger {
  const l = emptyLedger(createdAt);
  let any = false;
  const take = (rounds: RoundLike[] | undefined) => {
    for (const r of rounds ?? []) {
      any = true;
      const k: SpendKind = r.purpose ?? 'narration';
      l[k] = add(l[k] ?? bucket(), usdOf(r.usage));
    }
  };
  for (const t of turns) {
    const swipes = t.swipes ?? [];
    if (swipes.length) for (const s of swipes) take(s.rounds);
    else take(t.rounds);
  }
  l.backfilled = any;
  l.tokens = storedTokens(turns);
  return l;
}
