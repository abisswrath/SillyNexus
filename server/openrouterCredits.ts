/** OpenRouter account credits (GET /api/v1/credits) with a management key. The key only ever goes to this fixed path. */

export const OPENROUTER_CREDITS_ORIGIN = 'https://openrouter.ai';
const CREDITS_PATH = '/api/v1/credits';
const MAX_CREDITS_BYTES = 64 * 1024;
const DEFAULT_BACKOFF_S = 60;
const MAX_BACKOFF_S = 600;

export type CreditsResult =
  | { ok: true; totalCredits: number; totalUsage: number; remaining: number }
  | { ok: false; status: number; code: string; message: string; retryAfterSeconds?: number };

const fail = (status: number, code: string, message: string, retryAfterSeconds?: number): CreditsResult => ({
  ok: false,
  status,
  code,
  message,
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
});

const total = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Parses the documented { data: { total_credits, total_usage } } payload; anything else is a failure, never zero. */
export function parseCredits(body: unknown): CreditsResult {
  const data = body && typeof body === 'object' ? (body as { data?: unknown }).data : null;
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const totalCredits = total(d?.total_credits);
  const totalUsage = total(d?.total_usage);
  if (totalCredits === null || totalUsage === null) return fail(502, 'bad_payload', 'OpenRouter returned an unexpected balance response.');
  return { ok: true, totalCredits, totalUsage, remaining: totalCredits - totalUsage };
}

async function readCapped(r: Response): Promise<string | null> {
  if (!r.body) return '';
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_CREDITS_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

import { createHash } from 'node:crypto';

const keyHash = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

/**
 * Asks OpenRouter for the credits. Requests for the same key share one call, and after a 429 no call is made
 * until the provider's retry time has passed. Error messages are fixed text and never contain the key.
 */
export function createCreditsClient(origin: () => string, timeoutMs = 15_000) {
  const inflight = new Map<string, Promise<CreditsResult>>();
  const blocked = new Map<string, number>();
  const pruneBlocked = (now: number) => {
    for (const [k, exp] of blocked) if (exp <= now) blocked.delete(k);
  };
  const once = async (key: string, kh: string): Promise<CreditsResult> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(`${origin()}${CREDITS_PATH}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        redirect: 'manual',
        signal: ac.signal,
      });
      if (r.status >= 300 && r.status < 400) { await r.body?.cancel().catch(() => undefined); return fail(502, 'redirect_denied', 'OpenRouter answered with a redirect, which is not followed.'); }
      if (r.status === 401) { await r.body?.cancel().catch(() => undefined); return fail(502, 'credential_rejected', 'OpenRouter rejected the management key (invalid or expired).'); }
      if (r.status === 403) { await r.body?.cancel().catch(() => undefined); return fail(502, 'credential_forbidden', 'The management key does not have permission to read the account credits. Use an organization-scoped (not workspace-scoped) management key.'); }
      if (r.status === 429) {
        const wait = Math.min(MAX_BACKOFF_S, Math.max(1, Number(r.headers.get('retry-after')) || DEFAULT_BACKOFF_S));
        await r.body?.cancel().catch(() => undefined);
        const now = Date.now();
        pruneBlocked(now);
        blocked.set(kh, now + wait * 1000);
        return fail(429, 'rate_limited', 'OpenRouter is limiting balance checks. Try again shortly.', wait);
      }
      if (!r.ok) { await r.body?.cancel().catch(() => undefined); return fail(502, 'upstream_error', `OpenRouter could not return the balance (HTTP ${r.status}).`); }
      const text = await readCapped(r);
      if (text === null) return fail(502, 'bad_payload', 'OpenRouter returned an unexpectedly large balance response.');
      try {
        return parseCredits(JSON.parse(text));
      } catch {
        return fail(502, 'bad_payload', 'OpenRouter returned an unexpected balance response.');
      }
    } catch {
      return fail(502, 'unreachable', ac.signal.aborted ? 'OpenRouter did not answer in time.' : 'Could not reach OpenRouter.');
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    get(key: string): Promise<CreditsResult> {
      const kh = keyHash(key);
      const now = Date.now();
      const until = blocked.get(kh) ?? 0;
      if (now < until) return Promise.resolve(fail(429, 'rate_limited', 'OpenRouter is limiting balance checks. Try again shortly.', Math.ceil((until - now) / 1000)));
      if (until) blocked.delete(kh);
      const running = inflight.get(kh);
      if (running) return running;
      const p = once(key, kh).finally(() => inflight.delete(kh));
      inflight.set(kh, p);
      return p;
    },
    forget(key: string | undefined): void {
      if (key) blocked.delete(keyHash(key));
    },
  };
}
