/**
 * Background Sheet AI updater (Entrega 2: ACT-1..30).
 * Reads the newest passage (up to 5 turns / 40,000 chars per request) with a cheap model
 * and applies free-text diffs cleanly without blocking reading or touching narration.
 */
import type { ChatBody, GenerateResponse, SheetUpdateRecord, Story, TextSheet, Turn } from './types.ts';
import type { TransportResult } from './runTurn.ts';
import type { SpendRequest } from './spend.ts';
import { DEFAULT_MEDIA_MODEL } from './defaults.ts';
import { localKeyApplies } from './endpoint.ts';
import { visibleNarration } from './notes.ts';
import { render } from './prompts.ts';
import { providerParameter } from './providers.ts';
import { reasoningParameters } from './reasoning.ts';
import { normalizeUsage } from './usage.ts';
import {
  applySheetUpdate,
  findSheetByName,
  isSheetMentioned,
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
const MAX_SHEETS_IN_PROMPT = 10;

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
  const narr = visibleNarration(extensionOnly ?? turn.narration).trim();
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
  | { ok: true; body: ChatBody; maxNew: number; protagonistOnlyNew: boolean }
  | { ok: false; reason: string };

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

  const player = story.cast.find((c) => c.isPlayer);
  const heroSheet = st.list.find((s) => s.isProtagonist) ?? (player ? st.list.find((s) => s.castId === player.id) : undefined);
  const heroName = heroSheet?.name.trim() || player?.name.trim() || 'the protagonist';
  const needHero = !heroSheet;

  let maxNew = opts.buildFromStory ? 4 : 3;
  let protagonistOnlyNew = false;
  if (!st.settings.others) {
    maxNew = needHero ? 1 : 0;
    protagonistOnlyNew = true;
  }

  const allNames = [...new Set([...story.cast.map((c) => c.name), ...st.list.map((s) => s.name)])];
  const mentionedSheets = st.list
    .filter((s) => s.status !== 'archived' && s.aiUpdates && (s === heroSheet || isSheetMentioned(s, allNames, passage)))
    .slice(0, MAX_SHEETS_IN_PROMPT);

  const sheetsText = mentionedSheets.length
    ? mentionedSheets.map((s) => `## ${s.name}\n${s.text.trim() || '(empty)'}`).join('\n\n')
    : 'None yet';

  // WORLD: only when creating the protagonist sheet or building from story (7.2)
  let world = '';
  if (needHero || opts.buildFromStory) {
    const ruleEntries = story.codex.filter((e) => e.pinned && e.category === 'rule').map((e) => `### ${e.title}\n${e.content.trim()}`);
    world = [story.premise.trim(), ...ruleEntries].filter(Boolean).join('\n\n').slice(0, MAX_WORLD_CHARS);
  }

  // PROFILES: characters mentioned in passage without a sheet (and not excluded), or receiving their first read (FIC-17)
  const excludedSet = new Set(st.excluded.map((x) => fold(x)));
  const profileLines: string[] = [];
  for (const c of story.cast) {
    if (profileLines.length >= MAX_PROFILES) break;
    const existing = st.list.find((s) => s.castId === c.id) ?? findSheetByName(st.list, c.name);
    const needsProfile = existing
      ? (!existing.firstReadDone && (mentionedSheets.includes(existing) || opts.buildFromStory))
      : (!excludedSet.has(fold(c.name)) && !excludedSet.has(fold(c.id)) && (c.isPlayer || opts.buildFromStory || isSheetMentioned({ name: c.name, aliases: [] }, allNames, passage)));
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

  const body: ChatBody = {
    model,
    messages: [
      { role: 'system', content: sysText },
      { role: 'user', content: stripEmptySections(userRaw) },
    ],
    temperature: 0.2,
    max_tokens: parsedMax,
    ...reasoning.params,
    ...routing.params,
    ...(includeUsage ? { include_usage: true } : {}),
  };

  return { ok: true, body, maxNew, protagonistOnlyNew };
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
        record: { status: 'failed', changes: [], rejected: [], error: `The sheet model did not answer in ${Math.round(timeoutMs / 1000)} seconds.` },
        request: req,
        body: built.body,
      };
    }
    return {
      aborted: true,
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
