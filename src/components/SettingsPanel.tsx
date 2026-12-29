import type { Settings } from '../core/types.ts';
import { NANOGPT_BASE_URL, OPENROUTER_BASE_URL, isOpenCode, isOpenCodeGo, isOpenRouter, localKeyApplies, validateEndpoint } from '../core/endpoint.ts';
import { GoNote, OPENCODE_PLANS, OpenCodeCard } from './OpenCodeCard.tsx';
import { OpenCodeAccount } from './OpenCodeAccount.tsx';
import { changeConnection, noModelReason, settingsOnConnection } from '../core/modelChoice.ts';
import { Field, handleTablistKeyDown } from './common.tsx';
import { Icon, type IconKind } from './icons.tsx';
import { ProviderPicker } from './ProviderPicker.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { reasoningProfile } from '../core/reasoning.ts';
import { ReasoningControls } from './ReasoningControls.tsx';
import type { Catalog, CatalogResult } from '../core/models.ts';
import type { ProviderResult } from '../core/providers.ts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { RemoteAccessCard } from './RemoteAccess.tsx';
import { saveServerKey, saveManagementKey, type ServerKeyProvider } from '../api.ts';
import { OPENROUTER_DELAY_NOTE } from '../core/balance.ts';
import type { BalanceState, OpenRouterBalanceState } from '../core/balance.ts';
import type { GoLimitsState } from '../core/openCode.ts';
import type { OpenCodeAccountState } from './useOpenCodeAccount.ts';
import { fmtUsd } from '../core/spend.ts';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { DEFAULT_PLAY_STYLE, cleanUnitSampler } from '../core/playStyle.ts';
import { DEFAULT_PRESENTATION } from '../core/defaults.ts';
import './SettingsPage.css';

function clampTemperature(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  const n = Number(t);
  return Number.isFinite(n) ? String(Math.min(2, Math.max(0, n))) : '';
}

function clampMaxTokensInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  const n = Number(digits);
  return Number.isFinite(n) ? String(Math.min(1_000_000, n)) : '';
}

function parsePositiveTokens(raw: string): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function OpenRouterBalanceCard({ state, saved, setSaved, onRefresh, onKeyChanged }: { state: OpenRouterBalanceState; saved: boolean; setSaved: (v: boolean) => void; onRefresh: () => void; onKeyChanged: () => void }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setDraft('');
    };
  }, []);
  const data = state.data;
  return (
    <section className="card stack" aria-labelledby="or-balance-heading">
      <h3 id="or-balance-heading">OpenRouter account balance</h3>
      <Field label="Management key (optional)" hint="Separate from the API key above. It cannot call models; SillyNexus uses it only to read your account credits. Use an organization-scoped, read-only management key; the credits endpoint rejects workspace-scoped keys. Held in memory until saved.">
        <input type="password" name="sillynexus-openrouter-management-key" autoComplete="new-password" spellCheck={false} value={draft} placeholder={saved ? 'A management key is saved on the server' : ''} onChange={(e) => setDraft(e.target.value)} />
      </Field>
      <div className="row">
        <button
          type="button"
          disabled={busy || draft.trim().length < 8}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            setMsg(null);
            const replaced = saved;
            try {
              const r = await saveManagementKey(draft.trim());
              if (!mountedRef.current) return;
              setBusy(false);
              if (r.ok) {
                setDraft('');
                setSaved(true);
                onKeyChanged();
                setMsg({ text: `${replaced ? 'The previous management key was replaced. ' : ''}Saved on this computer. It is used only to read the account balance.` });
              } else setMsg({ text: r.message, warn: true });
            } catch {
              if (!mountedRef.current) return;
              setBusy(false);
              setMsg({ text: 'Could not save the management key. Check your server and try again.', warn: true });
            }
          }}
        >
          {saved ? 'Replace saved management key' : 'Save management key on server'}
        </button>
        {saved && (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={async () => {
              if (busy || !window.confirm('Remove the management key saved on the server?')) return;
              setBusy(true);
              setMsg(null);
              try {
                const r = await saveManagementKey(null);
                if (!mountedRef.current) return;
                setBusy(false);
                if (r.ok) {
                  setSaved(false);
                  onKeyChanged();
                  setMsg({ text: 'The saved management key was removed from the server.' });
                } else setMsg({ text: r.message, warn: true });
              } catch {
                if (!mountedRef.current) return;
                setBusy(false);
                setMsg({ text: 'Could not remove the management key. Check your server and try again.', warn: true });
              }
            }}
          >
            Remove saved management key
          </button>
        )}
      </div>
      <p className="hint">Saving writes it to <code>.env.local</code> (OPENROUTER_MANAGEMENT_KEY) on the computer running SillyNexus. It is never sent back to any browser or to a model. If the server was started with this variable set in its environment, that value wins after a restart.</p>
      {msg && <p className={msg.warn ? 'warn' : 'muted'} role={msg.warn ? 'alert' : 'status'}>{msg.text}</p>}
      {data && (
        <dl className="kv">
          <dt>Remaining</dt><dd>{fmtUsd(data.remaining)} USD</dd>
          <dt>Total credits</dt><dd>{fmtUsd(data.totalCredits)} USD</dd>
          <dt>Total usage</dt><dd>{fmtUsd(data.totalUsage)} USD</dd>
          {state.at !== null && (<><dt>Last checked</dt><dd>{new Date(state.at).toLocaleTimeString('en-US')}</dd></>)}
        </dl>
      )}
      {state.error && <p className="warn" role="alert">{state.error}{data ? ' Showing the last known value.' : ''}</p>}
      {state.enabled ? (
        <div className="row">
          <button type="button" disabled={state.loading} onClick={onRefresh}>
            {state.loading ? 'Checking…' : data ? 'Refresh balance' : 'Check balance'}
          </button>
        </div>
      ) : (
        <p className="hint">Save a management key to see the account balance.</p>
      )}
      <p className="hint">{OPENROUTER_DELAY_NOTE} It is also shown at the top of the screen. The server asks OpenRouter a moment after each reply, when you come back after a minute away, when you open this view and when you press the button. It never calls a model.</p>
    </section>
  );
}

function BalanceCard({ state, onRefresh }: { state: BalanceState; onRefresh: () => void }) {
  const data = state.data;
  return (
    <section className="card stack" aria-labelledby="balance-heading">
      <h3 id="balance-heading">NanoGPT balance</h3>
      {data && (
        <dl className="kv">
          <dt>Balance (USD)</dt><dd>{fmtUsd(data.usd)}</dd>
          <dt>Spendable</dt><dd>{fmtUsd(data.usdSpendable)}</dd>
          <dt>Pending usage</dt><dd>{fmtUsd(data.usdPending)}</dd>
          <dt>Subscription</dt>
          <dd>{data.subscription ? (data.subscription.active ? `active${data.subscription.weeklyRemaining !== null ? `, ${data.subscription.weeklyRemaining.toLocaleString('en-US')} weekly input tokens left` : ''}` : 'not active (pay as you go)') : 'unknown'}</dd>
        </dl>
      )}
      {state.error && <p className="warn" role="alert">{state.error}</p>}
      {state.enabled ? (
        <div className="row">
          <button type="button" disabled={state.loading} onClick={onRefresh}>
            {state.loading ? 'Checking…' : data ? 'Refresh balance' : 'Check balance'}
          </button>
        </div>
      ) : (
        <p className="hint">Enter a NanoGPT key above, or save one on the server, to see the balance.</p>
      )}
      <p className="hint">Also shown at the top of the screen. The SillyNexus server asks NanoGPT for it when the app opens, a moment after each reply, when you come back after a minute away, and when you press the button. It never calls a model.</p>
    </section>
  );
}

interface Props {
  /** The Updates card, owned by the app because the library notice shares its state. */
  updatesCard?: ReactNode;
  /** Full-page categorized workspace in Home (no drawer/sidebar); false renders compact stack inside gameplay sidebar. */
  pageMode?: boolean;
  /** Initial active section when rendered in full-page mode (e.g. 'updates' when navigating from Changelog). */
  initialSection?: SettingsSection;
  onOpenChangelog?: () => void;
  onBackToLibrary?: () => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
  apiKey: string;
  setApiKey: (k: string) => void;
  serverKey: boolean;
  setServerKey: (v: boolean) => void;
  openRouterKey: boolean;
  openCodeKey: boolean;
  setOpenCodeKey: (v: boolean) => void;
  openCode: OpenCodeAccountState;
  goLimits: GoLimitsState;
  onRefreshGoLimits: () => void;
  setOpenRouterKey: (v: boolean) => void;
  /** Endpoint with a key saved on the server for a custom provider. */
  customKeyUrl?: string | null;
  setCustomKeyUrl?: (v: string | null) => void;
  balance: BalanceState;
  onRefreshBalance: () => void;
  openRouterManagementKey: boolean;
  setOpenRouterManagementKey: (v: boolean) => void;
  orBalance: OpenRouterBalanceState;
  onRefreshOrBalance: () => void;
  onManagementKeyChanged: () => void;
  clearData: () => void | Promise<void>;
  sync: SyncView;
  onSyncNow: () => void;
  onLogout: () => void;
  loadModels?: (signal: AbortSignal) => Promise<CatalogResult>;
  loadProviders?: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  catalog?: Catalog;
}

const CLEAR_SCOPE = 'Deletes from this browser: every encrypted story copy and its images, library cover previews, unprotected stories and images left by older versions, sync records and settings. Stories already uploaded to the server are not deleted there and come back, still locked, on the next sync. Stories that exist only in this browser are lost unless you exported them.';

export interface SyncView {
  available: boolean;
  busy: boolean;
  status: string;
  lastAt: number | null;
  /** Actionable vault states: conflicts to review, failed or pending uploads, unprotected stories. */
  notices: string[];
  authRequired: boolean;
}

const presetOf = (url: string): Settings['preset'] => {
  const v = url.trim();
  if (v === NANOGPT_BASE_URL) return 'nanogpt';
  return isOpenRouter(v) ? 'openrouter' : isOpenCode(v) ? 'opencode' : 'custom';
};

export type SettingsSection = 'connection' | 'play-style' | 'sync' | 'updates';

const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string; icon: IconKind }> = [
  { id: 'connection', label: 'Connection', icon: 'connection' },
  { id: 'play-style', label: 'Play Style', icon: 'writing' },
  { id: 'sync', label: 'Sync & Devices', icon: 'retry' },
  { id: 'updates', label: 'Updates & Privacy', icon: 'lock' },
];

export function SettingsPanel({ updatesCard, pageMode = false, initialSection, onOpenChangelog, onBackToLibrary, settings, setSettings, apiKey, setApiKey, serverKey, setServerKey, openRouterKey, setOpenRouterKey, openCodeKey, setOpenCodeKey, openCode, goLimits, onRefreshGoLimits, customKeyUrl = null, setCustomKeyUrl = () => {}, balance, onRefreshBalance, openRouterManagementKey, setOpenRouterManagementKey, orBalance, onRefreshOrBalance, onManagementKeyChanged, clearData, sync, onSyncNow, onLogout, loadModels, loadProviders, catalog }: Props) {
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [section, setSection] = useState<SettingsSection>(initialSection ?? 'connection');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);
  const ep = validateEndpoint(settings.baseUrl);
  const onOpenRouter = ep.ok && isOpenRouter(ep.url);
  const onNanoKeyHost = ep.ok && localKeyApplies(ep.url);
  // Each provider has its own saved key; a custom key belongs to exactly one endpoint URL.
  const onOpenCode = ep.ok && isOpenCode(ep.url);
  const target: ServerKeyProvider = onOpenRouter ? 'openrouter' : onNanoKeyHost ? 'nanogpt' : onOpenCode ? 'opencode' : 'custom';
  const targetName = { openrouter: 'OpenRouter', nanogpt: 'NanoGPT', opencode: 'OpenCode', custom: 'endpoint' }[target];
  const customHere = ep.ok && customKeyUrl === ep.url;
  const targetSaved = target === 'openrouter' ? openRouterKey : target === 'nanogpt' ? serverKey : target === 'opencode' ? openCodeKey : customHere;
  const setTargetSaved = (v: boolean) => (target === 'openrouter' ? setOpenRouterKey(v) : target === 'nanogpt' ? setServerKey(v) : target === 'opencode' ? setOpenCodeKey(v) : setCustomKeyUrl(v && ep.ok ? ep.url : null));
  const foreignModel = settings.model.trim() !== '' && !settingsOnConnection(settings).model;
  const usingAccount = onOpenCode && !!openCode.info?.connected;
  const usingSaved = usingAccount || (onOpenRouter && openRouterKey) || (onNanoKeyHost && serverKey) || (onOpenCode && openCodeKey) || customHere;
  const change = (p: Partial<Settings>) => setSettings({ ...settings, ...p });
  const connect = (preset: Settings['preset'], baseUrl: string) => {
    setApiKey('');
    setKeyMsg(null);
    setSettings(changeConnection(settings, preset, baseUrl));
  };
  const routeLimits = {
    maxTokens: parsePositiveTokens(settings.maxTokens),
    effort: settings.reasoning?.mode === 'on' ? settings.reasoning.effort : '',
  };
  if (browsing && loadModels && loadProviders) {
    const picker = (
      <div className="stack">
        <button className="ghost" type="button" onClick={() => setBrowsing(false)}>‹ Back to connection</button>
        <ModelPicker selected={settings.model} provider={settings.provider} endpoint={settings.baseUrl} load={loadModels} loadProviders={loadProviders}
          onClose={() => setBrowsing(false)} onSelect={(id, m, provider) => {
            change({ model: id, provider, reasoning: id === settings.model ? settings.reasoning : m ? reasoningProfile(m, settings.baseUrl) : undefined });
            setBrowsing(false);
          }} />
      </div>
    );
    return pageMode ? <div className="settings-page">{picker}</div> : picker;
  }

  const connectionCard = (
    <section className="card stack">
      <h3>Model connection</h3>
      <Field label="Provider">
        <select
          value={settings.preset === 'opencode' ? (isOpenCodeGo(settings.baseUrl) ? 'opencode-go' : 'opencode') : settings.preset}
          onChange={(e) => {
            const v = e.target.value;
            const plan = OPENCODE_PLANS.find((x) => x.id === v);
            if (plan) connect('opencode', plan.url);
            else if (v === 'nanogpt') connect(v, NANOGPT_BASE_URL);
            else if (v === 'openrouter') connect(v, OPENROUTER_BASE_URL);
            else connect('custom', settings.baseUrl);
          }}
        >
          <option value="nanogpt">NanoGPT</option>
          <option value="openrouter">OpenRouter</option>
          {OPENCODE_PLANS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          <option value="custom">Custom OpenAI-compatible</option>
        </select>
      </Field>
      <Field label="Endpoint URL" hint="HTTPS, or http:// on localhost only. Changing it clears the API key. If NanoGPT is unreachable on an IPv6-only network, try https://nano-gpt.com/api/v1.">
        <input value={settings.baseUrl} spellCheck={false} aria-invalid={!ep.ok} onChange={(e) => connect(presetOf(e.target.value), e.target.value)} />
      </Field>
      {!ep.ok && <p className="warn" role="alert">{ep.reason}</p>}
      {onOpenCode && isOpenCodeGo(ep.url) && <GoNote />}
      {onOpenCode && <OpenCodeAccount go={isOpenCodeGo(ep.url)} account={openCode} />}
      {loadModels && loadProviders && <button className="ghost" type="button" disabled={!ep.ok} onClick={() => setBrowsing(true)}>Browse models</button>}
      <Field label="Model ID" hint="The exact model ID from your provider. Default: z-ai/glm-5.3-flash-uncensored (NanoGPT). OpenRouter IDs look like vendor/model; OpenCode leaves the vendor out, as in deepseek-v4-pro.">
        <input value={settings.model} spellCheck={false} onChange={(e) => {
          const v = e.target.value;
          change({
            model: v,
            provider: settings.provider?.model === v ? settings.provider : undefined,
            reasoning: settings.reasoning?.model === v ? settings.reasoning : undefined,
          });
        }} />
      </Field>
      {foreignModel ? <p className="warn" role="alert">{noModelReason(settings)}</p>
        : !settings.model.trim() && <p className="warn" role="status">Choose a model for this connection. Stories without a model of their own use it.</p>}
      {settings.preset === 'nanogpt' && loadProviders && loadModels && (
        <div className="stack" data-testid="settings-defaults">
          <h4>Narration defaults</h4>
          <ProviderPicker label="Default" model={settings.model} endpoint={settings.baseUrl} choice={settings.provider} descriptor={catalog?.models.find(m => m.id === settings.model)}
            onChange={(provider) => change({ provider: provider ?? undefined })} load={loadProviders}
            limits={routeLimits} />
          <ReasoningControls modelId={settings.model} endpoint={settings.baseUrl} model={catalog?.models.find((m) => m.id === settings.model)}
            preference={settings.reasoning} onChange={(reasoning) => change({ reasoning })} loadModels={loadModels} />
          <p className="hint">Used by stories that use this model by default and have not chosen their own.</p>
        </div>
      )}
      {(settings.preset === 'openrouter' || settings.preset === 'opencode') && loadModels && !foreignModel && (
        <div className="stack" data-testid="settings-defaults">
          <h4>Narration defaults</h4>
          {loadProviders && settings.preset === 'openrouter' && (
            <ProviderPicker label="Default" model={settings.model} endpoint={settings.baseUrl} choice={settings.provider} descriptor={catalog?.models.find(m => m.id === settings.model)}
              onChange={(provider) => change({ provider: provider ?? undefined })} load={loadProviders}
              limits={routeLimits} />
          )}
          <ReasoningControls modelId={settings.model} endpoint={settings.baseUrl} model={catalog?.models.find((m) => m.id === settings.model)}
            preference={settings.reasoning} onChange={(reasoning) => change({ reasoning })} loadModels={loadModels} />
          <p className="hint">Used by stories that use this model by default and have not chosen their own.{settings.preset === 'openrouter' ? ' Auto lets OpenRouter choose the upstream provider.' : ''}</p>
        </div>
      )}
      <Field label={onOpenCode ? 'API key (instead of signing in)' : 'API key'} hint="Held in memory only. It is lost on reload and cleared when the endpoint changes or a save is imported.">
        <input type="password" name="sillynexus-provider-api-key" autoComplete="new-password" spellCheck={false} value={apiKey} placeholder={usingAccount ? 'Using your OpenCode account' : usingSaved ? 'Using the saved server key' : ''} onChange={(e) => setApiKey(e.target.value)} />
      </Field>
      {apiKey && (
        <div className="row">
          <p className="muted" role="status">A temporary key typed here is used instead of {usingAccount ? 'your account' : 'the saved one'}.</p>
          <button type="button" className="ghost" onClick={() => setApiKey('')}>{usingAccount ? 'Clear temporary key and use your account' : usingSaved ? 'Clear temporary key and use the saved one' : 'Clear temporary key'}</button>
        </div>
      )}
      {target === 'custom' && (
        <p className="muted" role="status">
          {customHere
            ? 'A key saved on the server for this endpoint will be used when this is blank; a key typed here overrides it.'
            : customKeyUrl
              ? `A key is saved on the server for ${customKeyUrl}. It is only used for that exact endpoint.`
              : 'Many local model servers (Ollama, LM Studio, KoboldCpp, llama.cpp) need no key: leave it blank. For a hosted service, paste its key here and save it on the server.'}
        </p>
      )}
      {onOpenCode && openCodeKey && <p className="muted" role="status">{usingAccount
        ? 'An OpenCode key is also saved on the server. It waits while your account is connected.'
        : 'An OpenCode key saved on the server (.env.local) will be used when this is blank; a key typed here overrides it. It is only sent to https://opencode.ai.'}</p>}
      {serverKey && target !== 'custom' && target !== 'opencode' && (
        <p className="muted" role="status">
          {onNanoKeyHost
            ? 'A NanoGPT key saved on the server (.env.local) will be used when this is blank; a key typed here overrides it. It has not been checked with NanoGPT.'
            : 'A NanoGPT key is saved on the server, but it is only used for NanoGPT endpoints.'}
        </p>
      )}
      {openRouterKey && target !== 'custom' && target !== 'opencode' && (
        <p className="muted" role="status">
          {onOpenRouter
            ? 'An OpenRouter key saved on the server (.env.local) will be used when this is blank; a key typed here overrides it. It has not been checked with OpenRouter.'
            : 'An OpenRouter key is saved on the server, but it is only used for https://openrouter.ai endpoints.'}
        </p>
      )}
      <div className="row">
        <button
          type="button"
          disabled={keyBusy || apiKey.trim().length < 8 || !ep.ok}
          onClick={async () => {
            if (keyBusy) return;
            setKeyBusy(true);
            setKeyMsg(null);
            const replaced = targetSaved;
            try {
              const r = await saveServerKey(apiKey.trim(), target, ep.ok ? ep.url : undefined);
              if (!mountedRef.current) return;
              setKeyBusy(false);
              if (r.ok) {
                setApiKey('');
                setTargetSaved(true);
                setKeyMsg({ text: `${replaced ? `The previous ${targetName} key was replaced. ` : ''}Saved on this computer. Every device you sign in from will use it; you never need to type it again.` });
              } else setKeyMsg({ text: r.message, warn: true });
            } catch {
              if (!mountedRef.current) return;
              setKeyBusy(false);
              setKeyMsg({ text: `Could not save the ${targetName} key. Check your server and try again.`, warn: true });
            }
          }}
        >
          {targetSaved ? `Replace saved ${targetName} key on server` : `Save ${targetName} key on server (permanent)`}
        </button>
        {targetSaved && (
          <button
            type="button"
            className="ghost"
            disabled={keyBusy}
            onClick={async () => {
              if (keyBusy || !window.confirm(`Remove the ${targetName} key saved on the server?`)) return;
              setKeyBusy(true);
              setKeyMsg(null);
              try {
                const r = await saveServerKey(null, target);
                if (!mountedRef.current) return;
                setKeyBusy(false);
                if (r.ok) {
                  setTargetSaved(false);
                  setKeyMsg({ text: `The saved ${targetName} key was removed from the server.` });
                } else setKeyMsg({ text: r.message, warn: true });
              } catch {
                if (!mountedRef.current) return;
                setKeyBusy(false);
                setKeyMsg({ text: `Could not remove the saved ${targetName} key. Check your server and try again.`, warn: true });
              }
            }}
          >
            Remove saved {targetName} key
          </button>
        )}
      </div>
      <p className="hint">Saving writes the key to <code>.env.local</code> ({target === 'openrouter' ? 'OPENROUTER_API_KEY' : target === 'opencode' ? 'OPENCODE_API_KEY' : target === 'custom' ? 'CUSTOM_BASE_URL & CUSTOM_API_KEY' : 'NANOGPT_API_KEY'}) on the computer running SillyNexus, replacing any key saved there before. It is never sent back to any browser.</p>
      {keyMsg && <p className={keyMsg.warn ? 'warn' : 'muted'} role={keyMsg.warn ? 'alert' : 'status'}>{keyMsg.text}</p>}
      <div className="row">
        <Field label="Temperature (optional)">
          <input
            inputMode="decimal"
            value={settings.temperature}
            onChange={(e) => change({ temperature: e.target.value })}
            onBlur={() => change({ temperature: clampTemperature(settings.temperature) })}
          />
        </Field>
        <Field label="Max output tokens (optional)">
          <input
            inputMode="numeric"
            value={settings.maxTokens}
            onChange={(e) => change({ maxTokens: clampMaxTokensInput(e.target.value) })}
            onBlur={() => { if (settings.maxTokens === '0') change({ maxTokens: '' }); }}
          />
        </Field>
      </div>
      <div className="row">
        <Field label="Top-P (optional)" hint="0.01–1. Blank leaves unset.">
          <input
            inputMode="decimal"
            value={settings.topP ?? ''}
            placeholder="Provider default"
            onChange={(e) => change({ topP: e.target.value })}
            onBlur={() => change({ topP: cleanUnitSampler(settings.topP, 0.01) || undefined })}
          />
        </Field>
        <Field label="Min-P (optional)" hint="0–1 (e.g. 0.05). Not sent to OpenAI or OpenCode, which do not take it.">
          <input
            inputMode="decimal"
            value={settings.minP ?? ''}
            placeholder="Unset"
            onChange={(e) => change({ minP: e.target.value })}
            onBlur={() => change({ minP: cleanUnitSampler(settings.minP, 0) || undefined })}
          />
        </Field>
      </div>
      <Field label="History sent per request" hint="At most the last N turns are included. 0 sends the whole story.">
        <input inputMode="numeric" value={settings.historyLimit} onChange={(e) => change({ historyLimit: Math.min(1000, Number(e.target.value.replace(/\D/g, '')) || 0) })} />
      </Field>
      <label className="switch">
        <input type="checkbox" checked={settings.includeUsage} onChange={(e) => change({ includeUsage: e.target.checked })} />
        <span>Ask for usage in the response (adds <code>include_usage: true</code>)</span>
      </label>
      <p className="hint">On by default for NanoGPT, OpenRouter and OpenCode; off by default for custom endpoints because not every endpoint accepts it. Usage the provider reports anyway is always shown.</p>
    </section>
  );

  const balanceCard = (
    <>
      {settings.preset === 'nanogpt' && <BalanceCard state={balance} onRefresh={onRefreshBalance} />}
      {onOpenCode && <OpenCodeCard baseUrl={settings.baseUrl} limits={goLimits} onRefresh={onRefreshGoLimits} />}
      {settings.preset === 'openrouter' && <OpenRouterBalanceCard state={orBalance} saved={openRouterManagementKey} setSaved={setOpenRouterManagementKey} onRefresh={onRefreshOrBalance} onKeyChanged={onManagementKeyChanged} />}
    </>
  );

  const playStyleCard = (
    <section className="card stack" aria-labelledby="play-style-heading">
      <h3 id="play-style-heading">How you like to play</h3>
      <p className="hint">The play style for new stories, and for story packages that leave it out. Each story can change it later in Story settings → Writing → Play style.</p>
      <PlayStyleEditor label="Default play style" value={settings.playStyle ?? DEFAULT_PLAY_STYLE} onChange={(playStyle) => change({ playStyle })} detailsOpen />
    </section>
  );

  const syncCard = (
    <section className="card stack" aria-labelledby="sync-heading">
      <h3 id="sync-heading">Sync and access</h3>
      <p className="muted">
        Passwordless stories and characters sync automatically to your SillyNexus server's data folder. Protected stories are uploaded only as encrypted copies, so any signed-in device sees the same library and still needs each story's password. To play from your phone, see the remote access card.
      </p>
      <p role="status" aria-live="polite" className={sync.available ? '' : 'warn'}>
        {sync.busy ? 'Syncing…' : sync.status}
        {!sync.busy && sync.lastAt !== null && <span className="muted"> · last synced {new Date(sync.lastAt).toLocaleTimeString('en-US')}</span>}
      </p>
      {sync.notices.length > 0 && (
        <ul className="plain sync-notices">
          {sync.notices.map((n, i) => <li key={i} className="warn-text">{n}</li>)}
        </ul>
      )}
      <div className="row">
        <button type="button" onClick={onSyncNow} disabled={sync.busy || !sync.available}>Sync now</button>
        {sync.authRequired && <button type="button" className="ghost" onClick={onLogout}>Sign out</button>}
      </div>
    </section>
  );

  const privacyCard = (
    <section className="card stack">
      <h3>Privacy and cost</h3>
      <ul className="plain">
        <li>Calls go from this app's local server straight to the endpoint above. Your prompt is visible to that provider and, for NanoGPT, OpenRouter and OpenCode, to the upstream provider that serves the model. Auto lets the provider choose; fixed choices are separate for default/story narration, media selection and manual summaries. This app does not use NanoGPT Private Mode.</li>
        <li>OpenRouter fixed choices restrict routing to the selected endpoint and disable provider fallback. Its cost is the <code>usage.cost</code> (USD) that OpenRouter reports; prompt caching, data policies and available routes also depend on that upstream provider and your OpenRouter account settings.</li>
        <li>Stopping a request does not guarantee you are not billed for it.</li>
        <li>This app sends no cache-control options. With NanoGPT, fixing a provider uses pay-as-you-go pricing and bypasses subscription coverage. Prompt order keeps a stable prefix (rules, premise, frozen chapters, codex) before a short volatile tail, so automatic provider caching can apply. Using NanoGPT with a subscription-only key setting is configured in your NanoGPT account, not by the URL.</li>
        <li>Token counts and costs are shown only when the provider reports them. Cost is never estimated.</li>
      </ul>
    </section>
  );

  const motionCard = (
    <section className="card stack">
      <h3>Display &amp; defaults</h3>
      <label className="switch">
        <input
          type="checkbox"
          checked={settings.presentation?.showCost !== false}
          onChange={(e) => change({ presentation: { ...DEFAULT_PRESENTATION, ...settings.presentation, showCost: e.target.checked } })}
        />
        <span>Show cost ($) &amp; balance in header</span>
      </label>
      <p className="hint">Local connections always hide dollar amounts in the header. Reported costs remain available under each reply and in the request inspector.</p>
      <label className="switch">
        <input
          type="checkbox"
          checked={settings.presentation?.showContextMeter !== false}
          onChange={(e) => change({ presentation: { ...DEFAULT_PRESENTATION, ...settings.presentation, showContextMeter: e.target.checked } })}
        />
        <span>Show context &amp; cache meter in reader header</span>
      </label>
      <p className="hint">Independent from cost: keep your context tokens and cache % visible even with cost hidden.</p>
      <label className="switch">
        <input
          type="checkbox"
          checked={settings.encryptByDefault === true}
          onChange={(e) => change({ encryptByDefault: e.target.checked })}
        />
        <span>Encrypt new stories with a password by default</span>
      </label>
      <p className="hint">Off by default so stories open in 1 click and sync across devices. Turn on if you want new stories and imports to preselect password encryption.</p>
      <Field label="Animation">
        <select value={settings.motion} onChange={(e) => change({ motion: e.target.value as Settings['motion'] })}>
          <option value="system">Follow system setting</option>
          <option value="reduced">Reduced motion</option>
          <option value="full">Full motion</option>
        </select>
      </Field>
    </section>
  );

  const aboutCard = (
    <section className="card stack">
      <h3>What this is, and is not</h3>
      <p className="note">The narrator writes the story. With Sheets + DM functions enabled for a story, it can also create and update character sheets. The optional media picker chooses backgrounds and foregrounds separately. Chapters are summarized only when you choose to compress them.</p>
    </section>
  );

  const clearCard = (
    <section className="card stack settings-danger-card" aria-labelledby="clear-heading">
      <h3 id="clear-heading">Clear this browser</h3>
      <p className="hint">{CLEAR_SCOPE}</p>
      <div>
        <button type="button" className="danger" onClick={() => { if (window.confirm(`Clear this browser?\n\n${CLEAR_SCOPE}`)) void clearData(); }}>Clear this browser…</button>
      </div>
    </section>
  );

  if (pageMode) {
    return (
      <div className="settings-page" data-testid="settings-page">
        <header className="settings-page-head">
          <div>
            <h2>Settings</h2>
            <p className="hint">Set defaults for new stories and manage this device.</p>
          </div>
          <div className="row tight wrap">
            {onOpenChangelog && (
              <button type="button" className="ghost" onClick={onOpenChangelog}>View Changelog</button>
            )}
            {onBackToLibrary && (
              <button type="button" className="ghost" onClick={onBackToLibrary}>‹ Back to Library</button>
            )}
          </div>
        </header>

        <div className="settings-page-tabs" role="tablist" aria-label="Settings sections">
          {SETTINGS_SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={section === s.id}
              tabIndex={section === s.id ? 0 : -1}
              onClick={() => setSection(s.id)}
              onKeyDown={(e) => handleTablistKeyDown(e, SETTINGS_SECTIONS.map((x) => x.id), section, setSection)}
            >
              <Icon kind={s.icon} size={18} />{s.label}
            </button>
          ))}
        </div>

        {section === 'connection' && (
          <div className={settings.preset === 'custom' ? 'stack' : 'settings-grid-2'}>
            {connectionCard}
            {settings.preset !== 'custom' && <div className="stack">{balanceCard}</div>}
          </div>
        )}

        {section === 'play-style' && (
          <div className="settings-grid-2">
            {playStyleCard}
            <div className="stack">
              {motionCard}
              {aboutCard}
            </div>
          </div>
        )}

        {section === 'sync' && (
          <div className="stack">
            <div className="settings-grid-equal">
              {syncCard}
              <RemoteAccessCard />
            </div>
            {clearCard}
          </div>
        )}

        {section === 'updates' && (
          <div className="settings-grid-2">
            <div className="stack">
              {updatesCard}
              {onOpenChangelog && (
                <section className="card stack">
                  <h3>Release history</h3>
                  <p className="hint">Read the complete list of features, gameplay improvements, security hardening, and bug fixes across every SillyNexus release.</p>
                  <div>
                    <button type="button" className="ghost" onClick={onOpenChangelog}>Open detailed Changelog →</button>
                  </div>
                </section>
              )}
            </div>
            {privacyCard}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stack">
      {connectionCard}
      {balanceCard}
      {playStyleCard}
      {updatesCard}
      {syncCard}
      <RemoteAccessCard />
      {privacyCard}
      {motionCard}
      {aboutCard}
      {clearCard}
    </div>
  );
}
