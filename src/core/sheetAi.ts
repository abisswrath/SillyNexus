/**
 * Background Sheet AI updater (phase 2: ACT-1..30).
 * Reads the newest passage (up to 5 turns / 40,000 chars per request) with a cheap model
 * and applies free-text diffs cleanly without blocking reading or touching narration.
 */
import type { ChatBody, GenerateResponse, ProviderChoice, SheetUpdateRecord, Story, TextSheet, Turn } from './types.ts';
import type { ModelDescriptor } from './models.ts';
import type { ProviderDiscovery } from './providers.ts';
import type { TransportResult } from './runTurn.ts';
import type { SpendRequest } from './spend.ts';
import { DEFAULT_MEDIA_MODEL } from './defaults.ts';
import { localKeyApplies } from './endpoint.ts';
import { visibleProseOnly, visibleTurnText } from './notes.ts';
import { auxiliaryCast, profileMode } from './contextSettings.ts';
import { estimateTokens, render } from './prompts.ts';
import { providerParameter } from './providers.ts';
import { reasoningParameters } from './reasoning.ts';
import { normalizeUsage } from './usage.ts';
import {
  applySheetUpdate,
  findSheetByName,
  mentionedCast,
  sheetContextText,
  sheetTriggered,
  mergeManualEdits,
  SHEET_SECTIONS,
  type ApplyUpdateResult,
} from './sheets.ts';
import { fold } from './lines.ts';

export const SHEET_AI_TIMEOUT_MS = 60_000;
export const SHEET_AI_DEFAULT_MAX_TOKENS = 4096;
export const MAX_BATCH_TURNS = 5;
export const MAX_BATCH_CHARS = 40_000;
const MAX_WORLD_CHARS = 8_000;
const MAX_PROFILE_CHARS = 1_200;
const MAX_PROFILES = 5;

export function sheetAiModel(story: Story, endpoint: string, fallbackModel = ''): string {
  const own = story.sheets?.settings.model.trim() ?? '';
  if (own === DEFAULT_MEDIA_MODEL && !localKeyApplies(endpoint)) {
    return story.play?.model.trim() || fallbackModel.trim();
  }
  return own || story.play?.model.trim() || fallbackModel.trim();
}

export interface PendingBatchPlan {
  fromTurn: number;
  toTurn: number;
  waitingTurns: number;
  /** Number of requests needed if reading everything waiting right now. */
  requestsNeeded: number;
  /** True when >5 turns accumulated and auto-run should ask before firing (ACT-7). */
  needsConfirm: boolean;
}

/** Formats one turn for PASSAGE (ACT-11, ACT-13, ACT-14). */
export function formatPassageTurn(turn: Turn, oneBasedIndex: number, extensionOnly?: string): string {
  const lines = [`[Turn ${oneBasedIndex}]`];
  if (turn.kind === 'continue') {
    lines.push('Player: (asked the narrator to continue)');
  } else if (turn.kind === 'action' && turn.input.trim()) {
    lines.push(`Player: ${turn.input.trim()}`);
  }
  const narr = visibleProseOnly(extensionOnly ?? turn.narration).trim();
  if (narr) lines.push(`${extensionOnly !== undefined ? 'Narration (continued)' : 'Narration'}: ${narr}`);
  return lines.join('\n');
}

export function planPendingSheets(story: Story): PendingBatchPlan {
  const st = story.sheets;
  const total = story.turns.length;
  const from = Math.min(st?.readToTurn ?? total, total);
  const waiting = Math.max(0, total - from);
  if (waiting === 0) return { fromTurn: total, toTurn: total, waitingTurns: 0, requestsNeeded: 0, needsConfirm: false };

  let to = from;
  let chars = 0;
  while (to < total && to - from < MAX_BATCH_TURNS) {
    const chunk = formatPassageTurn(story.turns[to]!, to + 1);
    if (to > from && chars + chunk.length > MAX_BATCH_CHARS) break;
    chars += chunk.length;
    to++;
  }
  const requestsNeeded = Math.max(1, Math.ceil(waiting / MAX_BATCH_TURNS));
  return {
    fromTurn: from,
    toTurn: to,
    waitingTurns: waiting,
    requestsNeeded,
    needsConfirm: waiting > MAX_BATCH_TURNS,
  };
}

/** True when automatic Sheet AI should fire after the current reply (ACT-5, ACT-7, ACT-8). */
export function shouldAutoRunSheetAi(story: Story): boolean {
  const st = story.sheets;
  if (!st?.settings.enabled) return false;
  if (st.settings.updates === 'manual') return false;
  const plan = planPendingSheets(story);
  if (plan.waitingTurns === 0 || plan.needsConfirm) return false;
  // ACT-8: A standalone authored opening waits for the first real reply.
  if (story.turns.length === 1 && story.turns[0]!.source === 'author' && story.turns[0]!.kind === 'opening') return false;
  if (st.settings.updates === 'interval') {
    const every = Math.max(2, Math.min(5, Math.floor(st.settings.every || 3)));
    return plan.waitingTurns >= every;
  }
  return true;
}

function stripEmptySections(rendered: string): string {
  // Remove blocks whose heading has only whitespace before the next ALL-CAPS heading or EOF.
  const headings = new Set(['STORY SO FAR', 'WORLD', 'SHEETS', 'PROFILES', 'ALREADY RECORDED', 'PASSAGE']);
  const lines = rendered.split('\n');
  const blocks: Array<{ head: string; body: string[] }> = [];
  let cur: { head: string; body: string[] } | null = null;
  for (const line of lines) {
    if (headings.has(line.trim())) {
      cur = { head: line.trim(), body: [] };
      blocks.push(cur);
    } else if (cur) {
      cur.body.push(line);
    } else if (line.trim()) {
      blocks.push({ head: '', body: [line] });
    }
  }
  return blocks
    .filter((b) => !b.head || b.body.some((l) => l.trim().length > 0))
    .map((b) => (b.head ? `${b.head}\n${b.body.join('\n').trim()}` : b.body.join('\n').trim()))
    .join('\n\n')
    .trim();
}

export type SheetBuildResult =
  | { ok: true; body: ChatBody; maxNew: number; protagonistOnlyNew: boolean; sheetsIncluded: number }
  | { ok: false; reason: string };

function sheetAiContext(story: Story, passage: string) {
  const list = story.sheets?.list ?? [];
  const cast = auxiliaryCast(story, passage);
  const hidden = new Set(story.cast.filter((c) => profileMode(c) === 'dormant').map((c) => c.id));
  const available = list.filter((s) => !s.castId || !hidden.has(s.castId));
  const player = cast.find((c) => c.isPlayer);
  const heroSheet = available.find((s) => s.isProtagonist) ?? (player ? available.find((s) => s.castId === player.id) : undefined);
  const allNames = [...new Set([...story.cast.map((c) => c.name), ...list.map((s) => s.name)])];
  const mentioned = mentionedCast(story, passage);
  const linked = story.packs?.dynamicCast ? mentioned : undefined;
  const mentionedSheets = available.filter((s) =>
    s.status !== 'archived' && s.aiUpdates && (s === heroSheet || sheetTriggered(s, allNames, passage, linked)));
  return { cast, player, heroSheet, mentioned, mentionedSheets };
}

export function buildSheetUpdateRequest(
  story: Story,
  fromTurn: number,
  toTurn: number,
  endpoint: string,
  includeUsage: boolean,
  fallbackModel = '',
  opts: { extensionOnly?: string; buildFromStory?: boolean; memoryText?: string } = {},
): SheetBuildResult {
  const st = story.sheets;
  if (!st) return { ok: false, reason: 'Character sheets are not configured.' };
  const model = sheetAiModel(story, endpoint, fallbackModel);
  if (!model) return { ok: false, reason: 'Choose a sheet model in Character sheets settings first.' };
  if (!story.prompts.sheetUpdateTurn.includes('{{passage}}')) {
    return { ok: false, reason: 'The Sheet AI turn prompt must contain {{passage}}.' };
  }

  const reasoning = reasoningParameters(st.settings.reasoning, model, endpoint);
  if (!reasoning.ok) return { ok: false, reason: reasoning.reason };
  const routing = providerParameter(st.settings.provider, model, endpoint);
  if (!routing.ok) return { ok: false, reason: routing.reason };

  const turns = story.turns.slice(fromTurn, toTurn);
  const passage = turns
    .map((t, i) => formatPassageTurn(t, fromTurn + i + 1, i === turns.length - 1 ? opts.extensionOnly : undefined))
    .join('\n\n');

  const visible = turns.map((t, i) => visibleTurnText(t, i === turns.length - 1 ? opts.extensionOnly : undefined)).join('\n');
  const { cast, player, heroSheet, mentioned, mentionedSheets } = sheetAiContext(story, visible);
  const heroName = heroSheet?.name.trim() || player?.name.trim() || 'the protagonist';
  const needHero = !heroSheet;

  let maxNew = opts.buildFromStory ? 4 : 3;
  let protagonistOnlyNew = false;
  if (!st.settings.others) {
    maxNew = needHero ? 1 : 0;
    protagonistOnlyNew = true;
  }

  const sheetsText = mentionedSheets.length
    ? mentionedSheets.map((s) => `## ${s.name}\n${sheetContextText(s, true, visible) || '(empty)'}`).join('\n\n')
    : 'None yet';

  // WORLD: only when creating the protagonist sheet or building from story (7.2)
  let world = '';
  if (needHero || opts.buildFromStory) {
    const ruleEntries = story.packs?.codex === false ? [] : story.codex.filter((e) => e.pinned && e.category === 'rule').map((e) => `### ${e.title}\n${e.content.trim()}`);
    world = [story.premise.trim(), ...ruleEntries].filter(Boolean).join('\n\n').slice(0, MAX_WORLD_CHARS);
  }

  // PROFILES: characters mentioned in passage without a sheet (and not excluded), or receiving their first read (FIC-17)
  const excludedSet = new Set(st.excluded.map((x) => fold(x)));
  const profileLines: string[] = [];
  for (const c of cast) {
    if (profileLines.length >= MAX_PROFILES) break;
    const existing = st.list.find((s) => s.castId === c.id) ?? findSheetByName(st.list, c.name);
    if (!existing && !st.settings.others && !c.isPlayer) continue;
    const needsProfile = existing
      ? (existing.aiUpdates && existing.status !== 'archived' && !existing.firstReadDone && (mentionedSheets.includes(existing) || opts.buildFromStory))
      : (!excludedSet.has(fold(c.name)) && !excludedSet.has(fold(c.id)) && (c.isPlayer || opts.buildFromStory || mentioned.has(c.id)));
    if (!needsProfile) continue;
    const parts = [c.appearance.trim(), c.personality.trim(), c.notes.trim()].filter(Boolean).join('; ');
    const line = `${c.name}${c.role.trim() ? ` (${c.role.trim()})` : ''}${parts ? `: ${parts}` : ''}`.slice(0, MAX_PROFILE_CHARS);
    profileLines.push(line);
  }

  // ALREADY RECORDED: panel notes from these turns + manual out-of-band fixes
  const recordedLines: string[] = [];
  for (const t of turns) {
    if (t.panelSummary?.trim()) recordedLines.push(`- ${t.panelSummary.trim()}`);
  }
  for (const fix of st.manualFixes) {
    if (fix.trim()) recordedLines.push(`- ${fix.trim()}`);
  }

  const sysText = render(story.prompts.sheetUpdate, {
    sections: SHEET_SECTIONS.join(', '),
    name: heroName,
    maxNew: String(maxNew),
  }).trim();

  const userRaw = render(story.prompts.sheetUpdateTurn, {
    memory: opts.buildFromStory ? (opts.memoryText ?? '').trim() : '',
    world,
    sheets: sheetsText,
    profiles: profileLines.join('\n\n'),
    recorded: recordedLines.join('\n'),
    passage,
  });

  const maxTok = st.settings.maxTokens.trim();
  const parsedMax = maxTok && Number.isInteger(Number(maxTok)) && Number(maxTok) > 0 ? Number(maxTok) : SHEET_AI_DEFAULT_MAX_TOKENS;
  const rawTemp = (st.settings.temperature ?? '').trim();
  const parsedTemp = rawTemp !== '' && Number.isFinite(Number(rawTemp)) ? Number(rawTemp) : 0.2;

  const body: ChatBody = {
    model,
    messages: [
      { role: 'system', content: sysText },
      { role: 'user', content: stripEmptySections(userRaw) },
    ],
    temperature: parsedTemp,
    max_tokens: parsedMax,
    ...reasoning.params,
    ...routing.params,
    ...(includeUsage ? { include_usage: true } : {}),
  };

  return { ok: true, body, maxNew, protagonistOnlyNew, sheetsIncluded: mentionedSheets.length };
}

export interface SheetAiPricing {
  inputPerM: number | null;
  outputPerM: number | null;
  source: 'provider' | 'auto' | 'model' | 'unknown';
  label: string;
  /** True only when using Auto on a NanoGPT subscription-included model (fixed providers are pay-as-you-go). */
  subscriptionCovered: boolean;
}

/** Resolves effective USD/1M pricing for the Sheet AI, preferring a fixed provider's live quote over catalog defaults. */
export function resolveSheetAiPricing(
  choice: ProviderChoice | undefined,
  model: string,
  endpoint: string,
  descriptor?: ModelDescriptor,
  discovery?: ProviderDiscovery | null,
): SheetAiPricing {
  const routing = providerParameter(choice, model, endpoint);
  const activeChoice = routing.ok ? choice : undefined;
  const fixedId = activeChoice?.id ?? null;

  if (fixedId && discovery) {
    const exact = discovery.providers.find(
      (p) => p.id === fixedId && (p.serviceTier ?? undefined) === activeChoice?.serviceTier,
    ) ?? discovery.providers.find((p) => p.id === fixedId);
    if (exact && (exact.prices.input !== null || exact.prices.output !== null)) {
      return {
        inputPerM: exact.prices.input ?? descriptor?.inputPerM ?? null,
        outputPerM: exact.prices.output ?? descriptor?.outputPerM ?? null,
        source: 'provider',
        label: exact.name,
        subscriptionCovered: false,
      };
    }
  }

  const subOnAuto = localKeyApplies(endpoint) && !fixedId && descriptor?.subscriptionIncluded === true;
  if (discovery && (discovery.auto.prices.input !== null || discovery.auto.prices.output !== null)) {
    return {
      inputPerM: discovery.auto.prices.input ?? descriptor?.inputPerM ?? null,
      outputPerM: discovery.auto.prices.output ?? descriptor?.outputPerM ?? null,
      source: 'auto',
      label: 'Auto route',
      subscriptionCovered: subOnAuto,
    };
  }

  if (descriptor && (descriptor.inputPerM !== null || descriptor.outputPerM !== null)) {
    return {
      inputPerM: descriptor.inputPerM,
      outputPerM: descriptor.outputPerM,
      source: 'model',
      label: 'Model catalog',
      subscriptionCovered: subOnAuto,
    };
  }

  return {
    inputPerM: null,
    outputPerM: null,
    source: 'unknown',
    label: 'Price not reported',
    subscriptionCovered: false,
  };
}

export interface SheetUpdateEstimate {
  model: string;
  basis: 'pending' | 'projected';
  turnsCovered: number;
  waitingTurns: number;
  requestsNeeded: number;
  systemTokens: number;
  userTokens: number;
  inputTokens: number;
  estimatedOutputTokens: number;
  outputBasis: 'history' | 'typical' | 'first_sheet';
  maxOutputTokens: number;
  sheetsIncluded: number;
  pricing: SheetAiPricing;
  /** Baseline USD cost assuming 0% prompt cache (uncached input + typical output). Null if input price unknown. */
  inputCostUsd: number | null;
  typicalOutputCostUsd: number | null;
  estimatedTotalUsd: number | null;
  /** Worst-case USD cost if output fills `maxOutputTokens` (at 0% prompt cache). */
  maxTotalUsd: number | null;
}

const TYPICAL_TURN_CHARS = 1400; // ~350 tokens when no turns exist yet
const TYPICAL_DIFF_OUTPUT_TOKENS = 180;
const FIRST_SHEET_OUTPUT_TOKENS = 350;

/**
 * Pre-calculates token count and USD cost for the next Sheet AI request at 0% prompt cache.
 * Sheet AI's system prompt is ~450 tokens (below most providers' 1,024+ token KV-cache threshold)
 * and sheets + passage change on every call, so 0% cache is the honest real-world baseline.
 */
export function estimateNextSheetUpdate(
  story: Story,
  endpoint: string,
  fallbackModel: string,
  pricing: SheetAiPricing,
): SheetUpdateEstimate {
  const st = story.sheets;
  const model = sheetAiModel(story, endpoint, fallbackModel);
  const plan = planPendingSheets(story);
  const maxTok = st?.settings.maxTokens.trim() ?? '';
  const maxOutputTokens = maxTok && Number.isInteger(Number(maxTok)) && Number(maxTok) > 0 ? Number(maxTok) : SHEET_AI_DEFAULT_MAX_TOKENS;

  const player = story.cast.find((c) => c.isPlayer);
  const heroSheet = st?.list.find((s) => s.isProtagonist) ?? (player ? st?.list.find((s) => s.castId === player.id) : undefined);
  const needHero = !heroSheet;

  // Historical average output tokens from prior completed Sheet AI calls in this story
  const pastOutputs: number[] = [];
  for (const t of story.turns) {
    const rec = t.swipes?.[t.swipeIndex ?? 0]?.sheetUpdate ?? t.sheetUpdate;
    const out = rec?.usage?.completionTokens;
    if (typeof out === 'number' && out > 0) pastOutputs.push(out);
  }
  const outputBasis: SheetUpdateEstimate['outputBasis'] = pastOutputs.length > 0
    ? 'history'
    : needHero ? 'first_sheet' : 'typical';
  const estimatedOutputTokens = pastOutputs.length > 0
    ? Math.round(pastOutputs.slice(-6).reduce((a, b) => a + b, 0) / Math.min(pastOutputs.length, 6))
    : needHero ? FIRST_SHEET_OUTPUT_TOKENS : TYPICAL_DIFF_OUTPUT_TOKENS;

  let systemTokens = estimateTokens(story.prompts.sheetUpdate);
  let userTokens = 0;
  let sheetsIncluded = 0;
  let basis: 'pending' | 'projected' = 'projected';
  let turnsCovered = st?.settings.updates === 'interval' ? Math.max(2, Math.min(5, st.settings.every || 3)) : 1;

  if (st && plan.waitingTurns > 0) {
    const built = buildSheetUpdateRequest(story, plan.fromTurn, plan.toTurn, endpoint, true, fallbackModel);
    if (built.ok) {
      basis = 'pending';
      turnsCovered = plan.toTurn - plan.fromTurn;
      systemTokens = estimateTokens(built.body.messages[0]?.content ?? '');
      userTokens = estimateTokens(built.body.messages[1]?.content ?? '');
      sheetsIncluded = built.sheetsIncluded;
    }
  }

  if (basis === 'projected') {
    const recent = story.turns.slice(-3);
    const avgTurnChars = recent.length > 0
      ? Math.round(recent.reduce((sum, t, i) => sum + formatPassageTurn(t, story.turns.length - recent.length + i + 1).length, 0) / recent.length)
      : TYPICAL_TURN_CHARS;
    const recentText = recent.map((t) => visibleTurnText(t)).join('\n');
    const projectedSheets = sheetAiContext(story, recentText).mentionedSheets;
    sheetsIncluded = projectedSheets.length;
    const sheetsChars = projectedSheets.reduce((sum, s) => sum + s.name.length + sheetContextText(s, true, recentText).length + 6, 0);
    const ruleChars = needHero && story.packs?.codex !== false ? story.codex.filter((e) => e.pinned && e.category === 'rule').reduce((n, e) => n + e.title.length + e.content.length + 6, 0) : 0;
    const worldChars = needHero ? Math.min(MAX_WORLD_CHARS, story.premise.length + ruleChars) : 0;
    const passageChars = Math.min(MAX_BATCH_CHARS, avgTurnChars * turnsCovered);
    const overheadChars = 140; // section headers (SHEETS, PASSAGE, etc.)
    userTokens = estimateTokens('x'.repeat(sheetsChars + worldChars + passageChars + overheadChars));
  }

  const inputTokens = systemTokens + userTokens;
  const inputCostUsd = pricing.inputPerM !== null ? (inputTokens / 1_000_000) * pricing.inputPerM : null;
  const typicalOutputCostUsd = pricing.outputPerM !== null ? (estimatedOutputTokens / 1_000_000) * pricing.outputPerM : null;
  const estimatedTotalUsd = inputCostUsd !== null
    ? inputCostUsd + (typicalOutputCostUsd ?? 0)
    : typicalOutputCostUsd;
  const maxTotalUsd = inputCostUsd !== null && pricing.outputPerM !== null
    ? inputCostUsd + (maxOutputTokens / 1_000_000) * pricing.outputPerM
    : null;

  return {
    model,
    basis,
    turnsCovered,
    waitingTurns: plan.waitingTurns,
    requestsNeeded: plan.requestsNeeded,
    systemTokens,
    userTokens,
    inputTokens,
    estimatedOutputTokens,
    outputBasis,
    maxOutputTokens,
    sheetsIncluded,
    pricing,
    inputCostUsd,
    typicalOutputCostUsd,
    estimatedTotalUsd,
    maxTotalUsd,
  };
}

export interface SheetRunDeps {
  includeUsage: boolean;
  generate: (body: ChatBody, signal: AbortSignal) => Promise<TransportResult>;
  onSent?: (label: string, body: ChatBody, response: GenerateResponse) => void;
  timeoutMs?: number;
  fallbackModel?: string;
}

export interface SheetRunOutcome {
  record: SheetUpdateRecord;
  applied?: ApplyUpdateResult;
  request: SpendRequest;
  aborted?: boolean;
  /** True only when aborted without provider usage accounting (so spend ledger doesn't double-count). */
  inFlight?: boolean;
  body?: ChatBody;
  response?: GenerateResponse;
}

/** Executes one Sheet AI request with 60s timeout, returning structured changes without mutating the story. */
export async function executeSheetUpdate(
  story: Story,
  fromTurn: number,
  toTurn: number,
  endpoint: string,
  deps: SheetRunDeps,
  opts: { signal?: AbortSignal; extensionOnly?: string; buildFromStory?: boolean; memoryText?: string; currentSheets?: () => readonly TextSheet[] } = {},
): Promise<SheetRunOutcome> {
  const built = buildSheetUpdateRequest(story, fromTurn, toTurn, endpoint, deps.includeUsage, deps.fallbackModel, opts);
  if (!built.ok) {
    return {
      record: { status: 'failed', changes: [], rejected: [], error: built.reason },
      request: { response: null },
    };
  }

  const startedSheets = (story.sheets?.list ?? []).map((s) => ({ ...s, aliases: [...s.aliases] }));
  const ac = new AbortController();
  let timedOut = false;
  const timeoutMs = deps.timeoutMs ?? SHEET_AI_TIMEOUT_MS;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  const onAbort = () => ac.abort();
  opts.signal?.addEventListener('abort', onAbort);

  let res: TransportResult;
  try {
    res = await deps.generate(built.body, ac.signal);
  } catch (e) {
    res = ac.signal.aborted
      ? { aborted: true }
      : { ok: false, error: { code: 'network_error', message: e instanceof Error ? e.message : 'Sheet update interrupted.' } };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }

  if ('aborted' in res) {
    const req: SpendRequest = {
      response: res.accounting ? { ok: false, error: { code: 'aborted', message: 'Sheet update stopped.' }, accounting: res.accounting } : null,
    };
    if (timedOut) {
      return {
        inFlight: !res.accounting,
        record: { status: 'failed', changes: [], rejected: [], error: `The sheet model did not answer in ${Math.round(timeoutMs / 1000)} seconds.` },
        request: req,
        body: built.body,
      };
    }
    return {
      aborted: true,
      inFlight: !res.accounting,
      record: { status: 'pending', changes: [], rejected: [] },
      request: req,
      body: built.body,
    };
  }

  const label = opts.buildFromStory ? 'Build sheets from story' : `Sheet update · turns ${fromTurn + 1}–${toTurn}`;
  deps.onSent?.(label, built.body, res);
  const req: SpendRequest = { response: res };
  const usage = res.ok ? normalizeUsage(res.usage, res.providerExtras) : normalizeUsage(res.accounting?.usage, res.accounting?.providerExtras);

  if (!res.ok) {
    return {
      record: { status: 'failed', changes: [], rejected: [], error: res.error.message, usage, model: built.body.model },
      request: req,
      body: built.body,
      response: res,
    };
  }

  const cutOff = res.finishReason === 'length';
  if (cutOff) {
    return {
      record: {
        status: 'failed',
        changes: [],
        rejected: [],
        error: 'The answer was cut off. Raise the output limit of the sheet model.',
        rawResponse: res.content,
        usage,
        model: res.model ?? built.body.model,
      },
      request: req,
      body: built.body,
      response: res,
    };
  }

  const turnId = story.turns[toTurn - 1]?.id;
  const applied = applySheetUpdate(res.content, startedSheets, {
    maxNew: built.maxNew,
    cutOff: false,
    excluded: story.sheets?.excluded,
    cast: story.cast,
    protagonistOnlyNew: built.protagonistOnlyNew,
    turnId,
  });

  if (applied.status === 'failed') {
    return {
      record: {
        status: 'failed',
        changes: applied.changes,
        rejected: applied.rejected,
        error: 'The answer could not be read, so nothing changed.',
        rawResponse: res.content,
        usage,
        model: res.model ?? built.body.model,
      },
      applied,
      request: req,
      body: built.body,
      response: res,
    };
  }

  const latestSheets = opts.currentSheets ? opts.currentSheets() : startedSheets;
  const mergedSheets = applied.status === 'review' ? applied.sheets : mergeManualEdits(startedSheets, latestSheets, applied.sheets);
  const mergedProposed = mergeManualEdits(startedSheets, latestSheets, applied.proposed);

  return {
    record: {
      status: applied.status === 'review' ? 'review' : applied.status === 'updated' ? 'updated' : 'no_changes',
      changes: applied.changes,
      rejected: applied.rejected,
      ...(applied.status === 'review' ? { proposed: mergedProposed } : { sheets: mergedSheets }),
      rawResponse: res.content,
      usage,
      model: res.model ?? built.body.model,
    },
    applied: { ...applied, sheets: mergedSheets, proposed: mergedProposed },
    request: req,
    body: built.body,
    response: res,
  };
}
