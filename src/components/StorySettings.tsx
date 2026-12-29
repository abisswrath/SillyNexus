import { Suspense, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { contextWarning, formatPerM, type Catalog, type CatalogResult } from '../core/models.ts';
import type { ExpansionPackId, PlaySettings, PresentationSettings, Settings, Story, TextSheetsSettings } from '../core/types.ts';
import { DEFAULT_MEDIA_MODEL, DEFAULT_PICKER_OUTPUT_LIMIT, DEFAULT_PRESENTATION, DEFAULT_PROMPTS, PICKER_OUTPUT_LIMITS, defaultPlay, pickerOutputLimit } from '../core/defaults.ts';
import { isOpenRouter } from '../core/endpoint.ts';
import { isSetAside, narrationModel, settingsOnConnection, storyOnConnection } from '../core/modelChoice.ts';
import { defaultStorySheets } from '../core/sheets.ts';
import { SHEET_AI_DEFAULT_MAX_TOKENS, estimateNextSheetUpdate, resolveSheetAiPricing, sheetAiModel } from '../core/sheetAi.ts';
import { makeRoom, summaryModelCost } from '../core/chapters.ts';
import { buildRequest, estimateTokens, isCustomAvoid } from '../core/prompts.ts';
import { fmtUsd } from '../core/spend.ts';
import { resolveOpeningUser } from '../core/openings.ts';
import { TIMES } from '../core/scene.ts';
import { Field, handleTablistKeyDown, Thumb } from './common.tsx';
import { Icon, type IconKind } from './icons.tsx';
import type { SheetDestination } from './SheetsPanel.tsx';
import { ReasoningControls } from './ReasoningControls.tsx';
import { ProviderPicker } from './ProviderPicker.tsx';
import { providerSelectionApplies, type ProviderDiscovery, type ProviderResult } from '../core/providers.ts';
import { ModelBadge } from './ModelBadge.tsx';
import { StoryPolicySection } from './AppPolicyPanel.tsx';
import { MenusSettingsSection } from './MenusPanel.tsx';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { cleanUnitSampler, presetOf, styleOf } from '../core/playStyle.ts';
import { ExpansionPacksPanel } from './ExpansionPacksPanel.tsx';
import { estimateStoryPackImpacts, toggleStoryPack } from '../core/packs.ts';
import { READING_PRESET_LIST, resolveReadingPalette } from '../core/readingTheme.ts';

type Section = 'prompts' | 'memory' | 'cast' | 'codex';
const TABS = [
  ['overview', 'Overview', 'story'],
  ['writing', 'Writing', 'writing'],
  ['systems', 'Systems', 'systems'],
  ['packs', 'Packs', 'packs'],
  ['visuals', 'Visuals', 'scene'],
  ['gallery', 'Gallery', 'gallery'],
  ['interface', 'UI / UX', 'theater'],
  ['history', 'History', 'changelog'],
  ['connection', 'Connection', 'connection'],
] as const satisfies ReadonlyArray<readonly [string, string, IconKind]>;
type Tab = typeof TABS[number][0];
const tabIds = TABS.map(([id]) => id);

function initialTab(panel?: string): Tab {
  if (panel === 'settings') return 'connection';
  if (panel === 'prompts') return 'writing';
  if (panel === 'sheet-settings') return 'systems';
  return tabIds.find((id) => id === panel) ?? 'overview';
}

const clampNum = (raw: string, min: number, max: number, fallback: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const clampTempStr = (raw: string): string => {
  const t = raw.trim();
  if (!t) return '';
  const n = Number(t);
  return Number.isFinite(n) ? String(Math.min(2, Math.max(0, n))) : '';
};

const clampMaxTokensStr = (raw: string): string => {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  const n = Number(digits);
  return Number.isFinite(n) ? String(Math.min(1_000_000, n)) : '';
};

const parsePosTokens = (raw: string, fallback: number | null): number | null => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
};

function CharacterSheetsSection({
  initiallyOpen,
  onToggle,
  story,
  update,
  endpoint,
  fallbackModel,
  catalog,
  loadModels,
  loadProviders,
  onBrowseSheetsModel,
  openSheets,
  onBuildFromStory,
  onReconcile,
  sheetBusy,
}: {
  initiallyOpen: boolean;
  onToggle: (enabled: boolean) => void;
  story: Story;
  update: (f: (s: Story) => Story) => void;
  endpoint: string;
  fallbackModel: string;
  catalog?: Catalog;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
  loadProviders: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  onBrowseSheetsModel?: () => void;
  openSheets?: (where?: SheetDestination) => void;
  onBuildFromStory?: () => void;
  onReconcile?: () => void;
  sheetBusy?: boolean;
}) {
  const [sectionOpen, setSectionOpen] = useState(false);
  const [discovery, setDiscovery] = useState<{ key: string; data: ProviderDiscovery } | null>(null);
  const here = storyOnConnection(story, endpoint);
  const st = here.sheets ?? defaultStorySheets(false, endpoint);
  const cfg = st.settings;
  const setCfg = (patch: Partial<Omit<TextSheetsSettings, 'enabled'>>) => update((s) => {
    const cur = s.sheets ?? defaultStorySheets(false, endpoint);
    return { ...s, sheets: { ...cur, settings: { ...cur.settings, ...patch } } };
  });

  const direct = cfg.updates === 'direct';
  const activeModel = direct ? '' : sheetAiModel(story, endpoint, fallbackModel);
  const descriptor = catalog?.models.find((m) => m.id === activeModel);
  const costLines = summaryModelCost(descriptor);
  const discoveryKey = `${endpoint}\n${activeModel}`;
  const liveDiscovery = discovery?.key === discoveryKey ? discovery.data : null;

  // Lazily fetch model catalog & provider route pricing when the section opens so estimates use live rates.
  useEffect(() => {
    if (!sectionOpen || !cfg.enabled || direct || catalog) return;
    const ac = new AbortController();
    void loadModels(ac.signal).catch(() => {});
    return () => ac.abort();
  }, [sectionOpen, cfg.enabled, direct, catalog, loadModels]);

  useEffect(() => {
    if (!sectionOpen || !cfg.enabled || !activeModel || !providerSelectionApplies(endpoint)) return;
    if (discovery?.key === discoveryKey) return;
    let cancelled = false;
    const ac = new AbortController();
    void loadProviders(activeModel, ac.signal).then((r) => {
      if (!cancelled && !ac.signal.aborted && r.ok) setDiscovery({ key: discoveryKey, data: r.discovery });
    }, () => {});
    return () => { cancelled = true; ac.abort(); };
  }, [sectionOpen, cfg.enabled, activeModel, endpoint, discovery?.key, discoveryKey, loadProviders]);

  const pricing = resolveSheetAiPricing(cfg.provider, activeModel, endpoint, descriptor, liveDiscovery);
  const estimate = cfg.enabled && !direct ? estimateNextSheetUpdate(story, endpoint, fallbackModel, pricing) : null;
  const hasCustomModel = cfg.model.trim() !== '';

  return (
    <details
      className="settings-section"
      data-testid="character-sheets-settings"
      open={initiallyOpen || undefined}
      onToggle={(e) => setSectionOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <span>Character sheets</span>
        <span className="section-detail">{cfg.enabled ? ({
          direct: 'On · Direct', manual: 'On · Manual', narrator: 'On · Sheet AI on demand',
          interval: `On · Every ${cfg.every}`, every: 'On · Every reply',
        })[cfg.updates] : 'Off'}</span>
      </summary>
      <div className="settings-section-body stack">
        <Toggle
          label="Character sheets"
          checked={cfg.enabled}
          onChange={onToggle}
          hint="Track stats, inventory and abilities. Auto sheets follow the scene cast when the narrator reports it in notes."
        />
        {cfg.enabled && (
          <>
            {openSheets && (
              <div className="row tight wrap sheet-actions">
                <button type="button" className="ghost" onClick={() => openSheets({ tab: 'sheets' })}>Open sheets ({st.list.length})</button>
                {onBuildFromStory && story.turns.length > 0 && (
                  <button type="button" className="ghost" disabled={sheetBusy} onClick={onBuildFromStory}>Build sheets from the story</button>
                )}
                {onReconcile && story.turns.length > 0 && <button type="button" disabled={sheetBusy} onClick={onReconcile}>Reconcile</button>}
              </div>
            )}
            <Choice
              label="Update the sheets"
              value={cfg.updates}
              options={[['every', 'After every reply'], ['interval', `Every ${cfg.every} replies`], ['manual', 'Only when I ask'], ['narrator', 'When the narrator calls Sheet AI'], ['direct', 'Narrator edits sheets directly']]}
              disabled={sheetBusy}
              onChange={(updates) => setCfg({ updates })}
            />
            {direct && (
              <p className="note"><strong>No Sheet AI calls.</strong> The narrator edits visible rows in one batch before writing. An edit adds one narrator request. Switch modes to use Reconcile.</p>
            )}
            {cfg.updates === 'narrator' && <p className="note"><strong>Uses a separate Sheet AI request.</strong> The narrator sends affected characters to the model below, then resumes writing with the visible results. No scheduled updates.</p>}
            {(direct || cfg.updates === 'narrator') && <p className="hint">Requires native tool support. The Narrator Tools pack can stay off.</p>}
            {cfg.updates === 'interval' && (
              <Field label="Replies between updates" hint="2 to 5 replies batched into one cheap request.">
                <input
                  type="number"
                  min={2}
                  max={5}
                  value={cfg.every}
                  onChange={(e) => {
                    const n = Math.max(2, Math.min(5, Math.round(Number(e.target.value) || 3)));
                    setCfg({ every: n });
                  }}
                />
              </Field>
            )}
            {!direct && <>
            {onBrowseSheetsModel && (
              <button type="button" className="model-card" onClick={onBrowseSheetsModel}>
                <ModelBadge small id={activeModel} />
                <span>
                  <strong>{activeModel || 'Choose a model'}</strong>
                  <span>
                    {!hasCustomModel ? 'Inheriting narration model · ' : ''}
                    {costLines.length ? costLines.join(' · ') : 'Browse models for Sheet AI'}
                  </span>
                </span>
                <span className="model-chevron" aria-hidden="true">›</span>
              </button>
            )}
            <div className="row tight wrap" style={{ alignItems: 'flex-end' }}>
              <Field label="Sheet AI model ID" hint="Leave blank to use the story's narration model.">
                <input
                  value={cfg.model}
                  placeholder={here.play?.model.trim() || fallbackModel || 'Use narration model'}
                  onChange={(e) => {
                    const nextModel = e.target.value;
                    setCfg({
                      model: nextModel,
                      ...(cfg.provider && cfg.provider.model !== nextModel.trim() ? { provider: undefined } : {}),
                      ...(cfg.reasoning && cfg.reasoning.model !== nextModel.trim() ? { reasoning: undefined } : {}),
                    });
                  }}
                />
              </Field>
              {hasCustomModel && (
                <button
                  type="button"
                  className="ghost small-btn"
                  onClick={() => setCfg({ model: '', provider: undefined, reasoning: undefined })}
                >
                  Use narration model
                </button>
              )}
            </div>
            <ProviderPicker
              label="Sheet AI"
              model={activeModel}
              endpoint={endpoint}
              choice={cfg.provider}
              descriptor={descriptor}
              onChange={(provider) => setCfg({ provider: provider ?? undefined })}
              onDiscovery={(d) => { if (d) setDiscovery({ key: discoveryKey, data: d }); }}
              load={loadProviders}
              limits={{ maxTokens: parsePosTokens(cfg.maxTokens, SHEET_AI_DEFAULT_MAX_TOKENS), effort: cfg.reasoning?.mode === 'on' ? cfg.reasoning.effort : '' }}
            />
            <ReasoningControls
              modelId={activeModel}
              endpoint={endpoint}
              model={descriptor}
              preference={cfg.reasoning}
              kept={isSetAside(story.sheets?.settings, cfg)}
              onChange={(reasoning) => setCfg({ reasoning })}
              loadModels={loadModels}
            />
            <div className="row">
              <Field label="Temperature" hint="Blank uses 0.2 (recommended for consistent diffs).">
                <input
                  inputMode="decimal"
                  value={cfg.temperature ?? ''}
                  placeholder="0.2"
                  onChange={(e) => setCfg({ temperature: e.target.value })}
                  onBlur={() => setCfg({ temperature: clampTempStr(cfg.temperature ?? '') })}
                />
              </Field>
              <Field label="Output token limit" hint={`Empty = ${SHEET_AI_DEFAULT_MAX_TOKENS} tokens. Thinking counts too: raise it if an update is cut off.`}>
                <input
                  inputMode="numeric"
                  value={cfg.maxTokens}
                  placeholder={String(SHEET_AI_DEFAULT_MAX_TOKENS)}
                  onChange={(e) => setCfg({ maxTokens: clampMaxTokensStr(e.target.value) })}
                  onBlur={() => { if (cfg.maxTokens === '0') setCfg({ maxTokens: '' }); }}
                />
              </Field>
            </div>
            {estimate && (
              <div className="card stack tight" data-testid="sheet-ai-estimate">
                <strong>
                  Next Sheet AI call ·{' '}
                  {estimate.basis === 'pending'
                    ? `${estimate.turnsCovered} waiting ${estimate.turnsCovered === 1 ? 'reply' : 'replies'}${estimate.waitingTurns > estimate.turnsCovered ? ` (of ${estimate.waitingTurns} total)` : ''}`
                    : `projected (${estimate.turnsCovered} ${estimate.turnsCovered === 1 ? 'reply' : 'replies'})`}
                </strong>
                <div className="kv small">
                  <span>Input (0% cache)</span>
                  <span>
                    ≈ {estimate.inputTokens.toLocaleString('en-US')} tok{' '}
                    <span className="hint">(~{estimate.systemTokens.toLocaleString('en-US')} system + ~{estimate.userTokens.toLocaleString('en-US')} sheets &amp; passage · {estimate.sheetsIncluded} {estimate.sheetsIncluded === 1 ? 'sheet' : 'sheets'})</span>
                  </span>
                  <span>Est. output</span>
                  <span>
                    ≈ {estimate.estimatedOutputTokens.toLocaleString('en-US')} tok{' '}
                    <span className="hint">({estimate.outputBasis === 'history' ? 'story avg' : estimate.outputBasis === 'first_sheet' ? 'initial sheet' : 'typical diff'} · cap {estimate.maxOutputTokens.toLocaleString('en-US')})</span>
                  </span>
                  <span>Rate source</span>
                  <span>
                    {estimate.pricing.source === 'unknown'
                      ? 'Price not reported by this endpoint'
                      : `${estimate.pricing.label} · ${formatPerM(estimate.pricing.inputPerM)} in · ${formatPerM(estimate.pricing.outputPerM)} out`}
                  </span>
                  <span>Est. cost (0% cache)</span>
                  <span>
                    {estimate.estimatedTotalUsd !== null
                      ? <>
                          <strong>{fmtUsd(estimate.estimatedTotalUsd)}</strong>
                          {estimate.maxTotalUsd !== null && <span className="hint"> (ceiling {fmtUsd(estimate.maxTotalUsd)} at cap)</span>}
                          {estimate.pricing.subscriptionCovered && <span className="hint"> · Included in NanoGPT subscription on Auto</span>}
                        </>
                      : 'unknown'}
                  </span>
                </div>
                <p className="hint">
                  Baseline assumes 0% prompt cache: the Sheet AI system prompt (~{estimate.systemTokens.toLocaleString('en-US')} tok) is short and sheets + passage change on every call.
                </p>
              </div>
            )}
            </>}
            <Toggle
              label="Create sheets for other characters"
              checked={cfg.others}
              onChange={(others) => setCfg({ others })}
              hint="Allow new sheets for recurring NPCs, not every passing character. Existing sheets keep their own edit permissions."
            />
            <Toggle
              label="Narrate changes made in the panel"
              checked={cfg.narrate}
              onChange={(narrate) => setCfg({ narrate })}
              hint="The same toggle shown inside the Protagonist panel."
            />
          </>
        )}
      </div>
    </details>
  );
}

function Choice<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: Array<[T, string]>; onChange: (value: T) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="choice-field" disabled={disabled}>
      <legend>{label}</legend>
      <div className="choice-options">
        {options.map(([key, text]) => (
          <label key={key} className={value === key ? 'selected' : ''}>
            <input type="radio" name={id} value={key} checked={value === key} onChange={() => onChange(key)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (on: boolean) => void; hint?: string }) {
  return (
    <div className="preference">
      <label className="switch"><span>{label}</span><input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} /></label>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function StorySettings({ story, update, settings, setSettings, initial, wide, panels, loadModels, onInspect, onUndo, onEditLast, onOpenSheets, onBuildSheetsFromStory, onReconcile, onUpdatePackage, onPlaythroughs, sheetBusy, undoable, catalog, onBrowseModels, loadProviders, policy }: {
  /** App global policy section; absent where a story cannot carry one (lab). */
  policy?: { unencrypted: boolean; busy: boolean };
  loadProviders: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  story: Story;
  update: (f: (s: Story) => Story) => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
  initial?: string;
  wide: boolean;
  panels: Record<Section | 'gallery' | 'connection' | 'history', ReactNode>;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
  onInspect: () => void;
  onUndo: () => void;
  onEditLast: () => void;
  onOpenSheets?: (where?: SheetDestination) => void;
  onBuildSheetsFromStory?: () => void;
  onReconcile?: () => void;
  onUpdatePackage?: () => void;
  onPlaythroughs?: () => void;
  sheetBusy?: boolean;
  undoable: boolean;
  catalog?: Catalog;
  onBrowseModels: (target: 'narration' | 'media' | 'sheets') => void;
}) {
  const [tab, setTab] = useState<Tab>(() => initialTab(initial));
  const uid = useId();
  useEffect(() => {
    document.getElementById(`${uid}-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, uid, wide]);
  // What this connection uses. Changes are always written to the saved story.
  const play = storyOnConnection(story, settings.baseUrl).play ?? defaultPlay();
  const model = narrationModel(story, settings);
  const setAside = !play.model.trim() && story.play?.model.trim();
  const inheritsModel = !play.model.trim();
  const effectiveReasoning = play.reasoning ?? (inheritsModel ? settings.reasoning : undefined);
  const view = { ...DEFAULT_PRESENTATION, ...settings.presentation };
  const setPlay = (patch: Partial<PlaySettings>) => update((s) => ({ ...s, play: { ...(s.play ?? defaultPlay()), ...patch } }));
  const setMedia = (patch: Partial<PlaySettings['media']>) => update((s) => {
    const saved = s.play ?? defaultPlay();
    return { ...s, play: { ...saved, media: { ...saved.media, ...patch } } };
  });
  const setPack = (id: ExpansionPackId) => (enabled: boolean) => update((s) => toggleStoryPack(s, id, enabled, settings.baseUrl));
  const setView = (patch: Partial<PresentationSettings>) => setSettings({ ...settings, presentation: { ...view, ...patch } });
  const request = buildRequest(story, settings, '');
  const context = request.ok ? estimateTokens(JSON.stringify(request.body)) : null;
  const takes = catalog?.models.find((m) => m.id === model)?.contextLength ?? null;
  const tight = request.ok && context !== null ? contextWarning(context, request.body.max_tokens ?? 0, takes) : null;
  // Only a long story is worth asking the provider how much the model takes.
  const longStory = (context ?? 0) >= 8000;
  useEffect(() => {
    if (tab !== 'overview' || !longStory || catalog) return;
    const ac = new AbortController();
    void loadModels(ac.signal).catch(() => {});
    return () => ac.abort();
  }, [tab, longStory, catalog, loadModels]);
  const packSummary = estimateStoryPackImpacts(story, request);
  const readingPalette = resolveReadingPalette(view.readingColors);
  const setReadingColors = (patch: Partial<NonNullable<PresentationSettings['readingColors']>>) => {
    const base = view.readingColors ?? { preset: 'classic' as const };
    setView({ readingColors: { ...base, ...patch } });
  };
  // Lazy panels must not suspend the tablist: hiding the focused tab sends focus back to the body.
  const panelContent = (id: keyof typeof panels) => (
    <Suspense fallback={<p className="note" role="status">Loading…</p>}>{panels[id]}</Suspense>
  );
  const accordion = (id: Section, title: string, detail?: string) => (
    <details className="settings-section" open={initial === id || undefined}>
      <summary><span>{title}</span>{detail && <span className="section-detail">{detail}</span>}</summary>
      <div className="settings-section-body">{panelContent(id)}</div>
    </details>
  );

  return (
    <div className={`story-settings${wide ? ' with-rail' : ''}`}>
      <div className={`settings-cover${story.cover ? ' has-cover' : ''}`}>
        {story.cover && <Thumb id={story.cover} alt="" className="settings-cover-image" />}
        <div className="settings-cover-text">
          <h3>{story.title || 'Untitled story'}</h3>
          <p>{resolveOpeningUser(story.premise, story) || 'Your story, your direction.'}</p>
          <span>{story.turns.length} {story.turns.length === 1 ? 'turn' : 'turns'} · {packSummary.activeCount} {packSummary.activeCount === 1 ? 'pack' : 'packs'} active</span>
        </div>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="Story settings sections" aria-orientation={wide ? 'vertical' : 'horizontal'}
        onKeyDown={(e) => handleTablistKeyDown(e, tabIds, tab, setTab)}>
        {TABS.map(([id, name, icon]) => (
          <button key={id} id={`${uid}-${id}`} role="tab" type="button" tabIndex={tab === id ? 0 : -1} aria-selected={tab === id} aria-controls={`${uid}-content`} onClick={() => setTab(id)}>
            <Icon kind={icon} size={18} />{name}
          </button>
        ))}
      </div>
      <div key={tab} className="settings-content" id={`${uid}-content`} role="tabpanel" aria-labelledby={`${uid}-${tab}`}>
        {tab === 'overview' && (
          <div className="stack settings-overview">
            <button type="button" className="model-card" onClick={() => onBrowseModels('narration')}>
              <ModelBadge small id={model} />
              <span><strong>{model || 'Choose a narration model'}</strong><span>Browse models, prices &amp; capabilities</span></span>
              <span className="model-chevron" aria-hidden="true">›</span>
            </button>
            {setAside && <p className="hint">This story also has {setAside}, chosen on another service. Here it uses the model above. That choice returns when you switch back, unless you choose another model for this story.</p>}
            <ProviderPicker label="Narration" model={model} endpoint={settings.baseUrl} choice={play.provider} descriptor={catalog?.models.find(m => m.id === model)} inherits={inheritsModel ? { choice: settings.provider } : undefined}
              onChange={(provider) => setPlay({ provider })} load={loadProviders}
              limits={{ maxTokens: parsePosTokens(play.maxTokens, null), effort: effectiveReasoning?.mode === 'on' ? effectiveReasoning.effort : '' }} />
            <button type="button" className="context-preview ghost" title="Inspect requests, spending and telemetry" onClick={onInspect}>
              <Icon kind="inspect" />
              <span>Next context <strong>{context === null ? 'unavailable' : `~${context.toLocaleString('en-US')}${takes ? ` of ${takes.toLocaleString('en-US')}` : ''} tokens`}</strong></span><span>Inspect request ›<strong>Telemetry</strong></span>
            </button>
            {tight && <p className="warn" role="status">{tight} {makeRoom(story)}</p>}
            <p className="hint">Estimated from character count. Each reply shows the usage your provider reports.</p>
            <h3>Story world</h3>
            {onPlaythroughs && <button type="button" className="ghost package-update" onClick={onPlaythroughs}><Icon kind="branch" size={18} />Playthroughs{story.playthroughs?.length ? ` (${story.playthroughs.length + 1})` : ''}…</button>}
            {onUpdatePackage && <button type="button" className="ghost package-update" disabled={sheetBusy} onClick={onUpdatePackage}><Icon kind="import" size={18} />Update from package…</button>}
            {accordion('cast', 'Protagonist & cast', `${story.cast.length} ${story.cast.length === 1 ? 'character' : 'characters'}`)}
            {accordion('codex', 'Codex & lore', `${story.codex.length} ${story.codex.length === 1 ? 'entry' : 'entries'}`)}
            {accordion('memory', 'Memory', `${story.chapters.length} chapter${story.chapters.length === 1 ? '' : 's'}`)}
          </div>
        )}
        {tab === 'writing' && (
          <div className="stack">
            <h3>Writing &amp; narration</h3>
            <p className="note">Set the narrator’s voice, what it knows and how it responds. Changes apply to future replies.</p>
            <details className="settings-section">
              <summary><span>Play style</span><span className="section-detail">{presetOf(styleOf(play))?.label ?? 'Custom'}</span></summary>
              <div className="settings-section-body stack">
                <PlayStyleEditor
                  label="Start from a style"
                  value={styleOf(play)}
                  onChange={(style) => setPlay({ language: undefined, ...style })}
                  detailsOpen
                  avoidCustomized={isCustomAvoid(story)}
                  onResetAvoid={() => update((s) => ({ ...s, prompts: { ...s.prompts, avoid: DEFAULT_PROMPTS.avoid } }))}
                />
                <p className="hint">Applies from the next reply. Earlier replies keep the style they were written in.</p>
              </div>
            </details>
            {policy && <StoryPolicySection key={story.id} story={story} update={update} {...policy} />}
            {accordion('prompts', 'Custom prompts', 'Storyteller & reminders')}
            <details className="settings-section">
              <summary>Chat settings</summary>
              <div className="settings-section-body stack">
                <Choice
                  label="Continue behavior"
                  value={play.continueControl ?? 'protagonist'}
                  options={[['protagonist', 'Play protagonist briefly'], ['world', 'World & NPCs only']]}
                  onChange={(continueControl) => setPlay({ continueControl })}
                />
                <p className="hint">Choose whether pressing Continue lets the narrator temporarily act for your protagonist or advances only the world and other characters.</p>
                <Toggle label="Stream responses" checked={play.streaming !== false} onChange={(streaming) => setPlay({ streaming })} hint="Read while the provider generates. If an endpoint rejects streaming, turn this off; failed requests are never silently retried." />
                <Toggle label="Narrator's notes" checked={play.notes === true} onChange={setPack('notes')} hint="Each reply can include a private plan of about 100 words. With Character sheets on, the narrator also gets a reminder to report who is still present. Inspect request shows the last valid cast." />
                {play.notes === true && (
                  <>
                    <Choice
                      label="Director planning placement"
                      value={play.notesMode ?? 'after'}
                      options={[['after', 'After reply (<notes>)'], ['plan', 'Before & after (<plan> + <notes>)']]}
                      onChange={(notesMode) => setPlay({ notesMode })}
                    />
                    <p className="hint">“Before &amp; after” adds a brief hidden <code>&lt;plan&gt;</code> block before prose (stripped from history)—helpful when running reasoning models on Off or Low.</p>
                  </>
                )}
                <Toggle label="Fate roll button (d20)" checked={play.fateRoll === true} onChange={(fateRoll) => setPlay({ fateRoll })} hint="Adds a one-tap local d20 toggle to the composer toolbar for risky actions (always available under / commands). Zero extra API calls and cache-safe." />
                <ReasoningControls modelId={model} endpoint={settings.baseUrl} model={catalog?.models.find((m) => m.id === model)} preference={play.reasoning} inherits={inheritsModel ? { preference: settings.reasoning } : undefined} kept={isSetAside(story.play, play)} onChange={(reasoning) => setPlay({ reasoning })} loadModels={loadModels} />
                <div className="row">
                  <Field label="Temperature" hint="Blank inherits the connection default."><input inputMode="decimal" value={play.temperature} placeholder="Provider default" onChange={(e) => setPlay({ temperature: e.target.value })} onBlur={() => setPlay({ temperature: clampTempStr(play.temperature) })} /></Field>
                  <Field label="Output token limit" hint="Providers may count reasoning and narration together. Blank inherits the connection limit; if both are blank, the model uses its own limit."><input inputMode="numeric" value={play.maxTokens} placeholder="Use connection default" onChange={(e) => setPlay({ maxTokens: clampMaxTokensStr(e.target.value) })} onBlur={() => { if (play.maxTokens === '0') setPlay({ maxTokens: '' }); }} /></Field>
                </div>
                <div className="row">
                  <Field label="Top-P (optional)" hint="0.01–1. Blank inherits connection default or leaves unset."><input inputMode="decimal" value={play.topP ?? ''} placeholder="Provider default" onChange={(e) => setPlay({ topP: e.target.value })} onBlur={() => setPlay({ topP: cleanUnitSampler(play.topP, 0.01) || undefined })} /></Field>
                  <Field label="Min-P (optional)" hint="0–1 (e.g. 0.05). Not sent to OpenAI or OpenCode, which do not take it."><input inputMode="decimal" value={play.minP ?? ''} placeholder="Unset" onChange={(e) => setPlay({ minP: e.target.value })} onBlur={() => setPlay({ minP: cleanUnitSampler(play.minP, 0) || undefined })} /></Field>
                </div>
              </div>
            </details>
          </div>
        )}
        {tab === 'systems' && (
          <div className="stack">
            <h3>Story systems</h3>
            <p className="note">Choose what the story tracks and how the narrator shows changes.</p>
            <CharacterSheetsSection
              key={story.id}
              initiallyOpen={initial === 'sheet-settings'}
              onToggle={setPack('sheets')}
              story={story}
              update={update}
              endpoint={settings.baseUrl}
              fallbackModel={settingsOnConnection(settings).model}
              catalog={catalog}
              loadModels={loadModels}
              loadProviders={loadProviders}
              onBrowseSheetsModel={() => onBrowseModels('sheets')}
              openSheets={onOpenSheets}
              onBuildFromStory={onBuildSheetsFromStory}
              onReconcile={onReconcile}
              sheetBusy={sheetBusy}
            />
            <MenusSettingsSection story={story} onToggle={setPack('menus')} onChange={(menus) => setPlay({ menus })} />
            <button type="button" className="context-preview ghost" onClick={() => { setTab('packs'); document.getElementById(`${uid}-packs`)?.focus(); }}>
              <Icon kind="packs" />
              <span>Expansion Packs <strong>{packSummary.activeCount} active (~{packSummary.totalTokens.toLocaleString('en-US')} tokens)</strong></span><span>Toggle packs ›</span>
            </button>
          </div>
        )}
        {tab === 'packs' && (
          <ExpansionPacksPanel mode="story" story={story} impacts={packSummary} endpoint={settings.baseUrl} onUpdate={update} />
        )}
        {tab === 'visuals' && (
          <div className="stack visuals-settings">
            <h3>One background. One foreground.</h3>
            <p className="note">The background fills a vertical 2:3 scene. Foreground sprites of any shape sit at its bottom centre, without cropping. Simple illustrations fill in when there is no image.</p>
            <Toggle label="AI media picker" checked={play.media.enabled} onChange={setPack('theatre')} hint="One separate model request after each completed reply, including retries and continuations." />
            <button type="button" className="model-card" onClick={() => onBrowseModels('media')}>
              <ModelBadge small id={play.media.model || model} />
              <span><strong>{play.media.model || model || 'Choose a model'}</strong><span>Choose the media picker model</span></span><span aria-hidden="true">›</span>
            </button>
            {play.media.model.trim() && (
              <button type="button" className="ghost small-btn" onClick={() => setMedia({ model: '', provider: undefined })}>Use narration model for the picker</button>
            )}
            {isOpenRouter(settings.baseUrl) && play.media.model === DEFAULT_MEDIA_MODEL && <p className="hint">This story has the NanoGPT picker model selected. Choose an OpenRouter model above, or use the narration model.</p>}
            <ProviderPicker label="Media picker" model={play.media.model || model} endpoint={settings.baseUrl} choice={play.media.provider} descriptor={catalog?.models.find(m => m.id === (play.media.model || model))} onChange={(provider) => setMedia({ provider: provider ?? undefined })} load={loadProviders}
              limits={{ maxTokens: pickerOutputLimit(play.media.maxOutputTokens), effort: '' }} />
            <Field label="Picker output limit" hint="A maximum, not a billed minimum. Reasoning tokens may count toward it, and raising it can allow a higher cost. It does not affect the narrator.">
              <select value={pickerOutputLimit(play.media.maxOutputTokens)} onChange={(e) => setMedia({ maxOutputTokens: Number(e.target.value) })}>
                {PICKER_OUTPUT_LIMITS.map((n) => <option key={n} value={n}>{n}{n === DEFAULT_PICKER_OUTPUT_LIMIT ? ' (default)' : ''}</option>)}
              </select>
            </Field>
            <p className="hint">Only the latest complete reply and your catalogue labels are sent. No images or full history. Usage and cost are included in the turn and separated in the Inspector. No automatic image generation.</p>
            <Field label="Background now">
              <select value={story.scene.background ?? `simple:${story.scene.scenery}`} onChange={(e) => {
                const v = e.target.value;
                update((s) => {
                  if (v === 'simple:harbor' || v === 'simple:woods' || v === 'simple:hall' || v === 'simple:rooftops') {
                    const scenery = v.slice(7) as Story['scene']['scenery'];
                    return { ...s, scene: { ...s.scene, scenery, background: undefined } };
                  }
                  return { ...s, scene: { ...s.scene, background: v } };
                });
              }}>
                <option value="simple:harbor">Simple · waterfront</option><option value="simple:woods">Simple · woods</option><option value="simple:rooftops">Simple · rooftops</option><option value="simple:hall">Simple · indoors</option>
                {story.backgrounds.map((b) => <option key={b.label} value={b.label}>{b.label}</option>)}
              </select>
            </Field>
            {!story.scene.background && (
              <Field label="Painted sky" hint="Light of the simple illustration used when no background image is chosen.">
                <select value={story.scene.time} onChange={(e) => update((s) => ({ ...s, scene: { ...s.scene, time: e.target.value as Story['scene']['time'] } }))}>
                  {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
            )}
            <Field label="Foreground now">
              <select value={story.scene.foreground ?? ''} onChange={(e) => update((s) => ({ ...s, scene: { ...s.scene, foreground: e.target.value } }))}>
                <option value="">None · scenery only</option><option value="@figure">Simple figure{story.scene.foregroundLabel ? ` · ${story.scene.foregroundLabel}` : ''}</option>
                {story.foregrounds.map((f) => <option key={f.label} value={f.label}>{f.label}</option>)}
              </select>
            </Field>
            <p className="hint">With the picker on, the next reply may change these choices. It keeps the background unless the story moves.</p>
            <details className="settings-section">
              <summary>Media picker prompts</summary>
              <div className="settings-section-body stack">
                {(() => {
                  const authored = `${play.media.prompt}\n${play.media.turnTemplate}`;
                  const missing = ['foregroundOptions', 'backgroundOptions', 'currentForeground', 'currentBackground', 'narration'].filter((v) => !authored.includes(`{{${v}}}`));
                  return missing.length > 0 && (
                    <div className="warn" role="status">
                      <p>Your prompts do not use {missing.map((v) => `{{${v}}}`).join(', ')}. Your text is left untouched; the app appends that data once, as plain data, to the end of the matching message, and a reply-format line when the instructions have none. Check the Inspector to see the exact request.</p>
                      <button type="button" className="ghost small-btn" onClick={() => setMedia({ prompt: defaultPlay().media.prompt, turnTemplate: defaultPlay().media.turnTemplate })}>Use the new default</button>
                    </div>
                  );
                })()}
                <Field label="Visual selection instructions" hint="System message. Variables: {{foregroundOptions}} and {{backgroundOptions}} (optional; appended as data when absent)."><textarea className="mono" rows={12} value={play.media.prompt} onChange={(e) => setMedia({ prompt: e.target.value })} /></Field>
                <Field label="Visual selection input" hint="User message. Variables: {{currentForeground}}, {{currentBackground}} and {{narration}}."><textarea className="mono" rows={4} value={play.media.turnTemplate} onChange={(e) => setMedia({ turnTemplate: e.target.value })} /></Field>
                <button type="button" className="ghost" onClick={() => setMedia({ prompt: defaultPlay().media.prompt, turnTemplate: defaultPlay().media.turnTemplate })}>Reset visual prompts</button>
              </div>
            </details>
          </div>
        )}
        {tab === 'gallery' && panelContent('gallery')}
        {tab === 'interface' && (
          <div className="stack interface-settings">
            <Choice label="Stage layout" value={view.layout ?? 'reader'} options={[['reader', 'Classic reader'], ['theater', 'Theater VN']]} onChange={(layout) => setView({ layout })} />
            <p className="hint">Theater gives the artwork more space, moves the character sheet into a drawer and adds View scene on desktop.</p>
            <Toggle label="Show cost ($) in header" checked={view.showCost !== false} onChange={(showCost) => setView({ showCost })} hint="Show spending and balance for remote providers. Local connections hide these amounts. See reported costs under each reply or in the request inspector." />
            <Toggle label="Show context & cache in header" checked={view.showContextMeter !== false} onChange={(showContextMeter) => setView({ showContextMeter })} hint="Display prompt token count and cache hit % in the top bar (independent from cost)." />
            <Toggle label="Focus mode header" checked={view.focusHeader === true} onChange={(focusHeader) => setView({ focusHeader })} hint="Collapse secondary telemetry cells into a single clean pill. Click it anytime to open the full Inspector." />
            <Toggle label="Show protagonist HUD" checked={view.showHud !== false} onChange={(showHud) => setView({ showHud })} hint="Displays a compact HP/gauge & status strip above the composer when Sheets are enabled." />
            <Toggle label="Clear stage while generating" checked={view.clearStageOnGenerate === true} onChange={(clearStageOnGenerate) => setView({ clearStageOnGenerate })} hint="Scrolls earlier turns above the viewport while a new reply starts so you can enjoy scene & artwork changes clearly. Scroll up anytime to read previous messages." />
            <Toggle label="Reveal new replies gradually" checked={view.reveal} onChange={(reveal) => setView({ reveal })} hint="Animate received words at your reading speed. This works with live streaming and buffered replies, without extra model calls. Skip to show all text received so far." />
            <Field label={`Reading speed · ${view.wordsPerMinute} words/minute`}><input type="range" min={100} max={3000} step={100} value={view.wordsPerMinute} onChange={(e) => setView({ wordsPerMinute: clampNum(e.target.value, 100, 3000, DEFAULT_PRESENTATION.wordsPerMinute) })} /></Field>
            <Toggle label="Auto-scroll while reading" checked={view.autoScroll} onChange={(autoScroll) => setView({ autoScroll })} hint="Scrolling upward pauses auto-scroll so you can read earlier text." />
            <Toggle label="Send on Enter" checked={view.sendOnEnter} onChange={(sendOnEnter) => setView({ sendOnEnter })} hint="Shift+Enter always inserts a line break. Ctrl+Enter also sends." />
            <Toggle label="Expand returned reasoning" checked={view.expandReasoning} onChange={(expandReasoning) => setView({ expandReasoning })} />
            <Field label={`Narration font size · ${view.fontSize}px`}><input type="range" min={14} max={28} step={1} value={view.fontSize} onChange={(e) => setView({ fontSize: clampNum(e.target.value, 14, 28, DEFAULT_PRESENTATION.fontSize) })} /></Field>
            <div className="reading-colors-card stack" data-testid="reading-colors-card">
              <div className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>Reading colors</strong>
                {view.readingColors && (
                  <button type="button" className="ghost small-btn" onClick={() => setView({ readingColors: undefined })}>Reset colors</button>
                )}
              </div>
              <p className="hint">Recolor narration, dialogue, thoughts and background tint on this device.</p>
              <div
                className="reading-preview-box"
                style={{
                  background: readingPalette.backdropTint,
                  color: readingPalette.narration,
                  fontSize: `${Math.min(20, Math.max(14, view.fontSize))}px`,
                }}
              >
                <p>Rain drummed against the shutters as she stepped inside.</p>
                <p>
                  <span style={{ color: readingPalette.dialogue }}>&ldquo;You came back,&rdquo;</span> he said.{' '}
                  <em style={{ color: readingPalette.thoughts }}>He had not expected it.</em>
                </p>
                <p>The lantern guttered, and <strong style={{ color: readingPalette.bold }}>something moved</strong> in the dark.</p>
              </div>
              <div className="reading-preset-row" role="group" aria-label="Reading color presets">
                {READING_PRESET_LIST.map((preset) => (
                  <button
                    key={preset.preset}
                    type="button"
                    className={`ghost small-btn${readingPalette.preset === preset.preset ? ' active-preset' : ''}`}
                    aria-pressed={readingPalette.preset === preset.preset}
                    onClick={() => setView({ readingColors: preset.preset === 'classic' ? undefined : { preset: preset.preset } })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="reading-color-grid">
                <label className="reading-color-row">
                  <span>Narration</span>
                  <input type="color" value={readingPalette.narration} onChange={(e) => setReadingColors({ narration: e.target.value })} />
                </label>
                <label className="reading-color-row">
                  <span>Dialogue</span>
                  <input type="color" value={readingPalette.dialogue} onChange={(e) => setReadingColors({ dialogue: e.target.value })} />
                </label>
                <label className="reading-color-row">
                  <span>Thoughts (italic)</span>
                  <input type="color" value={readingPalette.thoughts} onChange={(e) => setReadingColors({ thoughts: e.target.value })} />
                </label>
                <label className="reading-color-row">
                  <span>Bold accent</span>
                  <input type="color" value={readingPalette.bold} onChange={(e) => setReadingColors({ bold: e.target.value })} />
                </label>
                <label className="reading-color-row">
                  <span>Background tint</span>
                  <input type="color" value={readingPalette.backdropTint} onChange={(e) => setReadingColors({ backdropTint: e.target.value })} />
                </label>
              </div>
            </div>
            <Field label={`Compact replies (<t>) · ${view.compactTextScale}%`} hint="Replies, or parts of them, that begin with <t> use this size of the narration font, until </t> or the end of the reply. System menus written in > lines show as one panel."><input type="range" min={60} max={100} step={5} value={view.compactTextScale} onChange={(e) => setView({ compactTextScale: clampNum(e.target.value, 60, 100, DEFAULT_PRESENTATION.compactTextScale) })} /></Field>
            <Field label={`Background visibility · ${view.backgroundOpacity}%`} hint="Brightness of the scene layer behind the narration. Hold the eye button at bottom-right anytime to hide UI and view the full artwork."><input type="range" min={0} max={100} step={5} value={view.backgroundOpacity} onChange={(e) => setView({ backgroundOpacity: clampNum(e.target.value, 0, 100, DEFAULT_PRESENTATION.backgroundOpacity) })} /></Field>
            <Field label={`Narration backdrop tint · ${view.narrationBackdrop ?? 52}%`} hint="Lower this to show more of the background behind the text on desktop."><input type="range" min={0} max={100} step={4} value={view.narrationBackdrop ?? 52} onChange={(e) => setView({ narrationBackdrop: clampNum(e.target.value, 0, 100, 52) })} /></Field>
            <Field label={`Text backdrop on phones · ${view.phoneTextBackdrop}%`} hint="Applies when the illustration sits behind the text. Increase it for brighter scenes."><input type="range" min={0} max={100} step={5} value={view.phoneTextBackdrop} onChange={(e) => setView({ phoneTextBackdrop: clampNum(e.target.value, 0, 100, DEFAULT_PRESENTATION.phoneTextBackdrop) })} /></Field>
            <Toggle label="Optimise uploaded images" checked={view.optimizeImages} onChange={(optimizeImages) => setView({ optimizeImages })} hint="Shrinks very large uploads (longest side 1600 px) and re-encodes as WebP only when it saves space; transparency is kept. Saved on this device." />
            <Choice label="Motion" value={settings.motion} options={[['system', 'System'], ['reduced', 'Reduced'], ['full', 'Full']]} onChange={(motion) => setSettings({ ...settings, motion })} />
            <p className="hint">Reduced motion also reveals the full reply immediately. Reading preferences are saved on this device.</p>
            <button type="button" className="ghost" onClick={() => setSettings({ ...settings, motion: 'system', presentation: { ...DEFAULT_PRESENTATION } })}>Reset reading preferences</button>
          </div>
        )}
        {tab === 'history' && <div className="stack">
          <div className="row"><button type="button" className="ghost" disabled={!undoable} onClick={onUndo}>Undo last turn</button><button type="button" className="ghost" disabled={!undoable || story.turns.at(-1)?.kind !== 'action'} onClick={onEditLast}>Edit last input</button></div>
          {panelContent('history')}
        </div>}
        {tab === 'connection' && panelContent('connection')}
      </div>
    </div>
  );
}
