import { useState } from 'react';
import { requestModelProviders, requestModels } from '../api.ts';
import { isOpenCode, isOpenCodeGo, isOpenRouter, localKeyApplies, NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, OPENROUTER_BASE_URL, VENICE_BASE_URL } from '../core/endpoint.ts';
import { changeConnection } from '../core/modelChoice.ts';
import { reasoningProfile } from '../core/reasoning.ts';
import type { ProviderChoice, Settings } from '../core/types.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { GoNote } from './OpenCodeCard.tsx';
import type { ModelDescriptor } from '../core/models.ts';

const sources = [[NANOGPT_BASE_URL, 'NanoGPT'], [OPENROUTER_BASE_URL, 'OpenRouter'], [OPENCODE_GO_BASE_URL, 'OpenCode Go'], [OPENCODE_BASE_URL, 'OpenCode'], [VENICE_BASE_URL, 'Venice']] as const;
export function HomeModels({ settings, apiKey, apply }: {
  settings: Settings; apiKey: string; apply: (next: Settings) => void;
}) {
  const [source, setSource] = useState('');
  const [pending, setPending] = useState<{ id: string; model?: ModelDescriptor; provider?: ProviderChoice } | null>(null);
  const endpoint = source || settings.baseUrl;
  const cleanEndpoint = endpoint.replace(/\/+$/, '');
  const current = cleanEndpoint === settings.baseUrl.replace(/\/+$/, '');
  const service = sources.find(([u]) => u === cleanEndpoint)?.[1] ?? 'current connection';
  const save = ({ id, model, provider }: NonNullable<typeof pending>) => {
    const preset = isOpenRouter(endpoint) ? 'openrouter' : localKeyApplies(endpoint) ? 'nanogpt' : isOpenCode(endpoint) ? 'opencode' : 'custom';
    const cleanProvider = provider && provider.model === id && provider.endpoint === cleanEndpoint ? provider : undefined;
    const keepReasoning = current && id === settings.model
      && settings.reasoning?.model === id
      && settings.reasoning?.endpoint === cleanEndpoint;
    apply({
      ...changeConnection(settings, preset, cleanEndpoint),
      model: id,
      provider: cleanProvider,
      includeUsage: current ? settings.includeUsage : preset !== 'custom',
      reasoning: keepReasoning ? settings.reasoning : model ? reasoningProfile(model, cleanEndpoint) : undefined,
    });
    setPending(null); setSource('');
  };
  return <main className="home-models-wrap">
    <div className="home-models-head"><div><h2>Models</h2><p className="hint">Compare a model, then choose its serving route. Browsing never generates a reply.</p></div>
      <label className="field"><span className="label">Catalogue</span><select value={source} onChange={e => { setSource(e.target.value); setPending(null); }}>
        <option value="">Current: {sources.find(([u]) => u === settings.baseUrl.replace(/\/+$/, ''))?.[1] ?? 'custom endpoint'}</option>
        {sources.filter(([u]) => u !== settings.baseUrl.replace(/\/+$/, '')).map(([url, name]) => <option key={url} value={url}>{name}</option>)}
      </select></label>
      <span className="home-models-current">Default model: <strong>{settings.model || 'Not set'}</strong></span></div>
    {!current && <p className="note">Browsing {service}. Your connection stays unchanged until you confirm a switch.</p>}
    {pending ? <section className="card stack"><h3>Switch connection to {service}?</h3>
      <p>Use <strong>{pending.id}</strong> via {pending.provider?.name ?? 'Auto'}{pending.provider?.serviceTier ? ` · ${pending.provider.serviceTier}` : ''}. All stories use this connection. The current temporary key will be cleared, and playing may require a key for {service}.</p>
      {isOpenCodeGo(endpoint) && <GoNote />}
      <div className="row"><button type="button" onClick={() => save(pending)}>Switch connection and apply</button>
        <button type="button" className="ghost" onClick={() => setPending(null)}>Cancel</button></div>
    </section> : <div className="home-models-frame"><ModelPicker key={endpoint} endpoint={endpoint} selected={current ? settings.model : ''} provider={current ? settings.provider : undefined}
      load={signal => requestModels(endpoint, current ? apiKey : '', signal)}
      loadProviders={(id, signal) => requestModelProviders(endpoint, id, signal, current ? apiKey : '')}
      onSelect={(id, model, provider) => current ? save({ id, model, provider }) : setPending({ id, model, provider })} /></div>}
  </main>;
}
