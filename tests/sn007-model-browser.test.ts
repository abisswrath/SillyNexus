import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { collapseOlderModelVersions, filterModels, parseModelList, sortModels } from '../src/core/models.ts';
import type { ModelDescriptor } from '../src/core/models.ts';
import {
  BRAND_COLOR_SOURCES, BRAND_ICON_FILES, EMPTY_FILTERS, activeFilterCount, applyLocalFilters, buildFacets, creatorOf, initialsOf, parseFavorites, parsePrice,
  readableOn, resolveBrand, toModelFilter, toggleInList,
} from '../src/components/modelBrands.ts';

const DIR = join(import.meta.dirname, '..', 'public', 'model-brands');
const list = parseModelList({
  data: [
    { id: 'deepseek/deepseek-v4', name: 'DeepSeek V4', owned_by: 'deepseek', providers: ['atlas', 'fireworks'], open_weights: true, context_length: 128000, max_output_tokens: 8000, category: 'chat',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: 0.3, completion: 1, cacheReadInputPer1kTokens: 0.00003, cacheWriteInputPer1kTokens: 0.0004, currency: 'USD', unit: 'per_million_tokens' } },
    { id: 'anthropic/claude-x', name: 'Claude X', owned_by: 'Anthropic', providers: ['anthropic'], context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, pricing: { prompt: 3, completion: 15, currency: 'USD', unit: 'per_million_tokens' } },
    { id: 'acme/mystery', name: 'Mystery' },
  ],
}, 'test', '2026-01-01T00:00:00Z')!.models;
const [ds, cl, my] = list as [ModelDescriptor, ModelDescriptor, ModelDescriptor];

describe('SN-007M brand resolution', () => {
  it('resolves common creators to bundled marks and colors', () => {
    const cases: [string | null, string, string][] = [
      ['deepseek', 'deepseek/x', 'deepseek'], ['Qwen', 'qwen/qwen3', 'qwen'], ['Alibaba', 'alibaba/foo', 'alibaba'], ['google', 'google/gemini-2', 'gemini'],
      ['google', 'google/gemma-3', 'google'], ['Anthropic', 'anthropic/claude-x', 'anthropic'], ['openai', 'openai/gpt-5', 'openai'], ['meta-llama', 'meta-llama/llama-4', 'meta'],
      ['mistralai', 'mistralai/mistral-large', 'mistral'], ['xiaomi', 'xiaomi/mimo-v2', 'xiaomi'], ['z-ai', 'z-ai/glm-5', 'zai'], ['moonshotai', 'moonshotai/kimi-k3', 'moonshot'],
      ['minimax', 'minimax/minimax-m3', 'minimax'], [null, 'someone/qwen3-coder', 'qwen'],
    ];
    for (const [owner, id, key] of cases) {
      const b = resolveBrand({ ownedBy: owner, id });
      expect(b.key, id).toBe(key);
      expect(b.official).toBe(true);
      expect(b.color).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
  it('gives unknown creators labelled initials and no logo', () => {
    const b = resolveBrand(my);
    expect(b).toMatchObject({ key: 'unknown', icon: null, official: false, label: 'acme' });
    expect(initialsOf('Acme Labs')).toBe('AL');
    expect(initialsOf('acme')).toBe('AC');
    expect(resolveBrand({ ownedBy: null, id: 'bare' }).label).toBe('Unknown creator');
  });
  it('does not match brands inside unrelated words', () => {
    expect(resolveBrand({ ownedBy: 'metadata-co', id: 'metadata-co/x' }).key).toBe('unknown');
    expect(resolveBrand({ ownedBy: 'yield', id: 'yield/x' }).key).toBe('unknown');
  });
  it('picks readable foreground', () => {
    expect(readableOn('#ffd21e')).toBe('#100b1b');
    expect(readableOn('#0866ff')).toBe('#ffffff');
  });
  it('creatorOf falls back to the ID prefix', () => {
    expect(creatorOf(my)).toBe('acme');
    expect(creatorOf({ ownedBy: null, id: 'plain' })).toBeNull();
  });
});

describe('SN-007M bundled assets', () => {
  it('every referenced icon exists, is a safe static SVG, and NOTICE credits the MIT source', () => {
    for (const f of BRAND_ICON_FILES) {
      const p = join(DIR, f);
      expect(existsSync(p), f).toBe(true);
      const svg = readFileSync(p, 'utf8');
      expect(svg, f).toMatch(/<svg[\s>]/);
      expect(svg, f).not.toMatch(/<script|<image|<foreignObject|<style|href=|url\(|\son[a-z]+=|https?:\/\/(?!www\.w3\.org)/i);
    }
    const files = readdirSync(DIR);
    expect(files).toContain('NOTICE.txt');
    const notice = readFileSync(join(DIR, 'NOTICE.txt'), 'utf8');
    expect(notice).toMatch(/lobehub\/lobe-icons/);
    expect(notice).toMatch(/MIT License/);
    expect(notice).toMatch(/Copyright \(c\) 2023 LobeHub/);
    expect(files.filter((x) => x.endsWith('.svg')).sort()).toEqual([...BRAND_ICON_FILES].sort());
  });
});

describe('SN-007M provenance and accessibility', () => {
  it('every brand color is a published value with a source dir, except the documented neutral one', () => {
    const notice = readFileSync(join(DIR, 'NOTICE.txt'), 'utf8');
    for (const b of BRAND_COLOR_SOURCES) {
      if (!b.src) { expect(b.key).toBe('amazon'); expect(b.color).toBe('#514064'); continue; }
      const short = b.color.replace(/^#(.)\1(.)\2(.)\3$/, '#$1$2$3');
      expect(notice.toLowerCase(), b.key).toContain(`${b.src} ${short}`.toLowerCase());
    }
    expect(resolveBrand({ ownedBy: 'deepseek', id: 'deepseek/x' }).color).toBe('#4d6bfe');
    expect(resolveBrand({ ownedBy: 'amazon', id: 'amazon/nova' }).color).toBe('#514064');
  });
  it('exposes a named native list of article cards with per-card native Use/Favorite buttons and keyboard selection', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'components', 'ModelPicker.tsx'), 'utf8');
    const card = src.slice(src.indexOf('const ModelCard'), src.indexOf('function CheckList'));
    expect(src).toMatch(/<ul className="mp-list"[^>]*aria-label="Models"/);
    expect(src).not.toMatch(/role="listbox"|role="option"/);
    expect(card).toMatch(/<article[^>]*aria-label=\{m\.name\}/);
    expect(card).toMatch(/<button type="button" className="mp-choose"/);
    expect(card).toContain('aria-label={`Use ${m.name}');
    expect(card).toMatch(/<button type="button" className="mp-favorite"/);
    expect(card).toContain('aria-label={`Favorite ${m.name}`} aria-pressed={favorite}');
    expect(src).toMatch(/type="search"[^>]*aria-label="Search models"/);
    expect(src).toMatch(/event\.key === 'Enter'|'Enter'/);
    expect(src).toMatch(/event\.altKey && event\.key\.toLowerCase\(\) === 'f'/);
  });
});

describe('SN-007M browser filters', () => {
  it('builds facets only from reported values', () => {
    const f = buildFacets(list);
    expect(f.creators.map((x) => x.value).sort()).toEqual(['Anthropic', 'deepseek']);
    expect(f.providers.map((x) => x.value)).toEqual(['anthropic', 'atlas', 'fireworks']);
    expect(f.inputModalities.find((x) => x.value === 'text')?.count).toBe(2);
    expect(f.categories).toEqual([{ value: 'chat', count: 1 }]);
  });
  it('maps UI state to the shared filter, ignoring invalid numbers', () => {
    expect(parsePrice(' $1.5 ')).toBe(1.5);
    expect(parsePrice('-1')).toBeUndefined();
    expect(parsePrice('abc')).toBeUndefined();
    const mf = toModelFilter({ ...EMPTY_FILTERS, query: 'a b', minContext: '128000', maxInput: '1', maxOutput: 'x', cacheOnly: true, creators: ['deepseek'] });
    expect(mf).toMatchObject({ query: 'a b', minContext: 128000, maxInputPrice: 1, cacheOnly: true, creators: ['deepseek'] });
    expect(mf.maxOutputPrice).toBeUndefined();
    expect(activeFilterCount({ ...EMPTY_FILTERS, minContext: '8000', maxOutput: '5', require: ['vision'], favoritesOnly: true })).toBe(4);
  });
  it('combines shared filtering with local modality/favorite filters; unknown never matches', () => {
    const shared = (o: Partial<typeof EMPTY_FILTERS>) => applyLocalFilters(filterModels(list, toModelFilter({ ...EMPTY_FILTERS, ...o })), { ...EMPTY_FILTERS, ...o }, new Set(['anthropic/claude-x']));
    expect(shared({ query: 'deepseek v4' }).map((m) => m.id)).toEqual(['deepseek/deepseek-v4']);
    expect(shared({ providers: ['fireworks'] }).map((m) => m.id)).toEqual(['deepseek/deepseek-v4']);
    expect(shared({ inputModalities: ['image'] }).map((m) => m.id)).toEqual(['anthropic/claude-x']);
    expect(shared({ favoritesOnly: true }).map((m) => m.id)).toEqual(['anthropic/claude-x']);
    expect(shared({ openWeightsOnly: true }).map((m) => m.id)).toEqual(['deepseek/deepseek-v4']);
    expect(shared({ cacheOnly: true }).map((m) => m.id)).toEqual(['deepseek/deepseek-v4']);
    expect(shared({ maxInput: '5' }).map((m) => m.id)).not.toContain('acme/mystery');
    expect(ds.cacheWritePerM).toBeCloseTo(0.4);
  });
  it('sorts unknown numeric values last and handles 600+ models quickly', () => {
    expect(sortModels(list, 'cachePrice', 'asc').map((m) => m.id)[0]).toBe('deepseek/deepseek-v4');
    expect(sortModels(list, 'outputLimit', 'desc').at(-1)!.id).not.toBe('deepseek/deepseek-v4');
    const big: ModelDescriptor[] = Array.from({ length: 800 }, (_, i) => ({ ...cl, id: `c${i % 40}/m${i}`, name: `Model ${i}`, ownedBy: `c${i % 40}`, inputPerM: i % 7 === 0 ? null : i / 10 }));
    const t = performance.now();
    const out = sortModels(applyLocalFilters(filterModels(big, { query: 'model', maxInputPrice: 50 }), EMPTY_FILTERS, new Set()), 'inputPrice', 'asc');
    expect(performance.now() - t).toBeLessThan(500);
    expect(out.length).toBeGreaterThan(300);
    expect(out.every((m) => m.inputPerM !== null)).toBe(true);
  });
  it('parses favorites defensively and toggles list values', () => {
    expect(parseFavorites(null)).toEqual([]);
    expect(parseFavorites('not json')).toEqual([]);
    expect(parseFavorites('["a",1,"",{"x":1},"b"]')).toEqual(['a', 'b']);
    expect(toggleInList(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleInList(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('hides older subversion/snapshot bloat by default while keeping latest, distinct tiers, selected and favorites', () => {
    const mk = (id: string, ownedBy = id.split('/')[0] ?? null): ModelDescriptor => ({ ...cl, id, name: id, ownedBy });
    const catalog = [
      mk('deepseek/deepseek-v4.1-flash-0115'),
      mk('deepseek/deepseek-v4.1-flash-2026-03-01'),
      mk('deepseek/deepseek-v4.1-flash-preview'),
      mk('deepseek/deepseek-v4.1-flash'),
      mk('deepseek/deepseek-v4.1-flash-latest'),
      mk('deepseek/deepseek-v4.1-flash:free'),
      mk('deepseek/deepseek-v4.1-pro-0115'),
      mk('deepseek/deepseek-v4.1-pro-exp'),
      mk('deepseek/deepseek-v4.1-pro'),
      mk('deepseek/deepseek-v4.1-pro-latest'),
      mk('deepseek/deepseek-chat-v3-0324'),
      mk('deepseek/deepseek-v3'),
      mk('deepseek/deepseek-v3.1'),
      mk('deepseek/deepseek-v3.1-terminus'),
      mk('deepseek/deepseek-v3.2-exp'),
      mk('deepseek/deepseek-v3.2'),
      mk('deepseek/deepseek-r1-0528'),
      mk('deepseek/deepseek-r1'),
      mk('deepseek/deepseek-r1-distill-qwen-32b'),
      mk('openai/gpt-4o-2024-05-13'),
      mk('openai/gpt-4o-2024-11-20'),
      mk('openai/gpt-4o'),
    ];
    const res = collapseOlderModelVersions(catalog, new Set(['deepseek/deepseek-v3.1']));
    const ids = res.visible.map((m) => m.id);
    // Latest wins for 4.1 flash & pro; :free stays separate; v3.2 wins for v3; r1 & distill stay distinct; selected v3.1 kept.
    expect(ids).toEqual([
      'deepseek/deepseek-v4.1-flash-latest',
      'deepseek/deepseek-v4.1-flash:free',
      'deepseek/deepseek-v4.1-pro-latest',
      'deepseek/deepseek-v3.1',
      'deepseek/deepseek-v3.2',
      'deepseek/deepseek-r1',
      'deepseek/deepseek-r1-distill-qwen-32b',
      'openai/gpt-4o',
    ]);
    expect(res.hiddenCount).toBe(catalog.length - ids.length);
    expect(res.hiddenIds.has('deepseek/deepseek-v4.1-flash-0115')).toBe(true);
    expect(res.hiddenIds.has('deepseek/deepseek-v4.1-pro')).toBe(true);
    expect(res.hiddenIds.has('deepseek/deepseek-chat-v3-0324')).toBe(true);
  });
});
