import type { Usage } from './types.ts';
import { pricingOf, usdFromRaw } from './spend.ts';

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function sanitize(v: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '\u2026' : v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitize(x, depth + 1));
  const o = obj(v);
  if (o) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).slice(0, 40)) out[k] = sanitize(o[k], depth + 1);
    return out;
  }
  return undefined;
}

/**
 * Normalizes OpenAI-style usage. Missing fields stay null (unknown), a reported 0 stays 0.
 * Cost is the raw provider-reported usage.cost when it is a finite number; no currency is asserted.
 */
export function normalizeUsage(raw: unknown, rawExtras?: Record<string, unknown> | null): Usage | null {
  const extras = obj(rawExtras) ?? {};
  const u = obj(raw);
  if (!u && Object.keys(extras).length === 0) return null;
  const details = obj(u?.prompt_tokens_details);
  const nanogptPricing = obj(extras.x_nanogpt_pricing);
  // Recognize OpenAI, Anthropic, DeepSeek (`prompt_cache_hit_tokens`), and NanoGPT pricing cache aliases without double-summing (F17).
  const read =
    num(u?.cache_read_input_tokens) ??
    num(details?.cached_tokens) ??
    num(u?.prompt_cache_hit_tokens) ??
    num(nanogptPricing?.cacheReadInputTokens);
  const write =
    num(u?.cache_creation_input_tokens) ??
    num(details?.cache_write_tokens) ??
    num(nanogptPricing?.cacheCreationInputTokens);
  const reasoning = num(obj(u?.completion_tokens_details)?.reasoning_tokens) ?? num(u?.reasoning_tokens);
  // OpenCode also lists what it billed, the same way for every model, with cached input apart. Some models leave it out of prompt_tokens.
  const billed = obj(obj(u?.opencode)?.tokens);
  const billedRead = num(billed?.cache_read), billedWrite = (num(billed?.cache_write_5m) ?? 0) + (num(billed?.cache_write_1h) ?? 0);
  const prompt = num(u?.prompt_tokens), whole = billed ? (num(billed.input) ?? 0) + (billedRead ?? 0) + billedWrite : 0;
  const diagnostics: Record<string, unknown> = {};
  if (u) diagnostics.usage = sanitize(u);
  for (const [k, v] of Object.entries(extras)) diagnostics[k] = sanitize(v);
  return {
    promptTokens: whole > (prompt ?? 0) ? whole : prompt,
    completionTokens: num(u?.completion_tokens),
    ...(reasoning !== null ? { reasoningTokens: reasoning } : {}),
    totalTokens: num(u?.total_tokens),
    cacheReadTokens: read ?? billedRead,
    cacheWriteTokens: write ?? (billed ? billedWrite : null),
    cost: typeof u?.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null,
    costUsd: usdFromRaw(u, pricingOf(extras)),
    diagnostics,
  };
}
