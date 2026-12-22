import { useEffect, useId, useRef, useState } from 'react';
import { isVenice } from '../core/endpoint.ts';
import { formatPerM, type ModelDescriptor } from '../core/models.ts';
import { fmtUsd } from '../core/spend.ts';
import type { ProviderChoice, ServiceTier } from '../core/types.ts';
import {
  allowedServiceTier, FIXED_PROVIDER_NOTE, OPENROUTER_FIXED_NOTE, isOfficialProvider, providerKind, privacyLabel,
  providerChoice, providerParameter, providerWarnings, sortProviders,
  type ProviderOption, type ProviderResult, type ProviderSort, type StoryLimits,
} from '../core/providers.ts';
import { ModelBadge } from './ModelBadge.tsx';
import './ProviderPicker.css';

interface Props {
  label: string; model: string; endpoint: string; choice?: ProviderChoice | null;
  inherits?: { choice?: ProviderChoice }; limits: StoryLimits; expanded?: boolean; descriptor?: ModelDescriptor;
  onChange: (choice: ProviderChoice | null | undefined) => void;
  onDiscovery?: (discovery: Extract<ProviderResult, { ok: true }>['discovery'] | null) => void;
  load: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
}
const dash = '—';
const speed = (n: number | null) => n === null ? dash : `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} tok/s`;
const latency = (n: number | null) => n === null ? dash : `${(n / 1000).toFixed(2)} s`;
const uptime = (n?: number | null) => n == null ? dash : `${n.toFixed(2)}%`;
const tierName = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1) : '';
export const NO_ROUTE_LIMITS: StoryLimits = { maxTokens: null, effort: '' };
const columns = ['Provider', 'Input /M', 'Output /M', 'Cache read /M', 'First token', 'Throughput', 'Uptime'];
const routeTier = (p: ProviderOption) => p.serviceTier || (/(?:^|-)flex$/i.test(p.id) ? 'flex' : 'standard');

function Metric({ label, value, previous, title }: { label: string; value: string; previous?: string; title?: string }) {
  return <span className="pp-metric" title={title}><span className="pp-metric-label">{label}</span>
    <span>{previous && <del>{previous} </del>}{value === dash ? <span aria-label="Not reported">{dash}</span> : value}</span>
  </span>;
}

function RouteRow({ p, selected, model, limits, onPick, readOnly = false }: {
  p: ProviderOption; selected: boolean; model: string; limits: StoryLimits; onPick?: () => void; readOnly?: boolean;
}) {
  const tier = routeTier(p);
  const warnings = providerWarnings(p, limits);
  const rate = (k: keyof ProviderOption['prices'], label: string) => {
    const now = p.prices[k], old = p.listPrices?.[k];
    return <Metric label={label} value={now === null ? dash : fmtUsd(now)} previous={old != null && now !== null && old > now ? fmtUsd(old) : undefined} />;
  };
  const info = [p.maxInputTokens != null ? `${p.maxInputTokens.toLocaleString('en-US')} context` : null,
    p.maxOutputTokens != null ? `${p.maxOutputTokens.toLocaleString('en-US')} max output` : null,
    p.privacy.classification || p.privacy.training !== null || p.privacy.retainsPrompts !== null ? privacyLabel(p.privacy) : null,
    p.reasoningEfforts?.length ? `Reasoning: ${p.reasoningEfforts.join(', ')}` : null,
    p.cacheReadRate !== null ? `${(p.cacheReadRate * 100).toFixed(1)}% historical cache reads` : null].filter(Boolean).join(' · ');
  const content = <>
    <span className="pp-identity"><ModelBadge small id={p.id.split('/')[0]!} /><span><strong>{p.name}</strong>
      <span className="pp-sub">{[p.quantization && p.quantization !== 'unknown' ? p.quantization.toUpperCase() : 'Precision unknown',
        p.region?.code || p.region?.label].filter(Boolean).join(' · ')}</span>
      {isOfficialProvider(p, model) && <span className="pp-tag">Official</span>}
      {tier !== 'standard' && <span className="pp-tag">{tierName(tier)}</span>}
      {!!p.discountPct && <span className="pp-tag">{p.discountPct}% off</span>}
      {p.available === false && <span className="pp-sub">Unavailable</span>}
    </span></span>
    {rate('input', columns[1]!)}{rate('output', columns[2]!)}{rate('cacheRead', columns[3]!)}
    <Metric label="First token" value={latency(p.ttftMs)} /><Metric label="Throughput" value={speed(p.tps)} />
    <Metric label="Uptime" value={uptime(p.uptimePct)} title={p.uptimeHours ? `Window: ${p.uptimeHours * 60} minutes` : undefined} />
    {info && <span className="pp-row-info">{info}</span>}
    {warnings.length > 0 && <span className="pp-row-info pp-warn">{warnings.join(' · ')}</span>}
  </>;
  return <li>
    {readOnly ? <div className="pp-route is-readonly">{content}</div>
      : <button type="button" className={`pp-route${selected ? ' is-selected' : ''}`} aria-pressed={selected}
          disabled={p.available === false} onClick={onPick}>{content}</button>}
  </li>;
}

export function ProviderPicker(props: Props) {
  return <ProviderMenu key={`${props.endpoint}\n${props.model}`} {...props} />;
}

function ProviderMenu({ label, model, endpoint, choice, inherits, onChange, onDiscovery, load, limits, expanded = false, descriptor }: Props) {
  const [open, setOpen] = useState(expanded);
  const [sort, setSort] = useState<ProviderSort>('precision');
  const [tierFilter, setTierFilter] = useState('');
  const [data, setData] = useState<Extract<ProviderResult, { ok: true }>['discovery'] | null>(null);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const hint = useId();
  const kind = providerKind(endpoint);
  const venice = isVenice(endpoint);
  const supported = kind !== null || venice;
  const service = kind === 'openrouter' ? 'OpenRouter' : kind === 'nanogpt' ? 'NanoGPT' : venice ? 'Venice' : 'this endpoint';
  const effective = choice === null ? undefined : choice ?? inherits?.choice;
  const applied = providerParameter(effective, model, endpoint);
  const fixed = applied.ok ? effective : undefined;
  const fromSettings = !!inherits && choice === undefined;
  const book = useRef(load);
  book.current = load;
  const discoveryCb = useRef(onDiscovery);
  discoveryCb.current = onDiscovery;
  useEffect(() => {
    if (!open || !supported || !model) {
      setLoading(false);
      if (!supported || !model) discoveryCb.current?.(null);
      return;
    }
    let cancelled = false;
    let active: AbortController | null = null;
    const read = async () => {
      if (cancelled || active || document.hidden) return;
      const ac = new AbortController();
      active = ac;
      setLoading(true);
      try {
        const result = await book.current(model, ac.signal);
        if (cancelled || ac.signal.aborted) return;
        if (result.ok) { setData(result.discovery); discoveryCb.current?.(result.discovery); setChecked(Date.now()); setProblem(''); }
        else setProblem(result.message);
      } catch {
        if (!cancelled && !ac.signal.aborted) setProblem('Could not refresh route data. Check your connection and retry.');
      } finally {
        if (!cancelled && !ac.signal.aborted) setLoading(false);
        active = null;
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), venice ? 300_000 : 60_000);
    const visible = () => { if (!document.hidden) void read(); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      active?.abort();
    };
  }, [open, supported, model, refresh, venice]);

  const choose = (v: ProviderChoice | null | undefined) => { if (!expanded) setOpen(false); onChange(v); };
  const auto = () => choose(inherits ? null : undefined);
  const pick = (p: ProviderOption) => choose(providerChoice(p.id, p.name, model, endpoint,
    allowedServiceTier(p.serviceTier, kind) ? p.serviceTier : undefined));
  const autoTiers = new Set<ServiceTier>((descriptor?.serviceTiers ?? []).filter(t => allowedServiceTier(t, kind)));
  if (kind === 'openrouter') for (const p of data?.providers ?? []) {
    if (p.available !== false && allowedServiceTier(p.serviceTier, kind)) autoTiers.add(p.serviceTier);
  }
  const routeTiers = [...new Set(data?.providers.map(routeTier) ?? [])];
  const displayedRoutes = (data?.providers ?? []).filter(p => !tierFilter || !routeTiers.includes(tierFilter) || routeTier(p) === tierFilter);
  const fixedLabel = fixed?.id === null
    ? (fixed.serviceTier ? `Auto · ${tierName(fixed.serviceTier)}` : 'Auto')
    : fixed
      ? `${fixed.name} · fixed${kind === 'nanogpt' ? ', pay-as-you-go' : ''}${fixed.serviceTier ? ` · ${tierName(fixed.serviceTier)}` : ''}`
      : null;
  const note = kind === 'openrouter' ? OPENROUTER_FIXED_NOTE : FIXED_PROVIDER_NOTE;
  return <section className="pp" aria-label={`${label} provider`}>
    {!expanded && <button type="button" className="pp-card" aria-expanded={open} disabled={!supported || !model} onClick={() => setOpen(v => !v)}>
      <span><strong>{!applied.ok && effective ? `${effective.name} · chosen for another model or connection` :
        `${fixedLabel ?? `${choice === null ? 'Auto for this story' : 'Auto'} · ${service} chooses`}${fromSettings && fixed ? ' · From Settings' : ''}`}</strong>
        <span>{supported ? `${label} provider` : 'No provider selection on this connection'}</span></span><span aria-hidden="true">{open ? '⌃' : '›'}</span>
    </button>}
    {!applied.ok && <p className="hint" role="alert">{applied.reason}</p>}
    {fixed?.id && !open && <p className="hint">{note}</p>}
    {open && <div className="pp-panel">
      <p className="hint pp-note">{kind ? note : venice ? 'Venice chooses the upstream. These are aggregate measurements for the model, not individual hosts.'
        : 'This connection does not publish selectable routes or live telemetry. The endpoint handles routing.'}</p>
      <button type="button" className="pp-row pp-auto" aria-pressed={!fixed} onClick={auto}>
        <strong>Auto · {service} chooses</strong>
        {data && (kind === 'nanogpt' || venice) && <span className="pp-meta">
          <span>Input {formatPerM(data.auto.prices.input ?? descriptor?.inputPerM ?? null)}</span>
          <span>Output {formatPerM(data.auto.prices.output ?? descriptor?.outputPerM ?? null)}</span>
          <span>Cache read {formatPerM(data.auto.prices.cacheRead ?? descriptor?.cacheReadPerM ?? null)}</span>
          <span>First token {latency(data.auto.ttftMs)}</span><span>Throughput {speed(data.auto.tps)}</span>
          {data.auto.cacheReadRate !== null && <span>Cache hits {(data.auto.cacheReadRate * 100).toFixed(0)}%</span>}
          {venice && <span>Uptime (24h) {uptime(data.auto.uptimePct)}</span>}
        </span>}
      </button>
      {autoTiers.size > 0 && <div className="pp-tiers" role="group" aria-label="Optional model service tiers">
        <span className="hint">Optional capacity: Flex can cost less but may wait longer or be unavailable. Fast or Priority can cost more. The standard model price is not a tier quote.</span>
        {[...autoTiers].map(t => <button key={t} type="button" className="ghost" aria-pressed={fixed?.id === null && fixed.serviceTier === t}
          onClick={() => choose(providerChoice(null, 'Auto', model, endpoint, t))}>Auto · {tierName(t)}</button>)}
      </div>}
      {loading && !data && <p role="status" className="hint">Loading route data…</p>}
      {problem && <p className="pp-error" role="alert">{problem}{data ? ' Showing the last successful snapshot.' : ''}</p>}
      {data && data.supportsProviderSelection && <>
        <label className="pp-sort">Sort by<select value={sort} aria-describedby={hint} onChange={e => setSort(e.target.value as ProviderSort)}>
          <option value="precision">Quantization precision</option><option value="price">Output price</option><option value="speed">Speed</option><option value="ttft">First token</option>
        </select></label>
        <p id={hint} className="hint">Official routes first; precision sorts by reported bit depth, not by response quality.</p>
        {routeTiers.some(t => t !== 'standard') && <label className="pp-sort">Service tier<select value={routeTiers.includes(tierFilter) ? tierFilter : ''} onChange={e => setTierFilter(e.target.value)}>
          <option value="">All service tiers</option>{routeTiers.map(t => <option key={t} value={t}>{tierName(t)}</option>)}
        </select></label>}
        <div className="pp-columns" aria-hidden="true">{columns.map(c => <span key={c}>{c}</span>)}</div>
        <ul className="pp-list" aria-label="Provider routes">{sortProviders(displayedRoutes, sort, model).map(p =>
          <RouteRow key={`${p.id}:${p.serviceTier ?? ''}`} p={p} model={model} limits={limits} selected={p.id === fixed?.id && (p.serviceTier ?? undefined) === fixed.serviceTier} onPick={() => pick(p)} />)}</ul>
        {!data.providers.length && <p className="hint">No interactive providers listed for this model.</p>}
      </>}
      {data && !data.supportsProviderSelection && !venice && <>
        <p className="hint">This model does not offer a fixed provider — {service} routes requests automatically using Auto above.</p>
        {data.providers.length > 0 && <>
          <div className="pp-columns" aria-hidden="true">{columns.map(c => <span key={c}>{c}</span>)}</div>
          <ul className="pp-list" aria-label="Auto upstream providers">{data.providers.map(p =>
            <RouteRow key={`${p.id}:${p.serviceTier ?? ''}`} p={p} model={model} limits={limits} selected={false} readOnly />)}</ul>
        </>}
      </>}
      {supported && <div className="pp-freshness"><span className="hint">{checked ? `Checked ${new Date(checked).toLocaleTimeString('en-US')}. ` : ''}
        {kind === 'openrouter' ? '30-minute endpoint statistics; latency and throughput may need a regular OpenRouter key.' :
          venice ? `Speed and median first token: last hour. ${data?.measuredAt ? `Source updated ${new Date(data.measuredAt).toLocaleString('en-US')}.` : ''}` : 'Recent provider measurements.'}
        {' '}— means not reported. Refreshes while open.</span>
        <button type="button" className="ghost" disabled={loading} onClick={() => setRefresh(n => n + 1)}>{loading ? 'Refreshing…' : 'Refresh route data'}</button></div>}
    </div>}
    {inherits && choice !== undefined && !open && <button type="button" className="ghost" onClick={() => choose(undefined)}>Use Settings default</button>}
    {!inherits && choice && !open && <button type="button" className="ghost" onClick={auto}>Switch back to Auto</button>}
  </section>;
}
