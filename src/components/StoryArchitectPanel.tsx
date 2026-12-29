import { useEffect, useRef, useState } from 'react';
import type { ChatMessage, Settings, Story } from '../core/types.ts';
import type { StudioDraft } from '../core/storyStudio.ts';
import type { LibraryCharacter } from '../core/characterLibrary.ts';
import {
  callMcpBatch,
  connectMcpServer,
  deleteMcpServer,
  disconnectMcpServer,
  listMcpServers,
  readMcpResource,
  requestGenerate,
  requestGenerateImage,
  requestModelProviders,
  requestModels,
  saveMcpServer,
  scaffoldMcpServer,
  webBrowseBatch,
  webFetchImagesBatch,
  webImagePreviewUrl,
  webSearchBatch,
  type ClientMcpServer,
  type ScaffoldMcpRequest,
  type WebBrowserPage,
  type WebSearchHit,
} from '../api.ts';
import {
  DEFAULT_ARCHITECT_PERMISSIONS,
  runArchitectTurn,
  type ArchitectChatItem,
  type ArchitectMediaAddItem,
  type ArchitectModelChoice,
  type ArchitectMediaSummary,
  type ArchitectPermissions,
  type ArchitectSettingsPatch,
  type ArchitectStoryCatalogItem,
  type ArchitectToolTrace,
} from '../core/storyArchitect.ts';
import { validateEndpoint } from '../core/endpoint.ts';
import { estimateTokens } from '../core/prompts.ts';
import { fromBase64, sniffImage } from '../core/media.ts';
import { fmtUsd } from '../core/spend.ts';
import { Drawer, Field, handleTablistKeyDown } from './common.tsx';
import { Markdown } from './Markdown.tsx';
import { ModelBadge } from './ModelBadge.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { reasoningProfile } from '../core/reasoning.ts';
import './StoryArchitectPanel.css';

interface PreviewThumb {
  label: string;
  url: string;
  character?: string;
}

export interface StoryArchitectPanelProps {
  settings: Settings;
  apiKey: string;
  hasKey: boolean;
  draft: StudioDraft;
  onDraftChange: (next: StudioDraft) => void;
  coverThumb: PreviewThumb | null;
  backgroundThumbs: PreviewThumb[];
  foregroundThumbs: PreviewThumb[];
  onAddMedia: (items: ArchitectMediaAddItem[]) => Promise<string[]>;
  onImportLibraryCharacters: (namesOrIds: string[]) => Promise<{ imported: string[]; missing: string[] }>;
  libraryCharacters: LibraryCharacter[];
  existingStories: ArchitectStoryCatalogItem[];
  onReadExistingStory: (id: string, password?: string) => Promise<{ ok: true; story: Story } | { ok: false; needsPassword?: boolean; title?: string; reason: string }>;
  onPatchSettings?: (patch: ArchitectSettingsPatch) => Promise<{ ok: true; applied: string[] } | { ok: false; reason: string }>;
  imageModel: string;
  onImageModelChange?: (model: string) => void;
  onGoToSave: () => void;
  onOpenManualTab: (tab: 'story' | 'media' | 'casts' | 'advanced') => void;
}

type SideTab = 'draft' | 'browser' | 'mcp';

const EMPTY_MCP_FORM = {
  id: '',
  name: '',
  transport: 'stdio' as 'stdio' | 'http',
  command: '',
  args: '[]',
  cwd: '',
  env: '',
  url: '',
  bearerToken: '',
  headers: '',
};

const QUICK_PROMPTS = [
  {
    title: 'Build full story in 1 batch',
    prompt: 'Build a complete, vivid English story draft from scratch (world, cast of 3–4 distinct characters with a protagonist, 3–4 keyword-triggered lorebook entries, 2 playable openings, and art prompts). Ask me what genre if I haven\'t picked one — or start with a tense dark-fantasy maritime mystery.',
  },
  {
    title: 'Import from my MCP server',
    prompt: 'Inspect my connected MCP servers, discover their tools/resources, and list what stories or characters are available so I can choose which one to import into this draft along with its artwork.',
  },
  {
    title: 'Research web & grab artwork',
    prompt: 'Search the web for visual and historical inspiration for my current story idea, open the best reference pages in the internal browser, summarize useful lore, and show me the best candidate cover and scene images to import.',
  },
  {
    title: 'Reuse my stories & Characters',
    prompt: 'Inspect my Character Library and existing SillyNexus stories list so we can import favorite characters or spin off a fresh storyline connected to my existing worlds.',
  },
];

export function StoryArchitectPanel({
  settings,
  apiKey,
  hasKey,
  draft,
  onDraftChange,
  coverThumb,
  backgroundThumbs,
  foregroundThumbs,
  onAddMedia,
  onImportLibraryCharacters,
  libraryCharacters,
  existingStories,
  onReadExistingStory,
  onPatchSettings,
  imageModel,
  onImageModelChange,
  onGoToSave,
  onOpenManualTab,
}: StoryArchitectPanelProps) {
  const [sideTab, setSideTab] = useState<SideTab>('draft');
  const [perms, setPerms] = useState<ArchitectPermissions>({ ...DEFAULT_ARCHITECT_PERMISSIONS });
  const [modelChoice, setModelChoice] = useState<ArchitectModelChoice | null>(null);
  const [pickingModel, setPickingModel] = useState(false);
  const architectModel = modelChoice?.model || settings.model;
  const [reasoningOverride, setReasoningOverride] = useState('');
  const [chat, setChat] = useState<ArchitectChatItem[]>([]);
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [liveText, setLiveText] = useState('');
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveTool, setLiveTool] = useState('');
  const reasoningLogRef = useRef('');
  const [liveTraces, setLiveTraces] = useState<ArchitectToolTrace[]>([]);
  const [undoStack, setUndoStack] = useState<StudioDraft[]>([]);
  const [totalCost, setTotalCost] = useState(0);
  const [lastCachePct, setLastCachePct] = useState<number | null>(null);
  const [totalBatchedOps, setTotalBatchedOps] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const browserAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const mcpImageCacheRef = useRef<Map<string, { type: string; base64: string }>>(new Map());
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Internal Browser state
  const [browserQuery, setBrowserQuery] = useState('');
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<WebSearchHit[]>([]);
  const [activePage, setActivePage] = useState<WebBrowserPage | null>(null);
  const [grabbingUrl, setGrabbingUrl] = useState<string | null>(null);
  const [grabMsg, setGrabMsg] = useState<string | null>(null);

  // MCP Hub state
  const [mcpServers, setMcpServers] = useState<ClientMcpServer[]>([]);
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [mcpForm, setMcpForm] = useState(EMPTY_MCP_FORM);
  const mcpRef = useRef<ClientMcpServer[]>([]);
  mcpRef.current = mcpServers;

  // Local password prompt for encrypted standalone stories (never sent to LLM!) — serialized via queue & aborted cleanly on Stop/unmount
  const [unlockReq, setUnlockReq] = useState<{ id: string; title: string; error?: string; resolve: (pw: string | null) => void } | null>(null);
  const [unlockPw, setUnlockPw] = useState('');
  const unlockReqRef = useRef(unlockReq);
  unlockReqRef.current = unlockReq;

  // Local code-review & env-secret prompt before scaffolding/running a generated MCP server
  const [scaffoldReq, setScaffoldReq] = useState<{ spec: ScaffoldMcpRequest; resolve: (approved: { env?: Record<string, string> } | null) => void } | null>(null);
  const [scaffoldEnvText, setScaffoldEnvText] = useState('');
  const [scaffoldEnvErr, setScaffoldEnvErr] = useState<string | null>(null);
  const scaffoldReqRef = useRef(scaffoldReq);
  scaffoldReqRef.current = scaffoldReq;
  const promptQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const cancelPendingPrompts = () => {
    setUnlockPw('');
    setScaffoldEnvText('');
    setScaffoldEnvErr(null);
    if (unlockReqRef.current) {
      const r = unlockReqRef.current;
      unlockReqRef.current = null;
      setUnlockReq(null);
      r.resolve(null);
    }
    if (scaffoldReqRef.current) {
      const r = scaffoldReqRef.current;
      scaffoldReqRef.current = null;
      setScaffoldReq(null);
      r.resolve(null);
    }
  };

  const enqueuePrompt = <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = promptQueueRef.current.then(fn, fn);
    promptQueueRef.current = next.catch(() => undefined);
    return next;
  };

  // Manual MCP builder inside MCP Hub
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builder, setBuilder] = useState({
    name: 'My Platform Gallery',
    toolName: 'list_items',
    toolDesc: 'Fetch story or character entries from my platform API',
    inputSchema: '{"type":"object","properties":{"query":{"type":"string"}}}',
    handlerCode: 'const res = await ctx.fetch(ctx.env.PLATFORM_URL + "/stories?q=" + encodeURIComponent(args.query || ""), { headers: ctx.env.PLATFORM_TOKEN ? { Authorization: "Bearer " + ctx.env.PLATFORM_TOKEN } : {} });\nreturn await res.json();',
    env: '{"PLATFORM_URL":"https://api.example.com","PLATFORM_TOKEN":""}',
  });

  useEffect(() => {
    mountedRef.current = true;
    void listMcpServers().then((r) => {
      if (!mountedRef.current) return;
      if (r.ok) setMcpServers(r.servers);
      else setMcpError(r.message);
    }, () => {});
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      browserAbortRef.current?.abort();
      cancelPendingPrompts();
    };
  }, []);

  useEffect(() => {
    if (!unlockReq && !scaffoldReq) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancelPendingPrompts();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [unlockReq, scaffoldReq]);

  useEffect(() => {
    const end = chatEndRef.current;
    const container = end?.parentElement;
    if (!end || !container) return;
    // Only auto-scroll if the reader is already near the bottom so scrolling up to read never gets hijacked.
    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distFromBottom < 140) {
      container.scrollTop = container.scrollHeight;
    }
  }, [chat.length, liveTraces.length, liveText, liveReasoning]);

  const askLocalPassword = (id: string, title: string, error?: string): Promise<string | null> =>
    enqueuePrompt(() => new Promise((resolve) => {
      if (!mountedRef.current || abortRef.current?.signal.aborted) return resolve(null);
      let settled = false;
      const done = (v: string | null) => {
        if (settled) return;
        settled = true;
        abortRef.current?.signal.removeEventListener('abort', onAbort);
        resolve(v);
      };
      const onAbort = () => {
        if (mountedRef.current) { setUnlockReq(null); setUnlockPw(''); }
        done(null);
      };
      abortRef.current?.signal.addEventListener('abort', onAbort, { once: true });
      setUnlockPw('');
      setUnlockReq({ id, title, error, resolve: done });
    }));

  const readStoryWithLocalPrompt = async (id: string): Promise<{ ok: true; story: Story } | { ok: false; reason: string }> => {
    const first = await onReadExistingStory(id);
    if (first.ok) return first;
    if (!first.needsPassword) return { ok: false, reason: first.reason };
    // Ask user locally in the browser; password never leaves client RAM or reaches the LLM.
    let err: string | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const pw = await askLocalPassword(id, first.title || id, err);
      if (!pw) return { ok: false, reason: 'User declined to unlock this password-protected story.' };
      const retry = await onReadExistingStory(id, pw);
      if (retry.ok) return retry;
      err = retry.reason;
      if (!retry.needsPassword) return { ok: false, reason: retry.reason };
    }
    return { ok: false, reason: 'Could not unlock the story after 3 attempts.' };
  };

  const mediaSummary = (): ArchitectMediaSummary => ({
    hasCover: !!coverThumb,
    backgrounds: backgroundThumbs.map((b) => ({ label: b.label })),
    foregrounds: foregroundThumbs.map((f) => ({ label: f.label, character: f.character })),
  });

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || busyRef.current) return;
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) {
      setChat((c) => [...c, { id: `e-${Date.now()}`, role: 'assistant', text: '', error: ep.reason, at: Date.now() }]);
      return;
    }
    if (!hasKey) {
      setChat((c) => [...c, { id: `e-${Date.now()}`, role: 'assistant', text: '', error: 'Connect your AI provider in Settings → Connection first.', at: Date.now() }]);
      return;
    }

    if (!overrideText) setInput('');
    const snapshotBefore = structuredClone(draftRef.current);
    setChat((c) => [...c, { id: `u-${Date.now()}`, role: 'user', text, at: Date.now() }]);
    busyRef.current = true;
    setBusy(true);
    setLiveText('');
    setLiveReasoning('');
    setLiveTool('');
    reasoningLogRef.current = '';
    setLiveTraces([]);
    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const res = await runArchitectTurn(text, history, {
        settings,
        endpoint: ep.url,
        modelChoice: modelChoice ?? undefined,
        reasoningOverride: reasoningOverride.trim() || undefined,
        permissions: perms,
        mcpImageCache: mcpImageCacheRef.current,
        getDraft: () => draftRef.current,
        setDraft: (next) => {
          draftRef.current = next;
          if (mountedRef.current) onDraftChange(next);
        },
        getMediaSummary: mediaSummary,
        addMedia: onAddMedia,
        importLibraryCharacters: onImportLibraryCharacters,
        listLibraryCharacters: () => libraryCharacters,
        listExistingStories: () => existingStories,
        readExistingStory: readStoryWithLocalPrompt,
        updateAppSettings: onPatchSettings
          ? onPatchSettings
          : async () => ({ ok: false, reason: 'App settings changes are not wired in this view.' }),
        getMcpServers: () => mcpRef.current,
        generate: (body, sig, onDelta) => requestGenerate(ep.url, apiKey, body, sig, onDelta),
        webSearch: (queries, maxResults, sig) => webSearchBatch(queries, maxResults, sig),
        webBrowse: (urls, opts) => webBrowseBatch(urls, opts),
        webFetchImages: (urls, sig) => webFetchImagesBatch(urls, sig),
        generateImage: async (prompt, aspectRatio, sig) => {
          if (sig.aborted) return { ok: false, message: 'Cancelled.' };
          const im = imageModel.trim();
          if (!im) return { ok: false, message: 'Set an image model ID in the Media tab first.' };
          const size = aspectRatio === '1:1' ? '1024x1024' : '1024x1536';
          const g = await requestGenerateImage(ep.url, apiKey, im, prompt, size);
          if (!g.ok) return { ok: false, message: g.message };
          const bytes = fromBase64(g.data);
          if (!bytes) return { ok: false, message: 'Could not decode image.' };
          const sn = sniffImage(bytes);
          if (!sn.ok) return { ok: false, message: sn.reason };
          return { ok: true, bytes, type: sn.type };
        },
        callMcpBatch: (calls, sig) => callMcpBatch(calls, sig),
        readMcpResource: (serverId, uri, sig) => readMcpResource(serverId, uri, sig),
        scaffoldMcpServer: async (spec) => {
          const approval = await enqueuePrompt(() => new Promise<{ env?: Record<string, string> } | null>((resolve) => {
            if (!mountedRef.current || abortRef.current?.signal.aborted) return resolve(null);
            let settled = false;
            const done = (v: { env?: Record<string, string> } | null) => {
              if (settled) return;
              settled = true;
              abortRef.current?.signal.removeEventListener('abort', onAbort);
              resolve(v);
            };
            const onAbort = () => {
              if (mountedRef.current) { setScaffoldReq(null); setScaffoldEnvText(''); setScaffoldEnvErr(null); }
              done(null);
            };
            abortRef.current?.signal.addEventListener('abort', onAbort, { once: true });
            setScaffoldEnvText('');
            setScaffoldEnvErr(null);
            setScaffoldReq({ spec, resolve: done });
          }));
          if (!approval) return { ok: false, message: 'User declined scaffolding this local MCP server.' };
          const built = await scaffoldMcpServer({ ...spec, ...(approval.env ? { env: approval.env } : {}) });
          if (!built.ok) return built;
          if (mountedRef.current) setMcpServers(built.servers);
          mcpRef.current = built.servers;
          return { ok: true, server: built.server };
        },
        onBrowserPages: (pages) => {
          if (!mountedRef.current) return;
          const firstOk = pages.find((p) => p.ok);
          if (firstOk) {
            setActivePage(firstOk);
            setBrowserQuery(firstOk.url);
          }
        },
        onTrace: (trace) => { if (mountedRef.current) setLiveTraces((cur) => [...cur, trace]); },
        onRoundStart: () => {
          if (!mountedRef.current) return;
          // A new round starts a new paragraph of thinking; earlier rounds stay in the log.
          if (reasoningLogRef.current && !reasoningLogRef.current.endsWith('\n\n')) reasoningLogRef.current += '\n\n';
          setLiveText('');
          setLiveTool('');
        },
        onStreamDelta: (d) => {
          if (!mountedRef.current) return;
          if (d.reasoning) {
            reasoningLogRef.current += d.reasoning;
            setLiveReasoning(reasoningLogRef.current);
          }
          if (d.content) setLiveText((cur) => cur + d.content);
          if (d.tool) setLiveTool(d.tool.name);
        },
      }, ac.signal);

      if (!mountedRef.current) return;
      const thoughts = reasoningLogRef.current.trim();

      if (JSON.stringify(snapshotBefore) !== JSON.stringify(draftRef.current)) {
        setUndoStack((s) => [...s.slice(-9), snapshotBefore]);
      }
      setTotalCost((c) => c + res.stats.costUsd);
      if (res.stats.cacheHitPct !== null) setLastCachePct(res.stats.cacheHitPct);
      setTotalBatchedOps((n) => n + res.stats.batchedOps);

      if (res.ok) {
        setHistory(res.history);
        setChat((c) => [...c, {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          reasoning: thoughts || res.reasoning,
          traces: res.traces,
          stats: res.stats,
          at: Date.now(),
        }]);
      } else {
        // Preserve completed tool receipts in conversation history so follow-up retries do not duplicate already-applied edits.
        if (res.traces.length > 0) setHistory(res.history);
        setChat((c) => [...c, {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: '',
          ...(thoughts ? { reasoning: thoughts } : {}),
          traces: res.traces,
          stats: res.stats,
          error: res.aborted ? 'Stopped.' : res.message,
          at: Date.now(),
        }]);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setChat((c) => [...c, {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: '',
        error: err instanceof Error ? err.message : 'Story Architect turn failed unexpectedly.',
        at: Date.now(),
      }]);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        setLiveText('');
        setLiveReasoning('');
        setLiveTool('');
        setLiveTraces([]);
      }
    }
  };

  const undoLastAi = () => {
    setUndoStack((stack) => {
      if (!stack.length) return stack;
      const prev = stack[stack.length - 1]!;
      draftRef.current = prev;
      onDraftChange(prev);
      return stack.slice(0, -1);
    });
  };

  // ---- Internal Browser direct actions ----
  const runBrowserInput = async (raw?: string) => {
    const q = (raw ?? browserQuery).trim();
    if (!q) return;
    browserAbortRef.current?.abort();
    const ac = new AbortController();
    browserAbortRef.current = ac;
    setBrowserBusy(true);
    setBrowserError(null);
    setGrabMsg(null);
    const looksLikeUrl = /^https?:\/\//i.test(q) || (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(q) && !q.includes(' '));
    try {
      if (looksLikeUrl) {
        const target = /^https?:\/\//i.test(q) ? q : `https://${q}`;
        const res = await webBrowseBatch([target], { renderJs: perms.renderJs, maxChars: 8000, signal: ac.signal });
        if (!mountedRef.current || ac.signal.aborted) return;
        if (!res.ok) { setBrowserError(res.message); return; }
        const page = res.pages[0];
        if (!page?.ok) { setBrowserError(page?.error || 'Could not load URL.'); return; }
        setActivePage(page);
        setBrowserQuery(page.url);
      } else {
        const res = await webSearchBatch([q], 8, ac.signal);
        if (!mountedRef.current || ac.signal.aborted) return;
        if (!res.ok) { setBrowserError(res.message); return; }
        const first = res.results[0];
        if (!first?.ok) { setBrowserError(first?.error || 'Search failed.'); return; }
        setSearchHits(first.results ?? []);
        setActivePage(null);
      }
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) setBrowserError(err instanceof Error ? err.message : 'Browser request failed.');
    } finally {
      if (mountedRef.current && browserAbortRef.current === ac) setBrowserBusy(false);
    }
  };

  const grabWebImage = async (url: string, slot: 'cover' | 'background' | 'foreground', defaultLabel: string) => {
    setGrabbingUrl(url);
    setGrabMsg(null);
    setBrowserError(null);
    const ac = new AbortController();
    browserAbortRef.current?.abort();
    browserAbortRef.current = ac;
    try {
      const res = await webFetchImagesBatch([url], ac.signal);
      if (!mountedRef.current || ac.signal.aborted) return;
      if (!res.ok) { setBrowserError(res.message); return; }
      const img = res.images[0];
      if (!img?.ok || !img.base64 || !img.type) { setBrowserError(img?.error || 'Invalid image.'); return; }
      const bytes = fromBase64(img.base64);
      if (!bytes) { setBrowserError('Could not decode downloaded image.'); return; }
      const label = (defaultLabel || activePage?.title || 'Web Art').slice(0, 60);
      await onAddMedia([{ slot, label, bytes, type: img.type }]);
      if (mountedRef.current) setGrabMsg(`Added "${label}" as ${slot}.`);
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) setBrowserError(err instanceof Error ? err.message : 'Could not import image.');
    } finally {
      if (mountedRef.current) setGrabbingUrl(null);
    }
  };

  // ---- MCP Hub actions ----
  const submitMcpForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setMcpError(null);
    try {
      const args = mcpForm.transport === 'stdio' ? JSON.parse(mcpForm.args || '[]') : undefined;
      if (args !== undefined && (!Array.isArray(args) || !args.every((x) => typeof x === 'string'))) {
        throw new Error('Arguments must be a JSON array of strings, e.g. ["-y", "@org/pkg"].');
      }
      const env = mcpForm.transport === 'stdio' && mcpForm.env.trim() ? JSON.parse(mcpForm.env) : undefined;
      if (env !== undefined && (!env || typeof env !== 'object' || Array.isArray(env))) {
        throw new Error('Environment variables must be a JSON object.');
      }
      const headers = mcpForm.transport === 'http' && mcpForm.headers.trim() ? JSON.parse(mcpForm.headers) : undefined;
      if (headers !== undefined && (!headers || typeof headers !== 'object' || Array.isArray(headers))) {
        throw new Error('Headers must be a JSON object.');
      }
      setMcpBusy('save');
      const res = await saveMcpServer({
        ...(mcpForm.id ? { id: mcpForm.id } : {}),
        name: mcpForm.name.trim(),
        transport: mcpForm.transport,
        ...(mcpForm.transport === 'stdio'
          ? { command: mcpForm.command.trim(), args, cwd: mcpForm.cwd.trim() || undefined, ...(env ? { env } : {}) }
          : { url: mcpForm.url.trim(), ...(mcpForm.bearerToken.trim() ? { bearerToken: mcpForm.bearerToken.trim() } : {}), ...(headers ? { headers } : {}) }),
      });
      if (!mountedRef.current) return;
      setMcpBusy(null);
      if (!res.ok) { setMcpError(res.message); return; }
      setMcpServers(res.servers);
      setMcpForm(EMPTY_MCP_FORM);
      setMcpFormOpen(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setMcpBusy(null);
      setMcpError(err instanceof Error ? err.message : 'Check JSON fields (args/env/headers).');
    }
  };

  const toggleMcpConnection = async (srv: ClientMcpServer) => {
    setMcpBusy(srv.id);
    setMcpError(null);
    try {
      const res = srv.status === 'connected' ? await disconnectMcpServer(srv.id) : await connectMcpServer(srv.id);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setMcpError(res.message);
        const refresh = await listMcpServers();
        if (mountedRef.current && refresh.ok) setMcpServers(refresh.servers);
        return;
      }
      setMcpServers(res.servers);
    } catch (err) {
      if (mountedRef.current) setMcpError(err instanceof Error ? err.message : 'Could not update MCP connection.');
    } finally {
      if (mountedRef.current) setMcpBusy(null);
    }
  };

  const removeMcp = async (id: string) => {
    setMcpBusy(id);
    setMcpError(null);
    try {
      const res = await deleteMcpServer(id);
      if (!mountedRef.current) return;
      if (res.ok) setMcpServers(res.servers);
      else setMcpError(res.message);
    } catch (err) {
      if (mountedRef.current) setMcpError(err instanceof Error ? err.message : 'Could not remove MCP server.');
    } finally {
      if (mountedRef.current) setMcpBusy(null);
    }
  };

  const connectedMcpCount = mcpServers.filter((s) => s.status === 'connected').length;

  return (
    <div className="arch-shell">
      <div className="arch-toolbar">
        <div className="arch-perms" role="group" aria-label="Story Architect permissions">
          <button type="button" className={`arch-perm-chip${perms.allowWeb ? ' on' : ''}`} aria-pressed={perms.allowWeb}
            onClick={() => setPerms((p) => ({ ...p, allowWeb: !p.allowWeb }))}>
            Web &amp; Browser {perms.allowWeb ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.renderJs ? ' on' : ''}`} aria-pressed={perms.renderJs}
            disabled={!perms.allowWeb}
            title="Use headless Chromium (Playwright) for JS-heavy pages and visual screenshots"
            onClick={() => setPerms((p) => ({ ...p, renderJs: !p.renderJs }))}>
            JS Render {perms.renderJs ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.allowMcp ? ' on' : ''}`} aria-pressed={perms.allowMcp}
            onClick={() => setPerms((p) => ({ ...p, allowMcp: !p.allowMcp }))}>
            MCP ({connectedMcpCount}) {perms.allowMcp ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.allowMcpBuilder ? ' on' : ''}`} aria-pressed={perms.allowMcpBuilder}
            disabled={!perms.allowMcp}
            title="Allow the agent to author & connect local Node.js MCP servers (every script requires your explicit code review before running)"
            onClick={() => setPerms((p) => ({ ...p, allowMcpBuilder: !p.allowMcpBuilder }))}>
            Build MCPs {perms.allowMcpBuilder ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.allowReadStories ? ' on' : ''}`} aria-pressed={perms.allowReadStories}
            title="Allow inspecting local/Master Vault stories (standalone encrypted stories prompt locally for your password)"
            onClick={() => setPerms((p) => ({ ...p, allowReadStories: !p.allowReadStories }))}>
            Read Stories {perms.allowReadStories ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.allowAppSettings ? ' on' : ''}`} aria-pressed={perms.allowAppSettings}
            title="Allow the agent to adjust default SillyNexus settings (default model, play style, reader presentation)"
            onClick={() => setPerms((p) => ({ ...p, allowAppSettings: !p.allowAppSettings }))}>
            App Settings {perms.allowAppSettings ? 'ON' : 'OFF'}
          </button>
          <button type="button" className={`arch-perm-chip${perms.allowImageGen ? ' on' : ''}`} aria-pressed={perms.allowImageGen}
            title="Allow BYOK AI image generation via /api/generate-image (requires image model in Media tab)"
            onClick={() => setPerms((p) => ({ ...p, allowImageGen: !p.allowImageGen }))}>
            AI Image Gen {perms.allowImageGen ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="arch-meta-bar">
          <button type="button" className="arch-model-card" onClick={() => setPickingModel(true)} disabled={busy}
            title="Choose the model for Story Architect turns, with the same browser as narration. Leave it on your default model to use it here too.">
            <ModelBadge small id={architectModel} />
            <span><strong>{architectModel || 'No model selected'}</strong><span>{modelChoice ? `Architect model${modelChoice.provider ? ` · ${modelChoice.provider.name}` : ''}` : 'Default model · choose the Architect model'}</span></span>
            <span aria-hidden="true">›</span>
          </button>
          {modelChoice && (
            <button type="button" className="ghost small-btn" disabled={busy} onClick={() => setModelChoice(null)}>Use default model</button>
          )}
          <select
            className="arch-model-input"
            style={{ width: 168 }}
            value={reasoningOverride}
            onChange={(e) => setReasoningOverride(e.target.value)}
            aria-label="Architect reasoning effort"
            title="Optional reasoning effort override for Story Architect turns."
          >
            <option value="">Reasoning: default</option>
            <option value="off">Reasoning: off</option>
            <option value="low">Reasoning: low</option>
            <option value="medium">Reasoning: medium</option>
            <option value="high">Reasoning: high</option>
          </select>
          {perms.allowImageGen && onImageModelChange && (
            <input
              className="arch-model-input"
              style={{ width: 150 }}
              value={imageModel}
              onChange={(e) => onImageModelChange(e.target.value)}
              placeholder="Image model ID…"
              aria-label="Architect image model"
              title="Image generation model ID used when AI Image Gen is ON (e.g. flux-schnell)."
            />
          )}
          <span className="arch-meter" title="Cumulative Story Architect spend, last prompt cache hit %, and batched tool operations">
            {fmtUsd(totalCost)}{lastCachePct !== null ? ` · ${lastCachePct}% cache` : ''}{totalBatchedOps > 0 ? ` · ${totalBatchedOps} ops` : ''}
          </span>
          {undoStack.length > 0 && (
            <button type="button" className="ghost small-btn" disabled={busy} onClick={undoLastAi}>Undo AI edit</button>
          )}
          {chat.length > 0 && (
            <button type="button" className="ghost small-btn" disabled={busy} onClick={() => { setChat([]); setHistory([]); mcpImageCacheRef.current.clear(); }}>Clear chat</button>
          )}
        </div>
      </div>

      <div className="arch-workspace">
        {/* LEFT: Conversational Story Architect Chat */}
        <section className="arch-chat-col" aria-label="Story Architect chat">
          <div className="arch-col-head">
            <h3>Story Architect Agent</h3>
            <span className="hint">Batch-optimized · cached prefix</span>
          </div>

          <div className="arch-messages">
            {chat.length === 0 && !busy && (
              <div className="arch-empty">
                <p>
                  Chat naturally to build, refine, or import an entire storyline. The agent knows SillyNexus inside out — it edits your live draft in parallel batches, searches and browses the web to grab artwork, imports characters from your Character Library, reads existing stories (with your local unlock), and connects to your MCP servers.
                </p>
                <div className="arch-quick-grid">
                  {QUICK_PROMPTS.map((qp) => (
                    <button key={qp.title} type="button" className="arch-quick-btn" onClick={() => void sendMessage(qp.prompt)}>
                      <strong>{qp.title}</strong>
                      <span>{qp.prompt.slice(0, 110)}…</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {chat.map((m) => (
              <div key={m.id} className={`arch-msg ${m.role}`}>
                {m.reasoning && <ReasoningDisclosure text={m.reasoning} tokens={m.stats?.reasoningTokens} />}
                {m.traces && m.traces.length > 0 && <TraceList traces={m.traces} timed />}
                {m.text && (m.role === 'assistant'
                  ? <div className="prose arch-md"><Markdown text={m.text} /></div>
                  : <div className="arch-user-text">{m.text}</div>)}
                {m.error && <div className="arch-msg-err" role="alert">{m.error}</div>}
                {m.stats && m.stats.rounds > 0 && (
                  <div className="arch-msg-stats">
                    {m.stats.rounds} round{m.stats.rounds === 1 ? '' : 's'}
                    {m.stats.toolCalls > 0 ? ` · ${m.stats.toolCalls} call${m.stats.toolCalls === 1 ? '' : 's'} (${m.stats.batchedOps} ops)` : ''}
                    {m.stats.cacheHitPct !== null ? ` · ${m.stats.cacheHitPct}% cache` : ''}
                    {m.stats.costUsd > 0 ? ` · ${fmtUsd(m.stats.costUsd)}` : ''}
                    {m.stats.changed ? '' : ' · draft not changed'}
                  </div>
                )}
              </div>
            ))}

            {busy && (
              <div className="arch-msg assistant" aria-live="polite" aria-busy="true">
                {liveReasoning && <ReasoningDisclosure text={liveReasoning} live={!liveText} />}
                {liveTraces.length > 0 && <TraceList traces={liveTraces} />}
                {liveText
                  ? <div className="prose arch-md"><Markdown text={liveText} partial /></div>
                  : <div className="arch-live-status" role="status"><span className="arch-live-dot" aria-hidden="true" />{liveTool ? `Calling ${liveTool}…` : liveReasoning ? 'Thinking…' : 'Waiting for the model…'}</div>}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form className="arch-composer" onSubmit={(e) => { e.preventDefault(); void sendMessage(); }}>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder="Describe the story to build, ask to import from an MCP server, search the web for art, or adjust SillyNexus settings… (Enter to send, Shift+Enter for newline)"
              disabled={busy}
            />
            <div className="arch-composer-actions">
              <span className="hint">{hasKey ? 'Press Enter to send' : 'Connect your AI in Settings → Connection'}</span>
              <div className="row tight">
                {busy ? (
                  <button type="button" className="ghost small-btn danger-text" onClick={() => { abortRef.current?.abort(); cancelPendingPrompts(); }}>Stop</button>
                ) : (
                  <button type="submit" className="primary small-btn" disabled={!input.trim()}>Send</button>
                )}
              </div>
            </div>
          </form>
          {pickingModel && (
            <Drawer title="Story Architect model" catalogue onClose={() => setPickingModel(false)}>
              <ModelPicker
                key={settings.baseUrl}
                endpoint={settings.baseUrl}
                selected={architectModel}
                provider={modelChoice ? modelChoice.provider ?? null : settings.provider}
                load={(signal) => requestModels(settings.baseUrl, apiKey, signal)}
                loadProviders={(id, signal) => requestModelProviders(settings.baseUrl, id, signal, apiKey)}
                onSelect={(id, model, provider) => {
                  // Picking Auto explicitly overrides a pinned global provider; only "Use default model" resets to null.
                  setModelChoice({
                    model: id,
                    provider: provider ?? null,
                    ...(id === settings.model && settings.reasoning ? { reasoning: settings.reasoning } : model ? { reasoning: reasoningProfile(model, settings.baseUrl) } : {}),
                  });
                  setPickingModel(false);
                }}
                onClose={() => setPickingModel(false)}
              />
            </Drawer>
          )}
        </section>

        {/* RIGHT: Live Draft + Internal Browser + MCP Hub */}
        <section className="arch-side-col" aria-label="Architect workspace panel">
          <div className="arch-col-head">
            <div className="arch-subtabs" role="tablist" aria-label="Architect side views">
              <button type="button" role="tab" aria-selected={sideTab === 'draft'} tabIndex={sideTab === 'draft' ? 0 : -1} className={sideTab === 'draft' ? 'on' : ''} onClick={() => setSideTab('draft')} onKeyDown={(e) => handleTablistKeyDown(e, ['draft', 'browser', 'mcp'] as const, sideTab, setSideTab)}>
                Live Draft
              </button>
              <button type="button" role="tab" aria-selected={sideTab === 'browser'} tabIndex={sideTab === 'browser' ? 0 : -1} className={sideTab === 'browser' ? 'on' : ''} onClick={() => setSideTab('browser')} onKeyDown={(e) => handleTablistKeyDown(e, ['draft', 'browser', 'mcp'] as const, sideTab, setSideTab)}>
                Browser{activePage?.images?.length ? ` (${activePage.images.length} img)` : ''}
              </button>
              <button type="button" role="tab" aria-selected={sideTab === 'mcp'} tabIndex={sideTab === 'mcp' ? 0 : -1} className={sideTab === 'mcp' ? 'on' : ''} onClick={() => setSideTab('mcp')} onKeyDown={(e) => handleTablistKeyDown(e, ['draft', 'browser', 'mcp'] as const, sideTab, setSideTab)}>
                MCP Hub ({connectedMcpCount}/{mcpServers.length})
              </button>
            </div>
          </div>

          <div className="arch-side-body">
            {sideTab === 'draft' && (
              <>
                <div className="row between wrap">
                  <strong>{draft.title || 'Untitled Story Draft'}</strong>
                  <span className="arch-pill accent">{draft.playStyle.language || 'English'} · {draft.scenery}/{draft.time}</span>
                </div>

                {(coverThumb || backgroundThumbs.length > 0 || foregroundThumbs.length > 0) && (
                  <div className="arch-draft-media-strip">
                    {coverThumb && (
                      <div className="arch-thumb">
                        <img src={coverThumb.url} alt={coverThumb.label} />
                        <span>Cover</span>
                      </div>
                    )}
                    {backgroundThumbs.map((b, i) => (
                      <div key={`bg-${i}`} className="arch-thumb">
                        <img src={b.url} alt={b.label} />
                        <span>BG: {b.label}</span>
                      </div>
                    ))}
                    {foregroundThumbs.map((f, i) => (
                      <div key={`fg-${i}`} className="arch-thumb">
                        <img src={f.url} alt={f.label} />
                        <span>{f.character ? `${f.character}: ` : ''}{f.label}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <div className="row between"><strong className="hint">Premise</strong><button type="button" className="ghost small-btn" onClick={() => onOpenManualTab('story')}>Edit</button></div>
                  <p className="hint" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>
                    {draft.premise ? `${draft.premise.slice(0, 420)}${draft.premise.length > 420 ? '…' : ''}` : 'No premise yet — tell the Story Architect what you want to build.'}
                  </p>
                </div>

                <div>
                  <div className="row between"><strong className="hint">Cast ({draft.cast.length})</strong><button type="button" className="ghost small-btn" onClick={() => onOpenManualTab('casts')}>Edit</button></div>
                  <div className="arch-pill-list" style={{ marginTop: 6 }}>
                    {draft.cast.length === 0 ? <span className="hint">None yet</span> : draft.cast.map((c) => (
                      <span key={c.name} className={`arch-pill${c.isPlayer ? ' accent' : ''}`}>
                        {c.name}{c.isPlayer ? ' [PC]' : ''}{c.role ? ` · ${c.role.slice(0, 32)}` : ''}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="row between"><strong className="hint">Lorebook / Codex ({draft.codex.length})</strong><button type="button" className="ghost small-btn" onClick={() => onOpenManualTab('advanced')}>Edit</button></div>
                  <div className="arch-pill-list" style={{ marginTop: 6 }}>
                    {draft.codex.length === 0 ? <span className="hint">None yet</span> : draft.codex.map((e) => (
                      <span key={e.title} className="arch-pill">{e.pinned ? '📌 ' : ''}{e.title}</span>
                    ))}
                  </div>
                </div>

                <div>
                  <strong className="hint">Openings ({draft.openings.filter((o) => o.narration.trim()).length})</strong>
                  <div className="arch-pill-list" style={{ marginTop: 6 }}>
                    {draft.openings.filter((o) => o.narration.trim()).length === 0
                      ? <span className="hint">None yet</span>
                      : draft.openings.filter((o) => o.narration.trim()).map((o, i) => (
                        <span key={`${o.title}-${i}`} className="arch-pill">{o.title}</span>
                      ))}
                  </div>
                </div>

                {(draft.customMechanics || draft.mechanicsPack !== 'none') && (
                  <div className="arch-pill accent">
                    Mechanics: {draft.customMechanics
                      ? `Custom (${draft.customMechanics.sheets.length} sheets, ${draft.customMechanics.customStores?.length ?? 0} stores, ${draft.customMechanics.customFunctions?.length ?? 0} functions)`
                      : draft.mechanicsPack}
                  </div>
                )}

                <div className="row wrap" style={{ marginTop: 'auto', paddingTop: 8 }}>
                  <button type="button" className="ghost small-btn" onClick={() => onOpenManualTab('media')}>Media ({backgroundThumbs.length} BG / {foregroundThumbs.length} FG)</button>
                  <button type="button" className="primary small-btn" onClick={onGoToSave}>Review &amp; Save Story →</button>
                </div>
              </>
            )}

            {sideTab === 'browser' && (
              <>
                <form className="arch-browser-bar" onSubmit={(e) => { e.preventDefault(); void runBrowserInput(); }}>
                  <input
                    value={browserQuery}
                    onChange={(e) => setBrowserQuery(e.target.value)}
                    placeholder="Enter https:// URL or web search query…"
                    aria-label="Internal browser URL or search"
                  />
                  <button type="submit" className="primary small-btn" disabled={browserBusy || !browserQuery.trim()}>
                    {browserBusy ? 'Loading…' : 'Go'}
                  </button>
                </form>

                {browserError && <p className="arch-msg-err" role="alert">{browserError}</p>}
                {grabMsg && <p className="hint" role="status">{grabMsg}</p>}

                {!activePage && searchHits.length > 0 && (
                  <div className="stack tight">
                    <strong className="hint">Search results ({searchHits.length})</strong>
                    {searchHits.map((h) => (
                      <div key={h.url} className="arch-search-hit">
                        <button type="button" onClick={() => { setBrowserQuery(h.url); void runBrowserInput(h.url); }}>{h.title}</button>
                        <span className="hint" style={{ fontSize: '0.74rem' }}>{h.url}</span>
                        {h.snippet && <span className="hint" style={{ fontSize: '0.8rem' }}>{h.snippet}</span>}
                      </div>
                    ))}
                  </div>
                )}

                {activePage && (
                  <div className="stack tight">
                    <div className="row between wrap">
                      <strong>{activePage.title || activePage.url}</strong>
                      <span className="arch-pill">{activePage.engine === 'playwright' ? 'JS Rendered' : 'Fast HTML'}</span>
                    </div>
                    {activePage.jsFallbackReason && <p className="hint">JS Render fallback: {activePage.jsFallbackReason}</p>}
                    {activePage.screenshotBase64 && (
                      <img className="arch-browser-shot" src={`data:image/jpeg;base64,${activePage.screenshotBase64}`} alt={`Preview of ${activePage.title || activePage.url}`} />
                    )}

                    {activePage.images && activePage.images.length > 0 && (
                      <div className="stack tight">
                        <strong className="hint">Page images ({activePage.images.length}) — click to import into story</strong>
                        <div className="arch-img-grid">
                          {activePage.images.slice(0, 12).map((img) => (
                            <div key={img.url} className="arch-web-img-card">
                              <img src={webImagePreviewUrl(img.url)} alt={img.alt || 'Web image'} loading="lazy" />
                              <span className="hint" style={{ fontSize: '0.72rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={img.alt || img.url}>
                                {img.alt || img.url.split('/').pop()}
                              </span>
                              <div className="arch-web-img-actions">
                                <button type="button" className="ghost" disabled={grabbingUrl === img.url} onClick={() => void grabWebImage(img.url, 'cover', img.alt)}>Cover</button>
                                <button type="button" className="ghost" disabled={grabbingUrl === img.url} onClick={() => void grabWebImage(img.url, 'background', img.alt)}>+BG</button>
                                <button type="button" className="ghost" disabled={grabbingUrl === img.url} onClick={() => void grabWebImage(img.url, 'foreground', img.alt)}>+FG</button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activePage.links && activePage.links.length > 0 && (
                      <details>
                        <summary className="hint">Links ({activePage.links.length})</summary>
                        <div className="stack tight" style={{ marginTop: 6 }}>
                          {activePage.links.slice(0, 15).map((l) => (
                            <button key={l.url} type="button" className="ghost small-btn" style={{ textAlign: 'left' }}
                              onClick={() => { setBrowserQuery(l.url); void runBrowserInput(l.url); }}>
                              {l.ref} {l.text}
                            </button>
                          ))}
                        </div>
                      </details>
                    )}

                    {activePage.text && (
                      <details open>
                        <summary className="hint">Readable text</summary>
                        <div className="arch-readable" style={{ marginTop: 6 }}>{activePage.text}</div>
                      </details>
                    )}
                  </div>
                )}

                {!activePage && searchHits.length === 0 && !browserBusy && (
                  <p className="hint">
                    Search the web or open any public URL here (or let the Story Architect browse for you). All URLs are SSRF-checked and every imported image is validated and optimized locally.
                  </p>
                )}
              </>
            )}

            {sideTab === 'mcp' && (
              <>
                <div className="row between wrap">
                  <span className="hint">Connect local (stdio) or remote (Streamable HTTP) MCP servers — or build one locally.</span>
                  <div className="row tight wrap">
                    <button type="button" className="ghost small-btn" onClick={() => { setBuilderOpen((v) => !v); setMcpFormOpen(false); }}>
                      {builderOpen ? 'Close Builder' : '+ Build Local MCP'}
                    </button>
                    <button type="button" className="primary small-btn" onClick={() => { setMcpForm(EMPTY_MCP_FORM); setMcpFormOpen((v) => !v); setBuilderOpen(false); }}>
                      {mcpFormOpen ? 'Cancel' : '+ Add MCP Server'}
                    </button>
                  </div>
                </div>

                {mcpError && <p className="arch-msg-err" role="alert">{mcpError}</p>}

                {builderOpen && (
                  <form className="arch-mcp-form" onSubmit={async (e) => {
                    e.preventDefault();
                    setMcpError(null);
                    try {
                      const schema = builder.inputSchema.trim() ? JSON.parse(builder.inputSchema) : { type: 'object', properties: {} };
                      if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('Input JSON Schema must be a JSON object.');
                      const env = builder.env.trim() ? JSON.parse(builder.env) : undefined;
                      if (env !== undefined && (!env || typeof env !== 'object' || Array.isArray(env))) throw new Error('Environment variables must be a JSON object.');
                      setMcpBusy('scaffold');
                      const res = await scaffoldMcpServer({
                        name: builder.name.trim(),
                        tools: [{ name: builder.toolName.trim(), description: builder.toolDesc.trim(), inputSchema: schema, handlerCode: builder.handlerCode }],
                        ...(env ? { env } : {}),
                      });
                      if (!mountedRef.current) return;
                      setMcpBusy(null);
                      if (!res.ok) { setMcpError(res.message); return; }
                      setMcpServers(res.servers);
                      setBuilderOpen(false);
                    } catch (err) {
                      if (!mountedRef.current) return;
                      setMcpBusy(null);
                      setMcpError(err instanceof Error ? err.message : 'Check JSON fields.');
                    }
                  }}>
                    <strong>Local MCP Server Builder</strong>
                    <span className="hint">Generates a zero-dependency Node.js stdio MCP script under your local data folder and connects it live.</span>
                    <Field label="Server name"><input required value={builder.name} onChange={(e) => setBuilder({ ...builder, name: e.target.value })} /></Field>
                    <Field label="Tool name"><input required value={builder.toolName} onChange={(e) => setBuilder({ ...builder, toolName: e.target.value })} /></Field>
                    <Field label="Tool description"><input required value={builder.toolDesc} onChange={(e) => setBuilder({ ...builder, toolDesc: e.target.value })} /></Field>
                    <Field label="Input JSON Schema"><input value={builder.inputSchema} onChange={(e) => setBuilder({ ...builder, inputSchema: e.target.value })} /></Field>
                    <Field label="Async JS handler body — receives (args, ctx: { fetch, crypto, URL, env })">
                      <textarea rows={4} style={{ fontFamily: 'var(--mono)', fontSize: '0.78rem' }} required value={builder.handlerCode} onChange={(e) => setBuilder({ ...builder, handlerCode: e.target.value })} />
                    </Field>
                    <Field label="Environment variables / tokens JSON (optional, saved server-side only)">
                      <input value={builder.env} onChange={(e) => setBuilder({ ...builder, env: e.target.value })} />
                    </Field>
                    <button type="submit" className="primary small-btn" disabled={mcpBusy === 'scaffold'}>
                      {mcpBusy === 'scaffold' ? 'Building & Connecting…' : 'Build & Connect Local MCP'}
                    </button>
                  </form>
                )}

                {mcpFormOpen && (
                  <form className="arch-mcp-form" onSubmit={(e) => void submitMcpForm(e)}>
                    <Field label="Server name">
                      <input required value={mcpForm.name} onChange={(e) => setMcpForm({ ...mcpForm, name: e.target.value })} placeholder="my-story-gallery" />
                    </Field>
                    <Field label="Transport">
                      <select value={mcpForm.transport} onChange={(e) => setMcpForm({ ...mcpForm, transport: e.target.value as 'stdio' | 'http' })}>
                        <option value="stdio">Local process (stdio)</option>
                        <option value="http">Streamable HTTP (HTTPS or localhost)</option>
                      </select>
                    </Field>
                    {mcpForm.transport === 'stdio' ? (
                      <>
                        <Field label="Command / executable">
                          <input required value={mcpForm.command} onChange={(e) => setMcpForm({ ...mcpForm, command: e.target.value })} placeholder="npx or node or python" />
                        </Field>
                        <Field label="Arguments (JSON array)">
                          <input value={mcpForm.args} onChange={(e) => setMcpForm({ ...mcpForm, args: e.target.value })} placeholder='["-y", "@org/my-gallery-mcp"]' />
                        </Field>
                        <Field label="Working directory (optional)">
                          <input value={mcpForm.cwd} onChange={(e) => setMcpForm({ ...mcpForm, cwd: e.target.value })} placeholder="Leave blank for default" />
                        </Field>
                        <Field label="Environment variables JSON (optional, saved server-side only)">
                          <input value={mcpForm.env} onChange={(e) => setMcpForm({ ...mcpForm, env: e.target.value })} placeholder='{"GALLERY_TOKEN":"..."}' />
                        </Field>
                      </>
                    ) : (
                      <>
                        <Field label="Endpoint URL">
                          <input required value={mcpForm.url} onChange={(e) => setMcpForm({ ...mcpForm, url: e.target.value })} placeholder="https://api.example.com/mcp or http://localhost:3333/mcp" />
                        </Field>
                        <Field label="Bearer token (optional, never echoed back to browser)">
                          <input type="password" value={mcpForm.bearerToken} onChange={(e) => setMcpForm({ ...mcpForm, bearerToken: e.target.value })} placeholder="Optional API token" />
                        </Field>
                        <Field label="Extra headers JSON (optional)">
                          <input value={mcpForm.headers} onChange={(e) => setMcpForm({ ...mcpForm, headers: e.target.value })} placeholder='{"X-Workspace":"main"}' />
                        </Field>
                      </>
                    )}
                    <button type="submit" className="primary small-btn" disabled={mcpBusy === 'save'}>
                      {mcpBusy === 'save' ? 'Saving…' : 'Save MCP Server'}
                    </button>
                  </form>
                )}

                {mcpServers.length === 0 && !mcpFormOpen && (
                  <p className="hint">
                    No MCP servers configured yet. Add one to let the Story Architect discover tools lazily and import stories, characters, and artwork straight from your external platforms.
                  </p>
                )}

                {mcpServers.map((srv) => (
                  <div key={srv.id} className="arch-mcp-card">
                    <div className="row between wrap">
                      <strong>{srv.name}</strong>
                      <span className={`arch-status-dot ${srv.status}`}>{srv.status}</span>
                    </div>
                    <span className="hint" style={{ fontFamily: 'var(--mono)', fontSize: '0.76rem' }}>
                      {srv.transport === 'stdio' ? `${srv.command} ${(srv.args ?? []).join(' ')}` : srv.url}
                    </span>
                    {srv.error && <span className="arch-msg-err">{srv.error}</span>}
                    <div className="row tight wrap">
                      <button type="button" className="small-btn" disabled={mcpBusy === srv.id || !srv.enabled} onClick={() => void toggleMcpConnection(srv)}>
                        {mcpBusy === srv.id ? 'Working…' : srv.status === 'connected' ? 'Disconnect' : 'Connect'}
                      </button>
                      <button type="button" className="ghost small-btn" disabled={mcpBusy === srv.id} onClick={async () => {
                        setMcpBusy(srv.id);
                        setMcpError(null);
                        try {
                          const nextEnabled = !srv.enabled;
                          const res = await saveMcpServer({ id: srv.id, name: srv.name, transport: srv.transport, enabled: nextEnabled, ...(srv.transport === 'stdio' ? { command: srv.command, args: srv.args, cwd: srv.cwd } : { url: srv.url }) });
                          if (!mountedRef.current) return;
                          if (!res.ok) setMcpError(res.message);
                          else setMcpServers(res.servers);
                        } catch (err) {
                          if (mountedRef.current) setMcpError(err instanceof Error ? err.message : 'Could not update MCP server.');
                        } finally {
                          if (mountedRef.current) setMcpBusy(null);
                        }
                      }}>
                        {srv.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button type="button" className="ghost small-btn" onClick={() => {
                        setMcpForm({
                          id: srv.id,
                          name: srv.name,
                          transport: srv.transport,
                          command: srv.command ?? '',
                          args: JSON.stringify(srv.args ?? []),
                          cwd: srv.cwd ?? '',
                          env: '',
                          url: srv.url ?? '',
                          bearerToken: '',
                          headers: '',
                        });
                        setMcpFormOpen(true);
                      }}>Edit</button>
                      <button type="button" className="ghost small-btn danger-text" disabled={mcpBusy === srv.id} onClick={() => void removeMcp(srv.id)}>Remove</button>
                    </div>
                    {srv.tools.length > 0 && (
                      <details>
                        <summary className="hint">{srv.tools.length} tool{srv.tools.length === 1 ? '' : 's'} · {srv.resources.length} resource{srv.resources.length === 1 ? '' : 's'} (lazy-loaded on demand)</summary>
                        <div className="arch-pill-list" style={{ marginTop: 6 }}>
                          {srv.tools.map((t) => (
                            <span key={t.name} className="arch-pill" title={t.description}>{t.name}</span>
                          ))}
                        </div>
                      </details>
                    )}
                    {srv.logs.length > 0 && (
                      <details>
                        <summary className="hint">stderr logs ({srv.logs.length})</summary>
                        <div className="arch-logs" style={{ marginTop: 4 }}>{srv.logs.join('\n')}</div>
                      </details>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      </div>

      {scaffoldReq && (
        <div className="arch-unlock-backdrop" role="dialog" aria-modal="true" aria-label="Review and approve local MCP server">
          <form className="arch-unlock-card" style={{ width: 'min(620px, 100%)', maxHeight: '85vh', overflowY: 'auto' }} onSubmit={(e) => {
            e.preventDefault();
            setScaffoldEnvErr(null);
            let env: Record<string, string> | undefined;
            if (scaffoldEnvText.trim()) {
              try {
                const parsed = JSON.parse(scaffoldEnvText);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Env must be a JSON object.');
                env = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
              } catch (err) {
                setScaffoldEnvErr(err instanceof Error ? err.message : 'Invalid JSON in environment variables.');
                return;
              }
            }
            const r = scaffoldReq;
            setScaffoldReq(null);
            setScaffoldEnvText('');
            setScaffoldEnvErr(null);
            r.resolve({ ...(env ? { env } : {}) });
          }}>
            <h3 style={{ margin: 0 }}>Approve new local MCP server: “{scaffoldReq.spec.name}”?</h3>
            <p className="hint" style={{ margin: 0 }}>
              Review the generated Node.js tool handlers below before saving and launching this local MCP process. Any API keys or tokens you add in env stay on your local server and are never sent to the AI model.
            </p>
            {scaffoldReq.spec.tools.map((t) => (
              <div key={t.name} className="arch-mcp-card">
                <strong>{t.name}</strong>
                <span className="hint">{t.description}</span>
                <pre className="arch-logs" style={{ maxHeight: 160 }}>{t.handlerCode}</pre>
              </div>
            ))}
            <Field label="Optional environment secrets JSON (API keys, base URLs — stays local only)">
              <input value={scaffoldEnvText} onChange={(e) => setScaffoldEnvText(e.target.value)} placeholder='{"GALLERY_TOKEN":"..."}' />
            </Field>
            {scaffoldEnvErr && <p className="arch-msg-err" role="alert">{scaffoldEnvErr}</p>}
            <div className="row between">
              <button type="button" className="ghost" onClick={() => { const r = scaffoldReq; setScaffoldReq(null); setScaffoldEnvText(''); setScaffoldEnvErr(null); r.resolve(null); }}>Deny</button>
              <button type="submit" className="primary">Approve, Build &amp; Connect MCP</button>
            </div>
          </form>
        </div>
      )}

      {unlockReq && (
        <div className="arch-unlock-backdrop" role="dialog" aria-modal="true" aria-label="Unlock story for Story Architect">
          <form className="arch-unlock-card" onSubmit={(e) => {
            e.preventDefault();
            const r = unlockReq;
            const pw = unlockPw;
            setUnlockReq(null);
            setUnlockPw('');
            r.resolve(pw);
          }}>
            <h3 style={{ margin: 0 }}>Unlock “{unlockReq.title}” for Story Architect?</h3>
            <p className="hint" style={{ margin: 0 }}>
              The Story Architect asked to read this encrypted story as creative reference. Your password decrypts it locally in this browser only and is never sent to the AI model or server.
            </p>
            {unlockReq.error && <p className="arch-msg-err" role="alert">{unlockReq.error}</p>}
            <input
              type="password"
              autoFocus
              value={unlockPw}
              onChange={(e) => setUnlockPw(e.target.value)}
              placeholder="Story password (or recovery key)"
            />
            <div className="row between">
              <button type="button" className="ghost" onClick={() => {
                const r = unlockReq;
                setUnlockReq(null);
                setUnlockPw('');
                r.resolve(null);
              }}>Deny</button>
              <button type="submit" className="primary" disabled={!unlockPw.trim()}>Unlock &amp; Read Locally</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

/** Reasoning above a reply, folded like the narrator's. Shows provider-reported reasoning tokens when available, or a live estimate while thinking. */
function ReasoningDisclosure({ text, live = false, tokens }: { text: string; live?: boolean; tokens?: number }) {
  const reported = !live && typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : null;
  const count = reported ?? estimateTokens(text.trim());
  const estimated = reported === null;
  return (
    <details className="turn-disclosure reasoning arch-reasoning">
      <summary title={estimated ? 'Estimated reasoning tokens' : 'Reasoning tokens reported by the provider'}>
        <span aria-hidden="true">✧</span> {live ? 'Thinking' : 'Reasoning'} <span className="muted">· {estimated ? '~' : ''}{count.toLocaleString('en-US')} {count === 1 ? 'token' : 'tokens'}</span>
      </summary>
      <div className="reasoning-body">{text}</div>
    </details>
  );
}

function TraceList({ traces, timed = false }: { traces: ArchitectToolTrace[]; timed?: boolean }) {
  return (
    <div className="arch-traces">
      {traces.map((tr) => (
        <div key={tr.id} className={`arch-trace-item ${tr.ok ? 'ok' : 'fail'}`}>
          <span className="arch-trace-dot">{tr.ok ? '●' : '✕'}</span>
          <span className="arch-trace-tool">{tr.tool}</span>
          {tr.batchedCount > 1 && <span className="arch-trace-badge">×{tr.batchedCount} batch</span>}
          <span>{tr.summary}</span>
          {timed && <span className="hint">{tr.ms}ms</span>}
        </div>
      ))}
    </div>
  );
}
