import type { ChatBody, ChatMessage, DiceResult, GenerateResponse, GenerationAccounting, GenerationDelta, MechReceipt, MediaOutcome, RoundInfo, RoundMechanics, Settings, Snapshot, Story, Swipe, ToolCall, Turn, Usage } from './types.ts';
import { buildRequest, codexBaseOf, firstDiff, liveFrom, prefixHash, type SheetsTail } from './prompts.ts';
import { clone, takeSnapshot } from './factory.ts';
import { normalizeUsage } from './usage.ts';
import { newId } from './ids.ts';
import { statsFromRounds } from './stats.ts';
import { DEFAULT_PROMPTS } from './defaults.ts';
import { applyMediaResponse, buildMediaRequest, mediaFailureMessage } from './mediaPicker.ts';
import { providerParameter } from './providers.ts';
import { executeCalls, functionsOn, MAX_RECEIPTS, mechanicsOn, ReceiptLimitError, renderSheetsBlock } from './mechanics/index.ts';
import { isWireToolCall } from './stream.ts';
import { unconfirmedTrade, unresolvedRequest } from './mechanics/turnEvidence.ts';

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
  onRequest?: (body: ChatBody, round: number, purpose: 'narration' | 'media') => void;
  source?: Turn['source'];
  /** Start a separate turn without consuming a typed action. */
  advance?: boolean;
  /** Extend selects visuals against the entire completed reply, not only its new ending. */
  mediaPrefix?: string;
  onProgress?: (progress: RunProgress) => void;
  turnId?: string;
  playerRolls?: readonly DiceResult[];
  /** Connection URL, so the image picker's fixed provider can be checked against it. Set by runTurn and the actions. */
  baseUrl?: string;
}

export interface RunRequest {
  body: ChatBody;
  response: GenerateResponse;
  purpose?: 'narration' | 'media';
  mechanics?: RoundMechanics;
  /** New results of this round only. Lab may log them even if a later round fails. */
  receipts?: MechReceipt[];
}

export type RunResult =
  | { ok: true; story: Story; turn: Turn; requests: RunRequest[]; lastBody: ChatBody }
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

/** Keep pre-turn snapshots only for the most recent turns. */
export function pruneSnapshots(turns: Turn[], keep = SNAPSHOT_KEEP): void {
  for (let i = 0; i < turns.length - keep; i++) turns[i]!.snapshot = null;
}

/** The legacy per-reply Extend instruction, retained for consumers of this export. */
export const CONTINUE_INSTRUCTION = DEFAULT_PROMPTS.continue;

export interface LoopOk {
  ok: true;
  work: Story;
  narration: string;
  reasoning: string | null;
  rounds: RoundInfo[];
  model: string;
  requests: RunRequest[];
  lastBody: ChatBody;
  media?: MediaOutcome;
  receipts: MechReceipt[];
}

export type LoopResult = LoopOk | { ok: false; aborted: true; requests: RunRequest[]; inFlight: boolean } | { ok: false; aborted: false; message: string; detail?: string; requests: RunRequest[] };

export function joinReasoning(rounds: RoundInfo[]): string | null {
  const parts = rounds.map((r) => (r.reasoning ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
}

const MAX_EXEC_ROUNDS = 3;
const MAX_ROUND_CALLS = 4;
const MAX_TURN_CALLS = 8;
const FULL_VERSION = `This version has no room for more function results (limit ${MAX_RECEIPTS}, including extensions). Send a new action or choose Continue instead of Extend. Nothing changed.`;
const REPAIR_FAILED = 'The narrator could not correct the function request. Nothing from this turn was saved. Your sheets and place in the story are unchanged. Try the action again.';

function executeRound(work: Story & { mechanics: NonNullable<Story['mechanics']> }, calls: ToolCall[], round: number, ledger: MechReceipt[], remaining: number) {
  // Count every result, including denied calls, before any RNG or world mutation.
  if (ledger.length + calls.length > MAX_RECEIPTS) throw new ReceiptLimitError();
  const allowed = Math.min(MAX_ROUND_CALLS, remaining);
  const batch = executeCalls(work.mechanics, calls.slice(0, allowed), { round, cast: work.cast, settings: work.mechanics.settings, receipts: ledger });
  work.mechanics = batch.mechanics;
  for (const c of work.cast) if (Object.hasOwn(batch.presence, c.id)) c.present = batch.presence[c.id]!;
  let seq = Math.max(0, ...ledger.map((r) => Number(r.id)), ...batch.receipts.map((r) => Number(r.id)));
  for (const [i, c] of calls.slice(allowed).entries()) {
    const turnLimit = allowed + i >= remaining;
    const code = turnLimit ? 'turn_limit' : 'call_limit';
    const result = `Request error (${code}): at most ${turnLimit ? `${MAX_TURN_CALLS} calls per turn` : `${MAX_ROUND_CALLS} calls per round`}. This call did not run. It is not an event in the story.`;
    batch.receipts.push({ id: String(++seq), round, tool: c.function.name, args: c.function.arguments, callId: c.id, ok: false, code, failureKind: 'request', key: '', lines: [], result });
    batch.messages.push({ role: 'tool', tool_call_id: c.id, content: result });
  }
  return batch;
}

/** Everything but the request/accounting trail is staged until final narration arrives. */
export async function runLoop(story: Story, first: ChatBody, transport: Transport, opts: RunOptions = {},
  context: { sheets?: SheetsTail; priorReceipts?: readonly MechReceipt[]; playerInput?: string | null } = {}): Promise<LoopResult> {
  const requests: RunRequest[] = [];
  const work = clone(story);
  // The request was built against these bases; later turns report profile and codex changes against them.
  if (!work.codexBase) work.codexBase = codexBaseOf(story);
  const rounds: RoundInfo[] = [];
  let body = first;
  let narration = '';
  let model: string | null = null;
  const receipts = [...(context.priorReceipts ?? [])];
  const priorCount = receipts.length;
  const tools = functionsOn(work) && !!first.tools?.length;
  const sheets = context.sheets ?? (mechanicsOn(work) ? renderSheetsBlock(work.mechanics, work.prompts) : undefined);
  const catalogueChars = first.tools ? JSON.stringify(first.tools).length : 0;
  const fail = (message: string, detail?: string): LoopResult => ({ ok: false, aborted: false, message, detail, requests });
  const stopped = (inFlight: boolean): LoopResult => ({ ok: false, aborted: true, requests, inFlight });
  if (tools && receipts.length >= MAX_RECEIPTS) return fail(FULL_VERSION);
  let executed = 0;
  let finalOnly = false;
  let carry = '';
  let activity: LiveFunctionActivity | undefined = tools ? { calling: [], staged: [] } : undefined;
  for (let round = 0; ; round++) {
    if (opts.signal?.aborted) return stopped(false);
    if (tools && (round === MAX_EXEC_ROUNDS || executed === MAX_TURN_CALLS ||
      MAX_RECEIPTS - receipts.length < Math.min(MAX_ROUND_CALLS, MAX_TURN_CALLS - executed))) {
      if (work.mechanics && unresolvedRequest(work.mechanics, receipts, priorCount)) return fail(REPAIR_FAILED, 'unresolved_function');
      finalOnly = true;
      body = { ...body, messages: [...body.messages, { role: 'user', content: work.prompts.mechanicsFinal }] };
    }
    let partial = '';
    let thinking = '';
    // Provisional prose of the previous tool round stays visible until this round's own narration arrives.
    const carried = tools && round > 0 ? carry : '';
    const before = joinReasoning(rounds) ?? '';
    const progress = (complete = false) => opts.onProgress?.({
      round, purpose: 'narration', complete,
      content: partial || carried,
      reasoning: before && thinking ? `${before}\n\n${thinking}` : before || thinking,
      ...(activity ? { activity } : {}),
    });
    opts.onRequest?.(body, round, 'narration');
    progress();
    const metrics: RoundMechanics | undefined = sheets ? {
      catalogueChars, sheetsChars: sheets.chars, omittedSheets: sheets.omitted,
      resultsChars: body.messages.reduce((n, m) => n + (m.role === 'tool' ? m.content.length : 0), 0), calls: 0,
    } : undefined;
    let res: TransportResult;
    try {
      res = await transport(body, opts.signal, (delta) => {
        partial += delta.content ?? '';
        thinking += delta.reasoning ?? '';
        if (activity && delta.tool && activity.calling.length < MAX_RECEIPTS) {
          activity = { ...activity, calling: [...activity.calling, delta.tool.name] };
        }
        progress();
      });
    } catch (e) {
      res = opts.signal?.aborted ? { aborted: true }
        : { ok: false, error: { code: 'network_error', message: 'The narration request was interrupted.', detail: e instanceof Error ? e.message : undefined } };
    }
    if ('aborted' in res) {
      if (!tools && !res.accounting) return stopped(true);
      requests.push({ body, purpose: 'narration', mechanics: metrics, response: { ok: false, error: { code: 'aborted', message: 'Generation stopped.' }, accounting: res.accounting } });
      return stopped(false);
    }
    const request: RunRequest = { body, response: res, purpose: 'narration', ...(metrics ? { mechanics: metrics } : {}) };
    requests.push(request);
    if (metrics && res.ok && tools) metrics.calls = res.toolCalls?.length ?? 0;
    if (opts.signal?.aborted) return stopped(false);
    const outputLimit = () => `The provider stopped at its output token limit (finish_reason: length; ${body.max_tokens ? `requested maximum: ${body.max_tokens} tokens` : 'no maximum requested by SillyNexus'}). Reasoning can use this budget before narration. Check Chat settings → Output token limit or choose a model with more output capacity. No automatic retry was sent.`;
    if (!res.ok) {
      const message = res.error.code === 'length' ? outputLimit() : res.error.message;
      return fail(tools ? `${message} Nothing was committed.` : message, res.error.detail);
    }
    model = res.model ?? model;
    const reasoning = typeof res.reasoning === 'string' && res.reasoning.trim() ? res.reasoning : null;
    const calls = tools ? res.toolCalls ?? [] : [];
    rounds.push({ usage: normalizeUsage(res.usage, res.providerExtras), finishReason: res.finishReason, reasoning,
      purpose: 'narration', model: res.model ?? first.model,
      ...(request.mechanics ? { mechanics: request.mechanics } : {}),
      ...(tools ? { toolCalls: calls.length, toolChoice: body.tool_choice ?? null } : {}),
      ...(calls.length && res.content.trim() ? { narratedWithCalls: true } : {}),
    });
    if (tools && res.finishReason !== 'stop' && res.finishReason !== 'tool_calls') {
      if (res.finishReason === 'length') return fail(`${outputLimit()} Nothing was committed.`, 'length');
      return fail(`The narrator did not finish (${res.finishReason || 'missing finish reason'}). Nothing was committed.`);
    }
    if (!calls.length) {
      if (tools && res.finishReason !== 'stop') return fail('The narrator ended with a function call but sent none. Nothing was committed.', 'protocol_error');
      narration = res.content.trim();
      if (!narration) return fail('The model returned no narration. Nothing was saved; try again.');
      if (tools && work.mechanics) {
        if (unresolvedRequest(work.mechanics, receipts, priorCount)) return fail(REPAIR_FAILED, 'unresolved_function');
        if (story.mechanics && unconfirmedTrade(story.mechanics, context.playerInput, narration, receipts.slice(priorCount))) {
          return fail('The narrator described a trade without confirming payment and transfer. Nothing from this turn was saved. Try the action again.', 'unconfirmed_trade');
        }
      }
      partial = narration;
      thinking = reasoning ?? '';
      progress(true);
      break;
    }
    if (finalOnly) return fail('The narrator kept calling functions after the limit; nothing was committed. Retry, or disable functions for this turn.', 'mechanics_limit');
    const ids = new Set<string>();
    for (const c of calls) {
      if (!isWireToolCall(c) || !c.id.trim() || !/^[a-zA-Z0-9_-]{1,64}$/.test(c.function.name) || ids.has(c.id)) {
        return fail('The narrator sent a function call without a usable name and unique call ID. Nothing was committed.', 'protocol_error');
      }
      ids.add(c.id);
    }
    if (!functionsOn(work)) return fail('DM functions are disabled. Nothing was committed.');
    try {
      const batch = executeRound(work, calls, round + 1, receipts, MAX_TURN_CALLS - executed);
      receipts.push(...batch.receipts);
      request.receipts = batch.receipts;
      executed += Math.min(calls.length, MAX_ROUND_CALLS, MAX_TURN_CALLS - executed);
      const plain = res.replayReasoning ?? res.reasoning;
      const replay: ChatMessage = { role: 'assistant', content: res.content, tool_calls: calls.map(({ id, type, function: fn }) => ({ id, type, function: { ...fn } })),
        ...(res.reasoningDetails?.length ? { reasoning_details: res.reasoningDetails } : plain != null ? { reasoning: plain } : {}) };
      body = { ...body, messages: [...body.messages, replay, ...batch.messages] };
      partial = res.content || partial;
      thinking = reasoning ?? thinking;
      carry = partial.trim() ? partial : carry;
      activity = { calling: [], staged: receipts.slice(priorCount) };
      progress();
    } catch (e) {
      if (e instanceof ReceiptLimitError) return fail(FULL_VERSION, 'receipt_limit');
      throw e;
    }
  }
  if (tools && opts.signal?.aborted) return stopped(false);
  let media: MediaOutcome | undefined;
  const mediaModel = work.play?.media?.model?.trim() || first.model;
  const mediaFixed = work.play?.media?.enabled
    ? providerParameter(work.play.media.provider, mediaModel, opts.baseUrl ?? '')
    : { ok: true as const, params: {} as { provider?: ChatBody['provider'] } };
  if (!mediaFixed.ok) {
    media = { status: 'error', message: `${mediaFixed.reason} Your previous visuals were kept.` };
  }
  if (finalOnly && work.play?.media?.enabled) media = { status: 'error', message: 'Visual selection was skipped at the function limit. Your previous visuals were kept.' };
  const mediaBody = !finalOnly && mediaFixed.ok
    ? buildMediaRequest(work, [opts.mediaPrefix, narration].filter(Boolean).join('\n\n'), first.model, first.include_usage === true)
    : null;
  if (mediaBody && mediaFixed.ok && mediaFixed.params.provider !== undefined) mediaBody.provider = mediaFixed.params.provider;
  if (mediaBody) {
    opts.onRequest?.(mediaBody, rounds.length, 'media');
    opts.onProgress?.({ content: narration, reasoning: joinReasoning(rounds) ?? '', round: rounds.length, purpose: 'media', complete: true,
      ...(activity ? { activity } : {}) });
    let result: GenerateResponse;
    try {
      const response = await transport(mediaBody, opts.signal);
      result = 'aborted' in response
        ? { ok: false, error: { code: 'aborted', message: tools ? 'Generation stopped.' : 'Media selection stopped. The completed narration was saved.' }, accounting: response.accounting }
        : response;
    } catch {
      result = { ok: false, error: { code: 'media_unreachable', message: 'The media picker could not be reached. The completed narration was saved.' } };
    }
    requests.push({ body: mediaBody, response: result, purpose: 'media' });
    if (tools && (opts.signal?.aborted || (!result.ok && result.error.code === 'aborted'))) return stopped(false);
    rounds.push({
      purpose: 'media',
      model: result.ok ? result.model ?? mediaBody.model : mediaBody.model,
      usage: result.ok ? normalizeUsage(result.usage, result.providerExtras) : normalizeUsage(result.accounting?.usage, result.accounting?.providerExtras),
      finishReason: result.ok ? result.finishReason : null,
      reasoning: null,
    });
    media = result.ok
      ? applyMediaResponse(work, mediaBody.model, result.content, result.finishReason, mediaBody.max_tokens)
      : result.error.code === 'aborted'
        ? { status: 'error', message: `${result.error.message} Your previous visuals were kept.` }
        : { status: 'error', message: mediaFailureMessage(mediaBody.model, result.error, mediaBody.max_tokens) };
  }
  return { ok: true, work, narration, reasoning: joinReasoning(rounds), rounds, model: model ?? first.model, requests, lastBody: body, media, receipts };
}

export function restoreSnapshot(story: Story, snapshot: Snapshot): void {
  const s = clone(snapshot);
  // Rewind the scene and its sheets, not a player's edits to the writing instructions of a returning character.
  const current = new Map(story.cast.map(c => [c.id, c]));
  story.cast = s.cast.map(c => {
    const profile = current.get(c.id);
    if (!profile) return c;
    const { name, role, appearance, personality, notes } = profile;
    return { ...c, name, role, appearance, personality, notes };
  });
  story.codex = s.codex;
  story.scene = s.scene;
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
  };
}

/**
 * Runs one turn against a copy of the story.
 * Nothing is committed unless the final narration arrives.
 */
export async function runTurn(story: Story, settings: Settings, input: string | null, transport: Transport, opts: RunOptions = {}): Promise<RunResult> {
  if (opts.advance && !story.turns.length) return { ok: false, aborted: false, message: 'Begin the story before using Continue.', requests: [] };
  const advance = opts.advance ? story.prompts.advance : undefined;
  const built = buildRequest(story, settings, input, { playerRolls: opts.playerRolls, advance });
  if (!built.ok) return { ok: false, aborted: false, message: built.reason, requests: [] };
  const first = built.body;
  const r = await runLoop(story, first, transport, { ...opts, baseUrl: settings.baseUrl }, { sheets: built.sheets, playerInput: opts.advance ? null : input });
  if (!r.ok) return r;
  const work = r.work;
  const turn: Turn = {
    id: opts.turnId ?? newId('t'),
    kind: opts.advance ? 'continue' : input === null ? 'opening' : 'action',
    input: advance ?? input ?? '',
    narration: r.narration,
    createdAt: Date.now(),
    source: opts.source ?? 'api',
    model: r.model,
    usage: sumUsage(r.rounds.map((x) => x.usage)),
    toolEvents: [],
    exchange: [],
    snapshot: takeSnapshot(story),
    rounds: r.rounds,
    prefixHash: prefixHash(first),
    firstDiff: opts.prevBody ? firstDiff(opts.prevBody, first) : null,
    reasoning: r.reasoning,
    stats: statsFromRounds(r.rounds),
    media: r.media,
    ...(built.sheets ? { receipts: r.receipts } : {}),
    ...(built.sheets && opts.playerRolls?.length ? { playerRolls: clone([...opts.playerRolls]) } : {}),
    ...(built.lore ? { lore: built.lore } : {}),
  };
  if (built.sheets) {
    turn.swipes = [swipeOf(turn, '', takeSnapshot(work))];
    turn.swipeIndex = 0;
  }
  work.turns.push(turn);
  pruneSnapshots(work.turns);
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
  const last = next.turns.pop() as Turn;
  restoreSnapshot(next, last.snapshot!);
  next.updatedAt = Date.now();
  return next;
}
