import { useId, useRef, useState } from 'react';
import type { Settings } from '../core/types.ts';
import { NANOGPT_BASE_URL, OPENROUTER_BASE_URL, isOpenRouter, localKeyApplies, validateEndpoint } from '../core/endpoint.ts';
import { DEFAULT_SETTINGS } from '../core/defaults.ts';
import { requestModels, saveServerKey } from '../api.ts';
import type { ServerKeyProvider } from '../api.ts';
import { Field } from './common.tsx';

/** One-time "connect your AI" card for a new install. Nothing here assumes a particular provider. */
interface Choice {
  id: string;
  label: string;
  summary: string;
  baseUrl: string;
  preset: Settings['preset'];
  keyless?: boolean;
  examples?: readonly (readonly [string, string])[];
}

const CHOICES: readonly Choice[] = [
  { id: 'nanogpt', label: 'NanoGPT', summary: 'Hundreds of models, including roleplay and uncensored ones. Subscription or pay as you go.', baseUrl: NANOGPT_BASE_URL, preset: 'nanogpt' },
  { id: 'openrouter', label: 'OpenRouter', summary: 'A large catalogue from many providers, priced in US dollars.', baseUrl: OPENROUTER_BASE_URL, preset: 'openrouter' },
  {
    id: 'local', label: 'A model on this PC', summary: 'Free and private: Ollama, LM Studio, KoboldCpp, llama.cpp or text-generation-webui. Start that program first.',
    baseUrl: 'http://localhost:11434/v1', preset: 'custom', keyless: true,
    examples: [['Ollama', 'http://localhost:11434/v1'], ['LM Studio', 'http://localhost:1234/v1'], ['KoboldCpp', 'http://localhost:5001/v1'], ['llama.cpp', 'http://localhost:8080/v1'], ['text-generation-webui', 'http://127.0.0.1:5000/v1']],
  },
  {
    id: 'other', label: 'Another service', summary: 'Any OpenAI-compatible API: OpenAI, DeepSeek, Mistral, Groq, Together, xAI and more.',
    baseUrl: 'https://api.openai.com/v1', preset: 'custom',
    examples: [['OpenAI', 'https://api.openai.com/v1'], ['DeepSeek', 'https://api.deepseek.com/v1'], ['Mistral', 'https://api.mistral.ai/v1'], ['Groq', 'https://api.groq.com/openai/v1'], ['Together', 'https://api.together.xyz/v1'], ['xAI', 'https://api.x.ai/v1']],
  },
];

const keyTarget = (url: string): ServerKeyProvider => (isOpenRouter(url) ? 'openrouter' : localKeyApplies(url) ? 'nanogpt' : 'custom');

export function ConnectWizard({ settings, setSettings, setApiKey, onSavedKey, onDone }: {
  settings: Settings;
  setSettings: (s: Settings) => void;
  setApiKey: (k: string) => void;
  onSavedKey: () => void;
  onDone: () => void;
}) {
  const listId = useId();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [remember, setRemember] = useState(true);
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState('');
  const [status, setStatus] = useState<{ busy: boolean; text: string; warn?: boolean }>({ busy: false, text: '' });
  const abort = useRef<AbortController | null>(null);
  const ep = validateEndpoint(baseUrl);

  const pick = (c: Choice) => {
    setChoice(c);
    setBaseUrl(c.baseUrl);
    setModels(null);
    setModel(c.preset === 'nanogpt' ? DEFAULT_SETTINGS.model : '');
    setStatus({ busy: false, text: '' });
  };

  const load = async () => {
    if (!ep.ok) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setStatus({ busy: true, text: 'Asking the provider for its models…' });
    const r = await requestModels(ep.url, key.trim(), ac.signal);
    if (ac.signal.aborted) return;
    if (!r.ok) return setStatus({ busy: false, text: `${r.message} You can still type a model ID below.`, warn: true });
    const ids = r.catalog.models.map((m) => m.id).sort((a, b) => a.localeCompare(b));
    setModels(ids);
    if (!model || !ids.includes(model)) setModel(ids.includes(DEFAULT_SETTINGS.model) ? DEFAULT_SETTINGS.model : (ids[0] ?? ''));
    setStatus({ busy: false, text: ids.length ? `Connected: ${ids.length} models available.` : 'Connected, but the provider listed no models. Type a model ID below.' });
  };

  const finish = async () => {
    if (!ep.ok || !choice || !model.trim()) return;
    const preset: Settings['preset'] = isOpenRouter(ep.url) ? 'openrouter' : localKeyApplies(ep.url) ? 'nanogpt' : 'custom';
    if (key.trim() && remember) {
      setStatus({ busy: true, text: 'Saving the key on this computer…' });
      const r = await saveServerKey(key.trim(), keyTarget(ep.url), ep.url);
      if (!r.ok) return setStatus({ busy: false, text: r.message, warn: true });
      onSavedKey();
      setApiKey('');
    } else setApiKey(key.trim());
    const nano = preset === 'nanogpt' && model.trim() === DEFAULT_SETTINGS.model;
    setSettings({
      ...settings,
      preset,
      baseUrl: ep.url,
      model: model.trim(),
      // Provider routing and reasoning defaults are NanoGPT-model specific; anything else starts on Auto.
      provider: nano ? DEFAULT_SETTINGS.provider : undefined,
      reasoning: nano ? DEFAULT_SETTINGS.reasoning : undefined,
      includeUsage: preset !== 'custom',
    });
    onDone();
  };

  return (
    <section className="card stack connect-wizard" aria-labelledby="connect-heading">
      <h3 id="connect-heading">Connect your AI</h3>
      <p className="hint">SillyNexus works with any OpenAI-compatible provider. Pick where your model runs; you can change it later in Settings.</p>
      <div className="connect-choices" role="radiogroup" aria-label="Provider">
        {CHOICES.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={choice?.id === c.id} className={`connect-choice${choice?.id === c.id ? ' selected' : ''}`} onClick={() => pick(c)}>
            <strong>{c.label}</strong>
            <span>{c.summary}</span>
          </button>
        ))}
      </div>
      {choice && (
        <div className="stack">
          {choice.examples && (
            <div className="connect-examples" aria-label="Common addresses">
              {choice.examples.map(([name, url]) => (
                <button key={url} type="button" className={`ghost small-btn${baseUrl === url ? ' selected' : ''}`} onClick={() => { setBaseUrl(url); setModels(null); }}>{name}</button>
              ))}
            </div>
          )}
          <Field label="Endpoint URL" hint="The provider’s OpenAI-compatible base URL, usually ending in /v1. HTTPS, or http:// on this PC only.">
            <input value={baseUrl} spellCheck={false} aria-invalid={!ep.ok} onChange={(e) => { setBaseUrl(e.target.value); setModels(null); }} />
          </Field>
          {!ep.ok && <p className="warn" role="alert">{ep.reason}</p>}
          <Field label={choice.keyless ? 'API key (usually not needed)' : 'API key'} hint={choice.keyless ? 'Leave blank unless you set a key in that program.' : 'Create one in your account on the provider’s website.'}>
            <input type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          {key.trim() && (
            <label className="switch">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>Remember the key on this computer (saved in .env.local, never sent to the browser)</span>
            </label>
          )}
          <div className="row">
            <button type="button" disabled={!ep.ok || status.busy} onClick={() => void load()}>Test connection &amp; list models</button>
          </div>
          {status.text && <p className={status.warn ? 'warn' : 'hint'} role="status">{status.text}</p>}
          <Field label="Model" hint={models?.length ? 'Start typing to filter the list, or type any model ID. You can browse prices and details later with Models.' : 'The exact model ID. Test the connection to list the models this provider offers.'}>
            <input value={model} list={models?.length ? listId : undefined} spellCheck={false} onChange={(e) => setModel(e.target.value)} placeholder={choice.keyless ? 'for example llama3.1:8b' : ''} />
          </Field>
          {models && models.length > 0 && <datalist id={listId}>{models.slice(0, 2000).map((m) => <option key={m} value={m} />)}</datalist>}
          <div className="row">
            <button type="button" disabled={!ep.ok || !model.trim() || status.busy} onClick={() => void finish()}>Use this connection</button>
            <button type="button" className="ghost" onClick={onDone}>Set up later</button>
          </div>
        </div>
      )}
      {!choice && <div className="row"><button type="button" className="ghost" onClick={onDone}>Set up later</button></div>}
    </section>
  );
}
