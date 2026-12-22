/**
 * Per-story telemetry & message logging (opt-in via a 3-step slider: Off / Metrics / Full).
 *
 * Privacy model:
 * - Default is `level: 'off'`, `persistToDisk: false`.
 * - When stored inside an encrypted Story, `telemetryLog` stays end-to-end encrypted inside the story vault.
 * - `level: 'metrics'` records strictly numerical / structural telemetry (tokens, cache hit %, latency, tok/s,
 *   USD cost, prefixHash, firstDiff, model/provider/tier, tool names/ok status) and NEVER stores story prose.
 * - `level: 'full'` additionally captures sent messages, reasoning, narration, and confirmed receipts so the
 *   user can inspect prompts, verify prompt caching and evaluate models/functions in depth.
 */
import type { ChatBody, ChatMessage, Story, StoryLogLevel, StoryTelemetrySettings, TelemetryEntry, TelemetryRoundEntry } from './types.ts';
import type { RunRequest } from './runTurn.ts';
import { hidePolicy } from './appPolicy.ts';
import { newId } from './ids.ts';
import { normalizeUsage } from './usage.ts';
import { fmtUsd, usdOf } from './spend.ts';
import { isWireToolCall } from './stream.ts';

export const TELEMETRY_LEVELS: readonly StoryLogLevel[] = ['off', 'metrics', 'full'];
export const DEFAULT_TELEMETRY_MAX = 200;
export const DEFAULT_TELEMETRY: StoryTelemetrySettings = { level: 'off', persistToDisk: false, maxEntries: DEFAULT_TELEMETRY_MAX };

export const TELEMETRY_META: Record<StoryLogLevel, { title: string; summary: string }> = {
  off: {
    title: 'Off',
    summary: 'No telemetry log saved for this story (standard turn usage & USD totals still appear).',
  },
  metrics: {
    title: 'Metrics only',
    summary: 'Logs tokens, cache hit %, latency, tok/s, USD cost, prefix hash, first diff, model/provider and tool status. Zero story prose or prompts.',
  },
  full: {
    title: 'Full messages & prompts',
    summary: 'Everything in Metrics plus exact sent messages, offered tools, reasoning, replies and tool receipts. Ideal for testing models, caching and custom functions.',
  },
};

export const levelToSlider = (level: StoryLogLevel): number => Math.max(0, TELEMETRY_LEVELS.indexOf(level));
export const sliderToLevel = (n: number): StoryLogLevel => TELEMETRY_LEVELS[Math.max(0, Math.min(2, Math.round(n)))] ?? 'off';

export function telemetryOf(story: Pick<Story, 'telemetry'>): StoryTelemetrySettings {
  const t = story.telemetry;
  if (!t) return { ...DEFAULT_TELEMETRY };
  return {
    level: TELEMETRY_LEVELS.includes(t.level) ? t.level : 'off',
    persistToDisk: t.persistToDisk === true,
    maxEntries: typeof t.maxEntries === 'number' && Number.isFinite(t.maxEntries) ? Math.max(10, Math.min(1000, Math.floor(t.maxEntries))) : DEFAULT_TELEMETRY_MAX,
  };
}

function providerTagOf(body: ChatBody): string | null {
  if (typeof body.provider === 'string' && body.provider.trim()) return body.provider.trim();
  if (body.provider && typeof body.provider === 'object' && Array.isArray(body.provider.only) && typeof body.provider.only[0] === 'string') {
    return body.provider.only[0];
  }
  return null;
}

function sumNullable(values: Array<number | null>): number | null {
  const known = values.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

function pct(part: number | null, total: number | null): number | null {
  if (part === null || total === null || total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

export function buildTelemetryEntry(opts: {
  label: string;
  kind: string;
  level: Exclude<StoryLogLevel, 'off'>;
  turnId?: string;
  input?: string | null;
  narration?: string;
  requests: readonly RunRequest[];
  wallMs: number;
  prefixHash: string | null;
  firstDiff: string | null;
  /** The story's app global policy: logged as a placeholder, never as text. */
  policy?: string;
  at?: number;
}): TelemetryEntry {
  const full = opts.level === 'full';
  const rounds: TelemetryRoundEntry[] = opts.requests.map((r, idx) => {
    const purpose = r.purpose ?? 'narration';
    const res = r.response;
    const usage = res.ok ? normalizeUsage(res.usage, res.providerExtras) : (res.accounting ? normalizeUsage(res.accounting.usage, res.accounting.providerExtras) : null);
    const promptTokens = usage?.promptTokens ?? null;
    const completionTokens = usage?.completionTokens ?? null;
    const reasoningTokens = usage?.reasoningTokens ?? null;
    const cacheReadTokens = usage?.cacheReadTokens ?? null;
    const cacheWriteTokens = usage?.cacheWriteTokens ?? null;
    const costUsd = usage ? usdOf(usage) : null;
    const receipts = r.receipts ?? [];
    const receiptByIndex = new Map(receipts.map((rc, i) => [i, rc]));
    const toolCalls = res.ok && res.toolCalls?.length
      ? res.toolCalls.map((tc, i) => ({ name: tc.function.name, ok: receiptByIndex.get(i)?.ok }))
      : undefined;
    const entry: TelemetryRoundEntry = {
      round: idx + 1,
      purpose,
      model: (res.ok && res.model) || r.body.model,
      provider: providerTagOf(r.body),
      serviceTier: r.body.service_tier ?? null,
      ok: res.ok,
      finishReason: res.ok ? res.finishReason : null,
      ...(res.ok ? {} : { error: res.error.message.slice(0, 400) }),
      requestId: res.ok ? res.requestId : (res.error.requestId ?? null),
      promptTokens,
      completionTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheHitPct: pct(cacheReadTokens, promptTokens),
      costUsd,
      ...(toolCalls ? { toolCalls } : {}),
    };
    if (full) {
      entry.messages = hidePolicy(r.body, opts.policy).messages.map((m): ChatMessage => ({ ...m }));
      if (r.body.tools?.length) {
        entry.tools = r.body.tools.map((t) => t.function.name);
        entry.toolsChars = JSON.stringify(r.body.tools).length;
      }
      if (res.ok) {
        entry.reasoning = res.reasoning ?? null;
        entry.content = res.content;
      }
      if (receipts.length) {
        entry.receipts = receipts.map((rc) => ({
          id: rc.id,
          tool: rc.tool,
          ok: rc.ok,
          ...(rc.code ? { code: rc.code } : {}),
          lines: [...rc.lines],
        }));
      }
    }
    return entry;
  });

  const narrationRounds = rounds.filter((r) => r.purpose !== 'media' && r.purpose !== 'sheets');
  const promptTokens = sumNullable(rounds.map((r) => r.promptTokens));
  const completionTokens = sumNullable(rounds.map((r) => r.completionTokens));
  const reasoningTokens = sumNullable(rounds.map((r) => r.reasoningTokens));
  const cacheReadTokens = sumNullable(rounds.map((r) => r.cacheReadTokens));
  const cacheWriteTokens = sumNullable(rounds.map((r) => r.cacheWriteTokens));
  const costUsd = sumNullable(rounds.map((r) => r.costUsd));
  const narrComp = sumNullable(narrationRounds.map((r) => r.completionTokens));
  // Compute cache hit % strictly from matched (cacheRead, prompt) pairs on the same round subset so it can never exceed 100%.
  const narrCachedRounds = narrationRounds.filter((r) => r.cacheReadTokens !== null && r.promptTokens !== null && r.promptTokens > 0);
  const matchedCacheRounds = narrationRounds.length
    ? narrCachedRounds
    : rounds.filter((r) => r.cacheReadTokens !== null && r.promptTokens !== null && r.promptTokens > 0);
  const matchedCacheRead = matchedCacheRounds.length ? sumNullable(matchedCacheRounds.map((r) => r.cacheReadTokens)) : null;
  const matchedPrompt = matchedCacheRounds.length ? sumNullable(matchedCacheRounds.map((r) => r.promptTokens)) : null;
  const wallMs = Math.max(0, Math.round(opts.wallMs));
  const tokensPerSec = narrComp !== null && narrComp > 0 && wallMs > 0
    ? Math.round((narrComp / (wallMs / 1000)) * 10) / 10
    : null;

  return {
    id: newId('tel'),
    at: opts.at ?? Date.now(),
    ...(opts.turnId ? { turnId: opts.turnId } : {}),
    label: opts.label,
    kind: opts.kind,
    level: opts.level,
    wallMs,
    prefixHash: opts.prefixHash,
    firstDiff: opts.firstDiff,
    promptTokens,
    completionTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheHitPct: pct(matchedCacheRead, matchedPrompt),
    costUsd,
    tokensPerSec,
    rounds,
    ...(full && opts.input !== undefined && opts.input !== null ? { input: opts.input } : {}),
    ...(full && opts.narration !== undefined ? { narration: opts.narration } : {}),
  };
}

/** Keep full message payloads for at most the latest N entries (and under 2 MiB UTF-8 total) inside Story JSON so vault saves stay lean; older entries keep full numerical metrics while disk JSONL retains every full turn. */
export const MAX_IN_STORY_FULL_ENTRIES = 20;
export const MAX_IN_STORY_TELEMETRY_BYTES = 2 * 1024 * 1024;
const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength;

function stripEntryToMetrics(e: TelemetryEntry): TelemetryEntry {
  const { input: _i, narration: _n, ...rest } = e;
  return {
    ...rest,
    level: 'metrics',
    rounds: e.rounds.map(({ messages: _m, tools: _t, toolsChars: _tc, reasoning: _r, content: _c, receipts: _rc, ...rRest }) => rRest),
  };
}

export function appendTelemetryEntry(story: Story, entry: TelemetryEntry): Story {
  const cfg = telemetryOf(story);
  const max = cfg.maxEntries ?? DEFAULT_TELEMETRY_MAX;
  const prev = story.telemetryLog ?? [];
  const next = [...prev, entry].slice(-max);
  let fullKept = 0;
  let totalBytes = 2; // "[]"
  const sizes = new Array<number>(next.length);
  for (let i = next.length - 1; i >= 0; i--) {
    const cur = next[i]!;
    const comma = i < next.length - 1 ? 1 : 0;
    const size = utf8Bytes(JSON.stringify(cur)) + comma;
    if (cur.level === 'full' && (fullKept >= MAX_IN_STORY_FULL_ENTRIES || totalBytes + size > MAX_IN_STORY_TELEMETRY_BYTES)) {
      const slim = stripEntryToMetrics(cur);
      next[i] = slim;
      const slimSize = utf8Bytes(JSON.stringify(slim)) + comma;
      sizes[i] = slimSize;
      totalBytes += slimSize;
    } else {
      if (cur.level === 'full') fullKept++;
      sizes[i] = size;
      totalBytes += size;
    }
  }
  // O(N) eviction when even metrics-only entries exceed MAX_IN_STORY_TELEMETRY_BYTES.
  let start = 0;
  while (next.length - start > 1 && totalBytes > MAX_IN_STORY_TELEMETRY_BYTES) {
    totalBytes -= sizes[start]!;
    start++;
  }
  return { ...story, telemetryLog: start > 0 ? next.slice(start) : next };
}

export interface TelemetrySummary {
  entries: number;
  requests: number;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  avgCacheHitPct: number | null;
  avgWallMs: number | null;
  avgTokensPerSec: number | null;
  totalCostUsd: number | null;
  prefixChanges: number;
  toolCallsTotal: number;
  toolCallsOk: number;
  toolCallsFailed: number;
}

export function summarizeTelemetry(entries: readonly TelemetryEntry[]): TelemetrySummary {
  const requests = entries.reduce((n, e) => n + e.rounds.length, 0);
  const promptTokens = sumNullable(entries.map((e) => e.promptTokens));
  const completionTokens = sumNullable(entries.map((e) => e.completionTokens));
  const reasoningTokens = sumNullable(entries.map((e) => e.reasoningTokens));
  const cacheReadTokens = sumNullable(entries.map((e) => e.cacheReadTokens));
  const cacheWriteTokens = sumNullable(entries.map((e) => e.cacheWriteTokens));
  const totalCostUsd = sumNullable(entries.map((e) => e.costUsd));
  const wallList = entries.map((e) => e.wallMs).filter((n) => n > 0);
  const avgWallMs = wallList.length ? Math.round(wallList.reduce((a, b) => a + b, 0) / wallList.length) : null;
  const tpsList = entries.map((e) => e.tokensPerSec).filter((n): n is number => n !== null && n > 0);
  const avgTokensPerSec = tpsList.length ? Math.round((tpsList.reduce((a, b) => a + b, 0) / tpsList.length) * 10) / 10 : null;

  // Weighted average cache hit across entries that reported both prompt and cacheRead tokens.
  let cPrompt = 0;
  let cRead = 0;
  for (const e of entries) {
    for (const r of e.rounds) {
      if (r.purpose === 'media' || r.purpose === 'sheets') continue;
      if (r.promptTokens !== null && r.cacheReadTokens !== null && r.promptTokens > 0) {
        cPrompt += r.promptTokens;
        cRead += r.cacheReadTokens;
      }
    }
  }
  const avgCacheHitPct = cPrompt > 0 ? Math.round((cRead / cPrompt) * 1000) / 10 : null;

  let prevHash: string | null = null;
  let prefixChanges = 0;
  let toolCallsTotal = 0;
  let toolCallsOk = 0;
  let toolCallsFailed = 0;
  for (const e of entries) {
    if (e.prefixHash) {
      if (prevHash !== null && prevHash !== e.prefixHash) prefixChanges++;
      prevHash = e.prefixHash;
    }
    for (const r of e.rounds) {
      for (const tc of r.toolCalls ?? []) {
        toolCallsTotal++;
        if (tc.ok === true) toolCallsOk++;
        else if (tc.ok === false) toolCallsFailed++;
      }
    }
  }

  return {
    entries: entries.length,
    requests,
    promptTokens,
    completionTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    avgCacheHitPct,
    avgWallMs,
    avgTokensPerSec,
    totalCostUsd,
    prefixChanges,
    toolCallsTotal,
    toolCallsOk,
    toolCallsFailed,
  };
}

export function telemetryToJsonl(entries: readonly TelemetryEntry[]): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
}

export function telemetryToMarkdown(story: Pick<Story, 'id' | 'title'>, entries: readonly TelemetryEntry[]): string {
  const s = summarizeTelemetry(entries);
  const lines: string[] = [
    `# Telemetry Report — ${story.title || 'Untitled story'}`,
    '',
    `- **Story ID:** \`${story.id}\``,
    `- **Logged exchanges:** ${s.entries} (${s.requests} model requests)`,
    `- **Weighted cache hit:** ${s.avgCacheHitPct !== null ? `${s.avgCacheHitPct}%` : 'n/a'}`,
    `- **Prefix hash changes:** ${s.prefixChanges}`,
    `- **Total tokens:** prompt ${s.promptTokens?.toLocaleString('en-US') ?? 'n/a'} · cache read ${s.cacheReadTokens?.toLocaleString('en-US') ?? 'n/a'} · completion ${s.completionTokens?.toLocaleString('en-US') ?? 'n/a'} · reasoning ${s.reasoningTokens?.toLocaleString('en-US') ?? 'n/a'}`,
    `- **Avg latency / speed:** ${s.avgWallMs !== null ? `${(s.avgWallMs / 1000).toFixed(2)}s` : 'n/a'} · ${s.avgTokensPerSec !== null ? `${s.avgTokensPerSec} tok/s` : 'n/a'}`,
    `- **Tool calls:** ${s.toolCallsTotal} (${s.toolCallsOk} ok, ${s.toolCallsFailed} failed)`,
    `- **Logged cost:** ${s.totalCostUsd !== null ? fmtUsd(s.totalCostUsd) : 'unknown'}`,
    '',
    '| # | Action | Model | Provider | Prompt | Cache Read | Cache % | Out | Time | tok/s | Cost | Prefix | First diff |',
    '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|',
  ];
  entries.forEach((e, i) => {
    const primary = e.rounds.find((r) => r.purpose !== 'media') ?? e.rounds[0];
    lines.push(
      `| ${i + 1} | ${e.label} (${e.kind}) | \`${primary?.model ?? '—'}\` | ${primary?.provider ?? 'Auto'}${primary?.serviceTier ? `/${primary.serviceTier}` : ''} | ${e.promptTokens ?? '—'} | ${e.cacheReadTokens ?? '—'} | ${e.cacheHitPct !== null ? `${e.cacheHitPct}%` : '—'} | ${e.completionTokens ?? '—'} | ${(e.wallMs / 1000).toFixed(2)}s | ${e.tokensPerSec ?? '—'} | ${e.costUsd !== null ? fmtUsd(e.costUsd) : '—'} | \`${e.prefixHash ?? '—'}\` | ${(e.firstDiff ?? '—').replace(/\|/g, '/')} |`,
    );
  });
  const fullEntries = entries.filter((e) => e.level === 'full');
  if (fullEntries.length) {
    lines.push('', '## Full Message Transcripts', '');
    fullEntries.forEach((e, i) => {
      lines.push(`### #${i + 1} · ${e.label} (${new Date(e.at).toISOString()})`);
      if (e.input) lines.push('', '**Input:**', '', e.input);
      for (const r of e.rounds) {
        if (r.receipts?.length) {
          lines.push('', `**Round ${r.round} tool receipts:**`, ...r.receipts.map((rc) => `- \`${rc.tool}\` (${rc.ok ? 'ok' : rc.code ?? 'error'}): ${rc.lines.join(' | ')}`));
        }
        if (r.reasoning) {
          lines.push('', `<details><summary>Round ${r.round} reasoning (${r.reasoning.length} chars)</summary>`, '', r.reasoning, '', '</details>');
        }
      }
      if (e.narration) lines.push('', '**Narration:**', '', e.narration);
      lines.push('');
    });
  }
  return lines.join('\n') + '\n';
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nnum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

export function parseTelemetrySettings(raw: unknown): StoryTelemetrySettings | undefined {
  if (!isObj(raw)) return undefined;
  const level = TELEMETRY_LEVELS.find((l) => l === raw.level) ?? 'off';
  const persistToDisk = raw.persistToDisk === true;
  const max = nnum(raw.maxEntries);
  const maxEntries = max !== null ? Math.max(10, Math.min(1000, Math.floor(max))) : DEFAULT_TELEMETRY_MAX;
  if (level === 'off' && !persistToDisk && maxEntries === DEFAULT_TELEMETRY_MAX) return undefined;
  return { level, persistToDisk, maxEntries };
}

function sanitizeParsedMessages(raw: unknown): ChatMessage[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ChatMessage[] = [];
  let chars = 0;
  const MAX_MSG_CHARS = 300_000;
  for (const m of raw.slice(0, 200)) {
    if (!isObj(m) || (m.role !== 'system' && m.role !== 'user' && m.role !== 'assistant' && m.role !== 'tool')) continue;
    const content = typeof m.content === 'string' ? m.content.slice(0, Math.max(0, MAX_MSG_CHARS - chars)) : '';
    chars += content.length;
    if (m.role === 'tool') {
      if (typeof m.tool_call_id === 'string') out.push({ role: 'tool', tool_call_id: m.tool_call_id.slice(0, 200), content });
    } else if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      const calls = m.tool_calls.slice(0, 32).filter(isWireToolCall).map(call => {
        const args = call.function.arguments.slice(0, Math.max(0, MAX_MSG_CHARS - chars));
        chars += args.length;
        return { id: call.id.slice(0, 200), type: 'function' as const, function: { name: call.function.name.slice(0, 64), arguments: args } };
      });
      out.push({ role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      out.push({ role: m.role, content });
    }
    if (chars >= MAX_MSG_CHARS) break;
  }
  return out;
}

export function parseTelemetryLog(raw: unknown): TelemetryEntry[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const out: TelemetryEntry[] = [];
  for (const item of raw.slice(-1000)) {
    if (!isObj(item) || typeof item.id !== 'string' || typeof item.at !== 'number' || typeof item.label !== 'string') continue;
    const level = item.level === 'full' ? 'full' : item.level === 'metrics' ? 'metrics' : null;
    if (!level) continue;
    const rounds: TelemetryRoundEntry[] = [];
    if (Array.isArray(item.rounds)) {
      for (const r of item.rounds.slice(0, 20)) {
        if (!isObj(r) || typeof r.model !== 'string') continue;
        const purpose = r.purpose === 'media' || r.purpose === 'summary' || r.purpose === 'sheets' || r.purpose === 'impersonate' ? r.purpose : 'narration';
        const messages = level === 'full' ? sanitizeParsedMessages(r.messages) : undefined;
        rounds.push({
          round: typeof r.round === 'number' ? r.round : rounds.length + 1,
          purpose,
          model: r.model.slice(0, 200),
          provider: typeof r.provider === 'string' ? r.provider.slice(0, 120) : null,
          serviceTier: typeof r.serviceTier === 'string' ? r.serviceTier.slice(0, 32) : null,
          ok: r.ok !== false,
          finishReason: typeof r.finishReason === 'string' ? r.finishReason.slice(0, 40) : null,
          ...(typeof r.error === 'string' ? { error: r.error.slice(0, 400) } : {}),
          requestId: typeof r.requestId === 'string' ? r.requestId.slice(0, 120) : null,
          promptTokens: nnum(r.promptTokens),
          completionTokens: nnum(r.completionTokens),
          reasoningTokens: nnum(r.reasoningTokens),
          cacheReadTokens: nnum(r.cacheReadTokens),
          cacheWriteTokens: nnum(r.cacheWriteTokens),
          cacheHitPct: nnum(r.cacheHitPct),
          costUsd: nnum(r.costUsd),
          ...(Array.isArray(r.toolCalls) ? { toolCalls: r.toolCalls.filter((x): x is { name: string; ok?: boolean } => isObj(x) && typeof x.name === 'string').slice(0, 32) } : {}),
          ...(messages ? { messages } : {}),
          ...(Array.isArray(r.tools) ? { tools: r.tools.filter((t): t is string => typeof t === 'string').slice(0, 64) } : {}),
          ...(typeof r.toolsChars === 'number' ? { toolsChars: r.toolsChars } : {}),
          ...(level === 'full' && (typeof r.reasoning === 'string' || r.reasoning === null) ? { reasoning: typeof r.reasoning === 'string' ? r.reasoning.slice(0, 100_000) : null } : {}),
          ...(level === 'full' && typeof r.content === 'string' ? { content: r.content.slice(0, 100_000) } : {}),
          ...(level === 'full' && Array.isArray(r.receipts) ? { receipts: r.receipts.slice(0, 50) as TelemetryRoundEntry['receipts'] } : {}),
        });
      }
    }
    out.push({
      id: item.id.slice(0, 64),
      at: item.at,
      ...(typeof item.turnId === 'string' ? { turnId: item.turnId.slice(0, 64) } : {}),
      label: item.label.slice(0, 40),
      kind: typeof item.kind === 'string' ? item.kind.slice(0, 40) : 'turn',
      level,
      wallMs: nnum(item.wallMs) ?? 0,
      prefixHash: typeof item.prefixHash === 'string' ? item.prefixHash.slice(0, 32) : null,
      firstDiff: typeof item.firstDiff === 'string' ? item.firstDiff.slice(0, 300) : null,
      promptTokens: nnum(item.promptTokens),
      completionTokens: nnum(item.completionTokens),
      reasoningTokens: nnum(item.reasoningTokens),
      cacheReadTokens: nnum(item.cacheReadTokens),
      cacheWriteTokens: nnum(item.cacheWriteTokens),
      cacheHitPct: nnum(item.cacheHitPct),
      costUsd: nnum(item.costUsd),
      tokensPerSec: nnum(item.tokensPerSec),
      rounds,
      ...(level === 'full' && typeof item.input === 'string' ? { input: item.input.slice(0, 50_000) } : {}),
      ...(level === 'full' && typeof item.narration === 'string' ? { narration: item.narration.slice(0, 100_000) } : {}),
    });
  }
  if (!out.length) return undefined;
  // Enforce the exact same full-entry count and byte cap on hydrated logs as on live appends.
  let fullKept = 0;
  let totalBytes = 2;
  const sizes = new Array<number>(out.length);
  for (let i = out.length - 1; i >= 0; i--) {
    const cur = out[i]!;
    const comma = i < out.length - 1 ? 1 : 0;
    const size = utf8Bytes(JSON.stringify(cur)) + comma;
    if (cur.level === 'full' && (fullKept >= MAX_IN_STORY_FULL_ENTRIES || totalBytes + size > MAX_IN_STORY_TELEMETRY_BYTES)) {
      const slim = stripEntryToMetrics(cur);
      out[i] = slim;
      const slimSize = utf8Bytes(JSON.stringify(slim)) + comma;
      sizes[i] = slimSize;
      totalBytes += slimSize;
    } else {
      if (cur.level === 'full') fullKept++;
      sizes[i] = size;
      totalBytes += size;
    }
  }
  let start = 0;
  while (out.length - start > 1 && totalBytes > MAX_IN_STORY_TELEMETRY_BYTES) {
    totalBytes -= sizes[start]!;
    start++;
  }
  return start > 0 ? out.slice(start) : out;
}
