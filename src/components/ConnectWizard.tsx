import { useEffect, useRef, useState } from 'react';
import type { ProviderChoice, Settings } from '../core/types.ts';
import type { Catalog } from '../core/models.ts';
import { NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, OPENROUTER_BASE_URL, isOpenCode, isOpenCodeGo, isOpenRouter, localKeyApplies, validateEndpoint } from '../core/endpoint.ts';
import { DEFAULT_SETTINGS } from '../core/defaults.ts';
import { changeConnection } from '../core/modelChoice.ts';
import { applyRemote, fetchHealth, requestModelProviders, requestModels, saveServerKey } from '../api.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { GoNote } from './OpenCodeCard.tsx';
import { OpenCodeAccount } from './OpenCodeAccount.tsx';
import type { OpenCodeAccountState } from './useOpenCodeAccount.ts';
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
    id: 'opencode', label: 'OpenCode', summary: 'Your Go or Go Plus subscription, or pay as you go, with DeepSeek, GLM, Kimi and more. Sign in with your account.', baseUrl: OPENCODE_GO_BASE_URL, preset: 'opencode',
    examples: [['Go or Go Plus', OPENCODE_GO_BASE_URL], ['Pay as you go', OPENCODE_BASE_URL]],
  },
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

const keyTarget = (url: string): ServerKeyProvider => (isOpenRouter(url) ? 'openrouter' : localKeyApplies(url) ? 'nanogpt' : isOpenCode(url) ? 'opencode' : 'custom');

export function ConnectWizard({ compact, settings, setSettings, setApiKey, onSavedKey, openCode, onDone }: {
  compact: boolean;
  settings: Settings;
  setSettings: (s: Settings) => void;
  setApiKey: (k: string) => void;
  onSavedKey: () => void;
  openCode: OpenCodeAccountState;
  onDone: () => void;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [remember, setRemember] = useState(true);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [route, setRoute] = useState<ProviderChoice | null | undefined>();
  const [model, setModel] = useState('');
  const [encryptByDefault, setEncryptByDefault] = useState(false);
  const [serverPassEnabled, setServerPassEnabled] = useState(false);
  const [serverPass, setServerPass] = useState('');
  const [canConfigServerPass, setCanConfigServerPass] = useState(false);
  const [status, setStatus] = useState<{ busy: boolean; text: string; warn?: boolean }>({ busy: false, text: '' });
  const abort = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const ep = validateEndpoint(baseUrl);
  const onOpenCode = ep.ok && isOpenCode(ep.url);
  /** Whose models these are, when an account is connected and nothing else is needed to list them. */
  const account = onOpenCode && openCode.info?.connected && !openCode.info.signIn ? `${openCode.info.email} ${openCode.info.workspace}` : '';
  useEffect(() => {
    mountedRef.current = true;
    void fetchHealth().then((h) => {
      if (mountedRef.current && h.reachable && h.remote) setCanConfigServerPass(true);
    }, () => {});
    return () => {
      mountedRef.current = false;
      abort.current?.abort();
      setKey('');
      setServerPass('');
    };
  }, []);

  const resetEndpoint = (url: string) => {
    abort.current?.abort(); setBaseUrl(url); setKey(''); setCatalog(null); setBrowsing(false); setRoute(undefined);
    setStatus({ busy: false, text: '' });
  };

  const pick = (c: Choice) => {
    setChoice(c);
    resetEndpoint(c.baseUrl);
    setModel(c.preset === 'nanogpt' ? DEFAULT_SETTINGS.model : '');
    setStatus({ busy: false, text: '' });
  };

  const load = async () => {
    if (!ep.ok || status.busy) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setStatus({ busy: true, text: 'Asking the provider for its models…' });
    try {
      const r = await requestModels(ep.url, key.trim(), ac.signal);
      if (!mountedRef.current || ac.signal.aborted) return;
      if (!r.ok) return setStatus({ busy: false, text: `${r.message} You can still type a model ID below.`, warn: true });
      const ids = r.catalog.models.map((m) => m.id).sort((a, b) => a.localeCompare(b));
      setCatalog(r.catalog);
      setBrowsing(ids.length > 0);
      setStatus({ busy: false, text: ids.length ? `Connected: ${ids.length} models available.` : 'Connected, but the provider listed no models. Type a model ID below.' });
    } catch {
      if (!mountedRef.current || ac.signal.aborted) return;
      setStatus({ busy: false, text: 'Could not reach the provider. You can still type a model ID below.', warn: true });
    }
  };

  useEffect(() => {
    if (!account) return;
    setKey('');
    setCatalog(null);
    void load();
  }, [account, baseUrl]);

  const serverPassTrimmed = serverPass.trim();
  const serverPassInvalid = serverPassEnabled && (
    /[\r\n]/.test(serverPass)
    || serverPassTrimmed.length < 12
    || serverPassTrimmed.length > 1024
  );

  const finish = async () => {
    if (!ep.ok || !choice || !model.trim() || status.busy) return;
    if (serverPassEnabled) {
      if (/[\r\n]/.test(serverPass)) return setStatus({ busy: false, text: 'Server access passphrase must be a single line.', warn: true });
      if (serverPassTrimmed.length < 12) return setStatus({ busy: false, text: 'Server access passphrase must be at least 12 characters.', warn: true });
      if (serverPassTrimmed.length > 1024) return setStatus({ busy: false, text: 'Server access passphrase can be at most 1024 characters.', warn: true });
    }
    const preset: Settings['preset'] = keyTarget(ep.url);
    try {
      if (key.trim() && remember) {
        setStatus({ busy: true, text: 'Saving the key on this computer…' });
        const r = await saveServerKey(key.trim(), keyTarget(ep.url), ep.url);
        if (!mountedRef.current) return;
        if (!r.ok) return setStatus({ busy: false, text: r.message, warn: true });
        onSavedKey();
      }
      let restartNote = false;
      if (canConfigServerPass && serverPassEnabled && serverPassTrimmed) {
        setStatus({ busy: true, text: 'Saving server access passphrase…' });
        const sr = await applyRemote({ passphrase: serverPassTrimmed, noAuth: false });
        if (!mountedRef.current) return;
        if (!sr.ok) return setStatus({ busy: false, text: sr.message, warn: true });
        if (!sr.restarting) restartNote = true;
      }
      const nano = preset === 'nanogpt' && model.trim() === DEFAULT_SETTINGS.model;
      // Not before: until the address changes, a typed key would go to the provider connected so far.
      setApiKey(remember ? '' : key.trim());
      setSettings({
        ...changeConnection(settings, preset, ep.url),
        model: model.trim(),
        // Provider routing and reasoning defaults are NanoGPT-model specific; anything else starts on Auto.
        provider: route === null ? undefined : route ?? (nano ? DEFAULT_SETTINGS.provider : undefined),
        reasoning: nano ? DEFAULT_SETTINGS.reasoning : undefined,
        includeUsage: preset !== 'custom',
        encryptByDefault,
      });
      setKey('');
      setServerPass('');
      if (restartNote) {
        setStatus({ busy: false, text: 'Connection saved! Restart SillyNexus to activate the new server login passphrase.' });
        return;
      }
      onDone();
    } catch {
      if (!mountedRef.current) return;
      setStatus({ busy: false, text: 'Could not save connection settings. Check your server and try again.', warn: true });
    }
  };

  return (
    // Stories arriving from the server must not close it on someone who has started.
    <details className="card connect-wizard" open={!compact || !!choice || undefined}>
      <summary>Connect your AI</summary>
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
                <button key={url} type="button" className={`ghost small-btn${baseUrl === url ? ' selected' : ''}`} onClick={() => resetEndpoint(url)}>{name}</button>
              ))}
            </div>
          )}
          <Field label="Endpoint URL" hint="The provider’s OpenAI-compatible base URL, usually ending in /v1. HTTPS, or http:// on this PC only.">
            <input value={baseUrl} spellCheck={false} aria-invalid={!ep.ok} onChange={(e) => resetEndpoint(e.target.value)} />
          </Field>
          {!ep.ok && <p className="warn" role="alert">{ep.reason}</p>}
          {onOpenCode && isOpenCodeGo(ep.url) && <GoNote />}
          {onOpenCode && <OpenCodeAccount go={isOpenCodeGo(ep.url)} account={openCode} />}
          {!account && <Field label={choice.keyless ? 'API key (usually not needed)' : onOpenCode ? 'API key (instead of signing in)' : 'API key'} hint={choice.keyless ? 'Leave blank unless you set a key in that program.' : 'Create one in your account on the provider’s website.'}>
            <input type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>}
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
          {browsing && catalog && ep.ok && <ModelPicker selected={model} endpoint={ep.url} provider={route}
            load={async () => ({ ok: true, catalog })} loadProviders={(id, signal) => requestModelProviders(ep.url, id, signal, key)}
            onSelect={(id, _descriptor, provider) => { setModel(id); setRoute(provider ?? null); setBrowsing(false); }}
            onClose={() => setBrowsing(false)} />}
          {!browsing && catalog && <button className="ghost" type="button" onClick={() => setBrowsing(true)}>Browse models</button>}
          <Field label="Model" hint="Type the exact model ID, or test the connection to compare models and providers.">
            <input value={model} spellCheck={false} onChange={(e) => { setModel(e.target.value); setRoute(undefined); }} placeholder={choice.keyless ? 'for example llama3.1:8b' : ''} />
          </Field>
          {choice.id === 'local' && (
            <p className="hint">Local model selected: the header hides dollar amounts. Any reported costs remain available in the request inspector.</p>
          )}
          <fieldset className="stack remote-way">
            <legend>Passwords &amp; privacy (optional — off by default)</legend>
            <label className="switch">
              <input type="checkbox" checked={encryptByDefault} onChange={(e) => setEncryptByDefault(e.target.checked)} />
              <span>Encrypt new stories with a password by default</span>
            </label>
            <p className="hint">Leave off for instant 1-click stories synced across your devices. You can encrypt or remove passwords from any story later.</p>
            {canConfigServerPass && (
              <>
                <label className="switch">
                  <input type="checkbox" checked={serverPassEnabled} onChange={(e) => { setServerPassEnabled(e.target.checked); if (!e.target.checked) setServerPass(''); }} />
                  <span>Require a server login password</span>
                </label>
                {serverPassEnabled && (
                  <Field label="Server access passphrase" hint="At least 12 characters on a single line. You can change or remove it anytime in Settings → Sync & Devices.">
                    <input type="password" autoComplete="new-password" spellCheck={false} maxLength={1024} value={serverPass} onChange={(e) => setServerPass(e.target.value)} aria-invalid={serverPass !== '' && serverPassInvalid} />
                  </Field>
                )}
                {serverPassEnabled && serverPass !== '' && serverPassInvalid && (
                  <p className="warn" role="alert">
                    {/[\r\n]/.test(serverPass) ? 'Server access passphrase must be a single line.' : serverPassTrimmed.length > 1024 ? 'Server access passphrase can be at most 1024 characters.' : 'Server access passphrase must be at least 12 characters.'}
                  </p>
                )}
              </>
            )}
          </fieldset>
          <div className="row">
            <button type="button" disabled={!ep.ok || !model.trim() || status.busy || browsing || serverPassInvalid} onClick={() => void finish()}>Use this connection</button>
            <button type="button" className="ghost" onClick={onDone}>Set up later</button>
          </div>
        </div>
      )}
      {!choice && <div className="row"><button type="button" className="ghost" onClick={onDone}>Set up later</button></div>}
    </details>
  );
}
