export const NANOGPT_BASE_URL = 'https://api.nano-gpt.com/api/v1';

/** Hosts the server may send its locally configured key (.env.local) to. Any other endpoint needs a typed key. */
export const LOCAL_KEY_HOSTS = ['api.nano-gpt.com', 'nano-gpt.com', 'www.nano-gpt.com'];

export function localKeyApplies(url: string, hosts: readonly string[] = LOCAL_KEY_HOSTS, requireHttps = true): boolean {
  try {
    const u = new URL(url);
    return hosts.includes(u.hostname) && (!requireHttps || u.protocol === 'https:');
  } catch {
    return false;
  }
}

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const VENICE_BASE_URL = 'https://api.venice.ai/api/v1';
export const isVenice = (url: string): boolean => url.trim().replace(/\/+$/, '') === VENICE_BASE_URL;

/** Hosts the server may send its OpenRouter key (OPENROUTER_API_KEY) to. */
export const OPENROUTER_HOSTS = ['openrouter.ai'];

export function isOpenRouter(url: string, hosts: readonly string[] = OPENROUTER_HOSTS, requireHttps = true): boolean {
  return localKeyApplies(url, hosts, requireHttps);
}

export type EndpointResult = { ok: true; url: string } | { ok: false; reason: string };

function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export function validateEndpoint(raw: string): EndpointResult {
  const text = raw.trim();
  if (!text) return { ok: false, reason: 'Enter an endpoint URL.' };
  if (/[\s]/.test(text)) return { ok: false, reason: 'The URL must not contain spaces.' };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: 'That is not a valid URL.' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, reason: 'Only https:// (or http:// on loopback) is allowed.' };
  }
  if (u.username || u.password) return { ok: false, reason: 'URLs with embedded credentials are not allowed.' };
  if (u.search || u.hash || text.includes('?') || text.includes('#')) {
    return { ok: false, reason: 'Remove the query string or fragment from the URL.' };
  }
  if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) {
    return { ok: false, reason: 'Plain http:// is only allowed for localhost / 127.x.x.x / [::1].' };
  }
  const path = u.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${u.protocol}//${u.host}${path}` };
}
