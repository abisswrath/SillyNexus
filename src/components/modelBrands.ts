/**
 * Creator branding and pure UI helpers for the model browser.
 * Marks are local static SVGs under /model-brands (see NOTICE.txt there). A creator with no bundled mark
 * gets a local generated emblem, not an official logo.
 */
import type { ModelDescriptor, ModelFilter } from '../core/models.ts';

export interface Brand {
  key: string;
  label: string;
  /** Approximate primary brand color (accent only; not an official brand-kit value). */
  color: string;
  /** Text/glyph color that stays readable on `color`. */
  fg: string;
  /** Local file name under /model-brands, or null when no licensed mark is bundled. */
  icon: string | null;
  /** True only when a real mark is bundled for this creator. */
  official: boolean;
}

/**
 * `color` is the COLOR_PRIMARY published by LobeHub lobe-icons at
 * https://github.com/lobehub/lobe-icons/blob/master/src/<src>/style.ts (see NOTICE.txt). `src` is empty when
 * no published value exists; the neutral treatment is then used. #000/#fff values are published as-is.
 */
interface BrandDef { key: string; label: string; match: RegExp; color: string; icon: string; src: string }


// Order matters: more specific patterns first.
const BRANDS: BrandDef[] = [
  { key: 'deepseek', label: 'DeepSeek', match: /deep-?seek/, color: '#4d6bfe', icon: 'deepseek.svg', src: 'DeepSeek' },
  { key: 'qwen', label: 'Qwen (Alibaba)', match: /qwen|tongyi|qwq/, color: '#082dff', icon: 'qwen.svg', src: 'Qwen' },
  { key: 'alibaba', label: 'Alibaba', match: /alibaba|aliyun/, color: '#ff6003', icon: 'alibaba.svg', src: 'Alibaba' },
  { key: 'gemini', label: 'Google Gemini', match: /gemini/, color: '#ffffff', icon: 'gemini.svg', src: 'Gemini' },
  { key: 'google', label: 'Google', match: /google|gemma/, color: '#ffffff', icon: 'google.svg', src: 'Google' },
  { key: 'anthropic', label: 'Anthropic', match: /anthropic|claude/, color: '#f1f0e8', icon: 'anthropic.svg', src: 'Anthropic' },
  { key: 'openai', label: 'OpenAI', match: /openai|^gpt|chatgpt|^o[134]-?/, color: '#000000', icon: 'openai.svg', src: 'OpenAI' },
  { key: 'meta', label: 'Meta', match: /(^|[^a-z])meta([^a-z]|$)|llama/, color: '#1d65c1', icon: 'meta.svg', src: 'Meta' },
  { key: 'mistral', label: 'Mistral AI', match: /mistral|mixtral|codestral|ministral|magistral|devstral/, color: '#fa520f', icon: 'mistral.svg', src: 'Mistral' },
  { key: 'xiaomi', label: 'Xiaomi MiMo', match: /xiaomi|mimo/, color: '#000000', icon: 'xiaomimimo.svg', src: 'XiaomiMiMo' },
  { key: 'zai', label: 'Z.ai (Zhipu)', match: /z-?ai|zhipu|glm|chatglm|thudm/, color: '#3859ff', icon: 'zhipu.svg', src: 'Zhipu' },
  { key: 'moonshot', label: 'Moonshot AI (Kimi)', match: /moonshot|kimi/, color: '#000000', icon: 'kimi.svg', src: 'Kimi' },
  { key: 'minimax', label: 'MiniMax', match: /minimax/, color: '#f23f5d', icon: 'minimax.svg', src: 'Minimax' },
  { key: 'xai', label: 'xAI', match: /^x-?ai|grok/, color: '#ffffff', icon: 'xai.svg', src: 'XAI' },
  { key: 'nvidia', label: 'NVIDIA', match: /nvidia|nemotron/, color: '#74b71b', icon: 'nvidia.svg', src: 'Nvidia' },
  { key: 'microsoft', label: 'Microsoft', match: /microsoft|^phi-?\d/, color: '#00a4ef', icon: 'microsoft.svg', src: 'Microsoft' },
  { key: 'cohere', label: 'Cohere', match: /cohere|command-?r/, color: '#39594d', icon: 'cohere.svg', src: 'Cohere' },
  { key: 'perplexity', label: 'Perplexity', match: /perplexity|sonar/, color: '#22b8cd', icon: 'perplexity.svg', src: 'Perplexity' },
  { key: 'baidu', label: 'Baidu', match: /baidu|ernie/, color: '#2932e1', icon: 'baidu.svg', src: 'Baidu' },
  { key: 'bytedance', label: 'ByteDance', match: /bytedance|doubao|seed-/, color: '#325ab4', icon: 'bytedance.svg', src: 'ByteDance' },
  { key: 'tencent', label: 'Tencent', match: /tencent|hunyuan/, color: '#0052d9', icon: 'tencent.svg', src: 'Tencent' },
  { key: 'stepfun', label: 'StepFun', match: /stepfun|^step-/, color: '#000000', icon: 'stepfun.svg', src: 'Stepfun' },
  { key: 'yi', label: '01.AI (Yi)', match: /01-?ai|^yi(-|$)/, color: '#003425', icon: 'yi.svg', src: 'Yi' },
  { key: 'huggingface', label: 'Hugging Face', match: /hugging-?face/, color: '#ffffff', icon: 'huggingface.svg', src: 'HuggingFace' },
  { key: 'amazon', label: 'Amazon', match: /amazon|aws|nova-/, color: '#514064', icon: 'aws.svg', src: '' },
];

/** Published-color provenance per brand; `src` empty means neutral (no authoritative value found). */
export const BRAND_COLOR_SOURCES: readonly { key: string; color: string; src: string }[] = BRANDS.map((b) => ({ key: b.key, color: b.color, src: b.src }));
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().trim();

/** "#rrggbb" -> readable foreground. */
export function readableOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? '#100b1b' : '#ffffff';
}

export function idPrefix(id: string): string {
  const i = id.indexOf('/');
  return i > 0 ? id.slice(0, i) : '';
}

/** Creator label shown on cards: provider-reported owner, else the ID prefix, else null. */
export function creatorOf(m: Pick<ModelDescriptor, 'ownedBy' | 'id'>): string | null {
  return m.ownedBy?.trim() || idPrefix(m.id) || null;
}

export function initialsOf(label: string): string {
  const parts = label.replace(/[^\p{L}\p{N}\s._-]/gu, '').split(/[\s._-]+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/**
 * Resolves creator branding. Looks at the reported creator first, then the ID prefix, then the model slug
 * (a model hosted under another namespace). Unknown creators get a neutral labelled-initials identity.
 */
export function resolveBrand(m: Pick<ModelDescriptor, 'ownedBy' | 'id'>): Brand {
  const slug = m.id.includes('/') ? m.id.slice(m.id.indexOf('/') + 1) : m.id;
  for (const text of [norm(m.ownedBy), norm(idPrefix(m.id)), norm(slug)]) {
    if (!text) continue;
    const hit = BRANDS.find((b) => b.match.test(text));
    if (hit?.key === 'google' && /gemini/.test(norm(slug))) {
      const g = BRANDS.find((b) => b.key === 'gemini')!;
      return { key: g.key, label: g.label, color: g.color, fg: readableOn(g.color), icon: g.icon, official: true };
    }
    if (hit) return { key: hit.key, label: hit.label, color: hit.color, fg: readableOn(hit.color), icon: hit.icon, official: true };
  }
  const label = creatorOf(m) ?? 'Unknown creator';
  return { key: 'unknown', label, color: '#514064', fg: '#f4effa', icon: null, official: false };
}

export const brandIconUrl = (b: Brand): string | null => (b.icon ? `/model-brands/${b.icon}` : null);
const ROUTE_MARKS = ['baseten', 'cerebras', 'cloudflare', 'deepinfra', 'digitalocean', 'fireworks', 'groq',
  'nebius', 'novita', 'openrouter', 'parasail', 'replicate', 'sambanova', 'together', 'venice'];
export const BRAND_ICON_FILES: readonly string[] = [...new Set([...BRANDS.map(b => b.icon), ...ROUTE_MARKS.map(id => `${id}.svg`)])];

export function markUrl(id: string, owner?: string | null): string | null {
  const creator = resolveBrand({ id, ownedBy: owner ?? null });
  if (creator.icon) return brandIconUrl(creator);
  const name = (owner || id).toLowerCase().split('/')[0]!;
  const mark = ROUTE_MARKS.find(key => name === key || name.startsWith(`${key}-`) || name === `${key}.ai`);
  return mark ? `/model-brands/${mark}.svg` : null;
}

export interface Facet { value: string; count: number }
export interface Facets { creators: Facet[]; providers: Facet[]; categories: Facet[]; inputModalities: Facet[]; outputModalities: Facet[] }

function tally(values: Iterable<string | null | undefined>): Facet[] {
  const map = new Map<string, number>();
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
  return [...map].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Counts of values that models actually report. Never invents entries. */
export function buildFacets(models: readonly ModelDescriptor[]): Facets {
  return {
    creators: tally(models.map((m) => m.ownedBy)),
    providers: tally(models.flatMap((m) => [...new Set(m.providers ?? [])])),
    categories: tally(models.map((m) => m.category)),
    inputModalities: tally(models.flatMap((m) => [...new Set(m.inputModalities ?? [])])),
    outputModalities: tally(models.flatMap((m) => [...new Set(m.outputModalities ?? [])])),
  };
}

export interface BrowserFilters {
  query: string;
  require: import('../core/models.ts').CapabilityKey[];
  creators: string[];
  providers: string[];
  categories: string[];
  inputModalities: string[];
  outputModalities: string[];
  minContext: string;
  maxInput: string;
  maxOutput: string;
  subscriptionOnly: boolean;
  cacheOnly: boolean;
  openWeightsOnly: boolean;
  favoritesOnly: boolean;
}

export const EMPTY_FILTERS: BrowserFilters = {
  query: '', require: [], creators: [], providers: [], categories: [], inputModalities: [], outputModalities: [],
  minContext: '', maxInput: '', maxOutput: '', subscriptionOnly: false, cacheOnly: false, openWeightsOnly: false, favoritesOnly: false,
};

/** Non-negative finite number from user text, else undefined (ignored). */
export function parsePrice(text: string): number | undefined {
  const t = text.trim().replace(/^\$/, '');
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Filters excluding the search box (everything the "Reset" button clears besides the query is counted). */
export function activeFilterCount(f: BrowserFilters): number {
  return (
    f.require.length + f.creators.length + f.providers.length + f.categories.length + f.inputModalities.length + f.outputModalities.length +
    (f.minContext ? 1 : 0) + (parsePrice(f.maxInput) !== undefined ? 1 : 0) + (parsePrice(f.maxOutput) !== undefined ? 1 : 0) +
    (f.subscriptionOnly ? 1 : 0) + (f.cacheOnly ? 1 : 0) + (f.openWeightsOnly ? 1 : 0) + (f.favoritesOnly ? 1 : 0)
  );
}

export function toModelFilter(f: BrowserFilters): ModelFilter {
  const out: ModelFilter = { query: f.query, require: f.require };
  if (f.creators.length) out.creators = f.creators;
  if (f.providers.length) out.providers = f.providers;
  if (f.categories.length) out.categories = f.categories;
  const ctx = parsePrice(f.minContext);
  if (ctx !== undefined && ctx > 0) out.minContext = ctx;
  const mi = parsePrice(f.maxInput);
  if (mi !== undefined) out.maxInputPrice = mi;
  const mo = parsePrice(f.maxOutput);
  if (mo !== undefined) out.maxOutputPrice = mo;
  if (f.subscriptionOnly) out.subscriptionOnly = true;
  if (f.cacheOnly) out.cacheOnly = true;
  if (f.openWeightsOnly) out.openWeightsOnly = true;
  return out;
}

/** Filters the shared helper does not cover (modalities, local favorites). Unknown modality never matches. */
export function applyLocalFilters(models: readonly ModelDescriptor[], f: BrowserFilters, favorites: ReadonlySet<string>): ModelDescriptor[] {
  if (!f.inputModalities.length && !f.outputModalities.length && !f.favoritesOnly) return models as ModelDescriptor[];
  return models.filter((m) =>
    (!f.favoritesOnly || favorites.has(m.id)) &&
    f.inputModalities.every((x) => m.inputModalities?.includes(x)) &&
    f.outputModalities.every((x) => m.outputModalities?.includes(x)));
}

export const FAVORITES_KEY = 'sillynexus.modelFavorites.v1';

export function parseFavorites(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200).slice(0, 500) : [];
  } catch {
    return [];
  }
}

export function toggleInList<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}
