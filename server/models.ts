import { isOpenCode, isOpenRouter, isVenice, localKeyApplies, openCodeRoot, validateEndpoint } from '../src/core/endpoint.ts';
import { parseModelList } from '../src/core/models.ts';
import type { CatalogErrorCode, CatalogResult } from '../src/core/models.ts';

export const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
export const DEFAULT_CATALOG_TIMEOUT_MS = 20_000;

export interface CatalogLoadOptions {
  /** Key from .env.local. Used only when no typed key is given and the endpoint passes localKeyApplies. */
  serverApiKey?: string;
  /** Mirrors AppOptions.serverKeyHosts; when set, the https requirement is relaxed (test seam), as in server/app.ts. */
  serverKeyHosts?: readonly string[];
  /** Key from OPENROUTER_API_KEY. Used only when no typed key is given and the endpoint is https://openrouter.ai. */
  openRouterApiKey?: string;
  /** Mirrors AppOptions.openRouterKeyHosts (test seam that also relaxes https). */
  openRouterKeyHosts?: readonly string[];
  /** Key from OPENCODE_API_KEY. Used only when no typed key is given and the endpoint is https://opencode.ai. */
  openCodeApiKey?: string;
  /** Mirrors AppOptions.openCodeHosts (test seam that also relaxes https). */
  openCodeHosts?: readonly string[];
  /** Key saved for one custom endpoint (CUSTOM_API_KEY). Used only when no typed key is given and the endpoint is exactly customBaseUrl. */
  customApiKey?: string;
  customBaseUrl?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

const fail = (code: CatalogErrorCode, message: string): CatalogResult => ({ ok: false, code, message });

/**
 * Explicit, one-shot fetch of `<baseUrl>/models?detailed=true`. The parent route must already have done
 * Origin / content-type checks. Never follows redirects, never echoes the key, caps size and time.
 * `detailed=true` is NanoGPT's documented detail switch; other OpenAI-compatible hosts ignore it and return bare IDs.
 */
export async function loadModelCatalog(baseUrl: string, apiKey: string, options: CatalogLoadOptions = {}, signal?: AbortSignal): Promise<CatalogResult> {
  const ep = validateEndpoint(baseUrl);
  if (!ep.ok) return fail('invalid_endpoint', ep.reason);
  if (apiKey && !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) return fail('invalid_endpoint', 'The API key contains invalid characters.');
  const useLocal = !apiKey && !!options.serverApiKey && localKeyApplies(ep.url, options.serverKeyHosts, !options.serverKeyHosts);
  const openRouter = isOpenRouter(ep.url, options.openRouterKeyHosts, !options.openRouterKeyHosts);
  const useOpenRouter = !apiKey && !useLocal && !!options.openRouterApiKey && openRouter;
  const savedCustom = options.customBaseUrl ? validateEndpoint(options.customBaseUrl) : null;
  const openCode = isOpenCode(ep.url, options.openCodeHosts, !options.openCodeHosts);
  const useOpenCode = !apiKey && !!options.openCodeApiKey && openCode;
  const useCustom = !apiKey && !useLocal && !useOpenRouter && !useOpenCode && !!options.customApiKey && !!savedCustom?.ok && savedCustom.url === ep.url;
  const key = useLocal ? options.serverApiKey! : useOpenRouter ? options.openRouterApiKey! : useOpenCode ? options.openCodeApiKey! : useCustom ? options.customApiKey! : apiKey;

  const venice = isVenice(ep.url);
  const url = openCode ? `${openCodeRoot(ep.url)}/models` : `${ep.url}/models?${venice ? 'type=text' : 'detailed=true'}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort('timeout'), options.timeoutMs ?? DEFAULT_CATALOG_TIMEOUT_MS);
  const onAbort = () => ac.abort('client');
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const headers: Record<string, string> = { accept: 'application/json' };
  if (key) headers.authorization = `Bearer ${key}`;

  try {
    const up = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: ac.signal });
    if (up.status >= 300 && up.status < 400) {
      await up.body?.cancel();
      return fail('redirect_blocked', 'The provider tried to redirect the request. Redirects are blocked so credentials are never forwarded. Check the endpoint URL.');
    }
    if (up.status === 401 || up.status === 403) {
      await up.body?.cancel();
      return fail('unauthorized', 'The provider rejected the API key. Check the key in Settings (some providers list models only with a valid key).');
    }
    if (!up.ok) {
      await up.body?.cancel();
      return fail('upstream_error', `The provider returned HTTP ${up.status} for the model list. Retry, or type a model ID manually.`);
    }
    const text = await readCapped(up, options.maxBytes ?? MAX_CATALOG_BYTES);
    if (text === null) return fail('too_large', 'The provider model list is too large to load. Type a model ID manually.');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return fail('bad_upstream_response', 'The provider did not return a JSON model list. Check the endpoint URL.');
    }
    const catalog = parseModelList(json, new URL(ep.url).host, new Date().toISOString(), openRouter ? 'openrouter' : venice ? 'venice' : openCode ? 'opencode' : 'default');
    if (!catalog) return fail('bad_upstream_response', 'The provider response was not an OpenAI-style model list ({ "data": [...] }).');
    return { ok: true, catalog };
  } catch {
    if (ac.signal.aborted) {
      return ac.signal.reason === 'timeout' ? fail('timeout', 'The provider did not answer in time. Retry or type a model ID manually.') : fail('aborted', 'Model list request cancelled.');
    }
    return fail('unreachable', 'Could not reach the provider. Check the endpoint URL and your connection.');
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
