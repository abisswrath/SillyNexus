import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { CAPABILITY_KEYS, CAPABILITY_LABELS, collapseOlderModelVersions, filterModels, formatPerM, sortModels } from '../core/models.ts';
import type { Catalog, CatalogResult, ModelDescriptor, SortDir, SortKey } from '../core/models.ts';
import { peakText, planName } from '../core/openCode.ts';
import {
  EMPTY_FILTERS, FAVORITES_KEY, activeFilterCount, applyLocalFilters, buildFacets, creatorOf,
  parseFavorites, resolveBrand, toModelFilter, toggleInList,
} from './modelBrands.ts';
import type { BrowserFilters, Facet } from './modelBrands.ts';
import type { ProviderChoice } from '../core/types.ts';
import { listsRoutes } from '../core/providers.ts';
import type { ProviderResult, StoryLimits } from '../core/providers.ts';
import { ModelBadge } from './ModelBadge.tsx';
import { NO_ROUTE_LIMITS, ProviderPicker } from './ProviderPicker.tsx';
import './ModelPicker.css';

export interface ModelPickerProps {
  selected: string;
  endpoint: string;
  provider?: ProviderChoice | null;
  limits?: StoryLimits;
  loadProviders: (id: string, signal: AbortSignal) => Promise<ProviderResult>;
  onSelect: (id: string, model?: ModelDescriptor, provider?: ProviderChoice) => void;
  load: (signal: AbortSignal) => Promise<CatalogResult>;
  onClose?: () => void;
  onCatalog?: (catalog: Catalog) => void;
}

const SORTS: { key: SortKey; dir: SortDir; label: string; current?: boolean }[] = [
  { key: 'name', dir: 'asc', label: 'Current model first', current: true },
  { key: 'name', dir: 'asc', label: 'Name A–Z' },
  { key: 'inputPrice', dir: 'asc', label: 'Input price, low to high' },
  { key: 'inputPrice', dir: 'desc', label: 'Input price, high to low' },
  { key: 'outputPrice', dir: 'asc', label: 'Output price, low to high' },
  { key: 'outputPrice', dir: 'desc', label: 'Output price, high to low' },
  { key: 'cachePrice', dir: 'asc', label: 'Cache price, low to high' },
  { key: 'context', dir: 'desc', label: 'Context, largest first' },
  { key: 'context', dir: 'asc', label: 'Context, smallest first' },
  { key: 'outputLimit', dir: 'desc', label: 'Output limit, largest first' },
];
const PAGE = 60;
const CONTEXT_STEPS = [
  { v: '', l: 'Any context' }, { v: '8000', l: '8k+' }, { v: '32000', l: '32k+' }, { v: '128000', l: '128k+' },
  { v: '200000', l: '200k+' }, { v: '500000', l: '500k+' }, { v: '1000000', l: '1M+' },
];
type State = { phase: 'loading' } | { phase: 'error'; message: string } | { phase: 'ready'; catalog: Catalog };
const tokens = (n: number | null) => n === null ? 'Not reported' : n.toLocaleString('en-US');
const price = (n: number | null) => n === null ? 'Not reported' : formatPerM(n);

function Icon({ kind }: { kind: 'filter' | 'star' | 'cache' | 'reasoning' }) {
  const paths = {
    filter: 'M4 6h16M7 12h10M10 18h4',
    star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z',
    cache: 'M4 9a8 8 0 0 1 13-4l3 3M20 3v5h-5M20 15a8 8 0 0 1-13 4l-3-3M4 21v-5h5',
    reasoning: 'M9 4a3 3 0 0 0-5 3 4 4 0 0 0-1 7 4 4 0 0 0 6 6V4Zm6 0a3 3 0 0 1 5 3 4 4 0 0 1 1 7 4 4 0 0 1-6 6V4ZM6 10l3 2m9-2-3 2',
  };
  return <svg className="mp-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>;
}

interface CardProps {
  m: ModelDescriptor; id: string; active: boolean; selected: boolean; favorite: boolean; routes: boolean;
  onPick: (m: ModelDescriptor) => void; onFavorite: (id: string) => void;
}

const ModelCard = memo(function ModelCard({ m, id, active, selected, favorite, routes, onPick, onFavorite }: CardProps) {
  const brand = resolveBrand(m);
  const otherCaps = CAPABILITY_KEYS.filter((k) => k !== 'reasoning' && k !== 'toolCalling' && m.capabilities[k] === true);
  const providers = m.providers ?? [];
  return (
    <li>
      <article id={id} data-model-id={m.id} aria-label={m.name} aria-current={selected || undefined}
        className={`mp-card${active ? ' is-active' : ''}${selected ? ' is-selected' : ''}`}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest('button, details, a, input') && !window.getSelection()?.toString()) onPick(m);
        }}>
        {selected && <span className="mp-tag">Current</span>}
        <div className="mp-card-head">
          <ModelBadge id={m.id} owner={m.ownedBy} />
          <div className="mp-card-title">
            <h3 className="mp-name">{m.name}</h3>
            <span className="mp-creator">{creatorOf(m) ? brand.label : 'Creator not reported'}</span>
          </div>
        </div>
        {m.description && <p className="mp-desc">{m.description}</p>}
        <ul className="mp-features" aria-label="Reported capabilities">
          {m.cacheReadPerM !== null && <li><Icon kind="cache" />Prompt caching price reported</li>}
          {m.capabilities.reasoning === true && <li><Icon kind="reasoning" />Supports reasoning</li>}
          {otherCaps.length > 0 && <li className="mp-other-caps">{otherCaps.map((k) => CAPABILITY_LABELS[k]).join(' · ')}</li>}
        </ul>
        {providers.length > 0 && <p className="mp-providers">Providers: <span>{providers.join(', ')}</span></p>}
        {m.subscriptionIncluded === true && <span className="mp-included">Included in subscription</span>}
        {m.goMonthly && <p className="mp-note" title="At these prices, if you use only this model. All Go models share the 5-hour, weekly and monthly limits.">
          Monthly use: {Object.entries(m.goMonthly).map(([plan, usd]) => `${planName(plan)} $${usd}`).join(' · ')}</p>}
        {m.peak && <p className="mp-note">{peakText(m.peak)}</p>}
        <dl className="mp-prices">
          <div className="mp-price-row">
            <dt>Input</dt>
            <dd>
              <strong className={m.inputPerM === null ? 'is-unknown' : ''}>{price(m.inputPerM)}</strong>
              {(m.cacheReadPerM !== null || m.cacheWritePerM != null) && <small>Cache read {price(m.cacheReadPerM)} · write {price(m.cacheWritePerM ?? null)}</small>}
            </dd>
          </div>
          <div className="mp-price-row">
            <dt>Output</dt>
            <dd>
              <strong className={m.outputPerM === null ? 'is-unknown' : ''}>{price(m.outputPerM)}</strong>
            </dd>
          </div>
        </dl>
        <dl className="mp-limits">
          <div><dt>Context limit</dt><dd>{tokens(m.contextLength)}</dd></div>
          {m.maxOutputTokens !== null && <div><dt>Maximum output</dt><dd>{tokens(m.maxOutputTokens)}</dd></div>}
        </dl>
        <details className="mp-details">
          <summary>Model details</summary>
          <div className="mp-detail-body">
            <span className="mp-id">{m.id}</span>
            {m.description && <p>{m.description}</p>}
            <p>Creator: {creatorOf(m) ?? 'not reported'}<br />Providers: {providers.join(', ') || 'not reported'}</p>
            <p>Input: {m.inputModalities?.join(', ') || 'not reported'}<br />Output: {m.outputModalities?.join(', ') || 'not reported'}</p>
            {m.reasoningEfforts?.length ? <p>Reasoning levels: {m.reasoningEfforts.join(', ')}</p> : null}
            {m.category && <p>Category: {m.category}</p>}
            {m.openWeights === true && <p>Open weights</p>}
            {m.subscriptionIncluded === false && <p>Not included in subscription</p>}
            {m.tieredPricing && <p>Base-tier prices shown. Higher prices may apply above the provider's context threshold.</p>}
            {m.cacheReadPerM === null && m.cacheWritePerM == null && <p>Cache pricing was not reported.</p>}
          </div>
        </details>
        <div className="mp-card-actions">
          <button type="button" className="mp-choose" onClick={() => onPick(m)} aria-label={`Use ${m.name} (${m.id})${routes ? ': compare providers' : ''}`}>{routes ? 'Compare providers' : 'Use this model'}<span aria-hidden="true">→</span></button>
          <button type="button" className="mp-favorite" aria-label={`Favorite ${m.name}`} aria-pressed={favorite} onClick={() => onFavorite(m.id)}><Icon kind="star" /></button>
        </div>
      </article>
    </li>
  );
});

function CheckList({ title, items, picked, onToggle }: { title: string; items: Facet[]; picked: string[]; onToggle: (v: string) => void }) {
  const [find, setFind] = useState('');
  if (!items.length) return null;
  const rows = items.filter((item) => item.value.toLowerCase().includes(find.trim().toLowerCase()));
  return <details className="mp-facet">
    <summary>{title}{picked.length ? ` (${picked.length})` : ''}</summary>
    <fieldset className="mp-fs">
      <legend className="sr">{title}</legend>
      {items.length > 8 && <input type="search" className="mp-find" aria-label={`Find ${title.toLowerCase()}`} placeholder={`Find ${title.toLowerCase()}`} value={find} onChange={(e) => setFind(e.target.value)} />}
      <div className="mp-checks">
        {rows.map((item) => <label key={item.value} className="mp-check">
          <input type="checkbox" checked={picked.includes(item.value)} onChange={() => onToggle(item.value)} />
          <span>{item.value}</span><span className="mp-count">{item.count}</span>
        </label>)}
        {!rows.length && <span className="mp-note">No match</span>}
      </div>
    </fieldset>
  </details>;
}

function readFavorites(): Set<string> {
  try { return new Set(parseFavorites(globalThis.localStorage?.getItem(FAVORITES_KEY) ?? null)); }
  catch { return new Set(); }
}

export function ModelPicker({ selected, endpoint, provider, limits = NO_ROUTE_LIMITS, loadProviders, onSelect, load, onClose, onCatalog }: ModelPickerProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [f, setF] = useState<BrowserFilters>(EMPTY_FILTERS);
  const [sortIx, setSortIx] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [activeIx, setActiveIx] = useState(0);
  const [manual, setManual] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showOlderVersions, setShowOlderVersions] = useState(false);
  const [route, setRoute] = useState<{ id: string; model?: ModelDescriptor } | null>(null);
  const routeHeading = useRef<HTMLHeadingElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const pickerRoot = useRef<HTMLElement>(null);
  const [favorites, setFavorites] = useState<Set<string>>(readFavorites);
  const [favoriteWarning, setFavoriteWarning] = useState('');
  const [keyboardActive, setKeyboardActive] = useState(false);
  const keyboardMove = useRef(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const catalogRef = useRef(onCatalog);
  catalogRef.current = onCatalog;
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  // Without routes to compare, the model is the whole choice.
  const routes = listsRoutes(endpoint);

  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    setState({ phase: 'loading' });
    loadRef.current(ac.signal).then((result) => {
      if (cancelled || ac.signal.aborted) return;
      if (result.ok) catalogRef.current?.(result.catalog);
      setState(result.ok ? { phase: 'ready', catalog: result.catalog } : { phase: 'error', message: result.message });
    }, () => {
      if (!cancelled && !ac.signal.aborted) setState({ phase: 'error', message: 'Could not load models. Retry or use a custom model ID.' });
    });
    return () => { cancelled = true; ac.abort(); };
  }, [attempt, endpoint]);
  useEffect(() => { setRoute(null); }, [endpoint]);
  useEffect(() => { if (route) routeHeading.current?.focus(); }, [route]);

  const sort = SORTS[sortIx] ?? SORTS[0]!;
  const allModels = useMemo(() => state.phase === 'ready' ? state.catalog.models : [], [state]);
  const keepIds = useMemo(() => {
    const ids = new Set<string>(favorites);
    if (selected) ids.add(selected);
    return ids;
  }, [favorites, selected]);
  const collapsed = useMemo(() => collapseOlderModelVersions(allModels, keepIds), [allModels, keepIds]);
  const models = showOlderVersions ? allModels : collapsed.visible;
  const facets = useMemo(() => buildFacets(models), [models]);
  const shown = useMemo(() => {
    const mf = toModelFilter(f);
    const filtered = applyLocalFilters(filterModels(models, mf), f, favorites);
    // If a specific search query matches only hidden older versions, surface them automatically instead of an empty screen.
    const pool = !showOlderVersions && filtered.length === 0 && f.query.trim() !== '' && collapsed.hiddenCount > 0
      ? applyLocalFilters(filterModels(allModels, mf), f, favorites)
      : filtered;
    const sorted = sortModels(pool, sort.key, sort.dir);
    const current = sort.current ? sorted.findIndex((model) => model.id === selected) : -1;
    return current > 0 ? [sorted[current]!, ...sorted.slice(0, current), ...sorted.slice(current + 1)] : sorted;
  }, [models, allModels, showOlderVersions, collapsed.hiddenCount, f, favorites, sort, selected]);
  const visible = shown.slice(0, limit);
  const safeActive = Math.min(activeIx, Math.max(visible.length - 1, 0));
  const optId = (i: number) => `${uid}-model-${i}`;
  const filterCount = activeFilterCount(f);
  const budgetSelected = Number(f.maxInput) === 0.5;
  const dirty = filterCount > 0 || f.query.trim() !== '';
  const cat = state.phase === 'ready' ? state.catalog : null;
  // Only providers that report subscription coverage (NanoGPT) get the Subscription collection.
  const hasSubscription = !!cat?.models.some((m) => m.subscriptionIncluded !== null);

  useEffect(() => {
    if (keyboardMove.current) {
      document.getElementById(optId(safeActive))?.scrollIntoView({ block: 'nearest' });
      keyboardMove.current = false;
    }
  }, [safeActive, limit]); // Keyboard navigation only; filtering and touch never move the page.

  const update = useCallback((patch: Partial<BrowserFilters>) => {
    setF((cur) => ({ ...cur, ...patch }));
    setActiveIx(0); setLimit(PAGE); setKeyboardActive(false);
  }, []);
  const listToggle = (key: 'creators' | 'providers' | 'categories' | 'inputModalities' | 'outputModalities') =>
    (value: string) => update({ [key]: toggleInList(f[key], value) });
  const choose = useCallback((id: string, model?: ModelDescriptor) => {
    if (!routes) return selectRef.current(id, model);
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRoute({ id, model });
  }, [routes]);
  const pick = useCallback((model: ModelDescriptor) => choose(model.id, model), [choose]);
  const toggleFavorite = useCallback((id: string) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...next].slice(0, 500))); setFavoriteWarning(''); }
      catch { setFavoriteWarning('Favorites could not be saved on this device. They will last only for this session.'); }
      return next;
    });
  }, []);
  const onKey = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? 6 : event.key === 'PageUp' ? -6 : 0;
    if (step) {
      event.preventDefault();
      const target = Math.max(0, Math.min(safeActive + step, shown.length - 1));
      keyboardMove.current = true; setKeyboardActive(true);
      if (target >= limit) setLimit(Math.min(shown.length, target + PAGE));
      setActiveIx(target);
    } else if (event.altKey && event.key.toLowerCase() === 'f' && visible[safeActive]) {
      event.preventDefault(); toggleFavorite(visible[safeActive]!.id);
    } else if (event.key === 'Enter' && visible[safeActive]) {
      event.preventDefault(); pick(visible[safeActive]!);
    }
  };
  const reset = () => { setF(EMPTY_FILTERS); setActiveIx(0); setLimit(PAGE); setKeyboardActive(false); };
  const manualId = manual.trim();
  const backToModels = () => {
    const returnId = route?.id;
    setRoute(null);
    requestAnimationFrame(() => {
      if (!pickerRoot.current) return;
      const buttons = pickerRoot.current.querySelectorAll<HTMLButtonElement>('[data-model-id] .mp-choose');
      const button = returnId ? Array.from(buttons).find(b => b.closest<HTMLElement>('[data-model-id]')?.dataset.modelId === returnId) : undefined;
      const fallback = previousFocus.current?.isConnected ? previousFocus.current : null;
      (button ?? pickerRoot.current.querySelector<HTMLInputElement>('.mp-search') ?? fallback)?.focus();
    });
  };
  if (route) return <section className="mp mp-route-view" aria-label="Model provider selection" onKeyDown={e => {
    if (e.key === 'Escape') { e.stopPropagation(); backToModels(); }
  }}>
    <button className="ghost mp-back" type="button" onClick={backToModels}>‹ Back to models</button>
    <div className="mp-route-heading"><ModelBadge id={route.id} owner={route.model?.ownedBy} /><div>
      <h3 ref={routeHeading} tabIndex={-1}>{route.model?.name ?? route.id}</h3>
      <span className="mp-id">{route.id}</span></div></div>
    <h4>Choose a provider</h4>
    <p className="hint">Select Auto or a specific route to apply this model. Prices are USD per million tokens.</p>
    {route.model && <p className="hint">{[
      route.model.contextLength !== null ? `${tokens(route.model.contextLength)} context` : null,
      route.model.quantization?.toUpperCase(), route.model.privacy,
      `Input ${price(route.model.inputPerM)}`, `output ${price(route.model.outputPerM)}`,
    ].filter(Boolean).join(' · ')}</p>}
    <ProviderPicker expanded label="Model" model={route.id} endpoint={endpoint} limits={limits} descriptor={route.model} load={loadProviders}
      choice={provider?.model === route.id && provider.endpoint === endpoint.replace(/\/+$/, '') ? provider : undefined}
      onChange={choice => { onSelect(route.id, route.model, choice ?? undefined); setRoute(null); }} />
  </section>;

  return (
    <section className="mp" ref={pickerRoot} aria-label="Model browser" onKeyDown={(event) => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose?.(); }
    }}>
      <div className="mp-discovery">
        <div className="mp-tabs" role="group" aria-label="Model collections">
          <button type="button" aria-pressed={!f.favoritesOnly && !f.subscriptionOnly} onClick={() => update({ favoritesOnly: false, subscriptionOnly: false })}>All models</button>
          <button type="button" aria-pressed={f.favoritesOnly} onClick={() => update({ favoritesOnly: true, subscriptionOnly: false })}>Favorites</button>
          {(hasSubscription || f.subscriptionOnly) && <button type="button" aria-pressed={f.subscriptionOnly} onClick={() => update({ subscriptionOnly: true, favoritesOnly: false })}>Subscription</button>}
        </div>
        <div className="mp-search-row">
          <input className="mp-search" type="search" aria-label="Search models" aria-controls={listId}
            aria-describedby={`${uid}-keys`} placeholder="Search by model, creator, or ID…" value={f.query}
            onChange={(event) => update({ query: event.target.value })} onKeyDown={onKey} />
          <span className="sr" id={`${uid}-keys`}>Arrow keys highlight a model. Enter selects it. Alt+F toggles its favorite.</span>
          <select className="mp-inline-sort" aria-label="Sort models" value={sortIx} onChange={(event) => { setSortIx(Number(event.target.value)); setActiveIx(0); setKeyboardActive(false); }}>
            {SORTS.map((item, i) => <option key={i} value={i}>{item.label}</option>)}
          </select>
          <button type="button" className="mp-filter-toggle" aria-expanded={showFilters} aria-controls={`${uid}-filters`} onClick={() => setShowFilters((value) => !value)}>
            <Icon kind="filter" />Filters{filterCount ? <span className="mp-filter-count">{filterCount}</span> : null}
          </button>
        </div>
        {facets.creators.length > 0 && <div className="mp-creators" role="group" aria-label="Filter by creator">
          <button type="button" className="mp-chip" aria-pressed={!f.creators.length && !f.require.length && !f.openWeightsOnly && !f.maxInput && !f.minContext} onClick={() => update({ creators: [], require: [], openWeightsOnly: false, maxInput: '', minContext: '' })}>All</button>
          <button type="button" className="mp-chip mp-chip-smart" aria-pressed={budgetSelected} onClick={() => update({ maxInput: budgetSelected ? '' : '0.50' })}>Input ≤ $0.50/M</button>
          <button type="button" className="mp-chip mp-chip-smart" aria-pressed={f.require.includes('reasoning')} onClick={() => update({ require: toggleInList(f.require, 'reasoning') })}>Reasoning</button>
          <button type="button" className="mp-chip mp-chip-smart" aria-pressed={f.minContext === '128000'} onClick={() => update({ minContext: f.minContext === '128000' ? '' : '128000' })}>128k+ ctx</button>
          <button type="button" className="mp-chip mp-chip-smart" aria-pressed={f.openWeightsOnly} onClick={() => update({ openWeightsOnly: !f.openWeightsOnly })}>Open weights</button>
          <span className="mp-chip-sep" aria-hidden="true" />
          {facets.creators.map((creator) => <button key={creator.value} type="button" className="mp-chip" aria-pressed={f.creators.includes(creator.value)}
            onClick={() => update({ creators: f.creators.length === 1 && f.creators[0] === creator.value ? [] : [creator.value] })}>
            {resolveBrand({ ownedBy: creator.value, id: '' }).label} <span className="mp-chip-count">{creator.count}</span>
          </button>)}
        </div>}
        <div className="mp-results-bar">
          <span role="status" aria-live="polite">
            {state.phase === 'loading'
              ? 'Loading models…'
              : cat
                ? `${shown.length} models${!showOlderVersions && collapsed.hiddenCount > 0 ? ` · ${collapsed.hiddenCount} older hidden` : ''} · USD per 1M tokens`
                : 'Catalogue unavailable'}
          </span>
          <div>
            {collapsed.hiddenCount > 0 && (
              <button
                type="button"
                className="mp-text-button"
                aria-pressed={showOlderVersions}
                onClick={() => { setShowOlderVersions((v) => !v); setActiveIx(0); setLimit(PAGE); }}
              >
                {showOlderVersions ? 'Hide older versions' : `Show all versions (+${collapsed.hiddenCount})`}
              </button>
            )}
            {dirty && <button type="button" className="mp-text-button" onClick={reset}>Reset filters</button>}
            <button type="button" className="mp-text-button" aria-expanded={showManual} aria-controls={`${uid}-manual`} onClick={() => setShowManual((value) => !value)}>Custom ID</button>
          </div>
        </div>
        {showManual && <form id={`${uid}-manual`} className="mp-manual" onSubmit={(event) => { event.preventDefault(); if (manualId) choose(manualId, allModels.find(m => m.id === manualId)); }}>
          <label><span>Model ID</span><input value={manual} maxLength={200} spellCheck={false} autoComplete="off" placeholder="provider/model-name" onChange={(event) => setManual(event.target.value)} /></label>
          <button type="submit" disabled={!manualId}>Use ID</button>
        </form>}
        {favoriteWarning && <p className="mp-error" role="alert">{favoriteWarning}</p>}
        {!!cat?.blocked?.length && <p className="mp-note" data-testid="blocked-models">
          Your OpenCode workspace does not allow {cat.blocked.slice(0, 8).join(', ')}{cat.blocked.length > 8 ? ` and ${cat.blocked.length - 8} more` : ''}. An owner or admin can change that in the <a href="https://opencode.ai/console" target="_blank" rel="noreferrer">OpenCode Console</a>, under Settings › Privacy.
          Models that run outside Europe and the United States, for example in China, need the <strong>Global</strong> region. Models that train on your data have their own switch.
        </p>}
        {state.phase === 'error' && <div className="mp-error" role="alert"><p>{state.message}</p><button type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</button></div>}
      </div>

      <div className={`mp-body${showFilters ? ' with-filters' : ''}`}>
        {showFilters && <aside id={`${uid}-filters`} className="mp-filter-panel" aria-label="Model filters">
          <div className="mp-filter-heading"><h3>Refine models</h3><button type="button" className="mp-text-button" onClick={() => setShowFilters(false)}>Done</button></div>
          <label className="mp-sort"><span>Sort</span><select value={sortIx} onChange={(event) => { setSortIx(Number(event.target.value)); setActiveIx(0); setKeyboardActive(false); }}>
            {SORTS.map((item, i) => <option key={i} value={i}>{item.label}</option>)}
          </select></label>
          <div className="mp-quick" role="group" aria-label="Require capability (reported by the provider)">
            {CAPABILITY_KEYS.map((key) => <button key={key} type="button" className="mp-chip" aria-pressed={f.require.includes(key)} onClick={() => update({ require: toggleInList(f.require, key) })}>{CAPABILITY_LABELS[key]}</button>)}
          </div>
          <div className="mp-num">
            <label><span>Minimum context</span><select value={f.minContext} onChange={(event) => update({ minContext: event.target.value })}>{CONTEXT_STEPS.map((item) => <option key={item.v} value={item.v}>{item.l}</option>)}</select></label>
            <label><span>Max input USD/M</span><input type="number" inputMode="decimal" min={0} step="any" placeholder="Any price" value={f.maxInput} onChange={(event) => update({ maxInput: event.target.value })} /></label>
            <label><span>Max output USD/M</span><input type="number" inputMode="decimal" min={0} step="any" placeholder="Any price" value={f.maxOutput} onChange={(event) => update({ maxOutput: event.target.value })} /></label>
          </div>
          <label className="mp-check"><input type="checkbox" checked={f.cacheOnly} onChange={(event) => update({ cacheOnly: event.target.checked })} /><span>Cache price reported</span></label>
          <label className="mp-check"><input type="checkbox" checked={f.openWeightsOnly} onChange={(event) => update({ openWeightsOnly: event.target.checked })} /><span>Open weights</span></label>
          <CheckList title="Creators" items={facets.creators} picked={f.creators} onToggle={listToggle('creators')} />
          <CheckList title="Providers" items={facets.providers} picked={f.providers} onToggle={listToggle('providers')} />
          <CheckList title="Categories" items={facets.categories} picked={f.categories} onToggle={listToggle('categories')} />
          <CheckList title="Input modalities" items={facets.inputModalities} picked={f.inputModalities} onToggle={listToggle('inputModalities')} />
          <CheckList title="Output modalities" items={facets.outputModalities} picked={f.outputModalities} onToggle={listToggle('outputModalities')} />
          <p className="mp-note">Filters use reported metadata. Choosing a provider here never changes routing or billing.</p>
          <button type="button" className="mp-done" onClick={() => setShowFilters(false)}>Show {shown.length} models</button>
        </aside>}
        <div className="mp-results">
          {cat && <>
            <ul className="mp-list" id={listId} aria-label="Models">
              {visible.map((model, i) => <ModelCard key={model.id} m={model} id={optId(i)} active={keyboardActive && i === safeActive}
                selected={model.id === selected} favorite={favorites.has(model.id)} routes={routes} onPick={pick} onFavorite={toggleFavorite} />)}
            </ul>
            {!shown.length && <div className="mp-empty"><h3>No matching models</h3><p>Try a different search or relax your filters.</p><button type="button" onClick={reset}>Reset search and filters</button></div>}
            {shown.length > visible.length && <button type="button" className="mp-more" onClick={() => setLimit((n) => n + PAGE)}>Show more ({shown.length - visible.length} left)</button>}
            <details className="mp-source"><summary>About these prices and capabilities</summary>
              <p>Showing interactive text models. Dedicated vision, batch, image and other specialist models are hidden{cat.excluded ? ` (${cat.excluded})` : ''}. Chat models with optional vision or batch support remain available. A saved model ID is never changed by this filter.</p>
              <p>{cat.basic ? 'This endpoint returned only model IDs. ' : ''}Prices are in US dollars per million tokens. Source: {cat.source} ({cat.priceUnit}), {new Date(cat.fetchedAt).toLocaleString('en-US')}. Missing prices are not estimated.</p>
              <p>Model cards show creator logos; the next step shows serving providers. If a local logo is unavailable, a generated emblem identifies the entry. Marks: LobeHub lobe-icons (MIT).</p>
              {selected && !allModels.some((model) => model.id === selected) && <p>Your current ID is not in this catalogue; it is kept until you choose another model.</p>}
            </details>
          </>}
        </div>
      </div>
    </section>
  );
}

export default ModelPicker;
