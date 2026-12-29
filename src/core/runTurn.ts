import type { ChatBody, ChatMessage, CodexEdit, FateRoll, GenerateResponse, GenerationAccounting, GenerationDelta, MechReceipt, MediaOutcome, PanelAction, PassageContext, RoundInfo, RoundMechanics, Settings, SheetUpdateRecord, Snapshot, Story, Swipe, TextSheet, Turn, Usage } from './types.ts';
import { afterCalls, buildRequest, codexBaseOf, continueRequest, firstDiff, liveFrom, prefixHash } from './prompts.ts';
import { makeRoom } from './chapters.ts';
import { clone, snapshotSheets, takeSnapshot } from './factory.ts';
import { normalizeUsage } from './usage.ts';
import { newId } from './ids.ts';
import { statsFromRounds } from './stats.ts';
import { DEFAULT_PROMPTS } from './defaults.ts';
import { notesOn, repairReplyMarkup, splitThinking, visibleProseOnly } from './notes.ts';
import { reportedSceneCast } from './sceneCast.ts';
import { applyCodexTriggers, codexEdits, replayCodexEdits } from './lore.ts';
import { MAX_HISTORY_ENTRIES, sheetContent, wakeWaitingSheets, type SheetEditScope } from './sheets.ts';
import { executeNarratorCall, isSheetTool, lateReceipt, MAX_STALLED_ROUNDS, MAX_TOOL_CALLS, MAX_TOOL_ROUNDS, normalizeCalls, toolContinuation, type NarratorToolContext } from './narratorTools.ts';
import { applyMediaResponse, buildMediaRequest, mediaFailureMessage } from './mediaPicker.ts';
import { callableTools, providerParameter, withoutTools } from './providers.ts';
import { storyOnConnection } from './modelChoice.ts';

export type TransportResult = GenerateResponse | { aborted: true; accounting?: GenerationAccounting };
export type Transport = (body: ChatBody, signal?: AbortSignal, onDelta?: (delta: GenerationDelta) => void) => Promise<TransportResult>;

export interface LiveFunctionActivity { calling: readonly string[]; staged: readonly MechReceipt[] }
export interface RunProgress {
  content: string;
  reasoning: string;
  round: number;
  purpose: 'narration' | 'media';
  complete: boolean;
  /** Function activity of this turn so far: names only while streaming, then staged receipts. Never committed state. */
  activity?: LiveFunctionActivity;
}

export const SNAPSHOT_KEEP = 20;

export interface RunOptions {
  signal?: AbortSignal;
  /** Last body sent for this story, to locate where the new request first differs. */
  prevBody?: ChatBody | null;
  /** Called with every body right before it is sent (for the inspector). */
  onRequest?: (body: ChatBody, round: number, purpose: 'narration' | 'media' | 'sheets') => void;
  source?: Turn['source'];
  /** Start a separate turn without consuming a typed action. */
  advance?: boolean;
  /** Extend selects visuals against the entire completed reply, not only its new ending. */
  mediaPrefix?: string;
  onProgress?: (progress: RunProgress) => void;
  turnId?: string;
  /** Connection URL, so the image picker's fixed provider can be checked against it. Set by runTurn and the actions. */
  baseUrl?: string;
  toolScan?: string;
  triggeredCodexIds?: string[];
  sheetsChars?: number;
  sheetScope?: SheetEditScope;
  ooc?: boolean;
  /** Frozen panel changes attached to this turn (PAN-16..18). */
  panelNote?: string;
  panelSummary?: string;
  panelPills?: string;
  panelActions?: PanelAction[];
  /** Snapshot BEFORE panel actions were applied (Undo / Delete-turn target). */
  preTurnSnapshot?: Snapshot;
  /** Sheets AFTER panel actions and BEFORE narration (Retry / Delete-reply target). */
  preReplySheets?: TextSheet[];
  /** Optional local RNG Fate Roll attached to this turn's volatile user prompt tail. */
  fateRoll?: FateRoll;
}

export interface RunRequest {
  body: ChatBody;
  response: GenerateResponse;
  purpose?: 'narration' | 'media' | 'sheets' | 'summary' | 'impersonate';
  mechanics?: RoundMechanics;
  /** New results of this round only. Lab may log them even if a later round fails. */
  receipts?: MechReceipt[];
}

export type RunResult =
  | { ok: true; story: Story; turn: Turn; requests: RunRequest[]; lastBody: ChatBody; extensionText?: string }
  | { ok: false; aborted: true; requests: RunRequest[]; inFlight: boolean }
  | { ok: false; aborted: false; message: string; detail?: string; requests: RunRequest[] };

export function sumUsage(list: (Usage | null)[]): Usage | null {
  const known = list.filter((u): u is Usage => u !== null);
  if (!known.length) return null;
  const add = (k: 'promptTokens' | 'completionTokens' | 'totalTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'cost' | 'costUsd') => {
    const vals = list.map((u) => u?.[k]);
    return vals.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
      ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const reasoning = list.map((u) => u?.reasoningTokens);
  return {
    promptTokens: add('promptTokens'),
    completionTokens: add('completionTokens'),
    ...(reasoning.every((v): v is number => typeof v === 'number' && Number.isFinite(v)) ? { reasoningTokens: reasoning.reduce((a, b) => a + b, 0) } : {}),
    totalTokens: add('totalTokens'),
    cacheReadTokens: add('cacheReadTokens'),
    cacheWriteTokens: add('cacheWriteTokens'),
    cost: add('cost'),
    costUsd: add('costUsd'),
    diagnostics: known.length === 1 ? known[0]!.diagnostics : { rounds: known.map((u) => u.diagnostics) },
  };
}

function trimSheetUpdatePayload(rec: NonNullable<Turn['sheetUpdate']>): void {
  if (rec.status !== 'review') {
    delete rec.sheets;
    delete rec.proposed;
  }
  delete rec.rawResponse;
}

/**
 * Keep undo snapshots for the most recent `keep` turns (bounded so massive codex/cast histories
 * don't multiply story JSON size 25x) and strip non-latest swipe/sheet-list caches that can never be replayed.
 * Always retains at least the 5 newest turn snapshots.
 */
const MAX_SNAPSHOT_TOTAL_CHARS = 6 * 1024 * 1024;
const MIN_SNAPSHOT_KEEP = 5;

export function pruneSnapshots(turns: Turn[], keep = SNAPSHOT_KEEP, hasModernSheets = false): void {
  const lastIdx = turns.length - 1;
  // 1. Non-latest turns never use swipe switching (`swipeUnavailableReason` restricts swiping to the latest turn),
  //    preReplySheets (latest-turn retry/delete only), or full cached sheet lists inside sheetUpdate.
  for (let i = 0; i < lastIdx; i++) {
    const t = turns[i]!;
    if (t.preReplySheets) delete t.preReplySheets;
    if (t.sheetUpdate) trimSheetUpdatePayload(t.sheetUpdate);
    if (t.swipes) {
      for (const sw of t.swipes) {
        if (sw.sheetUpdate) trimSheetUpdatePayload(sw.sheetUpdate);
        const hasLegacyMech = sw.after?.mechanics !== undefined && (!hasModernSheets || !!sw.receipts?.length);
        if (!hasLegacyMech) sw.after = null;
      }
    }
  }
  // 2. Drop pre-turn snapshots older than `keep`, except the starting state: a new playthrough begins from it.
  //    An authored first message has no snapshot of its own; the next turn holds the state it opened with.
  const start = turns[0]?.snapshot ? 0 : 1;
  for (let i = 0; i < turns.length - keep; i++) if (i !== start) turns[i]!.snapshot = null;

  // 3. Soft byte budget for remaining pre-turn snapshots: strip redundant codex/inert-mechanics copies from modern
  //    snapshots (recovers bloated saves automatically) and keep newest first, always preserving >= MIN_SNAPSHOT_KEEP.
  let usedChars = 0;
  let kept = 0;
  for (let i = lastIdx; i >= 0; i--) {
    const snap = turns[i]!.snapshot;
    if (!snap) continue;
    const inertLegacy = hasModernSheets || snap.sheets !== undefined;
    if (inertLegacy && snap.mechanics !== undefined) delete snap.mechanics;
    if (snap.codex && (inertLegacy || snap.mechanics === undefined)) delete snap.codex;
    if (i === start) continue;
    kept++;
    const size = JSON.stringify(snap).length;
    if (kept > MIN_SNAPSHOT_KEEP && usedChars + size > MAX_SNAPSHOT_TOTAL_CHARS) {
      turns[i]!.snapshot = null;
    } else {
      usedChars += size;
    }
  }
}

/** The legacy per-reply Extend instruction, retained for consumers of this export. */
export const CONTINUE_INSTRUCTION = DEFAULT_PROMPTS.continue;

export interface LoopOk {
  ok: true;
  work: Story;
  context: PassageContext;
  narration: string;
  reasoning: string | null;
  rounds: RoundInfo[];
  model: string;
  requests: RunRequest[];
  lastBody: ChatBody;
  media?: MediaOutcome;
  receipts: MechReceipt[];
  sheetUpdate?: SheetUpdateRecord;
  codexEdits?: CodexEdit[];
}

export type LoopResult = LoopOk | { ok: false; aborted: true; requests: RunRequest[]; inFlight: boolean } | { ok: false; aborted: false; message: string; detail?: string; requests: RunRequest[] };

export function joinReasoning(rounds: RoundInfo[]): string | null {
  const parts = rounds.map((r) => (r.reasoning ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Prose followed by calls is either a finished passage or a draft the calls interrupted. Closed notes mark the end of a passage. */
function finishedPassage(story: Story, text: string): boolean {
  const prose = visibleProseOnly(text).trim();
  return !!prose && (notesOn(story) ? /<\/notes>\s*$/i.test(text) : wordCount(prose) >= 120);
}

/** Calls run before the passage is written. All changes stay on the working copy. */
export async function runLoop(story: Story, first: ChatBody, transport: Transport, opts: RunOptions = {}): Promise<LoopResult> {
  const requests: RunRequest[] = [];
  const work = clone(story);
  // The request was built against this base; later turns report codex changes against it.
  if (!work.codexBase) work.codexBase = codexBaseOf(story);
  const rounds: RoundInfo[] = [];
  const fail = (message: string, detail?: string): LoopResult => ({ ok: false, aborted: false, message, detail, requests });
  const stopped = (inFlight: boolean): LoopResult => ({ ok: false, aborted: true, requests, inFlight });

  const ctx: NarratorToolContext = {
    endpoint: opts.baseUrl ?? '', turnId: opts.turnId ?? newId('t'), signal: opts.signal,
    sheetScope: opts.sheetScope && { ...opts.sheetScope, sheetIds: new Set(opts.sheetScope.sheetIds), inactiveIds: new Set(opts.sheetScope.inactiveIds) }, asked: new Set(), applied: [],
    scan: opts.toolScan ?? '', recorded: opts.panelSummary, receipts: [], readIds: new Set(opts.triggeredCodexIds),
    sheets: {
      includeUsage: first.include_usage === true, fallbackModel: first.model,
      generate: (body, signal) => {
        opts.onRequest?.(body, requests.length, 'sheets');
        return transport(body, signal);
      },
    },
    onSheetRequest: (request, record) => {
      requests.push(request);
      const { response } = request;
      rounds.push({
        purpose: 'sheets', model: record.model ?? request.body.model, reasoning: null,
        finishReason: response.ok ? response.finishReason : response.error.code,
        usage: record.usage ?? (!response.ok ? normalizeUsage(response.accounting?.usage, response.accounting?.providerExtras) : null),
      });
    },
  };
  const seen = new Set<string>();
  const context: PassageContext = {};
  const callable = callableTools(first);
  let stalled = 0;
  let closed = 0;
  let body = first;
  let narration = '';
  let model = first.model;
  for (let round = 0; ; round++) {
    if (opts.signal?.aborted) return stopped(false);
    let partial = '';
    let thinking = '';
    const prior = joinReasoning(rounds);
    const calling = new Map<number, string>();
    const progress = (complete = false) => {
      if (!opts.onProgress) return;
      const said = splitThinking(partial, !complete);
      opts.onProgress({
        round, purpose: 'narration', complete, content: said.text,
        reasoning: [prior, thinking, said.thinking].filter(Boolean).join('\n\n'),
        ...(calling.size || ctx.receipts.length ? { activity: { calling: [...calling.values()], staged: [...ctx.receipts] } } : {}),
      });
    };
    opts.onRequest?.(body, requests.length, 'narration');
    progress();
    let res: TransportResult;
    try {
      res = await transport(body, opts.signal, delta => {
        if (delta.tool && !splitThinking(partial, true).text.trim()) calling.set(delta.tool.index, delta.tool.name);
        partial += delta.content ?? '';
        thinking += delta.reasoning ?? '';
        progress();
      });
    } catch (e) {
      res = opts.signal?.aborted ? { aborted: true }
        : { ok: false, error: { code: 'network_error', message: 'The narration request was interrupted.', detail: e instanceof Error ? e.message : undefined } };
    }
    if ('aborted' in res) {
      if (!res.accounting) return stopped(true);
      requests.push({ body, purpose: 'narration', response: { ok: false, error: { code: 'aborted', message: 'Generation stopped.' }, accounting: res.accounting } });
      return stopped(false);
    }
    const request: RunRequest = { body, response: res, purpose: 'narration' };
    requests.push(request);
    if (opts.signal?.aborted) return stopped(false);
    if (!res.ok && first.tool_choice === 'none' && (res.error.upstreamStatus ?? 500) < 500 && /tool/i.test(res.error.detail ?? '')) {
      // The functions only travelled so the provider could reuse what it had cached. This one refused them before generating anything.
      requests.pop();
      body = first = withoutTools(first);
      round--;
      continue;
    }
    const outputLimit = () => `The provider stopped at its output token limit (finish_reason: length; ${first.max_tokens ? `requested maximum: ${first.max_tokens} tokens` : 'no maximum requested by SillyNexus'}). Reasoning can use this budget before narration. Check Chat settings → Output token limit or choose a model with more output capacity. No automatic retry was sent.`;
    if (!res.ok) {
      const { code, message, detail } = res.error;
      return fail(code === 'length' ? outputLimit() : code === 'context_length' ? `${message} ${makeRoom(story)}` : message, detail);
    }
    const written = res.content.trim() ? res.content : partial;
    const { text, thinking: aside } = splitThinking(written);
    const { calls, wire } = normalizeCalls(callable.length ? res.toolCalls ?? [] : [], seen, round + 1);
    // The passage is already written: keep it instead of paying for it twice. Its late calls do not run.
    const late = calls.length > 0 && (finishedPassage(work, text) || (closed > 0 && !!visibleProseOnly(text).trim()));
    model = res.model ?? first.model;
    const reasoning = [res.reasoning, aside].filter((r) => r?.trim()).join('\n\n') || null;
    if (first.tools?.length) request.mechanics = {
      catalogueChars: JSON.stringify(first.tools).length, sheetsChars: opts.sheetsChars ?? 0, omittedSheets: 0,
      calls: calls.length, resultsChars: body.messages.reduce((n, m) => n + (m.role === 'tool' ? m.content.length : 0), 0),
    };
    rounds.push({
      usage: normalizeUsage(res.usage, res.providerExtras), finishReason: res.finishReason, reasoning, purpose: 'narration', model,
      ...(request.mechanics ? { toolCalls: calls.length, toolChoice: first.tool_choice, mechanics: request.mechanics } : {}),
    });
    const unfinished = res.finishReason === 'length' || res.finishReason === 'content_filter' ||
      res.finishReason === 'error' || (!calls.length && res.finishReason === 'tool_calls');
    if (unfinished && (calls.length || ctx.receipts.length)) {
      return fail(res.finishReason === 'length' ? outputLimit() : 'The provider did not finish the passage. No changes were saved.');
    }
    if (!calls.length || late) {
      if (late) {
        const missed = calls.slice(0, MAX_TOOL_CALLS + 4 - ctx.receipts.length).map(call => {
          const receipt = lateReceipt(call, round + 1, ctx.receipts);
          ctx.receipts.push(receipt);
          return receipt;
        });
        request.receipts = missed;
      }
      narration = repairReplyMarkup(text.trim());
      if (!narration) {
        return fail(!aside ? 'The model returned no narration. Nothing was saved; try again.' : res.finishReason === 'length' ? outputLimit()
          : 'The model sent only its reasoning and no narration. Nothing was saved; try again.');
      }
      if (ctx.receipts.length && !visibleProseOnly(narration).trim()) {
        return fail('The narrator returned only private notes after the calls. Nothing was saved; retry the turn.');
      }
      if (!opts.ooc && !unfinished && visibleProseOnly(narration).trim()) {
        Object.assign(context, reportedSceneCast(work, text));
      }
      partial = narration;
      thinking = reasoning ?? '';
      calling.clear();
      progress(true);
      break;
    }
    if (closed >= 2) return fail('The narrator kept calling functions instead of writing the passage. Nothing was saved; retry the turn.');
    const messages: ChatMessage[] = [...body.messages, toolContinuation({ ...res, content: written }, wire, opts.baseUrl)];
    request.receipts = [];
    calling.clear();
    calls.forEach((c, i) => calling.set(i, c.function.name));
    progress();
    for (const [i, call] of calls.entries()) {
      if (opts.signal?.aborted) return stopped(false);
      if (closed || ctx.receipts.length >= MAX_TOOL_CALLS) {
        messages.push({ role: 'tool', tool_call_id: call.id, content: 'Not run. No more calls in this turn. Write the passage now.' });
      } else {
        const receipt = await executeNarratorCall(work, call, round + 1, ctx);
        request.receipts.push(receipt);
        messages.push({ role: 'tool', tool_call_id: call.id, content: receipt.result });
      }
      calling.delete(i);
      progress();
    }
    stalled = request.receipts.some(r => r.ok) ? 0 : stalled + 1;
    if (closed || round + 1 >= MAX_TOOL_ROUNDS || stalled >= MAX_STALLED_ROUNDS || ctx.receipts.length >= MAX_TOOL_CALLS) closed++;
    const reminder = [
      wordCount(visibleProseOnly(text)) >= 40 ? 'The text you wrote before the calls was not kept. Write the passage from its beginning.' : '',
      closed ? 'No more calls in this turn. Write the complete passage now with what was saved.' : '',
    ].filter(Boolean).join(' ');
    const answer = messages.at(-1);
    if (!closed && answer?.role === 'tool') answer.content += `\n\n${afterCalls(work)}`;
    if (reminder) messages.push({ role: 'user', content: `[${reminder}]` });
    body = { ...first, messages, ...(closed && first.tool_choice ? { tool_choice: 'none' as const } : {}) };
  }
  if (ctx.sheetScope) context.sentSheetIds = [...ctx.sheetScope.sheetIds];
  if (ctx.readIds.size) work.codex = applyCodexTriggers(work.codex, [...ctx.readIds]);
  const edits = codexEdits(story.codex, work.codex);
  if (work.sheets && callable.some(t => isSheetTool(t.function.name))) {
    const rec = ctx.sheetUpdate;
    const changes = ctx.applied.filter(c => ['added', 'changed', 'created', 'removed', 'moved'].includes(c.result));
    if (changes.length) {
      work.sheets.history = [...work.sheets.history, ...changes].slice(-MAX_HISTORY_ENTRIES);
      if (ctx.receipts.some(r => r.tool === 'sheet_ai' && r.ok)) {
        work.sheets.manualFixes = work.sheets.manualFixes.filter(fix => !changes.some(c => fix.startsWith(`${c.sheetName}:`)));
      }
    }
    if (rec?.status !== 'failed' && rec?.status !== 'review') {
      work.sheets.readToTurn = work.turns.length + 1;
    }
  }

  // FIC-16: Wake any waiting sheets mentioned in the completed reply (zero AI).
  if (work.sheets?.settings.enabled && work.sheets.list.some((s) => s.status === 'waiting')) {
    const allNames = [...new Set([...work.cast.map((c) => c.name), ...work.sheets.list.map((s) => s.name)])];
    const woken = wakeWaitingSheets(work.sheets.list, allNames, visibleProseOnly(narration), work, undefined, context.sceneCast);
    if (woken.woken.length) work.sheets = { ...work.sheets, list: woken.sheets };
  }

  let media: MediaOutcome | undefined;
  const picker = storyOnConnection(work, opts.baseUrl ?? '').play?.media;
  const mediaModel = picker?.model?.trim() || first.model;
  const mediaFixed = picker?.enabled
    ? providerParameter(picker.provider, mediaModel, opts.baseUrl ?? '')
    : { ok: true as const, params: {} };
  if (!mediaFixed.ok) {
    media = { status: 'error', message: `${mediaFixed.reason} Your previous visuals were kept.` };
  }
  const mediaBody = mediaFixed.ok
    ? buildMediaRequest(work, [opts.mediaPrefix, visibleProseOnly(narration)].filter(Boolean).join('\n\n'), first.model, first.include_usage === true)
    : null;
  if (mediaBody && mediaFixed.ok) Object.assign(mediaBody, mediaFixed.params, { model: mediaModel });
  if (mediaBody) {
    opts.onRequest?.(mediaBody, rounds.length, 'media');
    opts.onProgress?.({ content: narration, reasoning: joinReasoning(rounds) ?? '', round: rounds.length, purpose: 'media', complete: true });
    let result: GenerateResponse;
    try {
      const response = await transport(mediaBody, opts.signal);
      result = 'aborted' in response
        ? { ok: false, error: { code: 'aborted', message: 'Media selection stopped. The completed narration was saved.' }, accounting: response.accounting }
        : response;
    } catch {
      result = { ok: false, error: { code: 'media_unreachable', message: 'The media picker could not be reached. The completed narration was saved.' } };
    }
    requests.push({ body: mediaBody, response: result, purpose: 'media' });
    rounds.push({
      purpose: 'media',
      model: result.ok ? result.model ?? mediaBody.model : mediaBody.model,
      usage: result.ok ? normalizeUsage(result.usage, result.providerExtras) : normalizeUsage(result.accounting?.usage, result.accounting?.providerExtras),
      finishReason: result.ok ? result.finishReason : null,
      reasoning: null,
    });
    media = result.ok
      ? applyMediaResponse(work, mediaBody.model, splitThinking(result.content).text, result.finishReason, mediaBody.max_tokens)
      : result.error.code === 'aborted'
        ? { status: 'error', message: `${result.error.message} Your previous visuals were kept.` }
        : { status: 'error', message: mediaFailureMessage(mediaBody.model, result.error, mediaBody.max_tokens) };
  }
  return { ok: true, work, context, narration, reasoning: joinReasoning(rounds), rounds, model, requests, lastBody: first, media, receipts: ctx.receipts,
    ...(ctx.sheetUpdate ? { sheetUpdate: ctx.sheetUpdate } : {}), ...(edits.length ? { codexEdits: edits } : {}) };
}

export function rewindEffects(story: Story, from: number): void {
  const reverted = new Set<string>();
  for (let i = story.turns.length - 1; i >= from; i--) {
    const turn = story.turns[i]!;
    story.codex = replayCodexEdits(story.codex, turn.codexEdits, false);
    if (turn.receipts?.some(r => isSheetTool(r.tool))) reverted.add(turn.id);
  }
  if (story.sheets && reverted.size) story.sheets.history = story.sheets.history.filter(c => !c.turnId || !reverted.has(c.turnId));
}

/** Undoes what the replies from `from` on did to the codex. Returns the sheets they had started, in any of their versions. */
export function takeBack(story: Story, from: number): Set<string> {
  const turns = story.turns.slice(from), ids = new Set(turns.map((t) => t.id));
  const changes = [
    ...(story.sheets?.history ?? []).filter((c) => c.turnId !== undefined && ids.has(c.turnId)),
    ...turns.flatMap((t) => [t, ...(t.swipes ?? [])]).flatMap((version) => version.sheetUpdate?.changes ?? []),
  ];
  rewindEffects(story, from);
  return new Set(changes.filter((c) => c.result === 'created' && c.before === undefined).map((c) => c.sheetId));
}

/** Rewind values and scene activation, but never roll back the author's current sharing choices. */
function savedSheet(sh: TextSheet, live?: TextSheet): TextSheet {
  if (!live) return { ...clone(sh), ...sheetContent(sh.text) };
  const { context, aliases, send, aiUpdates } = live;
  const status = live.status === 'archived' || sh.status === 'archived' ? live.status : sh.status;
  return { ...sh, ...sheetContent(sh.text), status, context, aliases, send, aiUpdates };
}

/**
 * Rewinds the values of the sheets there are now. Which ones exist, their names and whose they are is up to the player, so a sheet they
 * added stays and one they deleted does not return. Only sheets started by a reply (`born`) go away, or come back, with that reply.
 */
export function restoredSheets(current: readonly TextSheet[], saved: readonly TextSheet[], born: ReadonlySet<string> = new Set()): TextSheet[] {
  const byId = new Map(current.map((sh) => [sh.id, sh]));
  const known = new Set(saved.map((sh) => sh.id));
  return [
    ...saved.flatMap((sh) => {
      const live = byId.get(sh.id);
      if (!live) return born.has(sh.id) ? [savedSheet(sh)] : [];
      return [{ ...savedSheet(sh, live), name: live.name, castId: live.castId, isProtagonist: live.isProtagonist }];
    }),
    ...current.filter((sh) => !known.has(sh.id) && !born.has(sh.id)),
  ];
}

/** An update saved after the snapshot goes away with the values it changed, so the replies it covered have to be read again. */
export function rewindSheets(story: Story, snapshot: Snapshot, born?: ReadonlySet<string>): void {
  const st = story.sheets, { sheets, readToTurn, readPart } = snapshot;
  if (!st || !sheets) return;
  const texts = new Map(sheets.map((sh) => [sh.id, sh.text]));
  const undone = st.list.some((sh) => (texts.has(sh.id) ? texts.get(sh.id) !== sh.text : born?.has(sh.id)));
  story.sheets = {
    ...st, list: restoredSheets(st.list, sheets, born),
    ...(undone && readToTurn !== undefined && readToTurn < st.readToTurn ? { readToTurn, readPart } : {}),
  };
}

/** The state before a reply. What the player did since is not part of that reply and stays: characters they added, deleted or edited. */
export function rewindTo(story: Story, snapshot: Snapshot, born: ReadonlySet<string>): void {
  const s = clone(snapshot);
  const then = new Map(s.cast.map((c) => [c.id, c]));
  story.cast = story.cast.map((c) => {
    const old = then.get(c.id);
    return old ? { ...c, present: old.present, sheet: old.sheet } : c;
  });
  rewindSheets(story, s, born);
  restoreScene(story, s);
}

/** The story exactly as it was, for a branch or a new playthrough. Only the profiles keep the player's later edits. */
export function restoreSnapshot(story: Story, snapshot: Snapshot): void {
  const s = clone(snapshot);
  const current = new Map(story.cast.map(c => [c.id, c]));
  story.cast = s.cast.map(c => {
    const profile = current.get(c.id);
    if (!profile) return c;
    const { name, role, appearance, personality, notes, context } = profile;
    return { ...c, name, role, appearance, personality, notes, context };
  });
  if (s.sheets && story.sheets) {
    const live = new Map(story.sheets.list.map((sh) => [sh.id, sh]));
    story.sheets = { ...story.sheets, list: s.sheets.map((sh) => savedSheet(sh, live.get(sh.id))), readToTurn: s.readToTurn ?? story.sheets.readToTurn, readPart: s.readPart };
  }
  restoreScene(story, s);
}

function restoreScene(story: Story, s: Snapshot): void {
  story.scene = s.scene;
  if (story.sheets) return;
  if (s.codex) story.codex = s.codex;
  if (s.mechanics) story.mechanics = s.mechanics;
  else delete story.mechanics;
}

export function swipeOf(turn: Turn, guidance: string, after: Snapshot | null, createdAt = turn.createdAt, kept?: Swipe): Swipe {
  return {
    ...(turn.source === 'author' ? { source: 'author' as const } : {}),
    ...(kept?.openingId ? { openingId: kept.openingId } : {}),
    narration: turn.narration, reasoning: turn.reasoning ?? null, toolEvents: turn.toolEvents, exchange: turn.exchange,
    rounds: turn.rounds, usage: turn.usage, model: turn.model, createdAt, guidance, after, media: turn.media,
    ...(turn.receipts ? { receipts: turn.receipts } : {}),
    ...(turn.codexEdits ? { codexEdits: turn.codexEdits } : {}),
    ...(turn.sheetUpdate ? { sheetUpdate: turn.sheetUpdate } : {}),
    ...(turn.sceneCast ? { sceneCast: turn.sceneCast } : {}),
    ...(turn.sceneCastIssue ? { sceneCastIssue: turn.sceneCastIssue } : {}),
    ...(turn.sentSheetIds ? { sentSheetIds: turn.sentSheetIds } : {}),
    ...(turn.lore ? { lore: turn.lore } : {}),
    ...(turn.castRefs?.length ? { castRefs: turn.castRefs } : {}),
  };
}

/**
 * Runs one turn against a copy of the story.
 * Nothing is committed unless the final narration arrives.
 */
export async function runTurn(story: Story, settings: Settings, input: string | null, transport: Transport, opts: RunOptions = {}): Promise<RunResult> {
  if (opts.advance && !story.turns.length) return { ok: false, aborted: false, message: 'Begin the story before using Continue.', requests: [] };
  const preTurnSnap = opts.preTurnSnapshot ?? takeSnapshot(story);
  // FIC-16: Wake waiting sheets mentioned by the player so they join THIS request immediately.
  let prepared = story;
  let sheetsWoken = false;
  if (story.sheets?.settings.enabled && input && story.sheets.list.some((s) => s.status === 'waiting')) {
    const allNames = [...new Set([...story.cast.map((c) => c.name), ...story.sheets.list.map((s) => s.name)])];
    const woken = wakeWaitingSheets(story.sheets.list, allNames, input, story);
    if (woken.woken.length) {
      prepared = { ...story, sheets: { ...story.sheets, list: woken.sheets } };
      sheetsWoken = true;
    }
  }
  // Only store preReplySheets separately when panel actions or waiting-sheet wakeups changed sheets from preTurnSnap.
  const preReplySheets = opts.preReplySheets
    ?? (sheetsWoken && prepared.sheets ? clone(prepared.sheets.list) : undefined);
  const advance = opts.advance ? continueRequest(prepared) : undefined;
  const built = buildRequest(prepared, settings, input, { advance, panelNote: opts.panelNote, fate: opts.fateRoll });
  if (!built.ok) return { ok: false, aborted: false, message: built.reason, requests: [] };
  const first = built.body;
  const turnId = opts.turnId ?? newId('t');
  const ooc = !opts.advance && /^\s*\[OOC:/i.test(input ?? '');
  const r = await runLoop(prepared, first, transport, { ...opts, turnId, baseUrl: settings.baseUrl, toolScan: built.toolScan,
    triggeredCodexIds: built.triggeredCodexIds, sheetsChars: built.sceneSheets?.chars, sheetScope: built.sceneSheets?.scope,
    ooc });
  if (!r.ok) return r;
  const work = r.work;
  const turn: Turn = {
    id: turnId,
    ...r.context,
    kind: opts.advance ? 'continue' : input === null ? 'opening' : 'action',
    input: advance ?? input ?? '',
    narration: r.narration,
    createdAt: Date.now(),
    source: opts.source ?? 'api',
    model: r.model,
    usage: sumUsage(r.rounds.map((x) => x.usage)),
    toolEvents: [],
    exchange: [],
    snapshot: preTurnSnap,
    rounds: r.rounds,
    ...(r.receipts.length ? { receipts: r.receipts } : {}),
    ...(r.codexEdits ? { codexEdits: r.codexEdits } : {}),
    ...(r.sheetUpdate ? { sheetUpdate: { ...r.sheetUpdate, sheets: undefined } } : {}),
    prefixHash: prefixHash(first),
    firstDiff: opts.prevBody ? firstDiff(opts.prevBody, first) : null,
    reasoning: r.reasoning,
    stats: statsFromRounds(r.rounds),
    media: r.media,
    ...(built.lore ? { lore: built.lore } : {}),
    ...(built.castRefs ? { castRefs: built.castRefs } : {}),
    ...(opts.panelNote ? { panelNote: opts.panelNote } : {}),
    ...(opts.panelSummary ? { panelSummary: opts.panelSummary } : {}),
    ...(opts.panelPills ? { panelPills: opts.panelPills } : {}),
    ...(opts.panelActions?.length ? { panelActions: clone(opts.panelActions) } : {}),
    ...(preReplySheets ? { preReplySheets: snapshotSheets(preReplySheets) } : {}),
    ...(opts.fateRoll ? { fateRoll: opts.fateRoll } : {}),
    ...(work.sceneDirection?.scope === 'next_turn' && !ooc ? { sceneDirection: work.sceneDirection } : {}),
  };
  // A one-turn direction ends with the passage that used it. An out-of-character answer does not use it.
  if (turn.sceneDirection) delete work.sceneDirection;
  work.turns.push(turn);
  pruneSnapshots(work.turns, SNAPSHOT_KEEP, !!work.sheets);
  work.updatedAt = Date.now();
  return { ok: true, story: work, turn, requests: r.requests, lastBody: r.lastBody };
}

/** Whether the latest turn can be undone (it must carry a snapshot and not be frozen into a chapter). */
export function canUndo(story: Story): boolean {
  const last = story.turns[story.turns.length - 1];
  return !!last && last.snapshot !== null && story.turns.length > liveFrom(story);
}

/** Drops the latest turn and restores the state captured before it. */
export function undoLast(story: Story): Story | null {
  if (!canUndo(story)) return null;
  const next = clone(story);
  const born = takeBack(next, next.turns.length - 1);
  const last = next.turns.pop() as Turn;
  rewindTo(next, last.snapshot!, born);
  if (last.sceneDirection && !next.sceneDirection) next.sceneDirection = last.sceneDirection;
  if (next.sheets) next.sheets = { ...next.sheets, readToTurn: Math.min(next.sheets.readToTurn, next.turns.length) };
  next.updatedAt = Date.now();
  return next;
}
