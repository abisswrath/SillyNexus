import { useEffect, useRef, useState } from 'react';
import type { CatalogResult, ModelDescriptor } from '../core/models.ts';
import type { ReasoningPreference } from '../core/types.ts';
import { isReasoningEffort, reasoningProfile } from '../core/reasoning.ts';
import { isOpenRouter, localKeyApplies, validateEndpoint } from '../core/endpoint.ts';
import { Field } from './common.tsx';

export function ReasoningControls({ modelId, endpoint, model, preference: own, inherits, onChange, loadModels }: {
  modelId: string;
  endpoint: string;
  model: ModelDescriptor | undefined;
  preference: ReasoningPreference | undefined;
  /** The Settings default this story follows while it has no reasoning choice of its own. */
  inherits?: { preference?: ReasoningPreference };
  onChange: (value: ReasoningPreference | undefined) => void;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
}) {
  const preference = own ?? inherits?.preference;
  const fromSettings = !!inherits && !own && !!inherits.preference;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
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
    if (!evidence) return;
    const effort = saved?.effort && levels.includes(saved.effort) ? saved.effort : nano ? '' : levels[0] ?? '';
    onChange({ ...evidence, mode: next, effort });
  };
  return (
    <div className="reasoning-settings stack">
      <Field label="Reasoning" hint={supported ? 'Controls model computation, not just whether the text is displayed.' : evidence?.supported === false ? 'This model does not advertise reasoning.' : 'Load model capabilities before choosing reasoning controls.'}>
        <select value={mode} disabled={!evidence} onChange={(e) => setMode(e.target.value as ReasoningPreference['mode'])}>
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
            if (evidence && (effort === '' || (isReasoningEffort(effort) && effort !== 'none'))) onChange({ ...evidence, mode: 'on', effort });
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
        <button type="button" className="ghost small-btn" disabled={busy} onClick={async () => {
          abort.current?.abort();
          const ac = new AbortController();
          abort.current = ac;
          setBusy(true); setError('');
          const result = await loadModels(ac.signal);
          if (ac.signal.aborted) return;
          setBusy(false);
          if (!result.ok) setError(result.message);
          else {
            const found = result.catalog.models.find((candidate) => candidate.id === modelId);
            const fresh: ReasoningPreference = found ? reasoningProfile(found, endpoint) : {
              mode: 'default', effort: '', model: modelId, endpoint: ep.ok ? ep.url : endpoint, supported: null, efforts: null,
            };
            onChange({ ...fresh, mode: saved?.mode ?? 'default', effort: saved?.effort ?? '' });
            if (!found) setError('This model ID is not in the provider catalogue. Reasoning controls remain unknown; use Provider default.');
          }
        }}>{busy ? 'Loading capabilities…' : evidence ? 'Refresh model capabilities' : 'Load model capabilities'}</button>
        {own && <button type="button" className="ghost small-btn" onClick={() => onChange(undefined)}>{inherits ? 'Use Settings default' : 'Reset reasoning'}</button>}
        {!inherits && !own && preference && <button type="button" className="ghost small-btn" onClick={() => onChange(undefined)}>Reset reasoning</button>}
      </div>
      {error && <p className="warn" role="alert">{error}</p>}
      <p className="hint">Reasoning can increase output cost. If the API returns readable reasoning, it appears above the reply; the app never fabricates it or replays it in history.</p>
    </div>
  );
}
