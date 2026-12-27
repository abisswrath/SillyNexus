import { useEffect, useRef, useState } from 'react';
import type { CatalogResult, ModelDescriptor } from '../core/models.ts';
import type { ReasoningPreference } from '../core/types.ts';
import { isReasoningEffort, reasoningProfile } from '../core/reasoning.ts';
import { isOpenRouter, localKeyApplies, validateEndpoint } from '../core/endpoint.ts';
import { Field } from './common.tsx';

export function ReasoningControls({ modelId, endpoint, model, preference: own, inherits, kept, onChange, loadModels }: {
  modelId: string;
  endpoint: string;
  model: ModelDescriptor | undefined;
  preference: ReasoningPreference | undefined;
  /** The Settings default this story follows while it has no reasoning choice of its own. */
  inherits?: { preference?: ReasoningPreference };
  /** The story has a choice for another service, which a change here would overwrite. */
  kept?: boolean;
  onChange: (value: ReasoningPreference | undefined) => void;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
}) {
  const preference = own ?? inherits?.preference;
  const fromSettings = !!inherits && !own && !!inherits.preference;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abort.current?.abort();
    };
  }, []);
  useEffect(() => {
    abort.current?.abort();
    abort.current = null;
    setBusy(false);
    setError('');
  }, [modelId, endpoint]);
  const ep = validateEndpoint(endpoint);
  const same = preference?.model === modelId && ep.ok && preference.endpoint === ep.url;
  const evidence = model ? reasoningProfile(model, endpoint) : same ? preference : undefined;
  const saved = same ? preference : undefined;
  const mode = saved?.mode ?? 'default';
  const levels = evidence?.efforts?.filter((effort) => effort !== 'none') ?? [];
  const supported = evidence?.supported === true;
  const nano = ep.ok && (localKeyApplies(ep.url) || isOpenRouter(ep.url));
  const stale = preference && preference.mode !== 'default' && !same;
  const unavailableEffort = mode === 'on' && saved?.effort && !levels.includes(saved.effort);
  const setMode = (next: ReasoningPreference['mode']) => {
    if (!evidence || !modelId.trim() || !ep.ok) return;
    const effort = next === 'on'
      ? (saved?.effort && levels.includes(saved.effort) ? saved.effort : nano ? '' : levels[0] ?? '')
      : '';
    onChange({ ...evidence, model: modelId, endpoint: ep.url, mode: next, effort });
  };
  if (kept) {
    return <p className="hint">The reasoning for this was chosen on another service and is kept for when you switch back. Here it follows {fromSettings ? 'Settings' : 'the provider’s default'}. To change it here, choose a model on this connection first.</p>;
  }
  return (
    <div className="reasoning-settings stack">
      <Field label="Reasoning" hint={supported ? 'Controls model computation, not just whether the text is displayed.' : evidence?.supported === false ? 'This model does not advertise reasoning.' : 'Load model capabilities before choosing reasoning controls.'}>
        <select value={mode} disabled={!evidence || !modelId.trim() || !ep.ok} onChange={(e) => setMode(e.target.value as ReasoningPreference['mode'])}>
          <option value="default">Provider default</option>
          <option value="off" disabled={!supported || !evidence?.efforts?.includes('none')}>Off</option>
          <option value="on" disabled={!supported || (!nano && !levels.length)}>On</option>
        </select>
      </Field>
      {supported && !evidence?.efforts?.includes('none') && <p className="hint">The model does not advertise an Off mode. It may require reasoning.</p>}
      {supported && mode === 'on' && (
        <Field label="Reasoning effort" hint={levels.length ? 'Only levels advertised for this model are offered.' : 'No adjustable levels were reported; the provider chooses.'}>
          <select value={saved?.effort ?? ''} disabled={!levels.length} onChange={(e) => {
            const effort = e.target.value;
            if (evidence && modelId.trim() && ep.ok && (effort === '' || (isReasoningEffort(effort) && effort !== 'none'))) {
              onChange({ ...evidence, model: modelId, endpoint: ep.url, mode: 'on', effort });
            }
          }}>
            {nano && <option value="">Provider choice</option>}
            {!levels.length && !nano && <option value="">Unavailable</option>}
            {levels.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </Field>
      )}
      {fromSettings && <p className="hint">From Settings. Changing it here gives this story its own choice.</p>}
      {stale && <p className="warn">Saved reasoning settings belong to another model or endpoint. Reload its capabilities or reset before sending.</p>}
      {unavailableEffort && <p className="warn">The saved effort "{saved.effort}" is no longer advertised. Choose an available level or reset before sending.</p>}
      <div className="row tight">
        <button type="button" className="ghost small-btn" disabled={busy || !modelId.trim() || !ep.ok} onClick={async () => {
          if (busy || !modelId.trim() || !ep.ok) return;
          abort.current?.abort();
          const ac = new AbortController();
          abort.current = ac;
          setBusy(true); setError('');
          try {
            const result = await loadModels(ac.signal);
            if (!mountedRef.current || ac.signal.aborted) return;
            setBusy(false);
            if (!result.ok) setError(result.message);
            else {
              const found = result.catalog.models.find((candidate) => candidate.id === modelId);
              const fresh: ReasoningPreference = found ? reasoningProfile(found, endpoint) : {
                mode: 'default', effort: '', model: modelId, endpoint: ep.url, supported: null, efforts: null,
              };
              // Preserve the saved mode/effort when refreshing capabilities so unsupported saved efforts trigger the explicit warning instead of silently changing user preferences.
              onChange({ ...fresh, mode: saved?.mode ?? fresh.mode, effort: saved?.effort ?? fresh.effort });
              if (!found) setError('This model ID is not in the provider catalogue. Reasoning controls remain unknown; use Provider default.');
            }
          } catch {
            if (!mountedRef.current || ac.signal.aborted) return;
            setBusy(false);
            setError('Could not load model capabilities. Check your connection and try again.');
          }
        }}>{busy ? 'Loading capabilities…' : evidence ? 'Refresh model capabilities' : 'Load model capabilities'}</button>
        {own && <button type="button" className="ghost small-btn" onClick={() => onChange(undefined)}>{inherits ? 'Use Settings default' : 'Reset reasoning'}</button>}
        {!inherits && !own && preference && <button type="button" className="ghost small-btn" onClick={() => onChange(undefined)}>Reset reasoning</button>}
      </div>
      {error && <p className="warn" role="alert">{error}</p>}
      <p className="hint">Reasoning can increase output cost. If the API returns readable reasoning, it appears above the reply; the app never fabricates it or replays it in history.</p>
      {/mimo|kimi|glm-?5|deepseek/i.test(modelId) && (
        <p className="hint">Tip for {modelId}: if thinking runs too long or turns clinical, try Low reasoning (or Off with Director planning set to Before &amp; after) and enable Concise reasoning in Play style.</p>
      )}
    </div>
  );
}
