import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import type { Character, ChatBody, FateRoll, GenerateResponse, MemorySettings, PlayStyle, Settings, SheetChangeLog, SheetUpdateRecord, Story, TextSheet, Turn } from './core/types.ts';
import type { Catalog, ModelDescriptor } from './core/models.ts';
import type { ProviderChoice } from './core/types.ts';
import { DEFAULT_SETTINGS, DEFAULT_PRESENTATION, defaultPlay } from './core/defaults.ts';
import { blankStory } from './core/blankStory.ts';
import { continueRequest, inConversation, liveFrom, prefixHash } from './core/prompts.ts';
import { runImpersonate, type ImpersonateMode } from './core/impersonate.ts';
import { pickPlotNudge, rollFate } from './core/fate.ts';
import { buildMemoryText, freezeChapters, joinOldestFiveChapters, memoryEndTurn, memoryOf, nextChapterNumber, packageBlocks, planBlocks, restoreVerbatimRangeAsChapter, rewriteSummary } from './core/chapters.ts';
import type { Block, RunResult as PackageResult } from './core/chapters.ts';
import { defaultStorySheets, mergeManualEdits, undoSheetChange } from './core/sheets.ts';
import { afterUpdate, executeSheetUpdate, planPendingSheets, sheetsReadTo, shouldAutoRunSheetAi } from './core/sheetAi.ts';
import { applyBuiltSheets, applyReconciliation, reconcileSheets, type SheetReconciliation } from './core/sheetReconcile.ts';
import { planStoryUpdate, type UpdateGroup } from './core/storyUpdate.ts';
import { remapStoryMediaIds } from './core/mediaRefs.ts';
import { getProtagonistSheet, replayPanelActions, withPanelChanges } from './core/panelActions.ts';
import { CharacterPanel } from './components/CharacterPanel.tsx';
import { readingColorVars } from './core/readingTheme.ts';
import type { RewriteDraft } from './components/MemoryPanel.tsx';
import { isLocalModelEndpoint, isOpenCode, isOpenCodeGo, isOpenRouter, localKeyApplies, validateEndpoint } from './core/endpoint.ts';
import { goBill } from './core/openCode.ts';
import { normalizeUsage } from './core/usage.ts';
import { goFigure, nanoFigure, openRouterFigure } from './core/balance.ts';
import { newId } from './core/ids.ts';
import { authoredOpening } from './core/factory.ts';
import { DEFAULT_PLAY_STYLE, emptyStoryHint } from './core/playStyle.ts';
import { hasOpeningChoice, openingTurn, resolveOpeningUser } from './core/openings.ts';
import { SETTINGS_KEY, collectMediaRefs, loadSettings, saveSettings, storyMedia, type MediaExport } from './core/storage.ts';
const SETUP_KEY = 'sillynexus.setup.v1';
import { visibleNarration } from './core/notes.ts';
import { canUndo, pruneSnapshots, runTurn, undoLast } from './core/runTurn.ts';
import type { LiveFunctionActivity, RunOptions, RunRequest, RunResult, Transport } from './core/runTurn.ts';
import { applySpend, emptySession, fmtUsd, ledgerTotal, sessionAdd, usdOf } from './core/spend.ts';
import type { SessionSpend, SpendKind, SpendRequest } from './core/spend.ts';
import { setMediaSink, fromBase64 } from './core/media.ts';
import type { MediaSink } from './core/media.ts';
import { createVaultController } from './core/vaultController.ts';
import { generateStorySecret, masterVault } from './core/masterVault.ts';
import { characterLibrary } from './core/characterLibrary.ts';
import { createLabController } from './core/labController.ts';
import { createLocalStoryController } from './core/localStories.ts';
import { appendTelemetryEntry, buildTelemetryEntry, telemetryOf } from './core/telemetryLog.ts';
import { attachPolicy, currentPolicy, forgetPolicy, policyPreset, policyReady, policyVersion, withoutPolicy } from './core/appPolicy.ts';
import type { VaultMediaItem } from './core/vaultEnvelope.ts';
import type { ProtectionMode } from './components/ProtectionChoice.tsx';
import { actionEvent, changedKeys, commitEvent, errorEvent, LAB_BADGE_TIP, LAB_STALE_NOTE, roundEvents, turnStartEvent } from './core/labTypes.ts';
import type { VaultEntry, VaultResult, VaultSnapshot } from './core/vaultTypes.ts';
import * as api from './api.ts';
import { fetchHealth, logout, requestGenerate, requestModelProviders, requestModels, setUnauthorizedHandler } from './api.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import type { SyncView } from './components/SettingsPanel.tsx';
import { RecoveryKeyDialog, SaveIndicator } from './components/VaultDialog.tsx';
import { patient, SetPasswordDialog, UnlockDialog } from './components/VaultFlows.tsx';
import { Scene } from './components/Scene.tsx';
import { OpeningChooser } from './components/OpeningChooser.tsx';
import { setOptimizeUploads } from './core/imageOptimize.ts';
import { Drawer } from './components/common.tsx';
import { Narration } from './components/Narration.tsx';
import { TurnView } from './components/TurnView.tsx';
import type { TurnActions } from './components/TurnView.tsx';
import { HeaderMeter, BalancePill } from './components/HeaderMeter.tsx';
import { useBalance, useGoLimits, useOpenRouterBalance } from './components/useBalance.ts';
import { useOpenCodeAccount } from './components/useOpenCodeAccount.ts';
import { Toasts, useToasts } from './components/Toasts.tsx';
import { PlaythroughsDialog } from './components/PlaythroughsDialog.tsx';
import { absorbStory, activePlaythrough, addOpenPlaythrough, openPlaythrough, removePlaythrough, renamePlaythrough } from './core/playthroughs.ts';
import { sameTitle } from './core/importFile.ts';
import { whenFree } from './core/whenFree.ts';
import { waitUpTo } from './core/waitUpTo.ts';
import { keepAwake } from './core/wakeLock.ts';
import { createDrafts, forgetNewStory } from './core/drafts.ts';
import { errorWithOffer, KEEP_OR_DISCARD, keepableText, keepPartial } from './core/partialReply.ts';
import { canRetryFrom, continuedText, continueLast, deleteFrom, deleteMessage, editTurn, forkStoryAtTurn, retryFrom, selectSwipe, swipeUnavailableReason } from './core/actions.ts';
import { CastWing } from './components/CastWing.tsx';
import type { SheetDestination } from './components/SheetsPanel.tsx';
import { Composer, type ComposerHandle, type ImpersonateMenuState } from './components/Composer.tsx';
import './components/TheaterMode.css';
import './components/AppShell.css';
import { StoriesPanel } from './components/StoriesPanel.tsx';
import { UpdateNotice, UpdatesCard, useReleaseCheck } from './components/Updates.tsx';
import { UpdateBanner, useAppUpdate } from './components/UpdateBanner.tsx';
import type { LastSent } from './components/InspectorPanel.tsx';
import { reasoningProfile } from './core/reasoning.ts';
import { narrationModel, settingsOnConnection, storyOnConnection } from './core/modelChoice.ts';
import { useReadingScroll } from './components/useReadingScroll.ts';
import { useBack } from './components/useBack.ts';
import type { ArchitectSettingsPatch, ArchitectStoryCatalogItem } from './core/storyArchitect.ts';
import type { SettingsSection } from './components/SettingsPanel.tsx';
import { ChangelogPage, CharacterLibraryPage, CodexPanel, ConnectWizard, GalleryPanel, HomeModels, InspectorPanel, MemoryPanel, ModelPicker, PromptsPanel, ReconcileDialog, SettingsPanel, SheetsPanel, StorySettings, StoryStudio, StorylineCreator, UpdateStoryDialog, preloadPanels } from './components/lazyPanels.ts';
import { Icon, type IconKind } from './components/icons.tsx';

type Panel = 'menu' | 'models' | 'visuals' | 'cast' | 'gallery' | 'prompts' | 'codex' | 'memory' | 'inspector' | 'settings' | 'stories' | 'sheets' | 'sheet-settings' | 'studio';
type HomeTab = 'library' | 'characters' | 'create' | 'models' | 'settings' | 'changelog';
interface PendingReply { index: number; turn: Turn; storyId: string; key: string; streaming: boolean; round?: number; activity?: LiveFunctionActivity }
/** Runs an operation again on the story as it is now. */
type Finish = (story: Story, transport: Transport, live?: RunOptions) => Promise<RunResult>;
/** What arrived of a reply that was stopped or cut, until the player keeps or discards it. */
interface PartialReply {
  text: string;
  reasoning: string;
  /** Where it belongs. Once the story goes on, it no longer fits. */
  storyId: string;
  runId: string;
  turns: number;
  lastId?: string;
  /** Later turns that keeping it would remove. */
  later: number;
  /** The narrator had changed sheets, the Codex or the dice before writing. That was not saved. */
  staged: boolean;
  finish: Finish;
  onSaved: (turn: Turn) => void;
}

/** Stand-in while the library is empty; never stored, only keeps hooks and handlers well-typed. */
const NO_STORY = blankStory('', '', '', false);

function charMedia(c: Character): string[] {
  return c.portrait ? [c.portrait] : [];
}

const NO_KEY = 'Connect your AI provider in Settings → Connection first.';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const nothing = () => {};
const turnErrorText = ({ message, detail }: { message: string; detail?: string }, offered: boolean) => {
  const text = !detail || ['unresolved_function', 'unconfirmed_trade'].includes(detail) ? message : `${message} — ${detail}`;
  return offered ? errorWithOffer(text) : text;
};

/** Library states that need the user's attention, shown under Sync in Settings. */
function vaultNotices(s: VaultSnapshot): string[] {
  const out: string[] = [];
  const count = (k: VaultEntry['sync']) => s.library.filter((e) => e.sync === k).length;
  if (s.conflicts.length) out.push(`${plural(s.conflicts.length, 'sync conflict copy needs', 'sync conflict copies need')} review. Open the Library to keep or delete them.`);
  if (count('failed')) out.push(`${plural(count('failed'), 'story', 'stories')} failed to sync. They are still stored in this browser.`);
  if (count('pending')) out.push(`${plural(count('pending'), 'story is', 'stories are')} waiting to upload.`);
  if (s.legacy.length) out.push(`${plural(s.legacy.length, 'story is', 'stories are')} still stored unencrypted. Open the Library to protect ${s.legacy.length === 1 ? 'it' : 'them'}.`);
  const readable = s.library.filter((e) => e.readable.length > 0).length;
  if (readable) out.push(`${plural(readable, 'protected story has', 'protected stories have')} known readable copies. Open the Library to delete them.${s.remote === 'on' ? '' : ' Sign in to check the server too.'}`);
  return out;
}

/** An open story's images that could not be loaded from this device or the server. */
function brokenMediaNotice(n: number): string {
  const it = n === 1 ? 'it' : 'them';
  return `${plural(n, 'image in this story', 'images in this story')} could not be loaded and ${n === 1 ? 'appears' : 'appear'} empty. Add ${it} again to restore ${it}.`;
}

const controller = createVaultController({
  remote: {
    listLibrary: api.listLibrary, getStory: api.getStory, putStory: api.putStory, deleteStory: api.deleteStory,
    readLibraryConflict: api.readLibraryConflict, encryptLibraryConflict: api.encryptLibraryConflict, deleteLibraryConflict: api.deleteLibraryConflict,
  },
});
/** Password-less lab stories live on the server in readable form. */
const labCtl = createLabController({
  getStory: api.getLabStory, putStory: api.putLabStory, putMedia: api.putLabMedia,
  mediaUrl: api.labMediaUrl, log: (id, events) => api.postLabLog(id, 'ui', events),
});
/** Optional unencrypted local stories stored strictly in this browser. */
const localCtl = createLocalStoryController();
/** Installed before anything renders: no image is ever written to, or read from, the legacy plaintext store. */
const closedSink: MediaSink = { put: async () => ({ ok: false, reason: 'Unlock a story before adding images.' }), url: () => null };
setMediaSink(closedSink);
/** The same controller for user-initiated library actions, which wait for a running sync instead of failing. */
const vault = patient(controller);
const drafts = createDrafts(localStorage);

const CLOSED_IMPERSONATE: ImpersonateMenuState = {
  open: false,
  mode: 'protagonist',
  loading: false,
  phase: null,
  options: [],
  error: null,
  costUsd: null,
};

function turnSignature(s: Story): string {
  const last = s.turns.at(-1);
  return `${s.turns.length}:${last?.id ?? ''}:${last?.narration.length ?? 0}`;
}

export default function App() {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const masterSnap = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const labSnap = useSyncExternalStore(labCtl.subscribe, labCtl.getSnapshot);
  const labRef = useRef(labSnap);
  labRef.current = labSnap;
  const localSnap = useSyncExternalStore(localCtl.subscribe, localCtl.getSnapshot);
  const localRef = useRef(localSnap);
  localRef.current = localSnap;
  const labOpen = labSnap.open !== null;
  const localOpen = localSnap.open !== null;
  /** The store behind the open story: read live snapshots so async callbacks never observe stale render-committed refs. */
  const store = () => (labCtl.getSnapshot().open ? labCtl : localCtl.getSnapshot().open ? localCtl : controller);
  const openNow = () => labCtl.getSnapshot().open ?? localCtl.getSnapshot().open ?? controller.getSnapshot().open;
  /** Records events in the open lab story's log; a no-op for protected stories. */
  const labNote = (...events: Parameters<typeof labCtl.note>[0][]) => {
    if (labCtl.getSnapshot().open) for (const e of events) labCtl.note(e);
  };
  const [settings, setSettingsState] = useState<Settings>(() => loadSettings(localStorage));
  const [apiKey, setApiKey] = useState('');
  const [serverKey, setServerKey] = useState(false);
  const [openRouterKey, setOpenRouterKey] = useState(false);
  const [openCodeKey, setOpenCodeKey] = useState(false);
  const [accountOnServer, setAccountOnServer] = useState(false);
  const [openCodeRevision, setOpenCodeRevision] = useState(0);
  const [customKeyUrl, setCustomKeyUrl] = useState<string | null>(null);
  // First run: a browser that has never stored settings is offered the provider choice, once.
  const [setup, setSetup] = useState<string>(() => {
    const saved = localStorage.getItem(SETUP_KEY);
    if (saved) return saved;
    const next = localStorage.getItem(SETTINGS_KEY) === null ? 'pending' : 'done';
    try { localStorage.setItem(SETUP_KEY, next); } catch { /* not critical */ }
    return next;
  });
  const finishSetup = () => { setSetup('done'); try { localStorage.setItem(SETUP_KEY, 'done'); } catch { /* not critical */ } };
  const [openRouterManagementKey, setOpenRouterManagementKey] = useState(false);
  const [mgmtRevision, setMgmtRevision] = useState(0);
  const [auth, setAuth] = useState<'checking' | 'login' | 'ready'>('checking');
  const [authRequired, setAuthRequired] = useState(false);
  const [reachable, setReachable] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [serverUpdates, setServerUpdates] = useState(false);
  const [recoveryShown, setRecoveryShown] = useState<{ key: string; label: string } | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  const updateReady = useAppUpdate();
  const releases = useReleaseCheck(reachable && auth === 'ready' && serverUpdates);
  // Unsaved changes that cannot be stored because another device or tab saved first (or saving keeps failing).
  const [stale, setStale] = useState<string | null>(null);
  const [staleDismissedKey, setStaleDismissedKey] = useState<string | null>(null);
  const [keepMine, setKeepMine] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [keptAs, setKeptAs] = useState<string | null>(null);
  const [reopen, setReopen] = useState<{ id: string; title: string } | null>(null);

  const refreshHealth = useCallback(async () => {
    const h = await fetchHealth();
    setServerKey(h.serverKey);
    setOpenRouterKey(h.openRouterKey);
    setOpenCodeKey(h.openCodeKey);
    setAccountOnServer(h.openCodeAccount);
    setCustomKeyUrl(h.customKeyUrl);
    setAuthRequired(h.authRequired);
    setOpenRouterManagementKey(h.openRouterManagementKey);
    setReachable(h.reachable);
    setAppVersion(h.version);
    setServerUpdates(h.updates);
    const signedIn = h.reachable && (!h.authRequired || h.session);
    controller.setRemote(!!signedIn);
    localCtl.setRemote(!!signedIn);
    if (signedIn) void masterVault.sync();
    setAuth(h.reachable && h.authRequired && !h.session ? 'login' : 'ready');
  }, []);
  // Dropping the open story is how a sign-out or an auth loss forgets its key material. An unlock,
  // create or sync still running could open a story afterwards, so wait (bounded) for it to settle first.
  const abortBackgroundWork = useCallback(() => {
    abortRef.current?.abort();
    sheetAbortRef.current?.abort();
    sheetAbortRef.current = null;
    packagingRef.current?.abort();
    packagingRef.current = null;
    impersonateSeqRef.current++;
    impersonateAbortRef.current?.abort();
    impersonateAbortRef.current = null;
  }, []);
  const dropOpenStory = useCallback(async (who: string) => {
    abortBackgroundWork();
    masterVault.lock();
    forgetPolicy();
    if (labCtl.getSnapshot().open) await labCtl.close();
    if (localCtl.getSnapshot().open) await localCtl.close();
    const until = Date.now() + 10_000;
    while (controller.getSnapshot().busy && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    if (!controller.getSnapshot().open) return;
    const timeout = new Promise<VaultResult>((r) => setTimeout(() => r({ ok: false, code: 'busy', message: 'Saving took too long.' }), 10_000));
    let r = await Promise.race([controller.lock(), timeout]);
    if (!r.ok && r.code === 'busy') {
      const f = await Promise.race([controller.flush(), timeout]);
      r = f.ok ? await Promise.race([controller.lock(), timeout]) : f;
    }
    if (r.ok) { setVaultNotice(`${who}, so the open story was saved and locked.`); return; }
    controller.discard();
    setVaultNotice(`${who}, so the open story was locked. Changes made since its last save could not be written and were discarded: ${r.message}`);
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(() => {
      controller.setRemote(false);
    localCtl.setRemote(false);
      setAuth('login');
      void dropOpenStory('You were signed out');
    });
    localCtl.holdWhile(() => busyRef.current);
    void controller.start();
    void localCtl.start();
    void refreshHealth();
    preloadPanels();
    return () => setUnauthorizedHandler(null);
  }, [refreshHealth, dropOpenStory]);
  useEffect(() => {
    // signed in: a failed request only marks the server unreachable, and the next trigger must try again
    const signedIn = () => snapRef.current.remote === 'on' || snapRef.current.remote === 'offline';
    const visibility = () => {
      // leaving the tab: store the open story, then upload any change still waiting for its automatic sync
      if (document.visibilityState === 'hidden') { void controller.flush().then(() => controller.syncPending()); void localCtl.flush(); void labCtl.flush(); void labCtl.flushLog(); }
      else if (labRef.current.open) void labCtl.check();
      else if (signedIn()) { void controller.sync(); void localCtl.sync(); void masterVault.sync(); }
    };
    const hide = () => { void controller.flush(); void localCtl.flush(); };
    const online = () => { if (signedIn()) { void controller.sync(); void localCtl.sync(); void masterVault.sync(); } };
    // Another window beside this one may have played on. Both stay visible, so only the focus tells.
    const focus = () => { if (signedIn()) void localCtl.sync(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    window.addEventListener('pagehide', hide);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('online', online);
    };
  }, []);
  const signOut = async () => {
    await logout();
    controller.setRemote(false);
    localCtl.setRemote(false);
    setAuth('login');
    await dropOpenStory('You signed out');
  };
  const openCode = useOpenCodeAccount(auth === 'ready' && reachable, isOpenCode(settings.baseUrl), (connected) => {
    // Another account has other limits and may list other models. A typed key would be used instead of it.
    setOpenCodeRevision((n) => n + 1);
    setCatalog(null);
    if (connected) setApiKey('');
  });
  const openCodeAccount = openCode.info ? openCode.info.connected : accountOnServer;
  // NanoGPT and OpenRouter always need a key. Other OpenAI-compatible endpoints may not (local model servers usually
  // don't); they get the typed key, the key saved for exactly that endpoint, or none.
  const keyReady = (url: string): boolean => apiKey.length > 0 || (localKeyApplies(url) ? serverKey : isOpenRouter(url) ? openRouterKey : isOpenCode(url) ? openCodeAccount || openCodeKey || customKeyUrl === url.replace(/\/+$/, '') : true);
  // The NanoGPT balance is shown at the top whenever a key is available; checking it never calls a model.
  const balanceOn = auth === 'ready' && reachable && settings.preset === 'nanogpt' && (apiKey.trim() !== '' || serverKey);
  const { state: balance, refresh: refreshBalance, afterSpend: balanceAfterSpend } = useBalance(balanceOn, apiKey);
  const orBalanceOn = auth === 'ready' && reachable && settings.preset === 'openrouter' && openRouterManagementKey;
  const { state: orBalance, refresh: refreshOrBalance, afterSpend: orAfterSpend } = useOpenRouterBalance(orBalanceOn, mgmtRevision);
  const goOn = auth === 'ready' && reachable && isOpenCode(settings.baseUrl) && isOpenCodeGo(settings.baseUrl) && (apiKey.trim() !== '' || openCodeAccount || openCodeKey);
  const { state: goLimits, refresh: refreshGoLimits, afterSpend: goAfterSpend } = useGoLimits(goOn, apiKey, openCodeRevision);
  const account = balance.enabled ? nanoFigure(balance) : orBalance.enabled ? openRouterFigure(orBalance) : goLimits.enabled ? goFigure(goLimits) : null;
  // Each one only answers while it is on.
  const refreshAccount = (force = false) => { refreshBalance(force); refreshOrBalance(force); refreshGoLimits(force); };
  const [panel, setPanel] = useState<Panel | null>(null);
  const [homeTab, setHomeTab] = useState<HomeTab>('library');
  const homeMain = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { homeMain.current?.scrollTo(0, 0); }, [homeTab]);
  const [inHome, setInHome] = useState(false);
  const [creatorMounted, setCreatorMounted] = useState(false);
  const [creatorResetKey, setCreatorResetKey] = useState(0);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('connection');
  const openHomeTab = (next: HomeTab, section?: SettingsSection) => {
    if (next === 'create') setCreatorMounted(true);
    if (next === 'settings' && section) setSettingsSection(section);
    setHomeTab(next);
  };
  const [session, setSession] = useState<SessionSpend>(emptySession);
  const [sceneMode, setSceneMode] = useState(false);
  const [peekingScene, setPeekingScene] = useState(false);
  // Hiding the narration (display: none) resets its scroll position; keep it across scene mode.
  const sceneScroll = useRef<number | null>(null);
  const sceneBtnRef = useRef<HTMLButtonElement>(null);
  const [galleryFocus, setGalleryFocus] = useState<string | undefined>();
  const [sheetDestination, setSheetDestination] = useState<SheetDestination>();
  const [charPanelOpen, setCharPanelOpen] = useState<boolean>(() => {
    try { return window.innerWidth >= 1200 && localStorage.getItem('sillynexus.charpanel.v1') !== 'closed'; } catch { return false; }
  });
  const [viewportW, setViewportW] = useState<number>(() => window.innerWidth);
  const [sheetUpdating, setSheetUpdating] = useState<{ storyId: string; turnId: string } | null>(null);
  const [waitingForSheetUpdate, setWaitingForSheetUpdate] = useState(false);
  const [buildFromStoryPreview, setBuildFromStoryPreview] = useState<{ sheets: TextSheet[]; changes: SheetChangeLog[] } | null>(null);
  const [maintenance, setMaintenance] = useState<'reconcile' | 'update' | null>(null);
  const [rewriteDraft, setRewriteDraft] = useState<RewriteDraft | null>(null);
  const sheetAbortRef = useRef<AbortController | null>(null);
  const sheetPromiseRef = useRef<Promise<void> | null>(null);
  const sheetSkipWaitRef = useRef<(() => void) | null>(null);
  const waitingForSheetRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [impersonate, setImpersonate] = useState<ImpersonateMenuState>(CLOSED_IMPERSONATE);
  const [fateArmed, setFateArmed] = useState(false);
  /** A roll whose turn never arrived. Sending again uses the same number; it is not a free reroll. */
  const heldFate = useRef<FateRoll | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [lastSent, setLastSent] = useState<LastSent | null>(null);
  const [lastBackground, setLastBackground] = useState<LastSent | null>(null);
  const [revealing, setRevealing] = useState<{ id: string; from: number; key: string } | null>(null);
  const [revealDock, setRevealDock] = useState<HTMLDivElement | null>(null);
  const [pendingReply, setPendingReply] = useState<PendingReply | null>(null);
  const [partialReply, setPartialReply] = useState<PartialReply | null>(null);
  /** The text of the reply on its way, as last received. */
  const arrivedRef = useRef<{ text: string; reasoning: string; staged: boolean } | null>(null);
  const [catalog, setCatalog] = useState<{ endpoint: string; value: Catalog } | null>(null);
  const [modelTarget, setModelTarget] = useState<'narration' | 'media' | 'summary' | 'sheets'>('narration');
  const [packaging, setPackaging] = useState<{ storyId: string; index: number; total: number; block: Block } | null>(null);
  const [pkg, setPkg] = useState<{ storyId: string; error: string | null; paused: boolean; manual?: boolean } | null>(null);
  const packagingRef = useRef<AbortController | null>(null);
  const [modelsReturnPanel, setModelsReturnPanel] = useState<Panel | null>(null);
  const [systemReduced, setSystemReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const busyRef = useRef(false);
  /** Story changes that wait until the reply being written is saved. */
  const heldEdits = useRef<{ at: number; edit: (s: Story) => Story }[]>([]);
  const reloadingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const impersonateAbortRef = useRef<AbortController | null>(null);
  const impersonateSeqRef = useRef(0);
  const prevBodies = useRef(new Map<string, ChatBody>());
  const scrollerRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const toast = useToasts();
  const undoNotice = useRef(0);

  const open = labSnap.open ?? localSnap.open ?? snap.open;
  const epoch = open?.epoch ?? -1;
  const story = open?.story ?? NO_STORY;
  const runId = activePlaythrough(story).id;
  const sheetsOn = story.sheets?.settings.enabled === true;
  const sheetAiOn = sheetsOn && story.sheets?.settings.updates !== 'direct';
  const protagHit = sheetsOn ? getProtagonistSheet(story) : null;
  // Spend recorded in the open story (replies, image picker, chapters, or another device via sync) rechecks the balance once it settles.
  const spendCount = open ? ledgerTotal(story.spend).requests : 0;
  useEffect(() => {
    if (spendCount > 0) {
      balanceAfterSpend();
      orAfterSpend();
      goAfterSpend();
    }
  }, [spendCount, balanceAfterSpend, orAfterSpend, goAfterSpend]);
  const presentation = useMemo(() => ({ ...DEFAULT_PRESENTATION, ...settings.presentation }), [settings.presentation]);
  const theaterMode = presentation.layout === 'theater';
  const prevFixedEligibleRef = useRef(viewportW >= 1200 && !theaterMode);
  useEffect(() => {
    const eligible = viewportW >= 1200 && !theaterMode;
    if (prevFixedEligibleRef.current === eligible) return;
    prevFixedEligibleRef.current = eligible;
    if (!eligible) {
      // Switching to Theater Mode or narrower viewport never unexpectedly pops an overlay scrim over the story.
      setCharPanelOpen(false);
    } else {
      try { setCharPanelOpen(localStorage.getItem('sillynexus.charpanel.v1') !== 'closed'); } catch { /* ignore */ }
    }
  }, [viewportW, theaterMode]);
  const reduced = settings.motion === 'reduced' || (settings.motion === 'system' && systemReduced);
  const loadModels = useCallback(async (signal: AbortSignal) => {
    const result = await requestModels(settings.baseUrl, apiKey, signal);
    if (result.ok && !signal.aborted) setCatalog({ endpoint: settings.baseUrl, value: result.catalog });
    return result;
  }, [settings.baseUrl, apiKey]);
  const paidByBalance = useRef(false);
  /** Every model request of a story. OpenCode charges the balance when a subscription does not cover one, so say it when that starts. */
  const generateFor = async (about: Story, url: string, body: ChatBody, signal: AbortSignal, onDelta?: Parameters<typeof requestGenerate>[4], lab?: Parameters<typeof requestGenerate>[5]) => {
    const r = await requestGenerate(url, apiKey, inConversation(about, url, body), signal, onDelta, lab);
    const bill = 'ok' in r && r.ok ? goBill([{ usage: normalizeUsage(r.usage, r.providerExtras) }]) : null;
    if (bill?.balance && !paidByBalance.current) toast.push('Your OpenCode subscription no longer covers this, so OpenCode is charging your balance. To stop that, turn off “Use balance” in the OpenCode Console.');
    if (bill) paidByBalance.current = bill.balance;
    // It may have been refused because a limit is used up, which the header should then show.
    if ('ok' in r && !r.ok) goAfterSpend();
    return r;
  };
  const loadProviders = useCallback((model: string, signal: AbortSignal) => requestModelProviders(settings.baseUrl, model, signal, apiKey), [settings.baseUrl, apiKey]);
  const { request: scrollReading, resume: followLatest, open: showEnd, handlers: scrollHandlers } = useReadingScroll(scrollerRef, presentation.autoScroll, reduced);

  useEffect(() => {
    if (!open) return;
    const at = open.epoch;
    setMediaSink({
      put: (file) => store().putMedia(at, file).then((r) => (r.ok ? { ok: true as const, id: r.value } : { ok: false as const, reason: r.message })),
      url: (id) => store().mediaUrl(id),
    });
    return () => setMediaSink(closedSink);
  }, [open?.epoch]);
  useEffect(() => {
    if (!open) setMediaSink(closedSink);
  }, [open]);
  // Everything derived from a story is forgotten when it locks or another one opens.
  useEffect(() => {
    setInHome(false);
    abortRef.current?.abort();
    impersonateSeqRef.current++;
    impersonateAbortRef.current?.abort();
    impersonateAbortRef.current = null;
    setImpersonate(CLOSED_IMPERSONATE);
    setFateArmed(false);
    heldFate.current = undefined;
    packagingRef.current?.abort();
    packagingRef.current = null;
    sheetAbortRef.current?.abort();
    sheetAbortRef.current = null;
    sheetPromiseRef.current = null;
    setSheetUpdating(null);
    setWaitingForSheetUpdate(false);
    setBuildFromStoryPreview(null);
    setMaintenance(null);
    setRewriteDraft(null);
    setPackaging(null);
    composerRef.current?.resetForStory(open ? drafts.read(open.story.id) : '');
    setSheetDestination(undefined);
    setPendingReply(null);
    setPartialReply(null);
    setRevealing(null);
    setLastSent(null);
    setLastBackground(null);
    setError(null);
    setPanel((p) => (p === 'stories' || p === 'settings' || p === 'studio' ? p : null));
    setStale(null);
    setStaleDismissedKey(null);
    setKeepMine(false);
    setRunsOpen(false);
    setPkg(null);
    setKeptAs(null);
    prevBodies.current.clear();
    setSession(emptySession());
    toast.dismiss(undoNotice.current);
  }, [open?.epoch, open?.story.id, runId]);
  // A protected story leaves none of its text behind when it locks.
  const protectedId = snap.open?.id;
  useEffect(() => (protectedId ? () => drafts.forget(protectedId) : undefined), [protectedId]);
  useEffect(() => {
    if (localSnap.ready) drafts.keepOnly(localSnap.stories.map((s) => s.id));
  }, [localSnap.ready, localSnap.stories]);
  useEffect(() => {
    setOptimizeUploads(presentation.optimizeImages);
  }, [presentation.optimizeImages]);
  useEffect(() => {
    if (!open) { setSceneMode(false); setPeekingScene(false); }
  }, [open]);
  useEffect(() => {
    if (!peekingScene) return;
    const stop = () => setPeekingScene(false);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
    };
  }, [peekingScene]);
  useEffect(() => {
    if (!busy || !presentation.clearStageOnGenerate) return;
    requestAnimationFrame(() => {
      const el = scrollerRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'instant' : 'smooth' });
    });
  }, [busy, presentation.clearStageOnGenerate, reduced]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (sceneMode || !el || sceneScroll.current === null) return;
    el.scrollTop = sceneScroll.current;
    sceneScroll.current = null;
  }, [sceneMode]);
  useEffect(() => {
    if (!sceneMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSceneMode(false);
    };
    const onResize = () => {
      if (window.innerWidth >= 900 && !theaterMode) setSceneMode(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [sceneMode, theaterMode]);
  useBack(sceneMode, () => setSceneMode(false), { state: { sceneView: true } });
  // A phone that goes to sleep drops the connection, and with it the reply.
  useEffect(() => (busy ? keepAwake(window) : undefined), [busy]);
  useEffect(() => saveSettings(localStorage, settings), [settings]);
  useEffect(() => {
    document.documentElement.dataset.motion = settings.motion;
  }, [settings.motion]);
  useEffect(() => {
    scrollReading();
  }, [story.turns.length, busy, presentation.fontSize, scrollReading]);
  useEffect(() => {
    const reader = scrollerRef.current;
    if (!reader) return;
    // The folio and the on-screen keyboard reflow the last turn without changing its text.
    // The regular follow request respects a reader who has scrolled back.
    const observer = new ResizeObserver(scrollReading);
    observer.observe(reader);
    return () => observer.disconnect();
  }, [inHome, open?.epoch, story.id, scrollReading]);
  useLayoutEffect(() => {
    setRevealing(null);
    showEnd();
  }, [story.id, runId, showEnd]);
  useEffect(() => {
    if (!presentation.reveal || reduced) setRevealing(null);
  }, [presentation.reveal, reduced]);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setSystemReduced(query.matches);
    query.addEventListener('change', change);
    const resize = () => {
      setViewportW(window.innerWidth);
      if (!window.visualViewport || window.visualViewport.scale === 1) {
        document.documentElement.style.setProperty('--app-height', `${window.visualViewport?.height ?? window.innerHeight}px`);
        // Rotation can clamp scrollTop and fire scroll before ResizeObserver. Keep that
        // layout change from looking like a deliberate scroll back through the story.
        scrollReading();
      }
    };
    resize();
    window.visualViewport?.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    return () => {
      query.removeEventListener('change', change);
      window.visualViewport?.removeEventListener('resize', resize);
      window.removeEventListener('resize', resize);
    };
  }, [scrollReading]);

  const setSettings = useCallback((nextOrFn: Settings | ((prev: Settings) => Settings)) => {
    setSettingsState((prev) => {
      const s = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn;
      const keys = changedKeys(prev, s).filter((k) => k !== 'apiKey');
      if (keys.length && labRef.current.open) labCtl.note(actionEvent('settings', { changed: Object.fromEntries(keys.map((k) => [k, (s as unknown as Record<string, unknown>)[k]])) }));
      return s;
    });
  }, []);
  // Counts story changes made by this app, so a generation can tell whether its base is still current.
  const revRef = useRef(0);
  const updateStory = useCallback((f: (s: Story) => Story) => {
    const cur = openNow();
    if (!cur) return;
    // The reply being written was started from this version of the story and could not be saved over another one.
    if (busyRef.current && !waitingForSheetRef.current) { heldEdits.current.push({ at: cur.epoch, edit: f }); return; }
    if (store().update(cur.epoch, { ...f(cur.story), updatedAt: Date.now() }).ok) revRef.current++;
  }, []);
  /** Applies what waited, right after the code that saves the reply (or gives up on it) has run. */
  const releaseEdits = () => queueMicrotask(() => {
    for (const { at, edit } of heldEdits.current.splice(0)) if (openNow()?.epoch === at) updateStory(edit);
  });
  // A newer saved policy replaces the open story's copy as soon as it can be read. Never during a reply.
  const policyAt = useSyncExternalStore(policyPreset.subscribe, policyVersion);
  const policyReadable = useSyncExternalStore(policyPreset.subscribe, policyReady);
  const heldPolicyAt = open?.story.app_global_policy?.updatedAt;
  useEffect(() => {
    if (busy || !policyReadable || heldPolicyAt === undefined || policyAt === null || policyAt <= heldPolicyAt) return;
    let live = true;
    void currentPolicy().then((p) => {
      if (live && !busyRef.current && p && p.updatedAt > heldPolicyAt) updateStory((s) => (s.app_global_policy ? attachPolicy(s, p) : s));
    });
    return () => { live = false; };
  }, [busy, epoch, heldPolicyAt, policyAt, policyReadable, masterSnap.unlocked, updateStory]);
  const replaceStory = (next: Story) => {
    const cur = openNow();
    if (cur && store().update(cur.epoch, next).ok) revRef.current++;
  };

  const openSheets = (where?: SheetDestination) => {
    if (!(viewportW >= 1200 && !theaterMode)) setCharPanelOpen(false);
    setSheetDestination(where);
    setPanel('sheets');
  };
  const toggleCharPanel = () => {
    setCharPanelOpen((prev) => {
      const next = !prev;
      if (viewportW >= 1200 && !theaterMode) {
        try { localStorage.setItem('sillynexus.charpanel.v1', next ? 'open' : 'closed'); } catch { /* ignore */ }
      }
      return next;
    });
  };

  /** Runs the background Sheet AI over pending replies (or explicit turns / build-from-story). */
  const runSheetAiNow = useCallback(async (
    baseStory: Story,
    opts?: { force?: boolean; fromStory?: boolean },
  ): Promise<void> => {
    const at = epoch;
    if (sheetPromiseRef.current) {
      // The next update starts from what the running one saves. Side by side, both would count the same replies.
      return afterUpdate(() => sheetPromiseRef.current && { job: sheetPromiseRef.current, signal: sheetAbortRef.current?.signal }, async () => {
        const cur = openNow();
        if (!cur || cur.epoch !== at || cur.story.id !== baseStory.id) return;
        if (!opts?.fromStory && cur.story.sheets?.settings.updates !== 'manual' && !shouldAutoRunSheetAi(cur.story)) return;
        await runSheetAiRef.current(cur.story, opts);
      });
    }
    const st = baseStory.sheets;
    if (!st?.settings.enabled || st.settings.updates === 'direct') return;
    const total = baseStory.turns.length;
    if (!total) return;

    const plan = planPendingSheets(baseStory);
    const fromTurn = opts?.fromStory ? Math.max(0, total - 10) : plan.fromTurn;
    const toTurn = opts?.fromStory ? total : plan.toTurn;
    if (toTurn <= fromTurn) return;

    if (!opts?.force && !opts?.fromStory && plan.needsConfirm) {
      if (!window.confirm(`Update sheets from ${plan.waitingTurns} waiting replies? This starts with the oldest ${toTurn - fromTurn} replies.`)) return;
    }
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { toast.push(ep.reason, 'error'); return; }
    if (!keyReady(ep.url)) { toast.push(NO_KEY, 'error'); return; }
    const targetTurn = baseStory.turns[toTurn - 1]!;
    const targetSwipe = targetTurn.swipeIndex ?? 0;

    const ac = new AbortController();
    sheetAbortRef.current = ac;
    setSheetUpdating({ storyId: baseStory.id, turnId: targetTurn.id });
    const startedSheets = st.list.map((s) => ({ ...s, aliases: [...s.aliases] }));

    const job = (async () => {
      const originLab = labCtl.getSnapshot().open ? { storyId: labCtl.getSnapshot().open!.id, purpose: 'sheets' as const } : undefined;
      const outcome = await executeSheetUpdate(
        baseStory,
        fromTurn,
        toTurn,
        ep.url,
        {
          includeUsage: settings.includeUsage,
          fallbackModel: settingsOnConnection(settings).model,
          generate: (body, signal) => generateFor(baseStory, ep.url, body, signal, undefined, originLab),
          onSent: (label, body, response) => { if (stillOpen(at)) setLastBackground({ label, requests: [{ body, response, purpose: 'sheets' }] }); },
        },
        {
          signal: ac.signal,
          buildFromStory: opts?.fromStory,
          memoryText: opts?.fromStory ? buildMemoryText(baseStory) : undefined,
          currentSheets: () => openNow()?.story.sheets?.list ?? startedSheets,
        },
      );
      if (sheetAbortRef.current === ac) {
        sheetAbortRef.current = null;
        setSheetUpdating(null);
      }
      // F02: Wait for an active narration turn to commit, but NEVER stall when run() is explicitly waiting on us!
      while (busyRef.current && !waitingForSheetRef.current && stillOpen(at)) await new Promise((r) => setTimeout(r, 40));
      // F13: Count every dispatched Sheet AI request exactly once (never 2x on cancel, never 0x on timeout).
      const reqList = outcome.request.response ? [outcome.request] : [];
      const unknownFlight = !outcome.request.response && Boolean(outcome.inFlight);
      if (reqList.length || unknownFlight) {
        setSession((s) => sessionAdd(s, reqList, unknownFlight));
        if (stillOpen(at)) {
          updateStory((s) => applySpend(s, reqList, unknownFlight, 'sheets'));
        }
      }
      if (outcome.aborted || ac.signal.aborted) return;
      const cur = openNow();
      if (!cur || cur.epoch !== at || cur.story.id !== baseStory.id || cur.story.sheets?.settings.updates === 'direct') return;

      if (opts?.fromStory) {
        if (outcome.record.status === 'failed') {
          toast.push(outcome.record.error || 'Could not build sheets from the story.', 'error');
          return;
        }
        const proposed = outcome.record.proposed ?? outcome.record.sheets ?? cur.story.sheets?.list ?? [];
        setBuildFromStoryPreview({ sheets: proposed, changes: outcome.record.changes });
        return;
      }

      const latestTurnIdx = cur.story.turns.findIndex((t) => t.id === targetTurn.id);
      const latestTurn = latestTurnIdx >= 0 ? cur.story.turns[latestTurnIdx]! : null;
      if (!latestTurn || (latestTurn.swipeIndex ?? 0) !== targetSwipe) return;

      const curSt = cur.story.sheets ?? defaultStorySheets(true);
      const rec = outcome.record;
      const nextList = rec.status === 'updated' || rec.status === 'no_changes'
        ? mergeManualEdits(startedSheets, curSt.list, rec.sheets ?? curSt.list)
        : curSt.list;
      const markFirstRead = (list: TextSheet[]) => list.map((sh) => ({ ...sh, firstReadDone: true }));
      const finalList = rec.status === 'updated' || rec.status === 'no_changes' ? markFirstRead(nextList) : curSt.list;

      // PAN-11: Reconcile pending protagonist panel actions against the newly updated sheet.
      let nextPending = curSt.pendingActions;
      if (rec.status === 'updated' && curSt.pendingActions.length > 0) {
        const nextProtag = finalList.find((sh) => sh.isProtagonist) ?? finalList.find((sh) => cur.story.cast.find((c) => c.isPlayer)?.id === sh.castId);
        if (nextProtag) {
          const replayed = replayPanelActions(nextProtag.text, curSt.pendingActions);
          if (replayed.droppedNotices.length) {
            for (const msg of replayed.droppedNotices) toast.push(msg, 'error');
            nextPending = replayed.validActions;
          }
        }
      }

      // Keep the full sheet snapshot only on an active swipe entry (for swipe switching); never duplicate it on turn.sheetUpdate.
      // F03: Store baseSheets on review proposals for 3-way reconciliation on Apply, and NEVER log unapproved review changes to history.
      const baseMeta = rec.status === 'review' ? { baseSheets: startedSheets } : {};
      const swipeRecord = { ...rec, ...baseMeta, sheets: finalList };
      const lightRecord = { ...rec, ...baseMeta };
      delete lightRecord.sheets;
      updateStory((s) => {
        const baseSt = s.sheets ?? defaultStorySheets(true);
        const appliedLog = rec.status === 'updated'
          ? rec.changes.filter((c) => ['added', 'changed', 'removed', 'created', 'moved'].includes(c.result))
          : [];
        const nextTurns = s.turns.map((t) => {
          if (t.id !== targetTurn.id) return t;
          const swipes = t.swipes?.map((sw, idx) => (idx === targetSwipe ? { ...sw, sheetUpdate: swipeRecord } : sw));
          return { ...t, sheetUpdate: lightRecord, ...(swipes ? { swipes } : {}) };
        });
        pruneSnapshots(nextTurns);
        return {
          ...s,
          sheets: {
            ...baseSt,
            list: finalList,
            ...(rec.status === 'failed' || rec.status === 'review' ? {} : sheetsReadTo(baseStory, s, toTurn)),
            history: appliedLog.length ? [...baseSt.history, ...appliedLog] : baseSt.history,
            pendingActions: nextPending,
            manualFixes: rec.status === 'failed' || rec.status === 'review' ? baseSt.manualFixes : [],
          },
          turns: nextTurns,
        };
      });
    })();
    sheetPromiseRef.current = job;
    try { await job; } finally {
      if (sheetPromiseRef.current === job) sheetPromiseRef.current = null;
    }
  }, [settings, apiKey, epoch, toast, updateStory]);

  const undoSheetChanges = useCallback((turnId: string, changeIds: string[]) => {
    const cur = openNow();
    const st = cur?.story.sheets;
    if (!cur || !st) { toast.push('The sheets are no longer available.', 'error'); return; }

    // Reverse dependent changes in order, but save and notify only once for the whole reply.
    let { list, history } = st;
    const undone = new Set<string>();
    const errors = new Set<string>();
    for (const id of [...changeIds].reverse()) {
      const result = undoSheetChange(list, history, id);
      if (!result.ok) { errors.add(result.reason); continue; }
      list = result.sheets;
      history = result.history;
      undone.add(id);
    }
    if (!undone.size) { toast.push([...errors].join(' '), 'error'); return; }

    const mark = (record: SheetUpdateRecord): SheetUpdateRecord => ({
      ...record,
      changes: record.changes.map((c) => undone.has(c.id) ? { ...c, undone: true } : c),
      ...(record.sheets && cur.story.turns.at(-1)?.id === turnId ? { sheets: list } : {}),
    });
    const turns = cur.story.turns.map((t) => {
      if (t.id !== turnId) return t;
      const swipes = t.swipes?.map((sw, i) => i === (t.swipeIndex ?? 0) && sw.sheetUpdate
        ? { ...sw, sheetUpdate: mark(sw.sheetUpdate) } : sw);
      return { ...t, swipes, ...(t.sheetUpdate ? { sheetUpdate: mark(t.sheetUpdate) } : {}) };
    });
    const saved = store().update(cur.epoch, { ...cur.story, turns, sheets: { ...st, list, history }, updatedAt: Date.now() });
    if (!saved.ok) { toast.push(saved.message, 'error'); return; }
    revRef.current++;
    if (errors.size) toast.push(`${undone.size} of ${changeIds.length} sheet changes undone. ${[...errors].join(' ')}`, 'error');
    else toast.push(undone.size === 1 ? 'Sheet change undone.' : `${undone.size} sheet changes undone.`, 'ok');
  }, [toast.push]);

  const cancelSheetUpdate = useCallback(() => {
    sheetAbortRef.current?.abort();
    setSheetUpdating(null);
  }, []);

  // Every turn gets the same functions for as long as the story is open. A new one each time would draw them all again on every word that arrives.
  const runSheetAiRef = useRef(runSheetAiNow);
  runSheetAiRef.current = runSheetAiNow;
  const runSheetUpdateForOpen = useCallback(() => {
    const cur = openNow()?.story;
    if (cur) void runSheetAiRef.current(cur);
  }, []);

  const checkMaintenance = (base: Story) => {
    const cur = openNow();
    if (!cur || cur.epoch !== epoch || cur.story !== base) throw new Error('The story changed or was locked. Close this dialog and review again.');
    if (busyRef.current || sheetPromiseRef.current || packagingRef.current || buildFromStoryPreview) {
      throw new Error('Finish any pending story or sheet work before making changes.');
    }
  };

  const runReconciliation = async (signal: AbortSignal, onProgress: (page: number, total: number) => void) => {
    checkMaintenance(story);
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) throw new Error(ep.reason);
    if (!keyReady(ep.url)) throw new Error(NO_KEY);
    const started = Date.now();
    const requests: RunRequest[] = [];
    const lab = labOpen ? { storyId: story.id, purpose: 'sheets' as const } : undefined;
    const result = await reconcileSheets(story, ep.url, {
      signal, onProgress, onRequest: req => requests.push(req),
      includeUsage: settings.includeUsage, fallbackModel: settingsOnConnection(settings).model,
      generate: (body, abort) => generateFor(story, ep.url, body, abort, undefined, lab),
    });
    const cur = openNow();
    if (!cur || cur.epoch !== epoch || cur.story.id !== story.id) throw new Error('The story was closed. No corrections applied.');
    if (requests.length) {
      const label = 'Reconcile sheets';
      const cfg = telemetryOf(story);
      const entry = cfg.level === 'off' ? null : buildTelemetryEntry({
        label, kind: 'sheets', level: cfg.level, requests, wallMs: Date.now() - started, prefixHash: null, firstDiff: null,
      });
      setLastBackground({ label, requests });
      setSession(s => sessionAdd(s, requests));
      updateStory(s => {
        const next = applySpend(s, requests);
        return entry ? appendTelemetryEntry(next, entry) : next;
      });
      if (entry && cfg.persistToDisk && reachable) void api.postStoryTelemetry(story.id, entry);
    }
    if (!result.ok) throw new Error(result.error);
    if (cur.story !== story) throw new Error('The story changed during reconciliation. Run it again to review the latest version.');
    return { preview: result.preview, base: openNow()!.story };
  };

  const saveReconciliation = (base: Story, preview: SheetReconciliation) => {
    checkMaintenance(base);
    const saved = store().update(epoch, applyReconciliation(base, preview));
    if (!saved.ok) throw new Error(saved.message);
    revRef.current++;
    setMaintenance(null);
    toast.push('Sheets reconciled. See Changes to undo a correction.', 'ok');
  };

  const saveStoryUpdate = async (base: Story, incoming: Story, media: MediaExport[], keep: ReadonlySet<UpdateGroup>) => {
    checkMaintenance(base);
    const target = store();
    const staged = new Map<string, string>();
    let applied = false;
    try {
      const images = new Map(media.map(m => [m.id, m]));
      for (const id of storyMedia(incoming)) {
        checkMaintenance(base);
        const m = images.get(id);
        const bytes = m && fromBase64(m.data);
        if (!m || !bytes) throw new Error('An image is missing or unreadable. Choose a complete story package.');
        const saved = await target.putMedia(epoch, new Blob([new Uint8Array(bytes)], { type: m.type }));
        if (!saved.ok) throw new Error(saved.message);
        staged.set(id, saved.value);
      }
      checkMaintenance(base);
      const next = planStoryUpdate(base, remapStoryMediaIds(incoming, staged), keep).story;
      const result = target.update(epoch, next);
      if (!result.ok) throw new Error(result.message);
      applied = true;
      revRef.current++;
      prevBodies.current.delete(base.id);
      setLastSent(null);
      setLastBackground(null);
      setRewriteDraft(null);
      const saved = await target.flush();
      if (!saved.ok) throw new Error(`Applied in memory but not saved. Use Retry save: ${saved.message}`);
      if (openNow()?.epoch === epoch && openNow()?.story.id === base.id) {
        const released = target.releaseMedia(epoch, [...collectMediaRefs(base), ...staged.values()]);
        if (!released.ok) toast.push(released.message, 'error');
        toast.push('Story updated. Your playthrough was kept.', 'ok');
      }
    } finally {
      if (!applied && staged.size) {
        const released = target.releaseMedia(epoch, staged.values());
        if (!released.ok) toast.push(released.message, 'error');
      }
    }
  };

  const applyReviewSheets = useCallback((turnId: string) => {
    updateStory((s) => {
      const st = s.sheets;
      if (!st) return s;
      const turnIdx = s.turns.findIndex((t) => t.id === turnId);
      const turn = turnIdx >= 0 ? s.turns[turnIdx] : null;
      const swIdx = turn?.swipeIndex ?? 0;
      const rec = turn?.swipes?.[swIdx]?.sheetUpdate ?? turn?.sheetUpdate;
      const proposed = rec?.proposed ?? rec?.sheets;
      if (!rec || rec.status !== 'review' || !proposed) return s;
      // F03: Reconcile 3-way against any manual edits made while the review banner was open.
      const reconciled = rec.baseSheets ? mergeManualEdits(rec.baseSheets, st.list, proposed) : proposed;
      const nextRec: SheetUpdateRecord = { ...rec, status: 'updated', sheets: reconciled };
      delete nextRec.baseSheets;
      delete nextRec.proposed;
      const lightRec: SheetUpdateRecord = { ...nextRec };
      delete lightRec.sheets;
      const appliedLog = rec.changes.filter((c) => ['added', 'changed', 'removed', 'created', 'moved'].includes(c.result));
      return {
        ...s,
        sheets: { ...st, list: reconciled, readToTurn: Math.max(st.readToTurn, turnIdx + 1), history: [...st.history, ...appliedLog] },
        turns: s.turns.map((t) => {
          if (t.id !== turnId) return t;
          const swipes = t.swipes?.map((sw, idx) => (idx === swIdx ? { ...sw, sheetUpdate: nextRec } : sw));
          return { ...t, sheetUpdate: lightRec, ...(swipes ? { swipes } : {}) };
        }),
      };
    });
    toast.push('Sheet changes applied.', 'ok');
  }, [toast.push, updateStory]);

  const discardReviewSheets = useCallback((turnId: string) => {
    updateStory((s) => {
      const st = s.sheets;
      if (!st) return s;
      const turnIdx = s.turns.findIndex((t) => t.id === turnId);
      const turn = turnIdx >= 0 ? s.turns[turnIdx] : null;
      const swIdx = turn?.swipeIndex ?? 0;
      const rec = turn?.swipes?.[swIdx]?.sheetUpdate ?? turn?.sheetUpdate;
      if (!rec || rec.status !== 'review') return s;
      const nextRec = { ...rec, status: 'no_changes' as const, changes: [], sheets: st.list };
      const lightRec = { ...rec, status: 'no_changes' as const, changes: [] };
      delete lightRec.sheets;
      return {
        ...s,
        sheets: { ...st, readToTurn: Math.max(st.readToTurn, turnIdx + 1) },
        turns: s.turns.map((t) => {
          if (t.id !== turnId) return t;
          const swipes = t.swipes?.map((sw, idx) => (idx === swIdx ? { ...sw, sheetUpdate: nextRec } : sw));
          return { ...t, sheetUpdate: lightRec, ...(swipes ? { swipes } : {}) };
        }),
      };
    });
    toast.push('Proposed sheet changes discarded.', 'ok');
  }, [toast.push, updateStory]);

  const chooseOpening = (id: string) => {
    if (busyRef.current) return;
    const result = openingTurn(story, id);
    if (typeof result === 'string') { toast.push(result, 'error'); return; }
    replaceStory(result.story);
    requestAnimationFrame(() => scrollerRef.current?.querySelector<HTMLElement>('.turn')?.focus({ preventScroll: true }));
  };

  const offerOrphanCleanup = (candidates: string[]) => {
    if (!open || !candidates.length) return;
    const r = store().releaseMedia(open.epoch, candidates);
    if (r.ok && r.value > 0) setStatus(`Deleted ${r.value} unused image${r.value === 1 ? '' : 's'}.`);
  };

  const labTurnRef = useRef<string | undefined>(undefined);
  /** Writes one finished generation into the lab log: the rounds, then the commit or the failure. */
  const logRun = (turnId: string, res: RunResult, started: number, committed: boolean) => {
    if (!labRef.current.open) return;
    labNote(...roundEvents(turnId, res.requests));
    if (res.ok) labNote(committed ? commitEvent(res.turn, Date.now() - started, null) : errorEvent(turnId, 'The reply was not applied because the story changed or was locked.'));
    else labNote(res.aborted ? actionEvent('stopped', { turnId }) : errorEvent(turnId, res.message, res.detail));
  };
  const transportFor = (about: Story): { transport: Transport; settings: Settings } | { error: string } => {
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) return { error: ep.reason };
    if (!keyReady(ep.url)) return { error: NO_KEY };
    return { transport: (body, signal, onDelta) => generateFor(about, ep.url, body, signal ?? new AbortController().signal, onDelta, labRef.current.open ? { storyId: labRef.current.open.id, turnId: labTurnRef.current } : undefined), settings };
  };
  const reportPhase: NonNullable<RunOptions['onRequest']> = (_body, _round, purpose) => setStatus(purpose === 'media'
    ? 'Narration received. Choosing visuals…'
    : purpose === 'sheets' ? 'Sheet AI is checking the narrator’s changes…' : 'The narrator is writing…');

  const previewReply = (base: Story, kind: Turn['kind'], input: string | null, index = base.turns.length, extend = false) => {
    const original = base.turns[index];
    const id = original?.id ?? newId('t');
    const key = newId('stream');
    const turn: Turn = { ...authoredOpening('', Date.now()), id, kind, input: kind === 'action' ? input ?? '' : '', source: 'api', model: narrationModel(base, settings) };
    const before = extend ? visibleNarration(original?.narration ?? '').trimEnd() : '';
    turn.narration = before;
    arrivedRef.current = null;
    setPartialReply(null);
    setPendingReply({ index, turn, storyId: base.id, key, streaming: true });
    setRevealing(presentation.reveal && !reduced ? { id, from: before.length, key } : null);
    followLatest();
    const onProgress: NonNullable<RunOptions['onProgress']> = (progress) => {
      arrivedRef.current = progress.complete ? null : {
        text: progress.content, reasoning: progress.reasoning,
        staged: !!progress.activity?.staged.some((r) => r.ok && !r.tool.startsWith('read_')),
      };
      setPendingReply((current) => current?.key === key ? {
        ...current, streaming: !progress.complete, round: progress.round, activity: progress.activity,
        turn: {
          ...current.turn,
          narration: extend ? continuedText(before, progress.content) : progress.content,
          reasoning: [extend ? original?.reasoning : '', progress.reasoning].filter(Boolean).join('\n\n') || null,
        },
      } : current);
    };
    return { turnId: id, onProgress };
  };
  const discardPreview = () => { setPendingReply(null); setRevealing(null); };
  /** Leaves what arrived of a reply that did not finish on the page, to keep or discard. False when there was nothing to read yet. */
  const offerPartial = (at: number, base: Story, finish: Finish, onSaved: (turn: Turn) => void, later = 0): boolean => {
    const got = arrivedRef.current;
    arrivedRef.current = null;
    const text = keepableText(got?.text ?? '');
    if (!got || !text || !stillOpen(at)) return false;
    setPartialReply({ ...got, text, later, finish, onSaved, storyId: base.id, runId: activePlaythrough(base).id, turns: base.turns.length, lastId: base.turns.at(-1)?.id });
    return true;
  };
  /** Applies a finished generation only if the same story is still open and nothing changed it meanwhile. */
  const commitGeneration = (base: Story, next: Story, at: number, rev: number) => {
    const cur = openNow();
    const current = !!cur && cur.epoch === at && cur.story.id === base.id && (cur.story === base || revRef.current === rev);
    if (!current || !store().update(at, next).ok) {
      discardPreview();
      setError('The story changed or was locked while the reply was being generated. The new reply was not applied, so the current story is preserved. The provider may still bill this request.');
      setStatus('Generation was not applied because the story changed.');
      return false;
    }
    revRef.current++;
    return true;
  };
  const stillOpen = (at: number) => openNow()?.epoch === at;
  /** Spend that never reached a committed story (failure, stop, refused commit) goes to the open story's ledger once. */
  const recordSpendOutside = (at: number, requests: SpendRequest[], inFlight = false, kind?: SpendKind) => {
    if ((!requests.length && !inFlight) || !stillOpen(at)) return;
    setSession((s) => sessionAdd(s, requests, inFlight));
    if (reloadingRef.current) return;
    updateStory((s) => applySpend(s, requests, inFlight, kind));
  };
  /** Commits a successful generation with its spend and optional telemetry log folded into the same write. */
  const commitWithSpend = (
    base: Story,
    res: { story: Story; turn?: Turn; requests: RunRequest[] },
    at: number,
    rev: number,
    tel?: { label: string; kind: string; input: string | null; started: number },
  ) => {
    let next = applySpend(res.story, res.requests);
    let telEntry: ReturnType<typeof buildTelemetryEntry> | null = null;
    const cfg = telemetryOf(base);
    if (tel && cfg.level !== 'off' && res.requests.length) {
      telEntry = buildTelemetryEntry({
        label: tel.label,
        kind: tel.kind,
        level: cfg.level,
        turnId: res.turn?.id,
        input: tel.input,
        narration: res.turn?.narration,
        requests: res.requests,
        wallMs: Date.now() - tel.started,
        prefixHash: res.turn?.prefixHash ?? null,
        firstDiff: res.turn?.firstDiff ?? null,
        policy: base.app_global_policy?.text,
      });
      next = appendTelemetryEntry(next, telEntry);
    }
    if (commitGeneration(base, next, at, rev)) {
      setSession((s) => sessionAdd(s, res.requests));
      if (telEntry && cfg.persistToDisk && reachable) void api.postStoryTelemetry(base.id, telEntry);
      return true;
    }
    recordSpendOutside(at, res.requests);
    return false;
  };
  /** Records a failed or stopped exchange into the per-story telemetry log when enabled. */
  const recordTelemetryFailure = (base: Story, at: number, label: string, kind: string, input: string | null, requests: RunRequest[], started: number) => {
    const cfg = telemetryOf(base);
    if (cfg.level === 'off' || !requests.length || !stillOpen(at)) return;
    const entry = buildTelemetryEntry({
      label: `${label} (failed)`,
      kind,
      level: cfg.level,
      input,
      requests,
      wallMs: Date.now() - started,
      prefixHash: null,
      firstDiff: null,
      policy: base.app_global_policy?.text,
    });
    updateStory((s) => appendTelemetryEntry(s, entry));
    if (cfg.persistToDisk && reachable) void api.postStoryTelemetry(base.id, entry);
  };

  const cancelImpersonate = useCallback(() => {
    impersonateSeqRef.current++;
    impersonateAbortRef.current?.abort();
    impersonateAbortRef.current = null;
    setImpersonate(CLOSED_IMPERSONATE);
  }, []);

  /** Generates 3 editable protagonist action suggestions or scene pivots into the floating Impersonate mini menu. */
  const startImpersonate = async (mode: ImpersonateMode = 'protagonist') => {
    if (busyRef.current || !story.turns.length) return;
    const t = transportFor(story);
    if ('error' in t) { setError(t.error); return; }
    impersonateAbortRef.current?.abort();
    const runToken = ++impersonateSeqRef.current;
    const at = epoch;
    const base = story;
    const baseSig = turnSignature(base);
    const ac = new AbortController();
    impersonateAbortRef.current = ac;
    setError(null);
    setImpersonate({ open: true, mode, loading: true, phase: 'thinking', options: [], error: null, costUsd: null });
    setStatus(mode === 'pivots' ? 'Scene pivots: thinking of 3 directions…' : 'Impersonate: thinking of 3 options…');
    const started = Date.now();
    let res: Awaited<ReturnType<typeof runImpersonate>>;
    try {
      res = await runImpersonate(base, t.settings, t.transport, {
        signal: ac.signal,
        mode,
        onProgress: (p) => {
          if (impersonateSeqRef.current !== runToken) return;
          setImpersonate((cur) => (cur.open ? { ...cur, phase: p.phase, options: p.options } : cur));
        },
      });
    } catch (e) {
      if (impersonateAbortRef.current === ac) impersonateAbortRef.current = null;
      if (impersonateSeqRef.current !== runToken) return;
      const msg = e instanceof Error ? e.message : String(e);
      setImpersonate({ open: true, mode, loading: false, phase: null, options: [], error: `Impersonate failed unexpectedly — ${msg}`, costUsd: null });
      setStatus('Impersonate failed.');
      return;
    }
    if (impersonateAbortRef.current === ac) impersonateAbortRef.current = null;

    if (!res.ok) {
      if (res.aborted) {
        recordSpendOutside(at, res.requests, res.inFlight, 'narration');
        if (impersonateSeqRef.current === runToken) {
          setImpersonate(CLOSED_IMPERSONATE);
          setStatus('Impersonate stopped.');
        }
        return;
      }
      if (res.requests.length && stillOpen(at)) {
        const tagged = res.requests.map((r) => ({ ...r, purpose: 'impersonate' as const }));
        setLastSent({ label: mode === 'pivots' ? 'Scene pivots' : 'Impersonate', requests: withoutPolicy(tagged, base.app_global_policy?.text) });
        recordSpendOutside(at, res.requests, false, 'narration');
        recordTelemetryFailure(base, at, mode === 'pivots' ? 'Scene pivots' : 'Impersonate', 'impersonate', base.prompts.impersonate, tagged, started);
      }
      if (impersonateSeqRef.current !== runToken) return;
      setImpersonate({ open: true, mode, loading: false, phase: null, options: [], error: res.message, costUsd: null });
      setStatus('Impersonate failed.');
      return;
    }

    const reqs: RunRequest[] = [{ ...res.request, purpose: 'impersonate' }];
    if (stillOpen(at)) {
      setLastSent({ label: mode === 'pivots' ? 'Scene pivots' : 'Impersonate', requests: withoutPolicy(reqs, base.app_global_policy?.text) });
      recordSpendOutside(at, reqs, false, 'narration');
      const cfg = telemetryOf(base);
      if (cfg.level !== 'off') {
        const entry = buildTelemetryEntry({
          label: mode === 'pivots' ? 'Scene pivots' : 'Impersonate',
          kind: 'impersonate',
          level: cfg.level,
          input: base.prompts.impersonate,
          narration: res.raw,
          requests: reqs,
          wallMs: Date.now() - started,
          prefixHash: prefixHash(res.body),
          firstDiff: null,
          policy: base.app_global_policy?.text,
        });
        updateStory((s) => appendTelemetryEntry(s, entry));
        if (cfg.persistToDisk && reachable) void api.postStoryTelemetry(base.id, entry);
      }
    }

    if (impersonateSeqRef.current !== runToken) return;
    const cur = openNow();
    if (!cur || cur.epoch !== at || cur.story.id !== base.id || turnSignature(cur.story) !== baseSig) {
      setImpersonate(CLOSED_IMPERSONATE);
      return;
    }
    setImpersonate({ open: true, mode, loading: false, phase: null, options: res.options, error: null, costUsd: res.costUsd });
    setStatus(`${mode === 'pivots' ? 'Scene pivots' : 'Impersonate'} ready: ${res.options.length} ${res.options.length === 1 ? 'option' : 'options'}.`);
  };

  /** Runs a turn on `base` (defaults to the current story). The story only changes if the turn completes. */
  const run = async (input: string | null, base: Story = story, label: 'Turn' | 'Opening' | 'OOC' | 'Continue' = 'Turn', submittedDraft = input) => {
    const advance = label === 'Continue';
    if (busyRef.current || (advance && !base.turns.length)) return;
    cancelImpersonate();
    const at = epoch;
    const t = transportFor(base);
    if ('error' in t) return setError(t.error);

    // Acquire busy lock BEFORE waiting on Sheet AI so rapid double-submits can never start two concurrent turns.
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    let res: RunResult;
    let finish: Finish;
    let preview: ReturnType<typeof previewReply> | null = null;
    let started = Date.now();
    let rev = revRef.current;
    const kind = advance ? 'continue' : input === null ? 'opening' : 'action';
    /** What the player sent is used up once its turn is saved. */
    const onSaved = (turn: Turn) => {
      if (turn.fateRoll) {
        heldFate.current = undefined;
        setFateArmed(false);
      }
      if (submittedDraft !== null) composerRef.current?.clearIfMatches(submittedDraft);
    };
    try {
      // ACT-3 & F02: Wait up to 8s (or until "Send now" or Stop) while allowing Sheet AI to commit immediately without deadlock.
      if (sheetPromiseRef.current) {
        waitingForSheetRef.current = true;
        setWaitingForSheetUpdate(true);
        setStatus('Finishing the sheet update…');
        const wait = waitUpTo(sheetPromiseRef.current, 8000, ac.signal);
        sheetSkipWaitRef.current = wait.skip;
        await wait.done;
        waitingForSheetRef.current = false;
        sheetSkipWaitRef.current = null;
        setWaitingForSheetUpdate(false);
        if (ac.signal.aborted) { setStatus('Stopped. Nothing was sent.'); return; }
        const refreshed = openNow();
        if (!refreshed || refreshed.epoch !== at) return;
        base = refreshed.story;
      }

      rev = revRef.current;
      const fate = kind === 'action' && label !== 'OOC' && fateArmed ? heldFate.current ?? rollFate() : undefined;
      heldFate.current = fate ?? heldFate.current;
      preview = previewReply(base, kind, input);
      const { turnId } = preview;
      started = Date.now();
      labTurnRef.current = turnId;
      labNote(turnStartEvent(turnId, kind === 'action' ? (label === 'OOC' ? 'ooc' : 'new') : kind, advance ? continueRequest(base) : input));
      setStatus(fate ? `Fate d20: ${fate.roll} (${fate.label}) · waiting for the narrator…` : 'Waiting for the narrator…');
      const prevBody = prevBodies.current.get(base.id) ?? null;
      finish = (from, transport, live) => {
        const options: RunOptions = { baseUrl: t.settings.baseUrl, prevBody, turnId, advance, fateRoll: fate, ...live };
        if (input === null || label === 'OOC') return runTurn(from, t.settings, input, transport, options);
        // PAN-8..17: Pending protagonist panel actions go on a working copy of the sheets; they are only saved with the reply.
        return withPanelChanges(from, (now, panel) => runTurn(now, t.settings, input, transport, { ...options, ...panel }));
      };
      res = await finish(base, t.transport, { ...preview, signal: ac.signal, onRequest: reportPhase });
    } catch (e) {
      if (preview) labNote(errorEvent(preview.turnId, `Unexpected failure: ${e instanceof Error ? e.message : String(e)}`));
      setError(`The turn failed unexpectedly — ${e instanceof Error ? e.message : String(e)}`);
      setStatus('The turn failed. Nothing was added to the story.');
      discardPreview();
      return;
    } finally {
      waitingForSheetRef.current = false;
      busyRef.current = false;
      abortRef.current = null;
      sheetSkipWaitRef.current = null;
      setWaitingForSheetUpdate(false);
      setBusy(false);
      releaseEdits();
    }
    if (!res.ok) logRun(preview.turnId, res, started, false);
    const offered = !res.ok && offerPartial(at, base, finish, onSaved);
    if (!res.ok && res.aborted) {
      discardPreview();
      recordSpendOutside(at, res.requests, res.inFlight);
      setStatus(`Stopped. ${offered ? KEEP_OR_DISCARD : 'Nothing was added to the story.'} The provider may still bill the request.`);
      return;
    }
    if (res.requests.length && stillOpen(at)) setLastSent({ label, requests: withoutPolicy(res.requests, base.app_global_policy?.text) });
    if (!res.ok) {
      discardPreview();
      recordSpendOutside(at, res.requests);
      recordTelemetryFailure(base, at, label, kind, advance ? continueRequest(base) : input, res.requests, started);
      setError(turnErrorText(res, offered));
      setStatus(`The turn failed. ${offered ? KEEP_OR_DISCARD : 'Nothing was added to the story.'}`);
      return;
    }
    const okRun = commitWithSpend(base, res, at, rev, { label, kind, input: advance ? res.turn.input : input, started });
    logRun(preview.turnId, res, started, okRun);
    if (!okRun) return;
    onSaved(res.turn);
    prevBodies.current.set(base.id, res.lastBody);
    setPendingReply(null);
    if (res.turn.media?.status === 'error') toast.push(res.turn.media.message, 'error');
    setStatus('The narrator replied.');
    // Auto-run Sheet AI in the background after narration finishes (ACT-1..4).
    const afterCommit = openNow()?.story;
    if (afterCommit && afterCommit.id === base.id && shouldAutoRunSheetAi(afterCommit)) {
      void runSheetAiNow(afterCommit);
    }
  };

  /** Shared runner for operations on an existing reply. `guidance` is what the player typed for it. */
  const runAction = async (label: 'Retry' | 'Retry+' | 'Extend', call: (from: Story, t: Transport, s: Settings, options: RunOptions) => Promise<RunResult>, targetIndex: number, guidance = ''): Promise<boolean> => {
    if (busyRef.current) return false;
    cancelImpersonate();
    const base = story;
    const selected = base.turns[targetIndex];
    if (!selected || (label === 'Extend' && (targetIndex !== base.turns.length - 1 || targetIndex < liveFrom(base)))) {
      toast.push(`${label} is not available for this turn.`, 'error');
      return false;
    }
    const at = epoch;
    const rev = revRef.current;
    const t = transportFor(base);
    if ('error' in t) { toast.push(t.error, 'error'); setError(t.error); return false; }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const preview = previewReply(base, selected.kind, selected.input, targetIndex, label === 'Extend');
    const started = Date.now();
    labTurnRef.current = preview.turnId;
    labNote(turnStartEvent(preview.turnId, label === 'Extend' ? 'extend' : label === 'Retry+' ? 'retry+' : 'retry', selected.input));
    setStatus(`${label}: waiting for the narrator…`);
    const ac = new AbortController();
    abortRef.current = ac;
    const prevBody = prevBodies.current.get(base.id) ?? null;
    const finish: Finish = (from, transport, live) => call(from, transport, t.settings, { turnId: preview.turnId, prevBody, ...live });
    let res: RunResult;
    try {
      res = await finish(base, t.transport, { ...preview, signal: ac.signal, onRequest: reportPhase });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      labNote(errorEvent(preview.turnId, `${label} failed unexpectedly: ${msg}`));
      toast.push(`${label} failed — ${msg}`, 'error');
      setStatus(`${label} failed. Nothing changed.`);
      discardPreview();
      return false;
    } finally {
      busyRef.current = false;
      abortRef.current = null;
      setBusy(false);
      releaseEdits();
    }
    if (!res.ok) logRun(preview.turnId, res, started, false);
    const offered = !res.ok && offerPartial(at, base, finish, () => { if (guidance) composerRef.current?.clearIfMatches(guidance); }, label === 'Extend' ? 0 : base.turns.length - targetIndex - 1);
    if (!res.ok && res.aborted) { discardPreview(); recordSpendOutside(at, res.requests, res.inFlight); setStatus(`Stopped. ${offered ? KEEP_OR_DISCARD : 'Nothing changed.'} The provider may still bill the request.`); return false; }
    if (res.requests.length && stillOpen(at)) setLastSent({ label, requests: withoutPolicy(res.requests, base.app_global_policy?.text) });
    if (!res.ok) {
      discardPreview();
      recordSpendOutside(at, res.requests);
      recordTelemetryFailure(base, at, label, selected.kind, selected.input, res.requests, started);
      setError(turnErrorText(res, offered));
      toast.push(`${label} failed: ${offered ? errorWithOffer(res.message) : res.message}`, 'error');
      return false;
    }
    const okRun = commitWithSpend(base, res, at, rev, { label, kind: selected.kind, input: selected.input, started });
    logRun(preview.turnId, res, started, okRun);
    if (!okRun) return false;
    prevBodies.current.set(base.id, res.lastBody);
    setPendingReply(null);
    if (res.turn.media?.status === 'error') toast.push(res.turn.media.message, 'error');
    setStatus(`${label} done.`);
    toast.push(`${label} done.`, 'ok');
    const afterCommit = openNow()?.story;
    if (afterCommit && afterCommit.id === base.id && shouldAutoRunSheetAi(afterCommit)) {
      void runSheetAiNow(afterCommit);
    }
    return true;
  };

  /** Saves what arrived of an unfinished reply. The request is already in the spending, so nothing is added to it. */
  const keepPartialReply = async (offer: PartialReply) => {
    const cur = openNow();
    if (!cur || busyRef.current) return;
    setPartialReply(null);
    const res = await keepPartial(cur.story, offer, offer.finish);
    if (!res.ok || busyRef.current || openNow()?.story !== cur.story) {
      setPartialReply(offer);
      if (!res.ok) toast.push(res.aborted ? 'The reply could not be kept. Try again.' : res.message, 'error');
      return;
    }
    replaceStory(res.story);
    labNote(actionEvent('kept-partial', { turnId: res.turn.id }));
    offer.onSaved(res.turn);
    prevBodies.current.set(cur.story.id, res.lastBody);
    setError(null);
    setStatus('Kept what arrived. Extend goes on from there.');
    // The buttons are gone. Focus stays with the story, without opening the phone's keyboard.
    scrollerRef.current?.focus({ preventScroll: true });
  };
  const discardPartialReply = () => {
    setPartialReply(null);
    setError(null);
    setStatus('Discarded. The story is as it was.');
    scrollerRef.current?.focus({ preventScroll: true });
  };

  /** `quiet`: the change is plain to see, so it is announced without a notification that would cover the text. */
  const guarded = (label: string, f: () => Story | null, ok: string, quiet = false) => {
    if (busyRef.current) return;
    cancelImpersonate();
    try {
      const next = f();
      if (!next) { toast.push(`${label} is not possible for this turn.`, 'error'); return; }
      replaceStory(next);
      labNote(actionEvent(label));
      setRevealing(null);
      if (quiet) setStatus(ok); else toast.push(ok, 'ok');
    } catch (e) {
      toast.push(`Not available yet: ${label} — ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const runsBlocked = busy ? 'Wait for the current reply to finish.'
    : sheetUpdating || packaging || buildFromStoryPreview ? 'Wait until the sheets or chapters finish updating.'
    : open?.newer ? 'A newer version of this story was saved in another tab or device. Reload it first.'
    : open?.save.state === 'failed' ? 'This story has changes that could not be saved. Save them first.' : null;
  /** Swaps or edits playthroughs in one step and saves at once, so none exists only in memory. */
  const changeRuns = async (make: (s: Story) => Story | Promise<Story>) => {
    if (busyRef.current || runsBlocked) throw new Error(runsBlocked ?? 'Wait for the current reply to finish.');
    // Turns played on another device come first, or this change would conflict with them. Offline, it simply goes on.
    if (localCtl.getSnapshot().open) await Promise.race([localCtl.sync(), new Promise((resolve) => setTimeout(resolve, 4000))]);
    const cur = openNow();
    if (!cur || cur.newer) throw new Error('A newer version of this story was saved in another tab or device. Reload it first.');
    const next = await make(cur.story);
    const now = openNow();
    if (busyRef.current || now?.epoch !== cur.epoch || now.story !== cur.story) throw new Error('The story changed while this was being prepared. Try again.');
    cancelImpersonate();
    // Text typed for one playthrough has no place in another.
    if (activePlaythrough(next).id !== activePlaythrough(cur.story).id) drafts.forget(cur.id);
    replaceStory(next);
    const saved = await store().flush();
    if (!saved.ok) throw new Error(`The change is not saved yet: ${saved.message}`);
  };
  /** Moves another library story into the open one. The original is deleted only once everything is saved here. */
  const absorbLibraryStory = async (id: string, password: string): Promise<string | null> => {
    const local = localCtl.getSnapshot().stories.some((s) => s.id === id);
    // Reading an outdated copy and deleting the story would lose what was played on another device.
    const seen = local ? await localCtl.confirmSynced(id) : null;
    if (seen && !seen.ok) throw new Error(`That story cannot be moved yet. ${seen.message}`);
    const key = !local && !password && masterVault.getSnapshot().unlocked ? masterVault.getStorySecret(id) : null;
    let read = local ? await localCtl.readForMigration(id) : await controller.exportForMigration(id, password || key?.secret, key?.kind ?? 'password');
    if (!read.ok && password) { const again = await controller.exportForMigration(id, password, 'recovery'); if (again.ok) read = again; }
    if (!read.ok) throw new Error(read.message);
    const { story: other, media } = read.value;
    const cur = openNow(), into = store();
    if (!cur) throw new Error('The story was closed.');
    // The same package imported twice brings the same pictures under other ids: reuse those already here.
    const here = new Map<string, Blob>();
    for (const mid of collectMediaRefs(cur.story)) { const url = into.mediaUrl(mid); if (url) here.set(mid, await (await fetch(url)).blob()); }
    const needed = collectMediaRefs({ ...other, cover: undefined });
    const ids = new Map<string, string>(), added: string[] = [];
    try {
      for (const m of media) {
        if (!needed.has(m.id)) continue;
        let same: string | undefined;
        for (const [mid, blob] of here) {
          if (blob.size !== m.bytes.length) continue;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (bytes.every((b, i) => b === m.bytes[i])) { same = mid; break; }
        }
        if (!same) {
          const put = await into.putMedia(cur.epoch, new Blob([m.bytes as BlobPart], { type: m.type }));
          if (!put.ok) throw new Error(put.message);
          same = put.value;
          added.push(same);
        }
        ids.set(m.id, same);
      }
      const ready = remapStoryMediaIds(other, ids);
      await changeRuns((s) => absorbStory(s, ready));
    } catch (e) {
      into.releaseMedia(cur.epoch, added);
      throw e;
    }
    const kept = (why: string) => `“${other.title}” is now a playthrough of this story, but its separate copy was kept: ${why}`;
    if (localCtl.getSnapshot().open) {
      const stored = await localCtl.confirmSynced(cur.id);
      if (!stored.ok) return kept(stored.message);
    }
    if (seen?.ok) {
      const again = await localCtl.confirmSynced(id);
      if (!again.ok) return kept(again.message);
      if (again.value !== seen.value) return kept('it changed on another device in the meantime.');
    }
    const gone = local ? await localCtl.remove(id) : await whenFree(() => controller.remove(id));
    if (!gone.ok) return kept(gone.message);
    if (!local && masterVault.getSnapshot().unlocked) await masterVault.removeStorySecret(id).catch(() => undefined);
    return null;
  };

  const actionsFor = (i: number): TurnActions => ({
    retry: async (guidance) => {
      const later = story.turns.length - i - 1;
      if (later > 0 && !window.confirm(`Retry from turn ${i + 1}? ${later} later turn${later === 1 ? '' : 's'} will be removed only if the new reply succeeds. A failed or stopped request keeps the original story.`)) return false;
      return runAction(guidance.trim() ? 'Retry+' : 'Retry', (from, tr, s, options) => retryFrom(from, i, s, tr, guidance, options), i, guidance);
    },
    extend: () =>
      void runAction('Extend', (from, tr, s, options) => continueLast(from, s, tr, options), i),
    swipe: (to) => {
      const reason = swipeUnavailableReason(story, i, to);
      if (reason) { toast.push(reason, 'error'); return; }
      guarded('Switch swipe', () => selectSwipe(story, i, to), `Showing version ${to + 1}.`);
    },
    edit: (patch) => guarded('Edit', () => editTurn(story, i, patch), 'Turn edited.'),
    deleteFrom: (part) => {
      const n = story.turns.length - i;
      const later = n - 1;
      const keepsInput = part === 'reply' && story.turns[i]?.kind === 'action';
      if (window.confirm(keepsInput
        ? `Delete this reply${later ? ` and the ${later} turn${later === 1 ? '' : 's'} after it` : ''}? Your message stays and the world before it is restored.`
        : `Rewind the story to before this turn? ${n} turn${n === 1 ? '' : 's'} will be removed and the world restored.`)) guarded('Rewind', () => deleteFrom(story, i, part), 'Story rewound.');
    },
    deleteMessage: (part) => {
      const turn = story.turns[i];
      if (!turn) return;
      if (part === 'input' && turn.kind === 'action' && turn.narration) {
        if (window.confirm(`Delete your message of turn ${i + 1}? The reply stays, and the narrator no longer sees what you wrote.`)) guarded('Delete message', () => deleteMessage(story, i, 'input'), 'Message deleted.', true);
        return;
      }
      if (turn.kind === 'action' && !turn.narration) {
        if (window.confirm(`Delete your message of turn ${i + 1}? It has no reply, so the turn goes away.`)) guarded('Delete message', () => deleteMessage(story, i), 'Message deleted.', true);
        return;
      }
      const latestWithState = i === story.turns.length - 1 && !!turn.snapshot;
      if (window.confirm(`Delete the reply of turn ${i + 1}? ${turn.kind === 'action' ? 'Your input stays. ' : ''}${latestWithState ? 'The state before this turn will be restored.' : 'Other messages and the current story state will be kept.'}`)) {
        guarded('Delete message', () => deleteMessage(story, i), 'Reply deleted.', true);
      }
    },
    branch: () => {
      void changeRuns((s) => {
        const branched = forkStoryAtTurn(s, i);
        if (!branched) throw new Error('This turn is too old: the state it left is no longer kept.');
        return addOpenPlaythrough(s, branched, `From turn ${i + 1}`);
      }).then(
        () => toast.push(`New playthrough from turn ${i + 1}. The other one is in Playthroughs.`, 'ok'),
        (error) => toast.push(`Could not start a playthrough — ${error instanceof Error ? error.message : String(error)}`, 'error'),
      );
    },
  });
  const actionsForRef = useRef(actionsFor);
  actionsForRef.current = actionsFor;
  const stableActionsCache = useRef(new Map<number, TurnActions>());
  const stableActionsFor = (i: number): TurnActions => {
    let cached = stableActionsCache.current.get(i);
    if (!cached) {
      cached = {
        retry: (guidance) => actionsForRef.current(i).retry(guidance),
        extend: () => actionsForRef.current(i).extend(),
        swipe: (to) => actionsForRef.current(i).swipe(to),
        edit: (patch) => actionsForRef.current(i).edit(patch),
        deleteFrom: (part) => actionsForRef.current(i).deleteFrom(part),
        deleteMessage: (part) => actionsForRef.current(i).deleteMessage(part),
        branch: () => actionsForRef.current(i).branch?.(),
      };
      stableActionsCache.current.set(i, cached);
    }
    return cached;
  };
  const retryableAt = (i: number) => {
    return canRetryFrom(story, i);
  };

  const last = story.turns[story.turns.length - 1];
  const undoable = canUndo(story);

  /** Takes the last turn away where the player can see it, with a way back until something else changes. */
  const takeLast = (notice: string): boolean => {
    const prev = busy ? null : undoLast(story);
    if (!prev) return false;
    const undone = story;
    replaceStory(prev);
    setPanel(null);
    const rev = revRef.current;
    toast.dismiss(undoNotice.current);
    undoNotice.current = toast.push(notice, 'ok', { label: 'Put it back', run: () => {
      if (busyRef.current || revRef.current !== rev || openNow()?.epoch !== epoch) {
        toast.push('The story has changed since then, so that turn cannot be put back.', 'error');
        return;
      }
      replaceStory({ ...undone, updatedAt: Date.now() });
      setStatus('The last turn is back.');
    } });
    return true;
  };
  const undo = () => { if (takeLast('Last turn undone.')) setStatus('Last turn undone; the world, sheets, codex and scene were restored.'); };
  const editLast = () => {
    if (last?.kind !== 'action' || !takeLast('Last turn undone. Its input is back in the box.')) return;
    composerRef.current?.setDraft(last.input);
    setStatus('Last turn undone; its input is back in the box.');
  };
  /** Packages blocks oldest first. Runs beside the composer; the freeze waits for any turn in flight. */
  const runPackaging = async (base: Story, blocks: Block[], auto: boolean) => {
    if (packagingRef.current || !blocks.length) return;
    labNote(actionEvent('packaging', { blocks: blocks.length, auto }));
    const ep = validateEndpoint(settings.baseUrl);
    const at = epoch;
    const fail = (message: string) => {
      setPkg({ storyId: base.id, error: message, paused: auto, manual: !auto });
      toast.push(message, 'error');
    };
    if (!ep.ok) return fail(ep.reason);
    if (!keyReady(ep.url)) return fail(NO_KEY);
    const ac = new AbortController();
    packagingRef.current = ac;
    const originLab = labRef.current.open ? { storyId: labRef.current.open.id, purpose: 'summary' as const } : undefined;
    const live = () => packagingRef.current === ac && !ac.signal.aborted && openNow()?.epoch === at;
    setPkg({ storyId: base.id, error: null, paused: false });
    setPackaging({ storyId: base.id, index: 0, total: blocks.length, block: blocks[0]! });
    let res: PackageResult;
    try {
      res = await packageBlocks(base, blocks, ep.url, {
        fallbackModel: settingsOnConnection(settings).model,
        includeUsage: settings.includeUsage,
        generate: (body, signal) => generateFor(base, ep.url, body, signal, undefined, originLab),
        onProgress: (index, total, block) => { if (live()) setPackaging({ storyId: base.id, index, total, block }); },
        onSent: (label, body, response) => { if (live()) setLastBackground({ label, requests: [{ body, response, purpose: 'summary' }] }); },
      }, ac.signal);
    } catch (e) {
      res = { done: [], requests: [], error: `Packaging failed unexpectedly — ${e instanceof Error ? e.message : String(e)}` };
    }
    while (busyRef.current && stillOpen(at)) await new Promise((r) => setTimeout(r, 150));
    const mine = packagingRef.current === ac;
    if (mine) {
      packagingRef.current = null;
      setPackaging(null);
    }
    const cur = openNow();
    let message = res.error ?? (res.arcError
      ? `${res.done.length ? `${res.done.length} chapter${res.done.length === 1 ? '' : 's'} saved; ` : ''}could not create Part — ${res.arcError}`
      : null);
    if (cur && cur.epoch === at && cur.story.id === base.id) {
      const frozen = freezeChapters(cur.story, res.done, res.arcs ?? res.arc);
      const next = applySpend({ ...frozen.story, updatedAt: Date.now() }, res.requests, false, 'summary');
      if (next !== cur.story && store().update(at, next).ok) revRef.current++;
      setSession((s) => sessionAdd(s, res.requests));
      if (frozen.discarded) message = frozen.discarded;
      if (frozen.frozen.length) {
        const last = frozen.frozen[frozen.frozen.length - 1]!;
        const spent = frozen.frozen.reduce((sum, c) => sum + (usdOf(c.usage) ?? 0), 0);
        const known = frozen.frozen.every((c) => usdOf(c.usage) !== null);
        const extras: string[] = [];
        if (frozen.arcFrozen) extras.push(`Part ${frozen.arcFrozen.number} created`);
        const newSugs = (frozen.story.codexSuggestions?.length ?? 0) - (cur.story.codexSuggestions?.length ?? 0);
        if (newSugs > 0) extras.push(`${newSugs} codex ${newSugs === 1 ? 'suggestion' : 'suggestions'}`);
        const suffix = extras.length ? ` · ${extras.join(' · ')}` : '';
        toast.push(frozen.frozen.length === 1
          ? `${last.title} packaged · turns ${last.fromTurn + 1}–${last.toTurn}${known ? ` · ${fmtUsd(spent)}` : ''}${suffix}`
          : `${frozen.frozen.length} chapters packaged · turns ${frozen.frozen[0]!.fromTurn + 1}–${last.toTurn}${known ? ` · ${fmtUsd(spent)}` : ''}${suffix}`, 'ok');
      }
      setPkg(message ? { storyId: base.id, error: message, paused: auto, manual: !auto } : null);
    } else {
      setSession((s) => sessionAdd(s, res.requests));
      if (mine) setPkg(null);
    }
    if (message && mine) toast.push(message, 'error');
    else if (res.stopped) setStatus('Packaging stopped. Chapters already frozen are kept.');
  };
  const packageNow = () => {
    if (!open) return;
    const m = memoryOf(story);
    void runPackaging(story, planBlocks(story, m.chapterTurns).blocks, false);
  };
  const stopPackaging = () => packagingRef.current?.abort();
  const setMemory = (patch: Partial<MemorySettings>) => {
    setPkg((p) => (p && p.storyId === story.id ? { ...p, error: null, paused: false } : p));
    updateStory((s) => ({ ...s, memory: { ...memoryOf(s), ...patch } }));
  };

  /** RES-1: Automatic background chapter summarization when enabled. */
  useEffect(() => {
    if (!open || busy || packagingRef.current) return;
    const m = memoryOf(story);
    if (!m.auto) return;
    if (pkg?.storyId === story.id && pkg.paused) return;
    const plan = planBlocks(story, m.chapterTurns);
    if (plan.blocks.length > 0) {
      void runPackaging(story, [plan.blocks[0]!], true);
    }
  }, [open?.epoch, story.id, story.turns.length, story.chapters.length, story.memory?.auto, story.memory?.chapterTurns, story.memory?.reservedTurns, busy, pkg]);

  const joinArcNow = async () => {
    if (!open || packagingRef.current) return;
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { toast.push(ep.reason, 'error'); return; }
    if (!keyReady(ep.url)) { toast.push(NO_KEY, 'error'); return; }
    const ac = new AbortController();
    packagingRef.current = ac;
    setPackaging({ storyId: story.id, index: 0, total: 1, block: { from: 0, to: 0 } });
    const at = epoch;
    const res = await joinOldestFiveChapters(story, ep.url, {
      fallbackModel: settingsOnConnection(settings).model,
      includeUsage: settings.includeUsage,
      generate: (body, signal) => generateFor(story, ep.url, body, signal),
      onSent: (label, body, response) => setLastBackground({ label, requests: [{ body, response, purpose: 'summary' }] }),
    }, ac.signal);
    if (packagingRef.current === ac) { packagingRef.current = null; setPackaging(null); }
    if (res.request.response) {
      setSession((s) => sessionAdd(s, [res.request]));
      if (stillOpen(at)) updateStory((s) => applySpend(s, [res.request], false, 'summary'));
    }
    if (!res.ok) { toast.push(res.error, 'error'); return; }
    if (stillOpen(at)) {
      updateStory((s) => {
        const ids = new Set(res.chapterIds);
        return {
          ...s,
          arcs: [...(s.arcs ?? []), res.arc].sort((a, b) => a.fromTurn - b.fromTurn),
          chapters: s.chapters.filter((c) => !ids.has(c.id)),
        };
      });
      toast.push(`Part ${res.arc.number}: ${res.arc.title} created from 5 chapters.`, 'ok');
    }
  };

  const rewriteMemoryTarget = async (
    target: { kind: 'chapter'; chapter: import('./core/types.ts').Chapter } | { kind: 'arc'; arc: import('./core/types.ts').StoryArc } | { kind: 'verbatim'; range: import('./core/types.ts').VerbatimRange },
    guidance: string,
  ) => {
    if (!open || packagingRef.current) return;
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { toast.push(ep.reason, 'error'); return; }
    if (!keyReady(ep.url)) { toast.push(NO_KEY, 'error'); return; }
    const ac = new AbortController();
    packagingRef.current = ac;
    setPackaging({ storyId: story.id, index: 0, total: 1, block: { from: 0, to: 0 } });
    const at = epoch;
    const deps = {
      fallbackModel: settingsOnConnection(settings).model,
      includeUsage: settings.includeUsage,
      generate: (body: ChatBody, signal: AbortSignal) => generateFor(story, ep.url, body, signal),
      onSent: (label: string, body: ChatBody, response: GenerateResponse) => setLastBackground({ label, requests: [{ body, response, purpose: 'summary' }] }),
    };

    const res = await rewriteSummary(story, target, guidance, ep.url, deps, ac.signal);
    if (packagingRef.current === ac) { packagingRef.current = null; setPackaging(null); }
    if (res.request.response) {
      setSession((s) => sessionAdd(s, [res.request]));
      if (stillOpen(at)) updateStory((s) => applySpend(s, [res.request], false, 'summary'));
    }
    if (!res.ok) { toast.push(res.error, 'error'); return; }
    if (!stillOpen(at)) return;

    if (target.kind === 'verbatim') {
      const num = nextChapterNumber(story);
      const restoredChapter: import('./core/types.ts').Chapter = {
        id: newId('ch'),
        number: num,
        title: `Chapter ${num}`,
        summary: res.summary,
        fromTurn: target.range.fromTurn,
        toTurn: target.range.toTurn,
        frozenAt: Date.now(),
        level: memoryOf(story).compression,
        model: res.model,
        usage: res.usage,
      };
      updateStory((s) => restoreVerbatimRangeAsChapter(s, target.range.id, restoredChapter));
      toast.push(`${restoredChapter.title} summarized again.`, 'ok');
      return;
    }

    if (target.kind === 'chapter') {
      setRewriteDraft({
        kind: 'chapter',
        id: target.chapter.id,
        title: target.chapter.title,
        currentText: target.chapter.summary,
        proposedText: res.summary,
        onAccept: () => updateStory((s) => ({
          ...s,
          chapters: s.chapters.map((c) => (c.id === target.chapter.id ? { ...c, summary: res.summary } : c)),
        })),
      });
    } else {
      setRewriteDraft({
        kind: 'arc',
        id: target.arc.id,
        title: target.arc.title,
        currentText: target.arc.summary,
        proposedText: res.summary,
        onAccept: () => updateStory((s) => ({
          ...s,
          arcs: (s.arcs ?? []).map((a) => (a.id === target.arc.id ? { ...a, summary: res.summary } : a)),
        })),
      });
    }
  };

  const removeCharacter = (c: Character) => {
    if (!open) return;
    // FIC-22: Deleting a character from Cast unlinks their sheet rather than deleting it.
    updateStory((s) => ({
      ...s,
      cast: s.cast.filter((x) => x.id !== c.id),
      sheets: s.sheets ? { ...s.sheets, list: s.sheets.list.map((sh) => (sh.castId === c.id ? { ...sh, castId: null } : sh)) } : s.sheets,
      foregrounds: s.foregrounds.map((f) => (f.character === c.name ? { label: f.label, media: f.media } : f)),
    }));
    offerOrphanCleanup(charMedia(c));
  };
  const clearData = async () => {
    abortBackgroundWork();
    setCreatorMounted(false);
    masterVault.clearLocal();
    forgetPolicy();
    await characterLibrary.clearLocal();
    await localCtl.clearDevice();
    const r = await vault.clearDevice();
    localStorage.removeItem(SETTINGS_KEY);
    drafts.clear();
    forgetNewStory();
    localStorage.removeItem('sillynexus.storylineDraft.v1');
    // Create Storyline may be holding its text in memory instead.
    await import('./core/storyStudio.ts').then((m) => { m.keepStoryline(null, true); }, nothing);
    setApiKey('');
    prevBodies.current.clear();
    setLastSent(null);
    setLastBackground(null);
    setSettingsState(DEFAULT_SETTINGS);
    setPanel(null);
    setVaultNotice(r.ok
      ? 'This browser was cleared. Stories already uploaded to the server return, still locked, on the next sync.'
      : `Settings were cleared, but some stored stories could not be removed from this browser: ${r.message}`);
  };
  /** False when the story had to stay open. */
  const returnToLibrary = async (): Promise<boolean> => {
    if (busyRef.current) return false;
    cancelImpersonate();
    setPanel(null);
    setHomeTab('library');
    if (labCtl.getSnapshot().open) return (await labCtl.close()).ok;
    if (localCtl.getSnapshot().open) {
      const r = await localCtl.close();
      if (!r.ok) setStale(r.message);
      else if (r.value) toast.push(r.value, 'ok');
      return r.ok;
    }
    if (controller.getSnapshot().open) setInHome(true);
    return true;
  };
  /** The Back button of the phone or the browser, with nothing open over the story. */
  const leaveStory = () => {
    if (!busyRef.current) return returnToLibrary();
    toast.push('The narrator is still writing. To leave the story now, press Stop first.');
    return false;
  };
  const atHome = !open || inHome;
  useBack(auth !== 'login' && !atHome, leaveStory, { below: true });
  useBack(auth !== 'login' && atHome && homeTab !== 'library', () => openHomeTab('library'), { below: true });
  // Models opens in the drawer of the panel it was called from, and goes back to it.
  useBack(panel === 'models' && modelsReturnPanel !== null, () => setPanel(modelsReturnPanel));
  const lockStory = async () => {
    if (!open) return;
    abortBackgroundWork();
    const r = await controller.lock();
    if (!r.ok) {
      setStale(`The story could not be saved before locking, so it is still open. ${r.message}`);
      return;
    }
    setVaultNotice(null);
  };
  const lockAllVault = async () => {
    abortBackgroundWork();
    if (labCtl.getSnapshot().open) await labCtl.close();
    if (localCtl.getSnapshot().open) await localCtl.close();
    if (controller.getSnapshot().open) {
      const r = await controller.lock();
      if (!r.ok) {
        setStale(`The open story could not be saved before locking the vault. ${r.message}`);
        return;
      }
    }
    masterVault.lock();
    forgetPolicy();
    characterLibrary.lock();
    setVaultNotice('Master Vault and all stories locked.');
  };
  const reloadNewer = async () => {
    if (reloadingRef.current) return;
    reloadingRef.current = true;
    try {
      abortBackgroundWork();
      if (!labCtl.getSnapshot().open && localCtl.getSnapshot().open) {
        const r = await localCtl.reloadOpen();
        // The notice then also offers a separate copy, or giving up the changes.
        if (!r.ok) setStale(r.message);
        else if (r.value) toast.push(r.value, 'ok');
        return;
      }
      const r = await (labCtl.getSnapshot().open ? labCtl.reloadOpen() : vault.reloadOpen());
      if (!r.ok) setStale(`The newer version could not be opened because this tab has changes that are not saved. ${r.message}`);
    } finally {
      reloadingRef.current = false;
    }
  };
  /** Drops the unsaved changes and asks for the password again, so the latest stored version opens. */
  const discardAndReopen = async () => {
    if (!open) return;
    const target = { id: open.id, title: open.story.title };
    abortBackgroundWork();
    if (labCtl.getSnapshot().open) { const id = open.id; await labCtl.close(); setStale(null); await labCtl.open(id); return; }
    if (localCtl.getSnapshot().open) { localCtl.discard(); setStale(null); await localCtl.open(target.id); return; }
    controller.discard();
    if (snapRef.current.remote === 'on' || snapRef.current.remote === 'offline') await controller.sync();
    setReopen(target);
  };
  const duplicateLocalVersion = async () => {
    const cur = localCtl.getSnapshot().open;
    if (!cur) return;
    const title = `${cur.story.title} (my version)`;
    const existing = await localCtl.readForMigration(cur.id, true);
    const copy: Story = { ...structuredClone(cur.story), id: newId('s'), title, updatedAt: Date.now() };
    const r = await localCtl.create(copy, existing.ok ? existing.value.media : [], false);
    if (!r.ok) { toast.push(`Could not save a separate copy — ${r.message}`, 'error'); return; }
    setKeptAs(title);
    toast.push(`Saved separate copy “${title}”.`, 'ok');
  };
  const keepMineDialog = keepMine && open && !localOpen && (
    <SetPasswordDialog
      title="Keep my version as a separate story"
      intro="Your version, including the changes that could not be saved, becomes a new story with its own password. The original story is not changed."
      submitLabel="Save as a separate story"
      onClose={() => setKeepMine(false)}
      onSubmit={async (pw, rec) => {
        const title = `${open.story.title} (my version)`;
        const r = await vault.duplicate(open.epoch, title, pw, rec);
        if (!r.ok) return r.message;
        setKeepMine(false);
        setKeptAs(title);
        if (r.value.recoveryKey) setRecoveryShown({ key: r.value.recoveryKey, label: `It unlocks “${title}”.` });
        return null;
      }}
    />
  );
  const reopenDialog = reopen && (
    <UnlockDialog
      title={reopen.title}
      onClose={() => setReopen(null)}
      onSubmit={async (secret, kind) => {
        const r = await vault.unlock(reopen.id, secret, kind);
        if (!r.ok) return r.message;
        setReopen(null);
        setPanel(null);
        return null;
      }}
    />
  );
  const syncView: SyncView = {
    available: Boolean(reachable) && snap.remote === 'on',
    busy: snap.sync.state === 'running',
    status: !reachable ? 'The SillyNexus server is unreachable. Protected stories stay in this browser only until it is back.'
      : snap.remote === 'unauthorized' ? 'Your session expired. Sign in again to sync protected stories.'
      : snap.remote !== 'on' ? 'Sign in to sync protected stories.'
      : snap.sync.state === 'failed' ? `Sync failed: ${snap.sync.message ?? 'unknown error'}. Your stories are still stored in this browser.`
      : snap.sync.state === 'running' ? 'Syncing protected stories…'
      : 'Protected stories sync as encrypted copies.',
    lastAt: snap.sync.at ?? null,
    notices: vaultNotices(snap),
    authRequired,
  };

  const blockedTurn = !story.prompts.turn.includes('{{input}}');
  const pendingBlocks = story.chapters.length === 0 && story.turns.length === 0 ? [] : planBlocks(story, memoryOf(story).chapterTurns).blocks;
  const activePreview = pendingReply?.storyId === story.id ? pendingReply : null;
  const unfinished = !busy && partialReply?.storyId === story.id && partialReply.runId === runId
    && partialReply.turns === story.turns.length && partialReply.lastId === last?.id ? partialReply : null;
  const displayedTurns = activePreview ? [...story.turns.slice(0, activePreview.index), activePreview.turn] : story.turns;
  const openModels = (target: 'narration' | 'media' | 'summary' | 'sheets') => {
    setModelTarget(target);
    setModelsReturnPanel(target === 'media' ? 'visuals' : target === 'summary' ? 'memory' : target === 'sheets' ? 'sheet-settings' : panel);
    setPanel('models');
  };
  const selectModel = (id: string, model?: ModelDescriptor, provider?: ProviderChoice) => {
    if (modelTarget === 'summary') {
      const current = memoryOf(story);
      setMemory({ model: id, provider, reasoning: current.model === id ? current.reasoning : model ? reasoningProfile(model, settings.baseUrl) : undefined });
      setPanel(modelsReturnPanel);
      return;
    }
    if (modelTarget === 'sheets') {
      updateStory((s) => {
        const st = s.sheets ?? defaultStorySheets(true);
        return {
          ...s,
          sheets: {
            ...st,
            settings: {
              ...st.settings,
              model: id,
              provider,
              reasoning: st.settings.model === id ? st.settings.reasoning : model ? reasoningProfile(model, settings.baseUrl) : undefined,
            },
          },
        };
      });
      setPanel(modelsReturnPanel);
      return;
    }
    updateStory((s) => {
      const play = s.play ?? defaultPlay();
      const here = storyOnConnection(s, settings.baseUrl).play ?? play;
      const same = narrationModel(s, settings) === id;
      const inheritsMedia = !play.media.model;
      return { ...s, play: modelTarget === 'media'
        ? { ...play, media: { ...play.media, model: id, provider } }
        : { ...play, model: id, provider, media: inheritsMedia && !same ? { ...play.media, provider: undefined } : play.media,
          reasoning: same ? here.reasoning ?? (!here.model ? settings.reasoning : undefined) : model ? reasoningProfile(model, settings.baseUrl) : undefined } };
    });
    setPanel(modelsReturnPanel);
  };
  const openGalleryFromScene = () => {
    setGalleryFocus(story.scene.foreground);
    setPanel('gallery');
  };
  const panelTitle = panel === 'studio' ? 'Create Storyline' : panel === 'sheets' ? 'Sheets' : panel === 'stories' ? 'Library' : panel === 'models' ? 'Models' : panel === 'inspector' ? 'Request inspector' : open ? 'Story settings' : 'Connection';
  const settingsPanelProps = {
    updatesCard: <UpdatesCard rc={releases} version={appVersion} />,
    settings, setSettings, apiKey, setApiKey, serverKey, setServerKey, openCodeKey, setOpenCodeKey, openRouterKey, customKeyUrl, setCustomKeyUrl, setOpenRouterKey,
    balance, onRefreshBalance: () => refreshBalance(true),
    openRouterManagementKey, setOpenRouterManagementKey, orBalance, onRefreshOrBalance: () => refreshOrBalance(true),
    onManagementKeyChanged: () => setMgmtRevision((n) => n + 1),
    openCode, goLimits, onRefreshGoLimits: () => refreshGoLimits(true),
    clearData, sync: syncView,
    onSyncNow: () => { void controller.sync(); void localCtl.sync(); void masterVault.sync(); },
    onLogout: () => void signOut(),
    loadModels, loadProviders,
    catalog: catalog?.endpoint === settings.baseUrl ? catalog.value : undefined,
  };
  const connection = <SettingsPanel {...settingsPanelProps} />;
  const createStoryWithProtection = async (
    builtStory: Story,
    vaultMedia: VaultMediaItem[],
    protection: { mode: ProtectionMode; password?: string; recovery?: boolean },
  ): Promise<string | null> => {
    if (labRef.current.open) await labCtl.close();
    if (protection.mode === 'local') {
      if (snapRef.current.open) {
        abortRef.current?.abort();
        const locked = await controller.lock();
        if (!locked.ok) return `The open encrypted story could not be locked first — ${locked.message}`;
      }
      const r = await localCtl.create(builtStory, vaultMedia, true);
      if (!r.ok) return r.message;
      setPanel(null);
      setCreatorMounted(false);
      setCreatorResetKey((k) => k + 1);
      setHomeTab('library');
      return null;
    }
    if (localRef.current.open) await localCtl.close();
    const autoMaster = protection.mode === 'master' && masterSnap.unlocked;
    const password = autoMaster ? generateStorySecret() : (protection.password ?? '');
    const r = await vault.create({ story: builtStory, media: vaultMedia, password, recovery: autoMaster ? false : !!protection.recovery, open: true });
    if (!r.ok) return r.message;
    let keyringFailed = false;
    if (autoMaster) {
      try {
        await masterVault.putStorySecret(r.value.id, password, 'password');
      } catch {
        keyringFailed = true;
      }
    }
    setPanel(null);
    setCreatorMounted(false);
    setCreatorResetKey((k) => k + 1);
    setHomeTab('library');
    if (keyringFailed) {
      setRecoveryShown({ key: password, label: `Could not register this key in your Master Vault. Save this password to unlock “${builtStory.title}”!` });
      toast.push('Master Vault keyring save failed — save the shown story password now.', 'error');
    } else if (r.value.recoveryKey) {
      setRecoveryShown({ key: r.value.recoveryKey, label: `It unlocks “${builtStory.title}”.` });
    }
    return null;
  };
  const studioPanel = (
    <StoryStudio
      settings={settings}
      apiKey={apiKey}
      hasKey={keyReady(settings.baseUrl.trim())}
      defaultPlayStyle={settings.playStyle ?? DEFAULT_PLAY_STYLE}
      masterUnlocked={masterSnap.unlocked}
      secure={snap.secure}
      disabled={busy}
      onClose={() => setPanel(null)}
      onCreate={createStoryWithProtection}
    />
  );
  const storiesProps = { snap, controller: vault, endpoint: settings.baseUrl,
    localSnap,
    localController: localCtl,
    server: auth === 'checking' ? 'checking' as const : reachable ? 'up' as const : 'down' as const,
    onRetryServer: () => { void refreshHealth().then(() => { void controller.sync(); void localCtl.sync(); }); },
    encryptByDefault: settings.encryptByDefault === true,
    buildStory: (title: string, premise: string, opening: string, media: boolean, style?: PlayStyle, protagonist?: string) => blankStory(title, premise, opening, media, settings.baseUrl, style ?? settings.playStyle ?? DEFAULT_PLAY_STYLE, protagonist),
    playStyle: settings.playStyle ?? DEFAULT_PLAY_STYLE,
    intro: <>
      <UpdateNotice rc={releases} />
      {setup === 'pending' && reachable && !serverKey && !openRouterKey && !openCodeKey && !customKeyUrl
        // An account can be connected before its model is chosen, or from another device.
        && !(openCodeAccount && isOpenCode(settings.baseUrl) && settings.model) && (
        <Suspense fallback={null}>
          <ConnectWizard compact={snap.library.length + localSnap.stories.length > 0} settings={settings} setSettings={setSettings}
            setApiKey={setApiKey} onSavedKey={() => void refreshHealth()} openCode={openCode} onDone={finishSetup} />
        </Suspense>
      )}
    </>,
    onOpenStudio: () => { if (open && !inHome) setPanel('studio'); else openHomeTab('create'); },
    onLockVault: lockAllVault,
    onOpened: () => {
      if (labRef.current.open) void labCtl.close();
      if (snapRef.current.open && localRef.current.open) void localCtl.close();
      setPanel(null);
      setInHome(false);
    },
    onOpenLocal: async (id: string) => {
      if (snapRef.current.open) {
        abortRef.current?.abort();
        const locked = await controller.lock();
        if (!locked.ok) { toast.push(`The protected story could not be locked first — ${locked.message}`, 'error'); return; }
      }
      if (labRef.current.open) await labCtl.close();
      const r = await localCtl.open(id);
      if (r.ok) { setPanel(null); setInHome(false); } else toast.push(`The local story could not be opened — ${r.message}`, 'error');
    },
    onCreateLocal: (builtStory: Story, media: readonly VaultMediaItem[] = []) => createStoryWithProtection(builtStory, [...media], { mode: 'local' }),
    onImportLocal: async (stories: Story[], media: import('./core/storage.ts').MediaExport[]) => {
      const ids: string[] = [];
      const outcomes: NonNullable<import('./core/vaultTypes.ts').ImportedVaults['outcomes']> = [];
      const mediaById = new Map<string, VaultMediaItem>();
      for (const m of media) {
        const bytes = fromBase64(m.data);
        if (bytes) mediaById.set(m.id, { id: m.id, type: m.type, bytes });
      }
      for (const s of stories) {
        // Store only images actually referenced by this story so multi-story packages never mix artwork across stories.
        const refs = collectMediaRefs(s);
        const storyItems = [...refs].map((id) => mediaById.get(id)).filter((x): x is VaultMediaItem => !!x);
        const r = await localCtl.create(s, storyItems, false);
        if (!r.ok) return { ok: false as const, code: r.code, message: r.message };
        ids.push(r.value);
        const made = localCtl.getSnapshot().stories.find((x) => x.id === r.value);
        outcomes.push({ id: r.value, images: storyItems.length, verified: true, upload: made?.stored === 'both' && !made.unsent ? 'done' : localRef.current.remote ? 'warning' : 'local-only' });
      }
      return { ok: true as const, value: { ids, outcomes } };
    },
    onOpenLab: async (id: string) => {
    if (snap.open) {
      abortRef.current?.abort();
      const locked = await controller.lock();
      if (!locked.ok) { toast.push(`The protected story could not be locked first — ${locked.message}`, 'error'); return; }
    }
    if (localRef.current.open) await localCtl.close();
    const r = await labCtl.open(id);
    if (r.ok) { setPanel(null); setInHome(false); } else toast.push(`The lab story could not be opened — ${r.message}`, 'error');
  }, showRecoveryKey: (key: string, label: string) => setRecoveryShown({ key, label }), busy };
  const history = <StoriesPanel {...storiesProps} />;
  const pendingSheetPlan = sheetAiOn ? planPendingSheets(story) : { fromTurn: 0, toTurn: 0, waitingTurns: 0, requestsNeeded: 0, needsConfirm: false };
  const here = storyOnConnection(story, settings.baseUrl);
  const body = panel === 'studio' ? studioPanel
    : panel === 'models'
    ? <ModelPicker key={settings.baseUrl} endpoint={settings.baseUrl} loadProviders={loadProviders}
        provider={modelTarget === 'summary' ? memoryOf(here).provider : modelTarget === 'sheets' ? here.sheets?.settings.provider : modelTarget === 'media' ? here.play?.media.provider : here.play?.provider === null ? null : here.play?.provider ?? (!here.play?.model ? settings.provider : undefined)}
        limits={{ maxTokens: Number(modelTarget === 'summary' ? memoryOf(story).maxTokens : modelTarget === 'sheets' ? story.sheets?.settings.maxTokens || 4096 : modelTarget === 'media' ? story.play?.media.maxOutputTokens : story.play?.maxTokens || settings.maxTokens) || null,
          effort: modelTarget === 'summary' ? memoryOf(here).reasoning?.effort ?? '' : modelTarget === 'sheets' ? here.sheets?.settings.reasoning?.effort ?? '' : modelTarget === 'media' ? '' : here.play?.reasoning?.effort ?? '' }}
        selected={modelTarget === 'summary' ? memoryOf(here).model : (modelTarget === 'sheets' ? here.sheets?.settings.model : modelTarget === 'media' ? here.play?.media.model : '') || narrationModel(story, settings)} load={loadModels} onSelect={selectModel} onClose={() => setPanel(modelsReturnPanel)} />
    : panel === 'stories' ? history : panel === 'inspector'
    ? <InspectorPanel story={story} update={updateStory} busy={busy} settings={settings} hasKey={keyReady(settings.baseUrl.trim())} draft={composerRef.current?.getDraft() ?? ''} lastSent={lastSent} lastBackground={lastBackground} session={session} prevBody={prevBodies.current.get(story.id) ?? null} catalog={catalog?.endpoint === settings.baseUrl ? catalog.value : undefined} loadProviders={loadProviders} />
    : panel === 'sheets' && open ? (
      <SheetsPanel
        story={story}
        update={updateStory}
        initial={sheetDestination}
        updatingSheets={sheetUpdating?.storyId === story.id}
        busy={busy}
        onUpdateNow={pendingSheetPlan.waitingTurns > 0 ? () => void runSheetAiNow(story) : undefined}
        onBuildFromStory={sheetAiOn ? () => void runSheetAiNow(story, { fromStory: true, force: true }) : undefined}
        onReconcile={sheetAiOn ? () => setMaintenance('reconcile') : undefined}
      />
    )
    : !open ? connection : <StorySettings
      key={panel}
      wide={viewportW >= 900}
      story={story} update={updateStory} settings={settings} setSettings={setSettings} initial={panel ?? undefined} onOpenSheets={(where) => openSheets(where)}
      onBuildSheetsFromStory={sheetAiOn ? () => void runSheetAiNow(story, { fromStory: true, force: true }) : undefined}
      onReconcile={sheetAiOn ? () => setMaintenance('reconcile') : undefined} onUpdatePackage={() => setMaintenance('update')} onPlaythroughs={() => setRunsOpen(true)}
      sheetBusy={busy || !!sheetUpdating || !!packaging || !!buildFromStoryPreview}
      loadModels={loadModels} loadProviders={loadProviders} catalog={catalog?.endpoint === settings.baseUrl ? catalog.value : undefined} onBrowseModels={openModels} onInspect={() => setPanel('inspector')} onUndo={undo} onEditLast={editLast} undoable={!busy && undoable} policy={labOpen ? undefined : { unencrypted: localSnap.open !== null, busy }}
      panels={{
        cast: <CastWing story={story} update={updateStory} remoteOn={snap.remote === 'on'} onRemove={removeCharacter} onSheet={openSheets} />,
        gallery: <GalleryPanel story={story} update={updateStory} onReleased={(ids) => offerOrphanCleanup(ids)} focus={galleryFocus} />,
        prompts: <PromptsPanel story={story} update={updateStory} />,
        codex: <CodexPanel story={story} update={updateStory} />,
        memory: <MemoryPanel story={story} update={updateStory} setMemory={setMemory}
          packaging={packaging?.storyId === story.id ? packaging : null}
          problem={pkg?.storyId === story.id ? pkg : null}
          historyLimit={settings.historyLimit} endpoint={settings.baseUrl} fallbackModel={settingsOnConnection(settings).model} catalog={catalog?.endpoint === settings.baseUrl ? catalog.value : undefined} loadModels={loadModels} loadProviders={loadProviders}
          onPackage={packageNow} onStop={stopPackaging} onBrowseModels={() => openModels('summary')}
          onJoinNow={() => void joinArcNow()}
          onRewrite={(target, guidance) => void rewriteMemoryTarget(target, guidance)}
          rewriteDraft={rewriteDraft}
          onClearRewriteDraft={() => setRewriteDraft(null)} />,
        connection, history,
      }}
    />;

  const suspended = <Suspense fallback={<p className="note" role="status">Loading…</p>}>{body}</Suspense>;

  if (auth === 'login') return <LoginScreen onSignedIn={() => void refreshHealth()} />;

  if (!open || inHome) {
    const navItems: { id: HomeTab; label: string; shortLabel: string; icon: IconKind }[] = [
      { id: 'library', label: 'Library', shortLabel: 'Library', icon: 'library' },
      { id: 'characters', label: 'Characters', shortLabel: 'Chars', icon: 'users' },
      { id: 'create', label: 'Create Storyline', shortLabel: 'Create', icon: 'writing' },
      { id: 'models', label: 'Models', shortLabel: 'Models', icon: 'models' },
      { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: 'settings' },
      { id: 'changelog', label: 'Changelog', shortLabel: 'Changes', icon: 'changelog' },
    ];
    return (
      <div className="app app-shell-home">
        <header className="bar home-bar">
          <button type="button" className="brand-btn" onClick={() => openHomeTab('library')}>
            <img className="brand-mark" src="/favicon.svg" alt="" width="38" height="38" />
            <h1>SillyNexus</h1>
          </button>
          <nav className="primary-nav" aria-label="Workspace">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-current={homeTab === item.id ? 'page' : undefined}
                onClick={() => openHomeTab(item.id)}
              >
                <Icon kind={item.icon} size={21} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          {presentation.showCost !== false && account && (
            <div className="bar-right"><BalancePill figure={account} onRefresh={() => refreshAccount(true)} /></div>
          )}
        </header>
        {updateReady && <UpdateBanner busy={busy} beforeReload={() => controller.flush()} />}
        {vaultNotice && <p className="note vault-notice" role="status">{vaultNotice}</p>}
        <div className="home-main" ref={homeMain}>
          {homeTab === 'library' && (
            <main className="welcome">
              <StoriesPanel {...storiesProps} />
            </main>
          )}
          {homeTab === 'characters' && (
            <main>
              <Suspense fallback={<p className="note" role="status">Loading…</p>}>
              <CharacterLibraryPage
                secure={snap.secure}
                remoteOn={snap.remote === 'on'}
                busy={busy}
                onLockVault={lockAllVault}
                showRecoveryKey={(key, label) => setRecoveryShown({ key, label })}
              />
              </Suspense>
            </main>
          )}
          {(creatorMounted || homeTab === 'create') && (
            <main hidden={homeTab !== 'create'}>
              <Suspense fallback={<p className="note" role="status">Loading…</p>}>
              <StorylineCreator
                key={creatorResetKey}
                settings={settings}
                apiKey={apiKey}
                hasKey={keyReady(settings.baseUrl.trim())}
                defaultPlayStyle={settings.playStyle ?? DEFAULT_PLAY_STYLE}
                masterUnlocked={masterSnap.unlocked}
                secure={snap.secure}
                remoteOn={snap.remote === 'on'}
                disabled={busy}
                existingStories={[
                  ...localSnap.stories.map((ls): ArchitectStoryCatalogItem => ({
                    id: ls.id, title: ls.title, storage: 'local', turns: ls.turns, updatedAt: ls.updatedAt, inMasterVault: false,
                  })),
                  ...snap.library.map((vs): ArchitectStoryCatalogItem => ({
                    id: vs.id, title: vs.title, storage: snap.open?.id === vs.id ? 'open' : 'vault', updatedAt: vs.updatedAt, inMasterVault: masterSnap.unlocked && masterVault.hasStorySecret(vs.id),
                  })),
                ]}
                onReadExistingStory={async (id, password) => {
                  if (snap.open?.id === id) return { ok: true, story: structuredClone(snap.open.story) };
                  if (localSnap.stories.some((ls) => ls.id === id)) {
                    const r = await localCtl.readForMigration(id, true);
                    return r.ok ? { ok: true, story: r.value.story } : { ok: false, reason: r.message };
                  }
                  const vs = snap.library.find((x) => x.id === id);
                  if (!vs) return { ok: false, reason: `No story found with id "${id}".` };
                  // 1) Try Master Vault keyring silently when unlocked
                  if (masterSnap.unlocked) {
                    const entry = masterVault.getStorySecret(id);
                    if (entry) {
                      const r = await controller.peekStory(id, entry.secret, entry.kind);
                      if (r.ok) return { ok: true, story: r.value };
                    }
                  }
                  // 2) Try user-provided local password (never sent to the LLM)
                  if (password) {
                    if (masterSnap.configured && !masterSnap.unlocked) {
                      try {
                        await masterVault.unlock(password);
                        const entry = masterVault.getStorySecret(id);
                        if (entry) {
                          const r = await controller.peekStory(id, entry.secret, entry.kind);
                          if (r.ok) return { ok: true, story: r.value };
                        }
                      } catch { /* try as standalone story password below */ }
                    }
                    const direct = await controller.peekStory(id, password, 'password');
                    if (direct.ok) return { ok: true, story: direct.value };
                    const rec = await controller.peekStory(id, password, 'recovery');
                    if (rec.ok) return { ok: true, story: rec.value };
                    return { ok: false, needsPassword: true, title: vs.title, reason: direct.message || 'Wrong password.' };
                  }
                  return { ok: false, needsPassword: true, title: vs.title, reason: 'This story is encrypted; user password is required locally.' };
                }}
                onPatchSettings={async (patch: ArchitectSettingsPatch) => {
                  const applied: string[] = [];
                  if (typeof patch.model === 'string' && patch.model.trim()) applied.push(`model=${patch.model.trim().slice(0, 200)}`);
                  if (typeof patch.historyLimit === 'number' && Number.isInteger(patch.historyLimit) && patch.historyLimit >= 0) applied.push(`historyLimit=${patch.historyLimit}`);
                  if (typeof patch.includeUsage === 'boolean') applied.push(`includeUsage=${patch.includeUsage}`);
                  if (patch.playStyle) applied.push('playStyle');
                  if (patch.presentation) applied.push('presentation');
                  if (!applied.length) return { ok: false, reason: 'No valid settings fields were provided.' };
                  // Functional updater ensures two patches emitted in the same Architect turn compose without clobbering each other.
                  setSettings((cur) => {
                    const next: Settings = { ...cur };
                    if (typeof patch.model === 'string' && patch.model.trim()) {
                      const m = patch.model.trim().slice(0, 200);
                      next.model = m;
                      if (next.provider?.model !== m) next.provider = undefined;
                      if (next.reasoning?.model !== m) next.reasoning = undefined;
                    }
                    if (typeof patch.historyLimit === 'number' && Number.isInteger(patch.historyLimit) && patch.historyLimit >= 0) next.historyLimit = patch.historyLimit;
                    if (typeof patch.includeUsage === 'boolean') next.includeUsage = patch.includeUsage;
                    if (patch.playStyle) next.playStyle = { ...(cur.playStyle ?? DEFAULT_PLAY_STYLE), ...patch.playStyle };
                    if (patch.presentation) next.presentation = { ...DEFAULT_PRESENTATION, ...cur.presentation, ...patch.presentation };
                    return next;
                  });
                  toast.push(`Story Architect updated settings: ${applied.join(', ')}`, 'ok');
                  return { ok: true, applied };
                }}
                onCreate={createStoryWithProtection}
                onCancel={() => openHomeTab('library')}
              />
              </Suspense>
            </main>
          )}
          {homeTab === 'models' && (
            <Suspense fallback={<p className="note" role="status">Loading…</p>}>
              <HomeModels settings={settings} apiKey={apiKey} apply={next => {
                if (next.baseUrl !== settings.baseUrl) setApiKey('');
                setSettings(next);
                toast.push(`Default: ${next.model} · ${next.provider?.name ?? 'Auto'}${next.provider?.serviceTier ? ` · ${next.provider.serviceTier}` : ''}`, 'ok');
              }} />
            </Suspense>
          )}
          {homeTab === 'settings' && (
            <main>
              <Suspense fallback={<p className="note" role="status">Loading…</p>}>
                <SettingsPanel
                  {...settingsPanelProps}
                  pageMode
                  initialSection={settingsSection}
                  onOpenChangelog={() => openHomeTab('changelog')}
                  onBackToLibrary={() => openHomeTab('library')}
                />
              </Suspense>
            </main>
          )}
          {homeTab === 'changelog' && (
            <main>
              <Suspense fallback={<p className="note" role="status">Loading…</p>}>
                <ChangelogPage appVersion={appVersion} onOpenSettings={() => openHomeTab('settings', 'updates')} />
              </Suspense>
            </main>
          )}
        </div>
        <nav className="mobile-nav" aria-label="Mobile workspace navigation">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              aria-current={homeTab === item.id ? 'page' : undefined}
              onClick={() => openHomeTab(item.id)}
            >
              <Icon kind={item.icon} size={20} />
              <span>{item.shortLabel}</span>
            </button>
          ))}
        </nav>
        <div className="sr" role="status" aria-live="polite">{status}</div>
        {recoveryShown && <RecoveryKeyDialog recoveryKey={recoveryShown.key} label={recoveryShown.label} onDone={() => setRecoveryShown(null)} />}
        {!recoveryShown && reopenDialog}
        <Toasts toasts={toast.toasts} onDismiss={toast.dismiss} />
      </div>
    );
  }

  const onLocalEndpoint = isLocalModelEndpoint(settings.baseUrl);
  // F25: Base header dollar display on the active connection rather than historical spend.
  const showHeaderCost = presentation.showCost !== false && !onLocalEndpoint;
  const showHeaderContext = presentation.showContextMeter !== false;

  const hasSceneArt = Boolean(
    (story.scene.background && story.scene.background !== 'none')
    || (story.scene.foreground && story.scene.foreground !== 'none'),
  );
  const fixedCharPanel = sheetsOn && !!protagHit && charPanelOpen && viewportW >= 1200 && !theaterMode;
  const clearStageActive = presentation.clearStageOnGenerate === true && busy;
  const awaitingStageProse = clearStageActive && (!activePreview || !activePreview.turn.narration.trim());
  const narrationBackdrop = presentation.narrationBackdrop ?? 52;
  const firstLive = liveFrom(story);

  return (
    <div
      className="app reader"
      data-layout={presentation.layout ?? 'reader'}
      data-char-panel={fixedCharPanel ? 'on' : 'off'}
      data-focus-header={presentation.focusHeader ? 'on' : undefined}
      data-peeking={peekingScene ? 'on' : undefined}
      data-clearing-stage={awaitingStageProse ? 'on' : undefined}
      style={{
        '--reading-font': `${presentation.fontSize}px`,
        '--compact-scale': presentation.compactTextScale / 100,
        '--scene-opacity': presentation.backgroundOpacity / 100,
        '--text-backdrop': presentation.phoneTextBackdrop / 100,
        '--read-backdrop': narrationBackdrop / 100,
        ...readingColorVars(presentation.readingColors),
      } as CSSProperties}
    >
      <a className="skip" href="#draft" onClick={(e) => {
        // Following the link would add a step to the history, and Back would seem to do nothing.
        e.preventDefault();
        composerRef.current?.focus();
      }}>Skip to the director input</a>
      {sheetsOn && protagHit && charPanelOpen && (
        <CharacterPanel
          story={story}
          variant={fixedCharPanel ? 'fixed' : 'overlay'}
          onClose={toggleCharPanel}
          onUpdateStory={updateStory}
          onOpenAllSheets={(sheetId) => openSheets(sheetId ? { sheetId } : undefined)}
          onUpdateSheetsNow={pendingSheetPlan.waitingTurns > 0 ? () => void runSheetAiNow(story) : undefined}
          updatingSheets={sheetUpdating?.storyId === story.id}
          busy={busy}
        />
      )}
      <header className="bar reader-bar">
        <button type="button" className="ghost library-back" aria-label="Back to Library" title="Back to Library" disabled={busy} onClick={() => void returnToLibrary()}><Icon kind="back" /></button>
        <h1 className="reader-title" title={story.title}>{story.title}</h1>
        {!!story.playthroughs?.length && (
          <button type="button" className="ghost playthroughs-open" aria-label={`Playthroughs: ${activePlaythrough(story).name}`} title="Switch playthrough" aria-haspopup="dialog" onClick={() => setRunsOpen(true)}>
            <Icon kind="branch" size={18} /><span>{activePlaythrough(story).name}</span>
          </button>
        )}
        {labOpen && <span className="lab-badge" title={LAB_BADGE_TIP}>LAB</span>}
        {localOpen && !localSnap.remote && <span className="lab-badge" title="Stored locally in this browser (offline). Syncs automatically when connected to your SillyNexus server.">LOCAL</span>}
        <HeaderMeter
          story={story}
          session={session}
          account={account}
          showCost={showHeaderCost}
          showContextMeter={showHeaderContext}
          onOpen={() => { setPanel('inspector'); refreshAccount(); }}
        />
        <SaveIndicator save={open.save} onRetry={() => { setStaleDismissedKey(null); void store().flush(); }} />
        {!labOpen && !localOpen && <button type="button" className="ghost lock-open" aria-label="Lock story" title="Lock story" disabled={busy} onClick={() => void lockStory()}><Icon kind="lock" size={18} /><span className="lock-text">Lock</span></button>}
        <button
          type="button"
          className="ghost layout-toggle"
          aria-pressed={theaterMode}
          title={theaterMode ? 'Switch to classic reader' : 'Switch to Theater VN mode'}
          onClick={() => {
            const nextLayout = theaterMode ? 'reader' : 'theater';
            if (nextLayout === 'theater') setCharPanelOpen(false);
            setSettings({ ...settings, presentation: { ...presentation, layout: nextLayout } });
          }}
        >
          <Icon kind="theater" /><span className="btn-label">{theaterMode ? 'Theater' : 'Reader'}</span>
        </button>
        <button ref={sceneBtnRef} type="button" className="ghost scene-open" aria-pressed={sceneMode} title={sceneMode ? 'Show story' : 'View scene'} onClick={() => { if (!sceneMode) sceneScroll.current = scrollerRef.current?.scrollTop ?? null; setSceneMode((v) => !v); sceneBtnRef.current?.focus(); }}>
          <Icon kind={sceneMode ? 'story' : 'scene'} /><span className="btn-label">{sceneMode ? 'Show story' : 'View scene'}</span>
        </button>
        <button type="button" className="ghost models-open" title="Models" disabled={busy} onClick={() => openModels('narration')}><Icon kind="models" /><span className="btn-label">Models</span></button>
        <button type="button" className="ghost settings-open" title="Settings" aria-haspopup="dialog" aria-expanded={panel === 'menu'} disabled={busy} onClick={() => setPanel('menu')}><Icon kind="settings" /><span className="btn-label">Settings</span></button>
      </header>
      {updateReady && <UpdateBanner busy={busy} beforeReload={async () => {
        const r = await store().flush();
        // Another tab saved first, so what was played here is not stored yet.
        if (!r.ok && localCtl.getSnapshot().open?.newer) await localCtl.reloadOpen();
      }} />}
      {(() => {
        const failKey = stale ?? (open.save.state === 'failed' && !(localOpen && open.newer) ? `failed:${open.save.message ?? ''}` : null);
        if (failKey && staleDismissedKey !== failKey) {
          return (
            <div className="newer-banner stale" role="alert" data-testid="stale-banner">
              <span className="stale-msg">
                {stale ?? `Could not save: ${open.save.message ?? 'Unknown error.'}`}{' '}
                {labOpen ? LAB_STALE_NOTE : keptAs ? `Copy saved as “${keptAs}”.` : 'Retry, save a separate copy, or discard unsaved changes.'}
              </span>
              <span className="stale-actions">
                {!stale && open.save.state === 'failed' && (
                  <button type="button" className="ghost" onClick={() => { setStaleDismissedKey(null); void store().flush(); }}>Retry save</button>
                )}
                {!keptAs && !labOpen && (
                  <button type="button" className="ghost" onClick={() => { if (localOpen) void duplicateLocalVersion(); else setKeepMine(true); }}>
                    Keep my version as a separate story…
                  </button>
                )}
                <button type="button" className="ghost danger" onClick={() => void discardAndReopen()}>Discard my changes and reopen</button>
                <button type="button" className="ghost stale-dismiss" aria-label="Hide save warning" title="Hide banner" onClick={() => setStaleDismissedKey(failKey)}>✕</button>
              </span>
            </div>
          );
        }
        if (open.newer) {
          return (
            <div className="newer-banner" role="status">
              <span>A newer version of this story was saved in another tab or device.{localOpen ? ' Turns played only here are kept as another playthrough.' : ''}{busy ? ' Reloading stops the reply being written.' : ''}</span>
              <button type="button" className="ghost" onClick={() => void reloadNewer()}>Reload</button>
            </div>
          );
        }
        return null;
      })()}
      {vaultNotice && <p className="note vault-notice" role="status">{vaultNotice}</p>}
      {open.brokenMedia?.length ? <p className="note vault-notice" role="status" data-testid="broken-media">{brokenMediaNotice(open.brokenMedia.length)}</p> : null}
      <main className="theatre">
        <section
          className="play"
          aria-label="Story"
          data-scene={sceneMode ? 'on' : undefined}
          data-has-art={hasSceneArt ? 'on' : 'off'}
          onClick={(e) => { if (sceneMode && !(e.target as HTMLElement).closest('.scene-open')) setSceneMode(false); }}
        >
          <div className="scene-canvas">
            <Scene scenery={story.scene.scenery} time={story.scene.time} backgrounds={story.backgrounds} foregrounds={story.foregrounds} background={story.scene.background} foreground={story.scene.foreground} foregroundLabel={story.scene.foregroundLabel}
              onOpenForeground={viewportW >= 900 && !sceneMode && !peekingScene && !busy ? openGalleryFromScene : undefined} />
          </div>
          <div className="narrative" aria-label="Narration" tabIndex={0} aria-live="off" ref={scrollerRef} {...scrollHandlers} inert={sceneMode}>
            <div className="reading-column">
            {buildFromStoryPreview && (
              <div className="card stack" style={{ marginBottom: 14 }} role="region" aria-label="Proposed sheets from story">
                <h3>Proposed sheets from story</h3>
                <p className="hint">{buildFromStoryPreview.changes.length} proposed changes across {buildFromStoryPreview.sheets.length} sheets. Apply to save them, or Discard to keep your current sheets.</p>
                <div className="stack tight">
                  {buildFromStoryPreview.sheets.map((sh) => (
                    <details key={sh.id}>
                      <summary><strong>{sh.name}</strong>{sh.isProtagonist ? ' (Protagonist)' : ''}</summary>
                      <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.84rem' }}>{sh.text}</pre>
                    </details>
                  ))}
                </div>
                <div className="row tight">
                  <button type="button" disabled={busy} onClick={() => {
                    updateStory((s) => applyBuiltSheets(s, buildFromStoryPreview));
                    setBuildFromStoryPreview(null);
                    toast.push('Sheets built from story.', 'ok');
                  }}>Apply</button>
                  <button type="button" className="ghost" onClick={() => setBuildFromStoryPreview(null)}>Discard</button>
                </div>
              </div>
            )}
            {(story.chapters.length > 0 || (story.arcs?.length ?? 0) > 0 || (story.codexSuggestions?.length ?? 0) > 0 || packaging?.storyId === story.id || pendingBlocks.length > 1 || (pkg?.storyId === story.id && pkg.error)) && (
              <div className="row tight wrap" style={{ marginBottom: 10, justifyContent: 'center' }}>
                <button type="button" className="chapter-marker" disabled={busy} onClick={() => setPanel('memory')}>
                  {packaging?.storyId === story.id
                    ? `Packaging chapter ${packaging.index + 1} of ${packaging.total}…`
                    : pkg?.storyId === story.id && pkg.error
                      ? `${pkg.manual ? 'Manual' : 'Automatic'} summary failed — open Memory to retry`
                      : pendingBlocks.length > 1
                        ? `${pendingBlocks.length} chapters are ready to package — open Memory`
                        : `${(story.arcs?.length ?? 0) > 0 ? `${story.arcs!.length} part${story.arcs!.length === 1 ? '' : 's'} · ` : ''}${story.chapters.length} chapter${story.chapters.length === 1 ? '' : 's'} summarized · turns 1–${memoryEndTurn(story)} travel as summaries`}
                </button>
                {(story.codexSuggestions?.length ?? 0) > 0 && (
                  <button type="button" className="chapter-marker" disabled={busy} onClick={() => setPanel('codex')}>
                    {story.codexSuggestions!.length} codex {story.codexSuggestions!.length === 1 ? 'suggestion' : 'suggestions'}
                  </button>
                )}
              </div>
            )}
            {displayedTurns.length === 0 && (hasOpeningChoice(story) ? (
              <OpeningChooser title={story.title} premise={resolveOpeningUser(story.premise, story)} openings={story.openings.map((o) => ({ ...o, narration: resolveOpeningUser(o.narration, story) }))} busy={busy} generateDisabled={busy || blockedTurn}
                onChoose={chooseOpening} onGenerate={() => void run(null, story, 'Opening')} />
            ) : (
              <div className="story-start">
                <h2>{story.title}</h2>
                <p>{resolveOpeningUser(story.premise, story) || 'A new story, waiting for your first move.'}</p>
                <button type="button" disabled={busy || blockedTurn} onClick={() => void run(null, story, 'Opening')}>Begin the story</button>
                <p className="hint">{emptyStoryHint(story.play?.protagonistControl ?? 'directed')}</p>
              </div>
            ))}
            {displayedTurns.map((t, i) => {
              const isLatestTurn = i === displayedTurns.length - 1;
              const isPreviewTurn = activePreview?.turn.id === t.id;
              const isRevealingTurn = revealing?.id === t.id && !reduced;
              // A turn is only drawn again when one of these changes, so what is new on every render must not reach the past ones.
              return (
              <TurnView key={`${runId}:${t.id}`} turn={t} openings={story.openings} authoredInput={story.play?.protagonistControl === 'own'} index={i} latest={isLatestTurn} busy={busy} retryable={retryableAt(i)} actions={stableActionsFor(i)} presentation={presentation}
                pending={isPreviewTurn} streaming={isPreviewTurn && activePreview.streaming}
                round={isPreviewTurn ? activePreview.round : undefined}
                activity={isPreviewTurn ? activePreview.activity : undefined}
                editable={i >= firstLive} rewindable={i >= firstLive && !!t.snapshot} branchable={i === story.turns.length - 1 || !!story.turns[i + 1]?.snapshot} reducedMotion={reduced}
                customMenus={story.play?.menus?.custom}
                sheetUpdating={sheetUpdating?.storyId === story.id && sheetUpdating.turnId === t.id}
                sheetPendingCount={isLatestTurn ? pendingSheetPlan.waitingTurns : 0}
                onCancelSheetUpdate={cancelSheetUpdate}
                onRunSheetUpdate={sheetAiOn ? runSheetUpdateForOpen : undefined}
                onUndoSheetChanges={undoSheetChanges}
                onApplyReviewSheets={applyReviewSheets}
                onDiscardReviewSheets={discardReviewSheets}
                revealFrom={isRevealingTurn ? revealing.from : undefined} revealKey={isRevealingTurn ? revealing.key : undefined} revealDock={isRevealingTurn ? revealDock : null}
                onRevealDone={isRevealingTurn ? () => setRevealing((current) => current?.id === t.id ? null : current) : undefined} onRevealProgress={scrollReading} />
              );
            })}
            {unfinished && (
              <section className="card stack unfinished-reply" aria-labelledby="unfinished-title">
                <h3 id="unfinished-title">This reply was cut short</h3>
                <Narration text={visibleNarration(unfinished.text)} speed={presentation.wordsPerMinute} onDone={nothing} onProgress={nothing} customMenus={story.play?.menus?.custom} />
                <p className="hint">Keep it and Extend goes on from there.{unfinished.staged ? ' The sheet changes or dice rolls made for it are not kept.' : ''}{unfinished.later ? ` The ${plural(unfinished.later, 'turn', 'turns')} after the one you retried will be removed.` : ''}</p>
                <div className="row tight">
                  <button type="button" onClick={() => void keepPartialReply(unfinished)}>Keep what arrived</button>
                  <button type="button" className="ghost" onClick={discardPartialReply}>Discard</button>
                </div>
              </section>
            )}
            {busy && (
              <div className={awaitingStageProse ? 'stage-anchor' : undefined}>
                <p className="waiting" role="status">
                  <span className="quill" aria-hidden="true" /> {status}
                </p>
              </div>
            )}
            </div>
          </div>
          <div ref={setRevealDock} className="reveal-dock" hidden={sceneMode || peekingScene} />
          {!sceneMode && (
            <button
              type="button"
              className={`peek-scene-btn${peekingScene ? ' active' : ''}`}
              aria-label="Hold to view scene"
              aria-pressed={peekingScene}
              title="Hold to hide text and view the scene"
              onPointerDown={(e) => {
                try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
                setPeekingScene(true);
              }}
              onPointerUp={() => setPeekingScene(false)}
              onPointerCancel={() => setPeekingScene(false)}
              onBlur={() => setPeekingScene(false)}
              onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setPeekingScene(true); } }}
              onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setPeekingScene(false); } }}
            >
              <Icon kind="scene" size={18} />
            </button>
          )}
          <Composer
            ref={composerRef}
            story={story}
            presentation={presentation}
            busy={busy}
            savedDraft={drafts.read(story.id)}
            onDraft={(text) => drafts.write(story.id, text, localOpen)}
            blockedTurn={blockedTurn}
            sceneMode={sceneMode}
            error={error}
            onOpenConnection={() => { setError(null); setPanel('settings'); }}
            retryableLast={retryableAt(story.turns.length - 1)}
            characterPanelOpen={charPanelOpen && !!protagHit}
            waitingForSheetUpdate={waitingForSheetUpdate ? { onSendNow: () => sheetSkipWaitRef.current?.() } : null}
            impersonate={impersonate}
            fateArmed={fateArmed}
            onToggleFate={() => setFateArmed((v) => !v)}
            onPlotNudge={() => updateStory((s) => ({ ...s, sceneDirection: { text: pickPlotNudge(s.sceneDirection?.text), scope: 'next_turn' } }))}
            onSend={(text) => void run(text)}
            onSendOoc={(oocText, rawDraft) => void run(oocText, story, 'OOC', rawDraft)}
            onContinue={() => void run('', story, 'Continue', null)}
            onImpersonate={() => { if (impersonate.open) cancelImpersonate(); else void startImpersonate('protagonist'); }}
            onImpersonateMode={(mode) => void startImpersonate(mode)}
            onRegenerateImpersonate={() => void startImpersonate(impersonate.mode)}
            onCloseImpersonate={cancelImpersonate}
            onRetry={(guidance) => void actionsFor(story.turns.length - 1).retry(guidance).then((done) => { if (done && guidance) composerRef.current?.clearIfMatches(guidance); })}
            onEraseLast={() => actionsFor(story.turns.length - 1).deleteMessage()}
            onStop={() => abortRef.current?.abort()}
            onOpenMenu={() => setPanel('menu')}
            onToggleCharacterPanel={() => {
              if (protagHit) toggleCharPanel();
              else openSheets();
            }}
            onOpenGallery={() => { setGalleryFocus(undefined); setPanel('gallery'); }}
            onOpenMemory={() => setPanel('memory')}
            onOpenInspector={() => setPanel('inspector')}
            onSetSceneDirection={(dir) => updateStory((s) => ({ ...s, sceneDirection: dir ?? undefined }))}
          />
        </section>
      </main>
      <div className="sr" role="status" aria-live="polite">{status}</div>
      {panel && (
        <Drawer title={panelTitle} wide={panel === 'inspector' || panel === 'studio'} catalogue={panel === 'models'} onClose={() => setPanel(panel === 'models' ? modelsReturnPanel : null)}>
          {suspended}
        </Drawer>
      )}
      {keepMineDialog}
      {maintenance && <Suspense fallback={<p role="status">Loading…</p>}>
        {maintenance === 'reconcile'
          ? <ReconcileDialog story={story} endpoint={settings.baseUrl} fallbackModel={settingsOnConnection(settings).model} onClose={() => setMaintenance(null)} run={runReconciliation} apply={saveReconciliation} />
          : <UpdateStoryDialog story={story} endpoint={settings.baseUrl} playStyle={settings.playStyle ?? DEFAULT_PLAY_STYLE} onClose={() => setMaintenance(null)} apply={saveStoryUpdate} />}
      </Suspense>}
      {runsOpen && (
        <PlaythroughsDialog
          story={story}
          blocked={runsBlocked}
          readable={!!localOpen}
          sources={labOpen ? [] : [
            ...localSnap.stories.map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, readable: true, needsPassword: false,
              detail: `No password · ${s.playthroughs ? `${s.playthroughs} playthroughs` : `${s.turns} ${s.turns === 1 ? 'turn' : 'turns'}`}` })),
            ...snap.library.map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, readable: false, detail: 'Protected with a password', needsPassword: !(masterSnap.unlocked && masterVault.hasStorySecret(s.id)) })),
          ].filter((s) => s.id !== story.id).sort((x, y) => Number(sameTitle(y.title) === sameTitle(story.title)) - Number(sameTitle(x.title) === sameTitle(story.title)) || x.title.localeCompare(y.title) || y.updatedAt - x.updatedAt)}
          onOpen={(id) => changeRuns((s) => openPlaythrough(s, id))}
          onCreate={(content, name) => changeRuns((s) => addOpenPlaythrough(s, content, name))}
          onRename={(id, name) => changeRuns((s) => ({ ...renamePlaythrough(s, id, name), updatedAt: Date.now() }))}
          onDelete={async (id) => {
            const used = collectMediaRefs(story);
            await changeRuns((s) => removePlaythrough(s, id));
            const now = openNow();
            if (now) store().releaseMedia(now.epoch, used);
          }}
          onAbsorb={absorbLibraryStory}
          onClose={() => setRunsOpen(false)}
        />
      )}
      {recoveryShown && <RecoveryKeyDialog recoveryKey={recoveryShown.key} label={recoveryShown.label} onDone={() => setRecoveryShown(null)} />}
      <Toasts toasts={toast.toasts} onDismiss={toast.dismiss} />
    </div>
  );
}
