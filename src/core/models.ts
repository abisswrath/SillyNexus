/**
 * Provider model catalogue: typed descriptors, a tolerant parser and pure filter/sort helpers.
 *
 * Source of truth for NanoGPT fields: https://docs.nano-gpt.com/api-reference/endpoint/models
 * (GET /api/v1/models?detailed=true). `pricing.prompt` / `pricing.completion` are USD per MILLION tokens
 * (`pricing.unit === "per_million_tokens"`); cache prices are USD per 1,000 tokens and are converted here.
 * Anything the provider does not state stays `null` (unknown). Unknown is never zero and never false.
 */

import { peakHours, type PeakHours } from './openCode.ts';
import { fmtUsd } from './spend.ts';
import { isServiceTier, REASONING_EFFORTS, type ServiceTier } from './types.ts';

export const CAPABILITY_KEYS = [
  'reasoning',
  'toolCalling',
  'vision',
  'videoInput',
  'audioInput',
  'structuredOutput',
  'pdfUpload',
  'parallelToolCalls',
  'batchApi',
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export const CAPABILITY_LABELS: Record<CapabilityKey, string> = {
  reasoning: 'Reasoning',
  toolCalling: 'Tools',
  vision: 'Vision',
  videoInput: 'Video input',
  audioInput: 'Audio input',
  structuredOutput: 'Structured output',
  pdfUpload: 'PDF input',
  parallelToolCalls: 'Parallel tools',
  batchApi: 'Batch API',
};

/** `true`/`false` only when the provider said so; `null` means the provider did not say. */
export type Capabilities = Record<CapabilityKey, boolean | null>;

export interface ModelDescriptor {
  id: string;
  name: string;
  ownedBy: string | null;
  description: string | null;
  /** Total window shared by input and output, in tokens. */
  contextLength: number | null;
  maxOutputTokens: number | null;
  /** USD per 1,000,000 input tokens at the base (shortest-context) tier. */
  inputPerM: number | null;
  /** USD per 1,000,000 output tokens at the base tier. */
  outputPerM: number | null;
  /** USD per 1,000,000 cached input tokens, converted from the provider's per-1k figure. */
  cacheReadPerM: number | null;
  /** True when the provider lists higher prices above a context threshold (base prices are then a floor). */
  tieredPricing: boolean;
  capabilities: Capabilities;
  inputModalities: string[] | null;
  outputModalities: string[] | null;
  reasoningEfforts: string[] | null;
  subscriptionIncluded: boolean | null;
  category: string | null;
  providers?: string[];
  openWeights?: boolean | null;
  cacheWritePerM?: number | null;
  quantization?: string | null;
  privacy?: string | null;
  serviceTiers?: ServiceTier[];
  /** US dollars of use each OpenCode Go plan covers in a month when only this model is used. */
  goMonthly?: Record<string, number>;
  /** When OpenCode charges more for it. */
  peak?: PeakHours;
}

export interface Catalog {
  models: ModelDescriptor[];
  /** Human-readable origin, e.g. a host name. Never contains credentials. */
  source: string;
  /** ISO timestamp of the fetch. */
  fetchedAt: string;
  priceUnit: 'USD per 1M tokens';
  /** True when the provider only returned bare IDs (no prices/capabilities). */
  basic: boolean;
  /** Dedicated non-chat variants and unavailable entries omitted from the interactive catalogue. */
  excluded?: number;
  /** Models OpenCode offers that the settings of the user's workspace do not allow, by name. */
  blocked?: string[];
}

export type CatalogErrorCode =
  | 'invalid_endpoint'
  | 'redirect_blocked'
  | 'unauthorized'
  | 'upstream_error'
  | 'bad_upstream_response'
  | 'too_large'
  | 'timeout'
  | 'unreachable'
  | 'aborted';

export type CatalogResult = { ok: true; catalog: Catalog } | { ok: false; code: CatalogErrorCode; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const str = (v: unknown, max = 2000): string | null => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const strList = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : null);

/** Parses one catalogue entry; returns null when there is no usable id. */
export function parseModel(raw: unknown): ModelDescriptor | null {
  if (!isObj(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > 200) return null;

  const cap = isObj(raw.capabilities) ? raw.capabilities : {};
  const capabilities: Capabilities = {
    reasoning: bool(cap.reasoning),
    toolCalling: bool(cap.tool_calling),
    vision: bool(cap.vision),
    videoInput: bool(cap.video_input),
    audioInput: bool(cap.audio_input),
    structuredOutput: bool(cap.structured_output),
    pdfUpload: bool(cap.pdf_upload),
    parallelToolCalls: bool(cap.parallel_tool_calls),
    batchApi: bool(cap.batch_api),
  };

  const p = isObj(raw.pricing) ? raw.pricing : {};
  const currency = typeof p.currency === 'string' ? p.currency.trim().toUpperCase() : '';
  const unit = typeof p.unit === 'string' ? p.unit.trim() : '';
  // Explicit recognized currency AND unit required; a missing unit/currency is never assumed (custom providers may quote per token).
  const priced = currency === 'USD' && unit === 'per_million_tokens';
  // Provider cache price is per 1k tokens; only meaningful when the same explicit gate passes.
  const cacheK = priced ? num(p.cacheReadInputPer1kTokens) : null;
  const tiered = priced && (num(p.highContextThresholdTokens) !== null || num(p.firstContextThresholdTokens) !== null);

  const arch = isObj(raw.architecture) ? raw.architecture : {};
  const sub = isObj(raw.subscription) ? raw.subscription : {};

  return {
    id,
    name: str(raw.name, 200) ?? id,
    ownedBy: str(raw.owned_by, 100),
    description: str(raw.description),
    contextLength: num(raw.context_length),
    maxOutputTokens: num(raw.max_output_tokens),
    inputPerM: priced ? num(p.prompt) : null,
    outputPerM: priced ? num(p.completion) : null,
    cacheReadPerM: cacheK === null ? null : Math.round(cacheK * 1000 * 1e9) / 1e9,
    tieredPricing: tiered,
    capabilities,
    inputModalities: strList(arch.input_modalities),
    outputModalities: strList(arch.output_modalities),
    reasoningEfforts: strList(raw.reasoning_efforts),
    subscriptionIncluded: bool(sub.included),
    category: str(raw.category, 60),
    providers: strList(raw.providers) ?? [],
    serviceTiers: Array.isArray(raw.supported_service_tiers) ? raw.supported_service_tiers.filter(isServiceTier) : [],
    openWeights: bool(raw.open_weights),
    cacheWritePerM: priced && num(p.cacheWriteInputPer1kTokens) !== null ? num(p.cacheWriteInputPer1kTokens)! * 1000 : null,
  };
}

/** `openrouter` is chosen by the server only for the OpenRouter host; any other host keeps the default parser. */
export type CatalogDialect = 'default' | 'openrouter' | 'venice' | 'opencode';

/** Parses one entry of OpenCode's model list (https://opencode.ai/docs/console/api/models). Go entries also carry `go`. */
function parseOpenCodeModel(raw: unknown): ModelDescriptor | null {
  const m = parseModel(raw);
  if (!m || !isObj(raw)) return m;
  const part = (v: unknown, key: string) => (isObj(v) && isObj(v[key]) ? v[key] : {});
  const text = part(raw.cost, 'text'), input = part(text, 'input'), cache = part(input, 'cache');
  const caps = isObj(raw.capabilities) ? raw.capabilities : {}, reasoning = part(caps, 'reasoning');
  const limit = isObj(raw.limit) ? raw.limit : {}, modalities = isObj(raw.modalities) ? raw.modalities : {};
  const takes = strList(modalities.input), gives = strList(modalities.output);
  const accepts = (kind: string) => (takes ? takes.some((t) => t === kind || t.startsWith(`${kind}/`)) : null);
  const efforts = strList(reasoning.effort);
  const go = isObj(raw.go) ? raw.go : null;
  const maker = str(raw.canonical_id, 200)?.split('/');
  const cost = isObj(raw.cost) ? raw.cost : {}, peak = peakHours(cost.multipliers);
  const monthly = Object.entries(go && isObj(go.monthly_usage) ? go.monthly_usage : {}).filter((e): e is [string, number] => num(e[1]) !== null);
  return {
    ...m, name: str(raw.name, 200) ?? m.id, ownedBy: maker && maker.length > 1 ? maker[0]!.slice(0, 100) : null, description: str(raw.description),
    contextLength: num(limit.context), maxOutputTokens: num(limit.output),
    inputPerM: num(input.price), outputPerM: num(part(text, 'output').price), cacheReadPerM: num(cache.read), cacheWritePerM: num(cache.write),
    tieredPricing: Array.isArray(input.overrides) && input.overrides.length > 0, ...(peak ? { peak } : {}), ...(monthly.length ? { goMonthly: Object.fromEntries(monthly) } : {}),
    capabilities: { ...m.capabilities, toolCalling: bool(part(caps, 'tools').supported), reasoning: bool(reasoning.supported), structuredOutput: bool(caps.structured_output),
      vision: accepts('image'), videoInput: accepts('video'), audioInput: accepts('audio'), pdfUpload: accepts('application/pdf') },
    reasoningEfforts: efforts?.filter((e) => (REASONING_EFFORTS as readonly string[]).includes(e)) ?? null,
    inputModalities: takes, outputModalities: gives, openWeights: bool(raw.open_weights), subscriptionIncluded: go ? true : null,
    privacy: go?.training === true ? 'Trains on your data' : go?.zdr === true ? 'Zero data retention' : null,
  };
}

/** OpenCode refuses its free models outside its own app, so offering them here would only end in an error. */
const onlyInOpenCode = (raw: unknown, m: ModelDescriptor): boolean => isObj(raw) && !isObj(raw.go) && m.inputPerM === 0 && m.outputPerM === 0;

function parseVeniceModel(raw: unknown): ModelDescriptor | null {
  const m = parseModel(raw);
  if (!m || !isObj(raw) || !isObj(raw.model_spec)) return m;
  const s = raw.model_spec;
  const c = isObj(s.capabilities) ? s.capabilities : {};
  const p = isObj(s.pricing) ? s.pricing : {};
  const usd = (rate: unknown) => isObj(rate) ? num(rate.usd) : null;
  return {
    ...m, name: str(s.name, 200) ?? m.id, ownedBy: m.ownedBy === 'venice.ai' ? null : m.ownedBy,
    description: str(s.description), contextLength: num(s.availableContextTokens), maxOutputTokens: num(s.maxCompletionTokens),
    inputPerM: usd(p.input), outputPerM: usd(p.output), cacheReadPerM: usd(p.cache_input), cacheWritePerM: usd(p.cache_write),
    capabilities: { ...m.capabilities, toolCalling: bool(c.supportsFunctionCalling), vision: bool(c.supportsVision),
      reasoning: bool(c.supportsReasoning), structuredOutput: bool(c.supportsResponseSchema) },
    quantization: c.quantization === 'not-available' ? null : str(c.quantization, 24), privacy: str(s.privacy, 30),
    inputModalities: raw.type === 'text' ? (c.supportsVision === true ? ['text', 'image'] : ['text']) : null,
    outputModalities: raw.type === 'text' ? ['text'] : null,
  };
}

// Optional image input or batch support does not disqualify an ordinary text chat model.
// Match dedicated variants, not words in the description or a creator's namespace.
const SPECIALIST = /(?:^|[\s/:_.()-])(?:vision|vl|vlm|ocr|batch|embed(?:ding)?s?|rerank(?:er)?|whisper|tts|asr|moderation|image[-_ ]gen(?:eration)?|text[-_ ]to[-_ ](?:image|speech|video))(?:$|[\s/:_.()-])/i;
function outsideStoryChat(raw: unknown, m: ModelDescriptor): boolean {
  if (!isObj(raw)) return false;
  const spec = isObj(raw.model_spec) ? raw.model_spec : {};
  if (raw.available === false || spec.offline === true || raw.batch_only === true) return true;
  if ([raw.type, raw.category, raw.task].some(v => typeof v === 'string' &&
    /^(?:image|video|audio|speech|music|transcription|embedding[s]?|rerank(?:er)?|moderation|batch|ocr|image-generation|decision|realtime)$/i.test(v))) return true;
  const tiers = strList(raw.supported_service_tiers);
  if (tiers?.length && tiers.every(t => t.toLowerCase() === 'batch')) return true;
  if ([m.inputModalities, m.outputModalities].some(list => list?.length && !list.some(t => t.toLowerCase() === 'text'))) return true;
  const slug = m.id.split('/').at(-1)!;
  return SPECIALIST.test(slug) || SPECIALIST.test(m.name) || /lightonocr|^(?:dall-e-|gpt-image-|stable-diffusion-|flux[.-]\d)/i.test(slug);
}

/** OpenRouter quotes USD per TOKEN as decimal strings; "-1" marks a variable-price router and stays unknown. */
const perTokenToPerM = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e9) / 1e9 : null;
};

/**
 * Parses one OpenRouter `GET /api/v1/models` entry (https://openrouter.ai/docs/api/api-reference/models).
 * Reasoning metadata follows https://openrouter.ai/docs/guides/best-practices/reasoning-tokens:
 * `supported_efforts` null = every gateway effort, omitted = no effort selection; `mandatory` = never offer Off.
 * A non-mandatory model without listed efforts gets `['none']` so Off/On (no level) stay available.
 */
export function parseOpenRouterModel(raw: unknown): ModelDescriptor | null {
  if (!isObj(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > 200) return null;
  const params = Array.isArray(raw.supported_parameters) ? raw.supported_parameters.filter((x): x is string => typeof x === 'string') : null;
  const has = (...names: string[]): boolean | null => (params ? names.some((n) => params.includes(n)) : null);
  const arch = isObj(raw.architecture) ? raw.architecture : {};
  const input = strList(arch.input_modalities);
  const output = strList(arch.output_modalities);
  const modality = (name: string): boolean | null => (input ? input.includes(name) : null);
  const r = isObj(raw.reasoning) ? raw.reasoning : null;
  const mandatory = r?.mandatory === true;
  let efforts: string[] | null = null;
  if (r) {
    const listed = r.supported_efforts === null ? [...REASONING_EFFORTS] : Array.isArray(r.supported_efforts) ? r.supported_efforts : null;
    if (listed) efforts = listed.filter((e): e is string => typeof e === 'string' && (REASONING_EFFORTS as readonly string[]).includes(e) && !(mandatory && e === 'none'));
    else efforts = r.mandatory === false ? ['none'] : [];
  }
  const p = isObj(raw.pricing) ? raw.pricing : {};
  const top = isObj(raw.top_provider) ? raw.top_provider : {};
  const reasoningParam = has('reasoning');
  return {
    id,
    name: str(raw.name, 200) ?? id,
    ownedBy: id.includes('/') ? id.slice(0, id.indexOf('/')).slice(0, 100) || null : null,
    description: str(raw.description),
    contextLength: num(raw.context_length),
    maxOutputTokens: num(top.max_completion_tokens),
    inputPerM: perTokenToPerM(p.prompt),
    outputPerM: perTokenToPerM(p.completion),
    cacheReadPerM: perTokenToPerM(p.input_cache_read),
    tieredPricing: Array.isArray(p.overrides) && p.overrides.length > 0,
    capabilities: {
      reasoning: r ? true : reasoningParam,
      toolCalling: has('tools'),
      vision: modality('image'),
      videoInput: modality('video'),
      audioInput: modality('audio'),
      structuredOutput: has('structured_outputs', 'response_format'),
      pdfUpload: modality('file'),
      parallelToolCalls: null,
      batchApi: null,
    },
    inputModalities: input,
    outputModalities: output,
    reasoningEfforts: efforts,
    subscriptionIncluded: null,
    category: null,
    providers: [],
    openWeights: null,
    cacheWritePerM: perTokenToPerM(p.input_cache_write),
  };
}

/** Parses an OpenAI-style `{ data: [...] }` list (basic, NanoGPT detailed or OpenRouter). Null when the shape is wrong. */
export function parseModelList(json: unknown, source: string, fetchedAt: string, dialect: CatalogDialect = 'default'): Catalog | null {
  if (!isObj(json) || !Array.isArray(json.data)) return null;
  const parse = dialect === 'openrouter' ? parseOpenRouterModel : dialect === 'venice' ? parseVeniceModel : dialect === 'opencode' ? parseOpenCodeModel : parseModel;
  const seen = new Set<string>();
  const models: ModelDescriptor[] = [];
  let excluded = 0;
  for (const raw of json.data) {
    const m = parse(raw);
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    if (outsideStoryChat(raw, m) || (dialect === 'opencode' && onlyInOpenCode(raw, m))) { excluded++; continue; }
    models.push(m);
  }
  const basic = models.length > 0 && models.every((m) => m.inputPerM === null && m.outputPerM === null && m.contextLength === null && CAPABILITY_KEYS.every((k) => m.capabilities[k] === null));
  return { models, source, fetchedAt, priceUnit: 'USD per 1M tokens', basic, ...(excluded ? { excluded } : {}) };
}

export interface ModelFilter {
  query?: string;
  /** Only models whose provider metadata explicitly says `true` for every listed capability. */
  require?: readonly CapabilityKey[];
  /** Only models the provider says are included in a subscription. */
  subscriptionOnly?: boolean;
  creators?: readonly string[];
  providers?: readonly string[];
  categories?: readonly string[];
  minContext?: number;
  maxInputPrice?: number;
  maxOutputPrice?: number;
  cacheOnly?: boolean;
  openWeightsOnly?: boolean;
}

/** Searches id, name, owner, category and description (all words must match). Unknown capability never matches a filter. */
export function filterModels(models: readonly ModelDescriptor[], f: ModelFilter): ModelDescriptor[] {
  const words = (f.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const need = f.require ?? [];
  return models.filter((m) => {
    if (need.some((k) => m.capabilities[k] !== true)) return false;
    if (f.subscriptionOnly && m.subscriptionIncluded !== true) return false;
    if (f.creators?.length && !f.creators.includes(m.ownedBy ?? '')) return false;
    if (f.providers?.length && !f.providers.some((p) => m.providers?.includes(p))) return false;
    if (f.categories?.length && !f.categories.includes(m.category ?? '')) return false;
    if (f.minContext !== undefined && (m.contextLength === null || m.contextLength < f.minContext)) return false;
    if (f.maxInputPrice !== undefined && (m.inputPerM === null || m.inputPerM > f.maxInputPrice)) return false;
    if (f.maxOutputPrice !== undefined && (m.outputPerM === null || m.outputPerM > f.maxOutputPrice)) return false;
    if (f.cacheOnly && m.cacheReadPerM === null) return false;
    if (f.openWeightsOnly && m.openWeights !== true) return false;
    if (!words.length) return true;
    const hay = `${m.id} ${m.name} ${m.ownedBy ?? ''} ${(m.providers ?? []).join(' ')} ${m.category ?? ''} ${m.description ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export type SortKey = 'name' | 'inputPrice' | 'outputPrice' | 'context' | 'cachePrice' | 'outputLimit';
export type SortDir = 'asc' | 'desc';

const sortValue = (m: ModelDescriptor, k: Exclude<SortKey, 'name'>): number | null =>
  k === 'inputPrice' ? m.inputPerM : k === 'outputPrice' ? m.outputPerM : k === 'cachePrice' ? m.cacheReadPerM : k === 'outputLimit' ? m.maxOutputTokens : m.contextLength;

/** Stable sort. Numeric keys put unknown values last in both directions; ties fall back to name then id. */
export function sortModels(models: readonly ModelDescriptor[], key: SortKey, dir: SortDir = 'asc'): ModelDescriptor[] {
  const sign = dir === 'asc' ? 1 : -1;
  const byName = (a: ModelDescriptor, b: ModelDescriptor) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return [...models].sort((a, b) => {
    if (key === 'name') return sign * byName(a, b);
    const x = sortValue(a, key);
    const y = sortValue(b, key);
    if (x === null && y === null) return byName(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return x === y ? byName(a, b) : sign * (x - y);
  });
}

/** A published rate in USD per million tokens. Only an explicit zero means free. */
export function formatPerM(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return 'unknown';
  return `${fmtUsd(v)}/M${v === 0 ? ' (free)' : ''}`;
}

export function formatTokens(v: number | null): string {
  if (v === null) return 'unknown';
  if (v >= 1_000_000) return `${Number((v / 1_000_000).toFixed(2))}M`;
  if (v >= 1000) return `${Number((v / 1000).toFixed(1))}k`;
  return String(v);
}

/** Warns before a request no longer fits. The size is an estimate and the reply can count too, so the warning comes a little early. */
export function contextWarning(tokens: number, reply: number, takes: number | null): string | null {
  if (!takes || tokens + reply < takes * 0.85) return null;
  const model = `This model takes ${takes.toLocaleString('en-US')} tokens at a time`;
  return tokens < takes * 0.85
    ? `${model}, and Output token limit counts too. Lower it in Chat settings, or the provider may refuse the request.`
    : `${model}, and the next request almost fills that. The provider refuses a longer one.`;
}

type StampKind = 'ymd' | 'mmdd' | 'none';

interface ParsedModelVersion {
  familyKey: string;
  /** Minor/patch revision within the same major generation (e.g. v3.2 -> [2, 0], v4.1.3 -> [1, 3]). */
  minor: number;
  patch: number;
  /** Explicit `-latest` tag wins over non-latest siblings in the same family. */
  isLatest: boolean;
  /** 3 = clean canonical/latest, 2 = dated stable snapshot, 1 = preview/rc, 0 = exp/beta/alpha/legacy. */
  stability: number;
  /** Precision of `stamp` so a 2024 YYYY-MM-DD isn't naively compared against a 2025 MMDD. */
  stampKind: StampKind;
  /** Numeric date/build stamp for breaking ties between snapshots of the same precision (YYYYMMDD or MMDD or rev number). */
  stamp: number;
}

const DATE_YMD = /(?:^|[-_.])(20\d{2})[-_]?(\d{2})[-_]?(\d{2})(?=$|[-_.])/g;
const DATE_YM = /(?:^|[-_.])(20\d{2})[-_](\d{2})(?=$|[-_.])/g;
const SHORT_DATE_DASH = /(?:^|[-_.])(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?=$|[-_.])/g;
const SHORT_MMDD = /(?:^|[-_.])((?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?=$|[-_.])/g;
const REV_NUM = /(?:^|[-_.])(00\d|rc\d+)(?=$|[-_.])/gi;
const STAGE_RE = /(?:^|[-_.])(latest|preview|exp|experimental|beta\d*|alpha\d*|original|terminus)(?=$|[-_.])/gi;

function parseModelVersion(m: Pick<ModelDescriptor, 'id' | 'ownedBy'>): ParsedModelVersion {
  const raw = m.id.trim().toLowerCase();
  const slash = raw.indexOf('/');
  const ns = slash > 0 ? raw.slice(0, slash) : (m.ownedBy?.trim().toLowerCase() ?? '');
  const rest = slash > 0 ? raw.slice(slash + 1) : raw;
  const colon = rest.indexOf(':');
  const rawTier = colon > 0 ? rest.slice(colon) : '';
  const tier = rawTier === ':latest' ? '' : rawTier;
  let slug = colon > 0 ? rest.slice(0, colon) : rest;

  let isLatest = rawTier === ':latest';
  let stability = 3;
  let stampKind: StampKind = 'none';
  let stamp = 0;

  // 1. Extract explicit date snapshots (YYYY-MM-DD / YYYYMMDD / YYYY-MM / MM-DD / MMDD).
  slug = slug.replace(DATE_YMD, (_, y: string, mo: string, d: string) => {
    const val = Number(`${y}${mo}${d}`);
    if (stampKind !== 'ymd' || val > stamp) { stamp = val; stampKind = 'ymd'; }
    if (stability > 2) stability = 2;
    return '';
  });
  slug = slug.replace(DATE_YM, (_, y: string, mo: string) => {
    const val = Number(`${y}${mo}00`);
    if (stampKind !== 'ymd' || val > stamp) { stamp = val; stampKind = 'ymd'; }
    if (stability > 2) stability = 2;
    return '';
  });
  slug = slug.replace(SHORT_DATE_DASH, (_, mo: string, d: string) => {
    const val = Number(`${mo}${d}`);
    if (stampKind !== 'ymd' && (stampKind !== 'mmdd' || val > stamp)) { stamp = val; stampKind = 'mmdd'; }
    if (stability > 2) stability = 2;
    return '';
  });
  slug = slug.replace(SHORT_MMDD, (_, mmdd: string) => {
    const val = Number(mmdd);
    if (stampKind !== 'ymd' && (stampKind !== 'mmdd' || val > stamp)) { stamp = val; stampKind = 'mmdd'; }
    if (stability > 2) stability = 2;
    return '';
  });

  // 2. Extract revision suffixes like -001, -002, -rc1.
  slug = slug.replace(REV_NUM, (_, tok: string) => {
    const numPart = Number(tok.replace(/\D/g, '')) || 0;
    if (stampKind === 'none' && stamp === 0 && numPart > 0) stamp = numPart;
    if (/^rc/i.test(tok)) stability = Math.min(stability, 1);
    else stability = Math.min(stability, 2);
    return '';
  });

  // 3. Extract release-stage markers (-latest, -preview, -exp, -beta, -alpha, -terminus, -original).
  slug = slug.replace(STAGE_RE, (_, tok: string) => {
    const t = tok.toLowerCase();
    if (t === 'latest') {
      isLatest = true;
    } else if (t === 'preview') {
      stability = Math.min(stability, 1);
    } else {
      stability = 0;
    }
    return '';
  });

  // 4. Normalize minor/patch subversion within the same major generation (e.g. v3.2 -> v3 + minor=2, 4.1 -> 4 + minor=1, 3-5 -> 3 + minor=5).
  // Preserve distinct major generations (v3 vs v4), parameter counts (0.5b/1.5b/6.7b/32b/70b), and distinct variants (flash/pro/mini/coder/r1).
  let minor = 0;
  let patch = 0;
  let familySlug = slug
    .replace(/[-_.]{2,}/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');

  // Match dotted or hyphenated minor versions like `v3.2`, `4.1`, `4-1`, `3-5`, `2.5`, `3.5.1`
  // while never matching parameter sizes like `1.5b`, `0.5b`, `6.7b`, `1.5m`, `128k`.
  familySlug = familySlug.replace(/(^|[-_a-z])(\d+)(?:\.(\d+)(?:\.(\d+))?(?![0-9]*[bmk]\b)|-(\d)(?=$|[-_](?![0-9]*[bmk]\b)))/i, (_full, pre: string, maj: string, dotMin?: string, dotPat?: string, dashMin?: string) => {
    minor = Number(dotMin ?? dashMin ?? 0) || 0;
    patch = Number(dotPat ?? 0) || 0;
    return `${pre}${maj}`;
  });

  // Also collapse DeepSeek's `deepseek-chat-v3` with `deepseek-v3` so dated chat-v3 snapshots don't duplicate v3.x.
  if (ns.includes('deepseek')) {
    familySlug = familySlug.replace(/^deepseek-chat-v(\d+)/, 'deepseek-v$1');
  }

  return {
    familyKey: `${ns}|${familySlug}|${tier}`,
    minor,
    patch,
    isLatest,
    stability,
    stampKind,
    stamp,
  };
}

/** True when sibling `a` strictly supersedes `b` within the same model family. */
function supersedesVersion(a: ParsedModelVersion, b: ParsedModelVersion): boolean {
  // Lower-stability entries (preview/rc/exp/beta/alpha) never hide canonical or dated stable entries.
  if (a.stability < 2 && b.stability >= 2) return false;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  if (a.isLatest !== b.isLatest) return a.isLatest;
  if (a.stability !== b.stability) return a.stability > b.stability;
  // Only compare date stamps that share the same precision (YYYYMMDD vs YYYYMMDD, MMDD vs MMDD).
  if (a.stampKind !== b.stampKind) return false;
  return a.stamp > b.stamp;
}

/**
 * Hides older subversion/date-snapshot siblings when a newer or `-latest` version of the same model family
 * exists in the catalogue. Always preserves the currently selected model and user favorites.
 */
export function collapseOlderModelVersions(
  models: readonly ModelDescriptor[],
  keepIds?: ReadonlySet<string>,
): { visible: ModelDescriptor[]; hiddenCount: number; hiddenIds: Set<string> } {
  if (models.length <= 1) return { visible: [...models], hiddenCount: 0, hiddenIds: new Set() };
  const parsed = models.map((m) => ({ m, v: parseModelVersion(m) }));
  const byFamily = new Map<string, Array<{ m: ModelDescriptor; v: ParsedModelVersion }>>();
  for (const item of parsed) {
    const group = byFamily.get(item.v.familyKey);
    if (group) group.push(item);
    else byFamily.set(item.v.familyKey, [item]);
  }

  const visible: ModelDescriptor[] = [];
  const hiddenIds = new Set<string>();
  for (const item of parsed) {
    const siblings = byFamily.get(item.v.familyKey)!;
    const superseded = siblings.some((other) => other.m.id !== item.m.id && supersedesVersion(other.v, item.v));
    if (!superseded || keepIds?.has(item.m.id)) {
      visible.push(item.m);
    } else {
      hiddenIds.add(item.m.id);
    }
  }
  return { visible, hiddenCount: hiddenIds.size, hiddenIds };
}
