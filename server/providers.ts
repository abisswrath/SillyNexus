import { localKeyApplies, validateEndpoint } from '../src/core/endpoint.ts';
import { openRouterModelParts, parseOpenRouterEndpoints, parseProviderDiscovery, providerKind } from '../src/core/providers.ts';
import type { ProviderErrorCode, ProviderResult } from '../src/core/providers.ts';

export const MAX_PROVIDER_BYTES = 2 * 1024 * 1024;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 15_000;
export const NANOGPT_API_ORIGIN = 'https://api.nano-gpt.com';
export const OPENROUTER_API_ORIGIN = 'https://openrouter.ai';

export interface ProviderLoadOptions {
  /** Test seam: replaces https://api.nano-gpt.com or https://openrouter.ai. */
  origin?: string;
  /** Mirrors AppOptions.serverKeyHosts; when set, the https requirement is relaxed (test seam). */
  serverKeyHosts?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
}

const fail = (code: ProviderErrorCode, message: string): ProviderResult => ({ ok: false, code, message });

/**
 * One-shot read of the public provider list (NanoGPT) or endpoint list (OpenRouter) for a model. Sends no credentials,
 * never follows redirects, caps size and time. Only NanoGPT and OpenRouter connections are accepted.
 */
export async function loadModelProviders(baseUrl: string, model: string, options: ProviderLoadOptions = {}, signal?: AbortSignal): Promise<ProviderResult> {
  const ep = validateEndpoint(baseUrl);
  if (!ep.ok) return fail('invalid_endpoint', ep.reason);
  const nano = options.serverKeyHosts ? localKeyApplies(ep.url, options.serverKeyHosts, false) : providerKind(ep.url) === 'nanogpt';
  const router = !nano && providerKind(ep.url) === 'openrouter';
  if (!nano && !router) return fail('not_nanogpt', 'Provider selection is available only on a NanoGPT or OpenRouter connection.');
  const label = router ? 'OpenRouter' : 'NanoGPT';
  const id = model.trim();
  if (!id || id.length > 200) return fail('invalid_endpoint', 'A model ID is required.');
  let url: string;
  if (router) {
    const parts = openRouterModelParts(id);
    if (!parts) return fail('invalid_endpoint', 'OpenRouter models are named author/model.');
    url = `${options.origin ?? OPENROUTER_API_ORIGIN}/api/v1/models/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}/endpoints`;
  } else {
    url = `${options.origin ?? NANOGPT_API_ORIGIN}/api/models/${encodeURIComponent(id)}/providers`;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort('timeout'), options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS);
  const onAbort = () => ac.abort('client');
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const up = await fetch(url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal: ac.signal });
    if (up.status >= 300 && up.status < 400) {
      await up.body?.cancel();
      return fail('redirect_blocked', `${label} tried to redirect the provider request. Redirects are blocked.`);
    }
    if (up.status === 404) {
      await up.body?.cancel();
      return fail('not_found', `${label} has no provider list for this model.`);
    }
    if (!up.ok) {
      await up.body?.cancel();
      return fail('upstream_error', `${label} returned HTTP ${up.status} for the provider list. Retry later.`);
    }
    const text = await readCapped(up, options.maxBytes ?? MAX_PROVIDER_BYTES);
    if (text === null) return fail('too_large', 'The provider list is too large to load.');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return fail('bad_upstream_response', `${label} did not return a JSON provider list.`);
    }
    const discovery = router ? parseOpenRouterEndpoints(json) : parseProviderDiscovery(json);
    if (!discovery) return fail('bad_upstream_response', `The ${label} provider list had an unexpected shape.`);
    return { ok: true, discovery };
  } catch {
    if (ac.signal.aborted) {
      return ac.signal.reason === 'timeout' ? fail('timeout', `${label} did not answer in time. Retry.`) : fail('aborted', 'Provider list request cancelled.');
    }
    return fail('unreachable', `Could not reach ${label}. Check your connection.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readCapped(up: Response, max: number): Promise<string | null> {
  if (!up.body) return '';
  const reader = up.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
