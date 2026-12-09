import { isVenice, localKeyApplies, validateEndpoint } from '../src/core/endpoint.ts';
import { openRouterModelParts, parseOpenRouterEndpoints, parseProviderDiscovery, parseVeniceMetrics, providerKind } from '../src/core/providers.ts';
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
  /** Regular OpenRouter inference key only; authenticated endpoint metrics are not public. */
  openRouterApiKey?: string;
}

const fail = (code: ProviderErrorCode, message: string): ProviderResult => ({ ok: false, code, message });

/**
 * Read from fixed metadata origins only. Only OpenRouter's own origin can receive an inference key.
 * Venice exposes model-level metrics, not selectable providers.
 */
export async function loadModelProviders(baseUrl: string, model: string, options: ProviderLoadOptions = {}, signal?: AbortSignal): Promise<ProviderResult> {
  const ep = validateEndpoint(baseUrl);
  if (!ep.ok) return fail('invalid_endpoint', ep.reason);
  const nano = options.serverKeyHosts ? localKeyApplies(ep.url, options.serverKeyHosts, false) : providerKind(ep.url) === 'nanogpt';
  const router = !nano && providerKind(ep.url) === 'openrouter';
  const venice = isVenice(ep.url);
  if (!nano && !router && !venice) return fail('not_nanogpt', 'This connection does not publish routing metadata in a supported format.');
  const label = router ? 'OpenRouter' : venice ? 'Venice' : 'NanoGPT';
  const id = model.trim();
  if (!id || id.length > 200) return fail('invalid_endpoint', 'A model ID is required.');
  let url: string;
  if (venice) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(id)) return fail('not_found', 'Venice does not publish metrics for this ID.');
    url = `${options.origin ?? 'https://metrics.venice.ai'}/v1/models/${encodeURIComponent(id)}.json`;
  } else if (router) {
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
    const headers: Record<string, string> = { accept: 'application/json' };
    if (router && options.openRouterApiKey && new URL(ep.url).origin === OPENROUTER_API_ORIGIN && new URL(url).origin === OPENROUTER_API_ORIGIN) {
      if (!/^[\x21-\x7e]{1,4096}$/.test(options.openRouterApiKey)) return fail('invalid_endpoint', 'The OpenRouter key contains invalid characters.');
      headers.authorization = `Bearer ${options.openRouterApiKey}`;
    }
    const up = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: ac.signal });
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
    const discovery = router ? parseOpenRouterEndpoints(json) : venice ? parseVeniceMetrics(json, id) : parseProviderDiscovery(json);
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
