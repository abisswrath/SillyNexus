import type { Chapter, ChatBody, GenerateResponse, MemorySettings, Story, Turn } from './types.ts';
import { COMPRESSION_LABELS, DEFAULT_SUMMARY_MODEL, PROMPT_FOR_LEVEL, RESERVED_TURNS, defaultMemory } from './defaults.ts';
import { localKeyApplies } from './endpoint.ts';
import { codexOf, fnv1a, liveFrom, render, stableCodex, summaryTurnsText } from './prompts.ts';
import { mechanicsOn } from './mechanics/index.ts';
import { captureEvidence } from './mechanics/chapterEvidence.ts';
import { chapterAccount } from './mechanics/render.ts';
import type { TransportResult } from './runTurn.ts';
import { reasoningParameters } from './reasoning.ts';
import { providerParameter } from './providers.ts';
import { normalizeUsage } from './usage.ts';
import { newId } from './ids.ts';
import type { SpendRequest } from './spend.ts';
import { formatPerM } from './models.ts';
import type { ModelDescriptor } from './models.ts';

export const SUMMARY_TIMEOUT_MS = 300_000;

/** Half-open turn range [from, to), zero-based like Chapter.fromTurn/toTurn. */
export interface Block { from: number; to: number }

export const memoryOf = (story: Story): MemorySettings => story.memory ?? defaultMemory();

/**
 * The built-in summary model is a NanoGPT model. On any other endpoint an untouched default falls back to the
 * story's own narration model, so chapters work with every provider without a NanoGPT-only ID.
 */
export function summaryModel(story: Story, endpoint: string, fallbackModel = ''): string {
  const own = memoryOf(story).model.trim();
  if (own === DEFAULT_SUMMARY_MODEL && !localKeyApplies(endpoint)) return story.play?.model.trim() || fallbackModel.trim();
  return own;
}

export interface Plan {
  frozen: number;
  loose: number;
  reserved: number;
  /** Loose turns that may be packaged (everything outside the reserve). */
  eligible: number;
  blocks: Block[];
  /** Turns left outside chapters after the pending blocks are packaged, excluding the reserve. */
  remainder: number;
}

export function planBlocks(story: Story, chapterTurns: number): Plan {
  const n = Math.max(1, Math.floor(chapterTurns));
  const frozen = Math.min(liveFrom(story), story.turns.length);
  const loose = story.turns.length - frozen;
  const reserved = Math.min(loose, RESERVED_TURNS);
  const eligible = Math.max(0, loose - RESERVED_TURNS);
  const count = Math.floor(eligible / n);
  const blocks: Block[] = [];
  for (let k = 0; k < count; k++) blocks.push({ from: frozen + k * n, to: frozen + (k + 1) * n });
  return { frozen, loose, reserved, eligible, blocks, remainder: eligible - count * n };
}

/** Warns when the history limit would hide turns that a chapter has not yet covered. */
export function historyLimitWarning(historyLimit: number, chapterTurns: number): string | null {
  const needed = RESERVED_TURNS + chapterTurns - 1;
  if (historyLimit > 0 && historyLimit < needed) {
    return `History limit is ${historyLimit} turns, but up to ${needed} turns can be outside chapters. Raise it to at least ${needed} or set it to unlimited so no turn is dropped before it is summarized.`;
  }
  return null;
}

export const maxWordsFor = (m: MemorySettings): number => Math.round(m.chapterTurns * COMPRESSION_LABELS[m.compression].wordsPerTurn);

/** A typed chapter size, clamped to 5–100; null when empty or not a number (the caller keeps the stored value). */
export function clampChapterTurns(text: string): number | null {
  const n = Math.round(Number(text));
  if (text.trim() === '' || !Number.isFinite(n)) return null;
  return Math.min(100, Math.max(5, n));
}

/** Catalogue cost lines for the summary model card. Missing data shows nothing, never a guess. */
export function summaryModelCost(model: ModelDescriptor | undefined): string[] {
  if (!model) return [];
  const lines: string[] = [];
  const prices = [
    model.inputPerM !== null ? `Input ${formatPerM(model.inputPerM)}` : null,
    model.outputPerM !== null ? `output ${formatPerM(model.outputPerM)}` : null,
  ].filter((x): x is string => x !== null);
  if (prices.length) lines.push(prices.join(' · '));
  if (model.subscriptionIncluded === false) lines.push('Not included in the subscription — billed from your balance');
  return lines;
}

export const blockLabel = (b: Block): string => `turns ${b.from + 1}–${b.to}`;

export type SummaryBuild = { ok: true; body: ChatBody; evidence?: ReturnType<typeof captureEvidence> } | { ok: false; reason: string };

export function buildChapterRequest(story: Story, block: Block, previousChapter: string | Pick<Chapter, 'summary' | 'mechanicsEvidence'>, endpoint: string, includeUsage: boolean, fallbackModel = ''): SummaryBuild {
  const m = memoryOf(story);
  const model = summaryModel(story, endpoint, fallbackModel);
  if (!model) return { ok: false, reason: 'Choose a summary model in the Memory panel first.' };
  const reasoning = reasoningParameters(m.reasoning, model, endpoint);
  if (!reasoning.ok) return { ok: false, reason: reasoning.reason };
  const routing = providerParameter(m.provider, model, endpoint);
  if (!routing.ok) return { ok: false, reason: routing.reason };
  const enabled = mechanicsOn(story);
  const evidence = enabled ? captureEvidence(story.turns.slice(block.from, block.to), block.from) : undefined;
  const previous = typeof previousChapter === 'string' ? previousChapter.trim() : chapterAccount(previousChapter, enabled);
  const content = render(story.prompts[PROMPT_FOR_LEVEL[m.compression]], {
    fromTurn: String(block.from + 1),
    toTurn: String(block.to),
    maxWords: String(maxWordsFor(m)),
    previousChapter: previous || '(none)',
    language: story.play?.language?.trim() || 'English',
    turns: [summaryTurnsText(story, block.from, block.to), evidence?.narrationConflicts].filter(Boolean).join('\n\n'),
  });
  const body: ChatBody = { model, messages: [{ role: 'user', content }], ...reasoning.params, ...routing.params };
  if (includeUsage) body.include_usage = true;
  const max = m.maxTokens.trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  return { ok: true, body, ...(evidence ? { evidence } : {}) };
}

/** What a block looked like when it was summarized, so the freeze can verify it did not change. */
export interface BlockSnapshot extends Block { keys: string[]; previousKey: string; mechanics: boolean }

function turnKey(t: Turn): string {
  const record = fnv1a(JSON.stringify([t.receipts ?? [], t.playerRolls ?? []]));
  return JSON.stringify([t.id, t.kind, t.input, t.narration, t.swipeIndex ?? 0, record]);
}
const latestChapter = (story: Story) => [...story.chapters].sort((a, b) => a.toTurn - b.toTurn).at(-1);
const previousKey = (chapter?: Chapter) => JSON.stringify(chapter ? [chapter.id, chapter.fromTurn, chapter.toTurn, chapter.title, chapter.summary, chapter.mechanicsEvidence] : null);

export const snapshotBlock = (story: Story, b: Block, previous = latestChapter(story)): BlockSnapshot => ({
  ...b, keys: story.turns.slice(b.from, b.to).map(turnKey), previousKey: previousKey(previous), mechanics: mechanicsOn(story),
});

export interface Packaged { snapshot: BlockSnapshot; chapter: Chapter }

export interface RunDeps {
  /** Mirrors Settings → "Ask for usage in the response", as narration does. */
  includeUsage: boolean;
  generate: (body: ChatBody, signal: AbortSignal) => Promise<TransportResult>;
  onProgress?: (index: number, total: number, block: Block) => void;
  onSent?: (label: string, body: ChatBody, response: GenerateResponse) => void;
  timeoutMs?: number;
  /** The connection's default narration model, used when the summary default does not apply to this endpoint. */
  fallbackModel?: string;
}

export interface RunResult {
  done: Packaged[];
  requests: SpendRequest[];
  error?: string;
  stopped?: boolean;
}

const failure = (res: GenerateResponse): string => (res.ok ? '' : `${res.error.message}${res.error.detail ? ` — ${res.error.detail}` : ''}`);

/** Summarizes blocks oldest first, chaining each result into the next request. Stops at the first failure. */
export async function packageBlocks(story: Story, blocks: Block[], endpoint: string, deps: RunDeps, signal?: AbortSignal): Promise<RunResult> {
  const m = memoryOf(story);
  const done: Packaged[] = [];
  const requests: SpendRequest[] = [];
  let previous = latestChapter(story);
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (signal?.aborted) return { done, requests, stopped: true };
    const snapshot = snapshotBlock(story, block, previous);
    const provenance = snapshot.mechanics ? story.turns.slice(block.from, block.to).map((t) => {
      const applied = t.receipts?.filter((r) => r.ok).length ?? 0;
      return { turnId: t.id, version: t.swipeIndex ?? 0, applied, rejected: (t.receipts?.length ?? 0) - applied };
    }) : undefined;
    const built = buildChapterRequest(story, block, previous ?? '', endpoint, deps.includeUsage, deps.fallbackModel);
    if (!built.ok) return { done, requests, error: built.reason };
    deps.onProgress?.(i, blocks.length, block);
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, deps.timeoutMs ?? SUMMARY_TIMEOUT_MS);
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort);
    let res: TransportResult;
    try {
      res = await deps.generate(built.body, ac.signal);
    } catch (e) {
      res = ac.signal.aborted ? { aborted: true } : { ok: false, error: {
        code: 'network_error', message: e instanceof Error ? e.message : 'The chapter request was interrupted.',
      } };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if ('aborted' in res) {
      requests.push({ response: res.accounting ? { ok: false, error: { code: 'aborted', message: 'Summary stopped.' }, accounting: res.accounting } : null });
      if (timedOut) return { done, requests, error: `The summary for ${blockLabel(block)} timed out after ${Math.round((deps.timeoutMs ?? SUMMARY_TIMEOUT_MS) / 1000)} seconds. Nothing was frozen for it.` };
      return { done, requests, stopped: true };
    }
    requests.push({ response: res });
    deps.onSent?.(`Chapter summary · ${blockLabel(block)}`, built.body, res);
    if (!res.ok) return { done, requests, error: `The summary for ${blockLabel(block)} failed: ${failure(res)}` };
    const text = res.content.trim();
    if (res.finishReason === 'length') {
      return { done, requests, error: `The summary for ${blockLabel(block)} was cut off by the token limit, so it was not frozen. Raise the summary token limit or use a higher compression.` };
    }
    if (snapshot.mechanics && (ac.signal.aborted || res.finishReason !== 'stop')) return { done, requests, error: `The summary for ${blockLabel(block)} did not finish, so nothing was frozen for it.` };
    if (!text) return { done, requests, error: `The model returned an empty summary for ${blockLabel(block)}, so nothing was frozen for it.` };
    const mechanicsEvidence = built.evidence?.withSummary(text);
    const chapter: Chapter = {
      id: newId('ch'),
      title: `Chapter ${story.chapters.length + done.length + 1}`,
      summary: text,
      fromTurn: block.from,
      toTurn: block.to,
      frozenAt: Date.now(),
      level: m.compression,
      model: res.model || built.body.model,
      usage: normalizeUsage(res.usage, res.providerExtras),
      ...(provenance ? { provenance } : {}),
      ...(mechanicsEvidence ? { mechanicsEvidence } : {}),
    };
    done.push({ snapshot, chapter });
    previous = chapter;
  }
  return { done, requests };
}

export interface FreezeResult {
  story: Story;
  frozen: Chapter[];
  /** Why the remaining summaries were discarded, if any were. */
  discarded?: string;
}

/** Freezes packaged chapters onto the current story, in order, while each block is still unchanged and outside the reserve. */
export function freezeChapters(current: Story, done: Packaged[]): FreezeResult {
  let story = current;
  const frozen: Chapter[] = [];
  const finish = (discarded?: string): FreezeResult => {
    if (frozen.length) story = { ...story, codexBase: codexOf(stableCodex(story)) };
    return discarded ? { story, frozen, discarded } : { story, frozen };
  };
  for (const p of done) {
    const { from, to, keys } = p.snapshot;
    const label = blockLabel({ from, to });
    if (from !== liveFrom(story)) return finish(`The chapters changed while ${label} was being summarized, so the summary was discarded.`);
    if (previousKey(latestChapter(story)) !== p.snapshot.previousKey) return finish(`The previous chapter changed while ${label} was being summarized, so the summary was discarded.`);
    if (to > story.turns.length - RESERVED_TURNS) return finish(`${label} is now inside the last ${RESERVED_TURNS} turns, so the summary was discarded.`);
    const now = story.turns.slice(from, to).map(turnKey);
    if (mechanicsOn(story) !== p.snapshot.mechanics || now.length !== keys.length || now.some((k, i) => k !== keys[i])) return finish(`The turns in ${label} changed while they were being summarized, so the summary was discarded.`);
    story = { ...story, chapters: [...story.chapters, p.chapter] };
    frozen.push(p.chapter);
  }
  return finish();
}
