import { isServiceTier, type ChatBody, type ProviderChoice, type ReasoningEffort, type ServiceTier, type Story, type ToolSchema } from './types.ts';
import { isOpenCode, isOpenRouter, isVenice, localKeyApplies, validateEndpoint } from './endpoint.ts';

/** The only provider ids the proxy forwards: short, URL- and log-safe. */
export const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** An OpenRouter endpoint tag exactly as advertised, such as `streamlake/fp8`: up to three slash-separated parts. */
export const OPENROUTER_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,2}$/;
/** `author/slug` with no variant suffix: the shape of OpenRouter's public endpoints path. */
export const OPENROUTER_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._~+-]{0,99}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,39})?$/;

export type ProviderKind = 'nanogpt' | 'openrouter';

export const FIXED_PROVIDER_NOTE = 'A fixed provider is billed pay-as-you-go at its price, never by a subscription. If it cannot serve a request, the reply fails instead of switching. Prompt caches belong to each provider.';
export const OPENROUTER_FIXED_NOTE = 'A fixed provider is sent as the only allowed endpoint with fallbacks off. If it cannot serve a request, the reply fails instead of switching. Your OpenRouter account-wide provider restrictions still apply, and prompt caches belong to each endpoint.';

/** Which API understands a provider choice for this connection, or null when none does. */
export function providerKind(endpoint: string): ProviderKind | null {
  const ep = validateEndpoint(endpoint);
  if (!ep.ok) return null;
  if (localKeyApplies(ep.url)) return 'nanogpt';
  return isOpenRouter(ep.url) ? 'openrouter' : null;
}

/** The strict OpenRouter routing object: exactly this endpoint, no fallbacks, no order. */
export interface OpenRouterRouting { only: [string]; allow_fallbacks: false }
export const openRouterRouting = (tag: string): OpenRouterRouting => ({ only: [tag], allow_fallbacks: false });

/** Splits a supported model id, including variants like `:free`, into the two path parts of OpenRouter's endpoints API. */
export function openRouterModelParts(model: string): [string, string] | null {
  const id = model.trim();
  if (!OPENROUTER_MODEL.test(id)) return null;
  const [author, slug] = id.split('/') as [string, string];
  return [author, slug];
}

export function providerChoice(id: string | null, name: string, model: string, endpoint: string, serviceTier?: ServiceTier): ProviderChoice {
  const ep = validateEndpoint(endpoint);
  return { id, name: name.trim().slice(0, 80) || id || 'Auto', model, endpoint: ep.ok ? ep.url : endpoint, ...(serviceTier ? { serviceTier } : {}) };
}

export function allowedServiceTier(value: unknown, platform: ProviderKind | null): value is ServiceTier {
  return isServiceTier(value) && (platform === 'openrouter' ? value !== 'fast' : platform === 'nanogpt' && value !== 'ultrafast');
}

/** Whether this connection is NanoGPT or OpenRouter, the only APIs that understand a provider choice. */
export function providerSelectionApplies(endpoint: string): boolean {
  return providerKind(endpoint) !== null;
}

/** Whether there is anything to compare after choosing a model: providers, or Venice's measurements. */
export const listsRoutes = (endpoint: string): boolean => providerSelectionApplies(endpoint) || isVenice(endpoint);

/** Whether a stored choice id is well formed for the connection it is bound to. */
export function providerIdValid(id: string, endpoint: string): boolean {
  const kind = providerKind(endpoint);
  return kind === 'openrouter' ? OPENROUTER_TAG.test(id) : PROVIDER_ID.test(id);
}

// K3/Modal advertises tools but no explicit tool_choice mode on OpenRouter.
const OPENROUTER_OMIT_TOOL_CHOICE = new Set(['moonshotai/kimi-k3']);
type ProviderParams = Pick<ChatBody, 'provider' | 'tools' | 'tool_choice' | 'service_tier'>;

const takesToolChoice = (model: string, endpoint: string): boolean =>
  providerKind(endpoint) !== 'openrouter' || !OPENROUTER_OMIT_TOOL_CHOICE.has(model.split(':', 1)[0]!);

/**
 * Whether a request can carry the functions and say that none may be called. They are part of the text a provider caches, so a request
 * without them is billed in full. Some OpenCode models only take "auto", which would let them answer with a call.
 */
export const canForbidTools = (model: string, endpoint: string): boolean => takesToolChoice(model, endpoint) && !isOpenCode(endpoint);

/** The functions a model may call in this request, not the ones that only travel with it. */
export const callableTools = (body: Pick<ChatBody, 'tools' | 'tool_choice'>): ToolSchema[] => (body.tool_choice === 'none' ? [] : body.tools ?? []);

export function withoutTools({ tools: _tools, tool_choice: _choice, provider, ...body }: ChatBody): ChatBody {
  if (typeof provider !== 'object') return { ...body, ...(provider ? { provider } : {}) };
  const { require_parameters: _required, ...routing } = provider;
  return { ...body, ...(Object.keys(routing).length ? { provider: routing } : {}) };
}

/** Build routing and tool parameters together so requiring tool support never discards a pin. */
export function providerParameter(choice: ProviderChoice | undefined, model: string, endpoint: string, tools?: ToolSchema[]):
  { ok: true; params: ProviderParams } | { ok: false; reason: string } {
  const params: ProviderParams = {};
  if (!choice && !tools?.length) return { ok: true, params };
  const kind = providerKind(endpoint);
  if (choice) {
    const ep = validateEndpoint(endpoint);
    if (choice.model !== model || !ep.ok || choice.endpoint !== ep.url) {
      return { ok: false, reason: `The fixed provider "${choice.name}" belongs to another model or connection. Choose a provider again or switch to Auto.` };
    }
    if (!kind || (choice.id === null ? !choice.serviceTier : !providerIdValid(choice.id, ep.url))) {
      return { ok: false, reason: `Fixed providers are available only on NanoGPT and OpenRouter. Switch "${choice.name}" back to Auto for this connection.` };
    }
    if (choice.serviceTier) {
      if (!allowedServiceTier(choice.serviceTier, kind)) return { ok: false, reason: 'Choose a service tier supported by this connection.' };
      params.service_tier = choice.serviceTier;
    }
    if (choice.id !== null) params.provider = kind === 'openrouter' ? openRouterRouting(choice.id) : choice.id;
  }
  if (tools?.length) {
    params.tools = tools;
    if (kind === 'openrouter') {
      params.provider = { ...(typeof params.provider === 'object' ? params.provider : {}), require_parameters: true };
    }
    if (takesToolChoice(model, endpoint)) params.tool_choice = 'auto';
  }
  return { ok: true, params };
}

/** Maps NanoGPT provider-selection error codes to a plain instruction. */
export function providerErrorMessage(code: string): string | null {
  switch (code) {
    case 'provider_selected':
      return 'NanoGPT refused the fixed provider because this key may only use subscription-covered requests. Switch to Auto, or enable paid API use in NanoGPT.';
    case 'provider_unknown_provider':
      return 'NanoGPT does not know the fixed provider. Choose a provider again, or switch to Auto.';
    case 'provider_selection_not_available':
      return 'This model does not allow choosing a provider. Switch to Auto.';
    case 'no_allowed_provider_for_model':
      return 'NanoGPT has no allowed provider for this model with your settings. Switch to Auto or change the provider.';
    default:
      return null;
  }
}

/**
 * Background work streams too. A thinking model stays silent for minutes otherwise, and gateways cut a silent connection
 * (some after 40 seconds) even though the answer is still billed.
 */
export function backgroundStream(story: Story, includeUsage: boolean): Pick<ChatBody, 'stream' | 'stream_options'> {
  if (story.play?.streaming === false) return {};
  return { stream: true, ...(includeUsage ? { stream_options: { include_usage: true } } : {}) };
}

/** How the usual hosted and local servers say that a request is longer than the model can read. */
const TOO_LONG = new RegExp([
  'maximum context length|maximum (?:prompt|model) length|larger context length|model token limit|range of input length',
  'context[ _](?:length|window|size|limit)[ _]?exceed|exceed\\w*[^.]{0,40}context[ _](?:length|window|size|limit)',
  "(?:greater|longer) than the (?:model'?s )?(?:maximum )?(?:context|model length)",
  '(?:prompt|input)\\b[^.]{0,40}\\b(?:too long|exceeds?)\\b',
  'input tokens and max_tokens must|`inputs` tokens|tokens in the prompt cannot exceed',
].join('|'), 'i');
const PER_MINUTE = /per[ _-]?min|rate[ _-]?limit|\bTPM\b|quota/i;
const WINDOW = [
  />\s*([\d,]{4,9})/, /([\d,]{4,9}) maximum context/i, /(?:context (?:length|size|window)|(?:prompt|model) length)\D{0,20}([\d,]{4,9})/i,
  /(?:allowed|limit|at most|cannot exceed|<=)\D{0,12}([\d,]{4,9})/i,
];

/** Explains a request refused for its length. `capped`: it set an output limit, which usually counts too. */
export function tooLongMessage(text: string, capped = false): string | null {
  const said = text.slice(0, 8000);
  if (!TOO_LONG.test(said) || PER_MINUTE.test(said)) return null;
  const takes = WINDOW.map((r) => Number(r.exec(said)?.[1]?.replace(/,/g, ''))).find((n) => n >= 1000);
  return `This request is too long for the model${takes ? `, which takes ${takes.toLocaleString('en-US')} tokens at a time` : ''}. Choose a model with a larger context${capped ? ', or lower Output token limit in Chat settings' : ''}.`;
}

/** The largest output a provider says it accepts, when it refused a request for asking for more. */
export function outputLimitOf(text: string): number | null {
  let error: unknown;
  try { error = (JSON.parse(text) as { error?: unknown }).error; } catch { return null; }
  const e = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const message = typeof e.message === 'string' ? e.message : '';
  if (TOO_LONG.test(message) || (e.param !== 'max_tokens' && !/max_tokens|output tokens/i.test(message))) return null;
  const said = /(?:reduce max_tokens to|supports? (?:more than|at most|up to)|at most|less than or equal to|maximum (?:of|is)|<=)\s*([\d,]{3,9})/i.exec(message)?.[1];
  const limit = said ? Number(said.replace(/,/g, '')) : NaN;
  return Number.isInteger(limit) && limit >= 256 ? limit : null;
}

interface SpendingLimit { limit: number; spent: number; remaining: number; estimate: number | null; period: string; resetsAt: string }

/** A key can have its own budget. The provider refuses a request when its highest possible cost does not fit, even with money left. */
function spendingLimitOf(text: string): SpendingLimit | null {
  try {
    const b = (JSON.parse(text) as { error?: { budget?: Record<string, unknown> } }).error?.budget;
    const usd = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const limit = usd(b?.limit), spent = usd(b?.spent);
    if (!b || limit === null || spent === null) return null;
    return {
      limit, spent, remaining: usd(b.remaining) ?? Math.max(0, limit - spent), estimate: usd(b.request_estimate),
      period: typeof b.period === 'string' && /^[a-z]{3,12}$/.test(b.period) ? b.period : '',
      resetsAt: typeof b.resets_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b.resets_at) ? b.resets_at.slice(0, 16).replace('T', ' ') : '',
    };
  } catch { return null; }
}

/** Plenty for a long passage and its reasoning, and far below the maximum a provider reserves money for. */
const ROOMY_OUTPUT = 32_000;
/** With no output limit set, the provider reserves the cost of the longest possible answer. Ask for one that fits what the key has left. */
export function affordableOutput(text: string, asked?: number): number | null {
  const b = spendingLimitOf(text);
  if (!b?.estimate || b.remaining <= 0) return null;
  const fits = asked ? Math.min(ROOMY_OUTPUT, Math.floor(asked * (b.remaining / b.estimate) * 0.9)) : ROOMY_OUTPUT;
  return fits >= 4000 && fits < (asked ?? Infinity) ? fits : null;
}

export function spendingLimitMessage(text: string): string | null {
  const b = spendingLimitOf(text);
  if (!b) return null;
  const usd = (n: number) => `$${n.toFixed(2)}`;
  return [
    `Your API key has a ${b.period ? `${b.period} ` : ''}spending limit of ${usd(b.limit)} and has used ${usd(b.spent)}.`,
    b.estimate ? `This request could cost up to ${usd(b.estimate)}, so the provider refused it.` : 'The provider refused this request.',
    b.resetsAt ? `It resets at ${b.resetsAt} UTC.` : '',
    'Raise the limit of the key, or lower Output token limit in Chat settings.',
  ].filter(Boolean).join(' ');
}

/** Finds a provider error code in an upstream error body, in any of the shapes OpenAI-style APIs use. */
export function upstreamErrorCode(text: string): string | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  const e = o.error;
  const candidates = [
    typeof e === 'string' ? e : undefined,
    e && typeof e === 'object' ? (e as Record<string, unknown>).code : undefined,
    e && typeof e === 'object' ? (e as Record<string, unknown>).type : undefined,
    o.code,
  ];
  for (const c of candidates) if (typeof c === 'string' && providerErrorMessage(c)) return c;
  return null;
}

/** USD per million tokens. Null means NanoGPT did not report it. */
export interface ProviderPrices {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
}

export interface ProviderOption {
  id: string;
  name: string;
  available: boolean | null;
  prices: ProviderPrices;
  quantization: string | null;
  tps: number | null;
  ttftMs: number | null;
  /** Historical aggregate, 0 to 1. */
  cacheReadRate: number | null;
  supportsPromptCaching: boolean | null;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  reasoningEfforts: string[] | null;
  privacy: { classification: string | null; retainsPrompts: boolean | null; training: boolean | null };
  region: { code: string | null; label: string | null } | null;
  uptimePct: number | null;
  uptimeHours?: number | null;
  listPrices?: ProviderPrices;
  discountPct?: number | null;
  serviceTier?: string | null;
  tokenizer: 'passed' | 'failed' | 'rechecking' | 'unchecked' | null;
}

export interface ProviderDiscovery {
  supportsProviderSelection: boolean;
  auto: { prices: ProviderPrices; tps: number | null; ttftMs: number | null; cacheReadRate: number | null; uptimePct?: number | null };
  measuredAt?: string;
  providers: ProviderOption[];
}

export type ProviderErrorCode = 'invalid_endpoint' | 'not_nanogpt' | 'redirect_blocked' | 'not_found' | 'too_large' | 'timeout'
  | 'bad_upstream_response' | 'upstream_error' | 'unreachable' | 'aborted';
export type ProviderResult = { ok: true; discovery: ProviderDiscovery } | { ok: false; code: ProviderErrorCode; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  return t || null;
};
const perMillion = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Number((n * 1000).toPrecision(6));
};
const prices = (v: unknown): ProviderPrices => {
  const p = isObj(v) ? v : {};
  return { input: perMillion(p.inputPer1kTokens), output: perMillion(p.outputPer1kTokens), cacheRead: perMillion(p.cacheReadInputPer1kTokens) };
};
const TOKENIZER = new Set(['passed', 'failed', 'rechecking', 'unchecked']);
const percent = (v: unknown): number | null => { const n = num(v); return n !== null && n <= 100 ? n : null; };
const ratio = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n <= 1 ? n : null;
};

export const MAX_PROVIDERS = 100;

/** Reduces NanoGPT's provider list to known, bounded fields. Anything absent or malformed becomes null. */
export function parseProviderDiscovery(json: unknown): ProviderDiscovery | null {
  if (!isObj(json) || (!Array.isArray(json.providers) && typeof json.supportsProviderSelection !== 'boolean')) return null;
  const rawList = Array.isArray(json.providers) ? json.providers : Array.isArray(json.providerDetails) ? json.providerDetails : [];
  const seen = new Set<string>();
  const providers: ProviderOption[] = [];
  for (const raw of rawList) {
    if (providers.length >= MAX_PROVIDERS) break;
    if (!isObj(raw) || typeof raw.provider !== 'string' || !PROVIDER_ID.test(raw.provider) || seen.has(raw.provider)) continue;
    if (raw.serviceTier === 'batch' || raw.service_tier === 'batch') continue;
    seen.add(raw.provider);
    const privacy = isObj(raw.privacy) ? raw.privacy : {};
    const region = isObj(raw.region) ? raw.region : null;
    const features = isObj(raw.features) ? raw.features : {};
    const tokenizer = isObj(raw.verification) && isObj(raw.verification.tokenizer) ? raw.verification.tokenizer.status : null;
    const uptime = isObj(raw.uptime) ? num(raw.uptime.uptimePct) : null;
    const e = isObj(raw.effectivePricing) && raw.effectivePricing.currency === 'USD' &&
      raw.effectivePricing.unit === 'per_1k_tokens' ? raw.effectivePricing : null;
    providers.push({
      id: raw.provider,
      name: text(raw.displayName, 80) ?? raw.provider,
      available: bool(raw.available),
      prices: prices(e && isObj(e.effective_price) ? e.effective_price : raw.pricing),
      serviceTier: text(raw.serviceTier ?? raw.service_tier, 32),
      ...(e && isObj(e.list_price) ? { listPrices: prices(e.list_price), discountPct: percent(e.discount_percentage) } : {}),
      quantization: text(raw.quantization, 24),
      tps: num(raw.tps),
      ttftMs: num(raw.ttftMs),
      cacheReadRate: ratio(raw.cacheReadRate),
      supportsPromptCaching: bool(raw.supportsPromptCaching),
      maxInputTokens: num(raw.maxInputTokens),
      maxOutputTokens: num(raw.maxOutputTokens),
      reasoningEfforts: Array.isArray(features.reasoningEfforts)
        ? features.reasoningEfforts.filter((e): e is string => typeof e === 'string' && e.length <= 16).slice(0, 8)
        : null,
      privacy: { classification: text(privacy.classification, 40), retainsPrompts: bool(privacy.retainsPrompts), training: bool(privacy.training) },
      region: region ? { code: text(region.code, 8), label: text(region.label, 60) } : null,
      uptimePct: uptime !== null && uptime <= 100 ? uptime : null,
      uptimeHours: isObj(raw.uptime) ? num(raw.uptime.windowHours) : null,
      tokenizer: typeof tokenizer === 'string' && TOKENIZER.has(tokenizer) ? tokenizer as ProviderOption['tokenizer'] : null,
    });
  }
  const defEff = isObj(json.defaultEffectivePricing) && json.defaultEffectivePricing.currency === 'USD'
    && json.defaultEffectivePricing.unit === 'per_1k_tokens' && isObj(json.defaultEffectivePricing.effective_price)
    ? json.defaultEffectivePricing.effective_price : null;
  return {
    supportsProviderSelection: json.supportsProviderSelection === true && Array.isArray(json.providers),
    auto: { prices: prices(defEff ?? json.defaultPrice), tps: num(json.autoTps), ttftMs: num(json.autoTtftMs), cacheReadRate: ratio(json.autoCacheReadRate) },
    providers,
  };
}

/** OpenRouter prices are USD per token, as strings. Converted once to USD per million; unknown stays null. */
const perMillionFromToken = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? Number((n * 1e6).toPrecision(6)) : null;
};

/** Reduces OpenRouter's public endpoints list to known, bounded fields. The id is the full advertised tag. */
export function parseOpenRouterEndpoints(json: unknown): ProviderDiscovery | null {
  if (!isObj(json) || !isObj(json.data) || !Array.isArray(json.data.endpoints)) return null;
  const seen = new Set<string>();
  const providers: ProviderOption[] = [];
  for (const raw of json.data.endpoints) {
    if (providers.length >= MAX_PROVIDERS) break;
    if (!isObj(raw) || typeof raw.tag !== 'string' || !OPENROUTER_TAG.test(raw.tag) || seen.has(raw.tag)) continue;
    if (raw.service_tier === 'batch' || /(?:^|[/-])batch$/i.test(raw.tag)) continue;
    seen.add(raw.tag);
    const pricing = isObj(raw.pricing) ? raw.pricing : {};
    const latency = isObj(raw.latency_last_30m) ? num(raw.latency_last_30m.p50) : num(raw.latency_last_30m);
    const uptime = num(raw.uptime_last_30m);
    const providerName = text(raw.provider_name, 80);
    const params = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : null;
    providers.push({
      id: raw.tag,
      name: providerName && providerName !== raw.tag ? `${providerName} (${raw.tag})` : raw.tag,
      // Status is undocumented (-2 is common on healthy endpoints), so it never decides availability.
      available: null,
      prices: { input: perMillionFromToken(pricing.prompt), output: perMillionFromToken(pricing.completion), cacheRead: perMillionFromToken(pricing.input_cache_read) },
      quantization: text(raw.quantization, 24),
      tps: isObj(raw.throughput_last_30m) ? num(raw.throughput_last_30m.p50) : num(raw.throughput_last_30m),
      serviceTier: text(raw.service_tier, 32),
      discountPct: ratio(pricing.discount) !== null ? Math.round(Number(pricing.discount) * 10000) / 100 : null,
      ttftMs: latency,
      cacheReadRate: null,
      supportsPromptCaching: bool(raw.supports_implicit_caching),
      maxInputTokens: num(raw.context_length),
      maxOutputTokens: num(raw.max_completion_tokens),
      reasoningEfforts: params && params.includes('reasoning') ? [] : null,
      privacy: { classification: null, retainsPrompts: null, training: null },
      region: null,
      uptimePct: percent(uptime), uptimeHours: 0.5,
      tokenizer: null,
    });
  }
  return { supportsProviderSelection: true, auto: { prices: { input: null, output: null, cacheRead: null }, tps: null, ttftMs: null, cacheReadRate: null }, providers };
}

/** Venice publishes model-level (not selectable upstream) measurements. */
export function parseVeniceMetrics(raw: unknown, id: string): ProviderDiscovery | null {
  if (!isObj(raw) || !isObj(raw.model) || raw.model.id !== id || !isObj(raw.performance) || !isObj(raw.performance.windows)) return null;
  const hour = raw.performance.windows['1h'];
  return { supportsProviderSelection: false, providers: [],
    ...(typeof raw.generated_at === 'string' && Number.isFinite(Date.parse(raw.generated_at)) ? { measuredAt: new Date(raw.generated_at).toISOString() } : {}),
    auto: { prices: prices(null), tps: isObj(hour) ? num(hour.tokens_per_second) : null,
      ttftMs: isObj(hour) && isObj(hour.ttft_ms) ? num(hour.ttft_ms.p50) : null, cacheReadRate: null,
      uptimePct: isObj(raw.uptime) ? percent(raw.uptime.last_24h_percent) : null },
  };
}

export type ProviderSort = 'precision' | 'price' | 'speed' | 'ttft';

const CREATOR_ALIASES: Readonly<Record<string, string>> = {
  'deepseek-ai': 'deepseek', mistralai: 'mistral', moonshotai: 'moonshot', 'z-ai': 'zai',
};
const creatorKey = (id: string): string => {
  const key = id.trim().toLowerCase();
  return CREATOR_ALIASES[key] ?? key;
};

/** Match creator namespaces to provider IDs, never a reseller's display name. */
export function isOfficialProvider(provider: Pick<ProviderOption, 'id'>, model: string): boolean {
  const parts = openRouterModelParts(model);
  return parts !== null && creatorKey(parts[0]) === creatorKey(provider.id.split('/')[0]!);
}

// Reported bit depth is a sorting aid, not a measured model-quality score.
const PRECISION_BITS: Readonly<Record<string, number>> = {
  fp32: 32, fp16: 16, bf16: 16, fp8: 8, int8: 8, fp4: 4, int4: 4, nvfp4: 4, mxfp4: 4,
};

/** Sorts a copy: official providers first, then the chosen value; unknown values last in each group. */
export function sortProviders(list: readonly ProviderOption[], by: ProviderSort, model?: string): ProviderOption[] {
  const key = (p: ProviderOption): number | null => by === 'precision'
    ? PRECISION_BITS[p.quantization?.trim().toLowerCase() ?? ''] ?? null
    : by === 'price' ? p.prices.output : by === 'speed' ? p.tps : p.ttftMs;
  const sign = by === 'speed' || by === 'precision' ? -1 : 1;
  return [...list].sort((a, b) => {
    if (model) {
      const official = Number(isOfficialProvider(b, model)) - Number(isOfficialProvider(a, model));
      if (official) return official;
    }
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    return sign * (x - y) || a.name.localeCompare(b.name);
  });
}

export function privacyLabel(p: ProviderOption['privacy']): string {
  if (p.retainsPrompts === false) return p.training === false ? 'Zero retention, no training' : 'Zero retention';
  if (p.training === false) return 'No training';
  if (p.classification === 'zdr') return 'Zero retention';
  if (p.classification === 'no_training') return 'No training';
  return 'Privacy unknown';
}

export interface StoryLimits {
  maxTokens: number | null;
  effort: ReasoningEffort | '';
}

/** Facts worth a second look before fixing this provider. Only what NanoGPT reports; nothing is guessed. */
export function providerWarnings(p: ProviderOption, limits: StoryLimits): string[] {
  const out: string[] = [];
  if (p.available === false) out.push('The provider reports this route is unavailable');
  if (p.tokenizer === 'failed') out.push('Tokenizer check failed: may not be the same model');
  if (p.supportsPromptCaching === false) out.push('No prompt caching');
  if (limits.maxTokens !== null && p.maxOutputTokens !== null && limits.maxTokens > p.maxOutputTokens) {
    out.push(`Your output limit (${limits.maxTokens}) exceeds its maximum (${p.maxOutputTokens})`);
  }
  if (limits.effort && p.reasoningEfforts?.length && !p.reasoningEfforts.includes(limits.effort)) {
    out.push(`Does not list the "${limits.effort}" reasoning effort`);
  }
  return out;
}
