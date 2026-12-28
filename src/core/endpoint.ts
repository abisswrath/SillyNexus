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

/** OpenCode's OpenAI-style API. Every text model answers on it; OpenCode translates when a model speaks another one. */
export const OPENCODE_BASE_URL = 'https://opencode.ai/inference/openai/v1';
/** The same API paid by an OpenCode Go subscription. */
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const OPENCODE_HOSTS = ['opencode.ai'];

export function isOpenCode(url: string, hosts: readonly string[] = OPENCODE_HOSTS, requireHttps = true): boolean {
  return localKeyApplies(url, hosts, requireHttps);
}
/** Its older address, `/zen/go/v1`, still works and is what most SillyTavern guides give. */
export const isOpenCodeGo = (url: string): boolean => /\/(?:inference|zen)\/go(?:\/|$)/.test(url);
/** OpenCode lists models and usage beside its API families: .../inference/v1/models, not .../inference/openai/v1/models. */
export const openCodeRoot = (url: string): string => url.replace(/\/+$/, '').replace(/\/openai\/v1$/, '/v1');

export type EndpointResult = { ok: true; url: string } | { ok: false; reason: string };

function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** True when `url` points to a local or home-LAN model server (Ollama, LM Studio, llama.cpp, KoboldCpp, etc.). */
export function isLocalModelEndpoint(url: string): boolean {
  try {
    const h = new URL(url.trim()).hostname.toLowerCase();
    const bare = h.replace(/^\[|\]$/g, '');
    if (isLoopbackHost(h) || bare === '::1' || bare === '0.0.0.0' || bare.endsWith('.local') || bare.endsWith('.localhost')) return true;
    // IPv6 private ULA (fc00::/7) and link-local (fe80::/10)
    if (/^(?:fc|fd|fe[89ab])[0-9a-f]{0,2}:/i.test(bare)) return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(bare);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  } catch {
    return false;
  }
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
