import { useEffect, useId, useRef, useState } from 'react';
import type { ProviderChoice } from '../core/types.ts';
import {
  FIXED_PROVIDER_NOTE, OPENROUTER_FIXED_NOTE, isOfficialProvider, providerKind, privacyLabel, providerChoice, providerParameter, providerSelectionApplies, providerWarnings, sortProviders,
} from '../core/providers.ts';
import type { ProviderOption, ProviderResult, ProviderSort, StoryLimits } from '../core/providers.ts';
import './ProviderPicker.css';
import { fmtSARate } from '../core/spend.ts';

const usd = (n: number | null): string => fmtSARate(n);
const speed = (n: number | null): string => (n === null ? 'unknown' : `${n.toFixed(1)} tokens/s`);
const ttft = (n: number | null): string => (n === null ? 'unknown' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const pct = (n: number | null): string => (n === null ? 'unknown' : `${Math.round(n * 100)}%`);

export function ProviderPicker({ label, model, endpoint, choice, inherits, onChange, load, limits }: {
  label: string;
  model: string;
  endpoint: string;
  /** Undefined: nothing chosen here. Null (only with `inherits`): Auto for this story. */
  choice?: ProviderChoice | null;
  /** The Settings default this story follows while it has no choice of its own. */
  inherits?: { choice?: ProviderChoice };
  onChange: (choice: ProviderChoice | null | undefined) => void;
  load: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  limits: StoryLimits;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ status: 'idle' | 'loading' } | { status: 'ready'; result: ProviderResult }>({ status: 'idle' });
  const [sort, setSort] = useState<ProviderSort>('precision');
  const sortHintId = useId();
  const ac = useRef<AbortController | null>(null);
  const nano = providerSelectionApplies(endpoint);
  const router = providerKind(endpoint) === 'openrouter';
  const service = router ? 'OpenRouter' : 'NanoGPT';
  const note = router ? OPENROUTER_FIXED_NOTE : FIXED_PROVIDER_NOTE;
  const fromSettings = !!inherits && choice === undefined;
  const effective = choice === null ? undefined : choice ?? (inherits ? inherits.choice : undefined);
  const applied = providerParameter(effective, model, endpoint);
  const fixed = effective && applied.ok ? effective : undefined;
  const stale = effective && !applied.ok ? { choice: effective, reason: applied.reason } : undefined;
  const autoValue = inherits ? null : undefined;

  useEffect(() => () => ac.current?.abort(), []);
  useEffect(() => {
    ac.current?.abort();
    setState({ status: 'idle' });
    setOpen(false);
  }, [model, endpoint]);

  const fetchList = () => {
    ac.current?.abort();
    const c = new AbortController();
    ac.current = c;
    setState({ status: 'loading' });
    void load(model, c.signal).then((result) => {
      if (!c.signal.aborted) setState({ status: 'ready', result });
    });
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && state.status === 'idle') fetchList();
  };
  const pick = (p: ProviderOption) => {
    onChange(providerChoice(p.id, p.name, model, endpoint));
    setOpen(false);
  };

  const result = state.status === 'ready' ? state.result : null;
  const discovery = result?.ok ? result.discovery : null;

  return (
    <section className="pp" aria-label={`${label} provider`}>
      <button type="button" className="pp-card" aria-expanded={open} disabled={!nano} onClick={toggle}>
        <span>
          <strong>{stale ? `${stale.choice.name} · chosen for another model or connection` : fixed ? `${fixed.name} · fixed${router ? '' : ', pay-as-you-go'}${fromSettings ? ' · From Settings' : ''}` : choice === null ? `Auto for this story · ${service} chooses` : `Auto · ${service} chooses`}</strong>
          <span>{nano ? `${label} provider` : 'Provider choice needs a NanoGPT or OpenRouter connection'}</span>
        </span>
        <span aria-hidden="true">{open ? '⌃' : '›'}</span>
      </button>
      {!nano && !stale && <p className="hint">Fixed providers work only with NanoGPT or OpenRouter. This connection always lets the provider route the request.</p>}
      {stale && <p className="hint" role="alert">{stale.reason}</p>}
      {fixed && <p className="hint">{note}</p>}
      {open && nano && (
        <div className="pp-panel">
          <p className="hint pp-note">{note}</p>
          {state.status === 'loading' && <p className="hint" role="status">Loading providers…</p>}
          {result && !result.ok && (
            <div className="pp-error" role="alert">
              <p>{result.message}</p>
              <button type="button" className="ghost" onClick={fetchList}>Retry</button>
            </div>
          )}
          {discovery && !discovery.supportsProviderSelection && (
            <p className="hint">{service} does not let you choose a provider for this model. It stays on Auto.</p>
          )}
          {discovery && discovery.supportsProviderSelection && (
            <>
              <button type="button" className={`pp-row pp-auto${fixed ? '' : ' is-selected'}`} aria-pressed={!fixed} onClick={() => { onChange(autoValue); setOpen(false); }}>
                <strong>Auto · {service} chooses</strong>
                {!router && (
                  <span className="pp-meta">
                    <span>Input {usd(discovery.auto.prices.input)}</span>
                    <span>Output {usd(discovery.auto.prices.output)}</span>
                    <span>Cache read {usd(discovery.auto.prices.cacheRead)}</span>
                    <span>{speed(discovery.auto.tps)}</span>
                    <span>First token {ttft(discovery.auto.ttftMs)}</span>
                    <span>Historical cache reads {pct(discovery.auto.cacheReadRate)}</span>
                  </span>
                )}
                <span className="hint">{router ? 'Sends no provider routing; OpenRouter picks the endpoint.' : 'A subscription can cover Auto when it includes this model.'}</span>
              </button>
              <label className="pp-sort">Sort by
                <select value={sort} aria-describedby={sortHintId} onChange={(e) => setSort(e.target.value as ProviderSort)}>
                  <option value="precision">Quantization precision</option>
                  <option value="price">Output price</option><option value="speed">Speed</option><option value="ttft">First token</option>
                </select>
              </label>
              <p className="hint" id={sortHintId}>Official routes from the model creator come first in every sort. Precision sorts by reported bit depth, highest first, not by response quality.</p>
              <ul className="pp-list">
                {sortProviders(discovery.providers, sort, model).map((p) => {
                  const warnings = providerWarnings(p, limits);
                  const selected = fixed?.id === p.id;
                  const known = p.quantization && p.quantization.toLowerCase() !== 'unknown';
                  const tag = [known ? p.quantization : null, p.region?.code ?? p.region?.label ?? null].filter(Boolean).join(' · ');
                  return (
                    <li key={p.id}>
                      <button type="button" className={`pp-row${selected ? ' is-selected' : ''}`} aria-pressed={selected} onClick={() => pick(p)}>
                        <strong>
                          {p.name}
                          {isOfficialProvider(p, model) && <span className="pp-tag">Official</span>}
                          {tag && <span className="pp-tag">{tag}</span>}
                        </strong>
                        <span className="pp-meta">
                          {!router && <span>{privacyLabel(p.privacy)}</span>}
                          {!known && <span>Precision unknown</span>}
                          <span>Input {usd(p.prices.input)}</span>
                          <span>Output {usd(p.prices.output)}</span>
                          <span>Cache read {usd(p.prices.cacheRead)}</span>
                          {!router && <span>{speed(p.tps)}</span>}
                          <span>First token {ttft(p.ttftMs)}</span>
                          <span>Uptime {p.uptimePct === null ? 'unknown' : `${p.uptimePct.toFixed(1)}%`}</span>
                        </span>
                        {warnings.map((w) => <span key={w} className="pp-warn">⚠ {w}</span>)}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {discovery.providers.length === 0 && <p className="hint">{service} listed no providers for this model.</p>}
            </>
          )}
        </div>
      )}
      {inherits && choice !== undefined && !open && <button type="button" className="ghost" onClick={() => onChange(undefined)}>Use Settings default</button>}
      {!inherits && choice && !open && <button type="button" className="ghost" onClick={() => onChange(undefined)}>Switch back to Auto</button>}
    </section>
  );
}
