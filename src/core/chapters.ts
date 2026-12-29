/**
 * Multi-level chapter memory, 5-chapter Arcs (Parts), uncompressed Open Threads,
 * and zero-extra-request Codex suggestions (phase 4: RES-1..34, LOR-1..7).
 */
import type {
  Chapter,
  ChatBody,
  CodexCategory,
  CodexSuggestion,
  GenerateResponse,
  MemorySettings,
  OpenThread,
  Story,
  StoryArc,
  Turn,
  VerbatimRange,
} from './types.ts';
import { COMPRESSION_LABELS, CUSTOM_WORDS_MAX, CUSTOM_WORDS_MIN, DEFAULT_SUMMARY_MODEL, PROMPT_FOR_LEVEL, RESERVED_TURNS, RESERVED_TURNS_MAX, RESERVED_TURNS_MIN, defaultMemory } from './defaults.ts';
import { localKeyApplies } from './endpoint.ts';
import { storyOnConnection } from './modelChoice.ts';
import { codexOf, render, stableCodex, summaryTurnsText } from './prompts.ts';
import { splitThinking, visibleProseOnly } from './notes.ts';
import { fold } from './lines.ts';
import { cleanKeys } from './lore.ts';
import type { TransportResult } from './runTurn.ts';
import { reasoningParameters } from './reasoning.ts';
import { backgroundStream, providerParameter } from './providers.ts';
import { normalizeUsage } from './usage.ts';
import { newId } from './ids.ts';
import type { SpendRequest } from './spend.ts';
import { formatPerM } from './models.ts';
import type { ModelDescriptor } from './models.ts';

export const SUMMARY_TIMEOUT_MS = 300_000;
export const ARC_TRIGGER = 10;
export const ARC_GROUP = 5;
export const ARC_WORD_RATIO = 0.33;
export const MAX_OPEN_THREADS_SENT = 30;
export const MAX_NEW_THREADS_PER_CHAPTER = 4;
export const MAX_LORE_SUGGESTIONS = 3;

/** Half-open turn range [from, to), zero-based like Chapter.fromTurn/toTurn. */
export interface Block { from: number; to: number }

export const memoryOf = (story: Story): MemorySettings => story.memory ?? defaultMemory();

export function reservedTurnsOf(m: Pick<MemorySettings, 'reservedTurns'> | undefined): number {
  const raw = m?.reservedTurns;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return RESERVED_TURNS;
  return Math.min(RESERVED_TURNS_MAX, Math.max(RESERVED_TURNS_MIN, Math.floor(raw)));
}

export function summaryModel(story: Story, endpoint: string, fallbackModel = ''): string {
  const here = storyOnConnection(story, endpoint);
  const own = memoryOf(here).model.trim();
  if (own === DEFAULT_SUMMARY_MODEL && !localKeyApplies(endpoint)) return here.play?.model.trim() || fallbackModel.trim();
  return own;
}

/** First turn index not covered by any chapter, arc, or middle deleted verbatim range. */
export function memoryEndTurn(story: Story): number {
  let max = 0;
  for (const c of story.chapters) if (c.toTurn > max) max = c.toTurn;
  for (const a of story.arcs ?? []) if (a.toTurn > max) max = a.toTurn;
  for (const d of story.deletedRanges ?? []) if (d.toTurn > max) max = d.toTurn;
  return max;
}

/** Next stable chapter number (RES-27: never renumbers when an earlier chapter is deleted). */
export function nextChapterNumber(story: Story): number {
  let max = 0;
  for (const c of story.chapters) max = Math.max(max, c.number ?? 0);
  for (const a of story.arcs ?? []) {
    for (const c of a.chapters) max = Math.max(max, c.number ?? 0);
  }
  const totalCount = story.chapters.length + (story.arcs ?? []).reduce((n, a) => n + a.chapters.length, 0);
  return Math.max(max, totalCount) + 1;
}

export function nextArcNumber(story: Story): number {
  let max = 0;
  for (const a of story.arcs ?? []) max = Math.max(max, a.number);
  return Math.max(max, (story.arcs ?? []).length) + 1;
}

export function nextThreadNumber(threads: readonly OpenThread[] | undefined): number {
  let max = 0;
  for (const t of threads ?? []) max = Math.max(max, t.num);
  return max + 1;
}

export interface Plan {
  frozen: number;
  loose: number;
  reserved: number;
  eligible: number;
  blocks: Block[];
  remainder: number;
}

export function planBlocks(story: Story, chapterTurns: number, reservedTurns = reservedTurnsOf(story.memory)): Plan {
  const n = Math.max(1, Math.floor(chapterTurns));
  const keep = Math.min(RESERVED_TURNS_MAX, Math.max(RESERVED_TURNS_MIN, Math.floor(reservedTurns)));
  const frozen = Math.min(memoryEndTurn(story), story.turns.length);
  const loose = story.turns.length - frozen;
  const reserved = Math.min(loose, keep);
  const eligible = Math.max(0, loose - keep);
  const count = Math.floor(eligible / n);
  const blocks: Block[] = [];
  for (let k = 0; k < count; k++) blocks.push({ from: frozen + k * n, to: frozen + (k + 1) * n });
  return { frozen, loose, reserved, eligible, blocks, remainder: eligible - count * n };
}

/** What the player can do in the app when a story outgrows its model. */
export function makeRoom(story: Story): string {
  const { length } = planBlocks(story, memoryOf(story).chapterTurns).blocks;
  return length ? `To make room, package the ${length === 1 ? 'chapter' : `${length} chapters`} ready in Memory.`
    : 'To make room, send fewer turns: Settings → Connection → History sent per request.';
}

export function historyLimitWarning(historyLimit: number, chapterTurns: number, reservedTurns = RESERVED_TURNS): string | null {
  const needed = reservedTurns + chapterTurns - 1;
  if (historyLimit > 0 && historyLimit < needed) {
    return `History limit is ${historyLimit} turns, but up to ${needed} turns can be outside chapters. Raise it to at least ${needed} or set it to unlimited so no turn is dropped before it is summarized.`;
  }
  return null;
}

export const maxWordsFor = (m: MemorySettings): number => {
  if (typeof m.customMaxWords === 'number' && Number.isFinite(m.customMaxWords) && m.customMaxWords >= CUSTOM_WORDS_MIN) {
    return Math.min(CUSTOM_WORDS_MAX, Math.round(m.customMaxWords));
  }
  return Math.round(m.chapterTurns * (COMPRESSION_LABELS[m.compression] ?? COMPRESSION_LABELS.medium).wordsPerTurn);
};
export const maxArcWordsFor = (m: MemorySettings, chapterCount = ARC_GROUP): number => Math.round(chapterCount * maxWordsFor(m) * ARC_WORD_RATIO);

export function clampChapterTurns(text: string): number | null {
  const n = Math.round(Number(text));
  if (text.trim() === '' || !Number.isFinite(n)) return null;
  return Math.min(100, Math.max(5, n));
}

export function clampReservedTurns(text: string): number | null {
  const n = Math.round(Number(text));
  if (text.trim() === '' || !Number.isFinite(n)) return null;
  return Math.min(RESERVED_TURNS_MAX, Math.max(RESERVED_TURNS_MIN, n));
}

export function clampCustomMaxWords(text: string): number | null {
  const n = Math.round(Number(text));
  if (text.trim() === '' || !Number.isFinite(n)) return null;
  return Math.min(CUSTOM_WORDS_MAX, Math.max(CUSTOM_WORDS_MIN, n));
}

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

// ---------- Unified ordered memory pieces & single buildMemoryText (RES-25..34) ----------

export type MemoryPiece =
  | { kind: 'arc'; fromTurn: number; toTurn: number; arc: StoryArc }
  | { kind: 'chapter'; fromTurn: number; toTurn: number; chapter: Chapter; ordinal: number }
  | { kind: 'verbatim'; fromTurn: number; toTurn: number; range: VerbatimRange };

/** Returns all memory pieces in chronological turn order. */
export function orderedMemoryPieces(story: Story): MemoryPiece[] {
  const pieces: MemoryPiece[] = [];
  for (const arc of story.arcs ?? []) pieces.push({ kind: 'arc', fromTurn: arc.fromTurn, toTurn: arc.toTurn, arc });
  story.chapters.forEach((chapter, idx) => {
    pieces.push({ kind: 'chapter', fromTurn: chapter.fromTurn, toTurn: chapter.toTurn, chapter, ordinal: chapter.number ?? idx + 1 });
  });
  for (const range of story.deletedRanges ?? []) pieces.push({ kind: 'verbatim', fromTurn: range.fromTurn, toTurn: range.toTurn, range });
  return pieces.sort((a, b) => a.fromTurn - b.fromTurn || a.toTurn - b.toTurn);
}

export function formatVerbatimRange(story: Story, fromTurn: number, toTurn: number): string {
  return story.turns
    .slice(fromTurn, toTurn)
    .map((t, i) => {
      const lines = [`[Turn ${fromTurn + i + 1}]`];
      if (t.kind === 'action' && t.input.trim()) lines.push(`Player: ${t.input.trim()}`);
      const narr = visibleProseOnly(t.narration).trim();
      if (narr) lines.push(`Narration: ${narr}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

/**
 * Single authoritative builder for the memory content (`{{chapters}}` in `prompts.memory`, `{{earlierMemory}}` for summarizer,
 * and token estimation). A story with only standard chapters produces byte-identical text to 0.10.0 (RES-26).
 */
export function buildMemoryText(
  story: Story,
  opts: { upToTurn?: number; includeThreads?: boolean; verbatimTitleOnly?: boolean } = {},
): string {
  const limit = opts.upToTurn ?? Number.POSITIVE_INFINITY;
  const pieces = orderedMemoryPieces(story).filter((p) => p.toTurn <= limit);
  const blocks: string[] = [];

  const core = (story.coreMemories ?? []).map((x) => x.trim()).filter(Boolean);
  if (core.length) {
    blocks.push(`### Core memories\n${core.map((line) => `- ${line}`).join('\n')}`);
  }

  for (const p of pieces) {
    if (p.kind === 'arc') {
      const nums = p.arc.chapters.map((c, i) => c.number ?? i + 1);
      const span = nums.length ? `chapters ${nums[0]}–${nums.at(-1)}` : `turns ${p.fromTurn + 1}–${p.toTurn}`;
      blocks.push(`### Part ${p.arc.number} · ${span}: ${p.arc.title}\n${p.arc.summary.trim()}`);
    } else if (p.kind === 'chapter') {
      blocks.push(`### Chapter ${p.ordinal}: ${p.chapter.title}\n${p.chapter.summary.trim()}`);
    } else {
      const heading = `### Turns ${p.fromTurn + 1}–${p.toTurn}, in full`;
      blocks.push(opts.verbatimTitleOnly ? heading : `${heading}\n${formatVerbatimRange(story, p.fromTurn, p.toTurn)}`);
    }
  }

  if (opts.includeThreads !== false) {
    const open = (story.threads ?? []).filter((t) => t.status === 'open').slice(-MAX_OPEN_THREADS_SENT);
    if (open.length) {
      blocks.push(`### Still open\n${open.map((t) => `- ${t.text}`).join('\n')}`);
    }
  }

  return blocks.join('\n\n');
}

export function hasMemoryContent(story: Story): boolean {
  return (
    (story.coreMemories?.some((x) => x.trim().length > 0) ?? false)
    || story.chapters.length > 0
    || (story.arcs?.length ?? 0) > 0
    || (story.deletedRanges?.length ?? 0) > 0
    || (story.threads ?? []).some((t) => t.status === 'open')
  );
}

// ---------- Finding joinable 5-chapter Arc runs (RES-8) ----------

export function findJoinableArcChapters(story: Story, opts: { requireTrigger?: boolean; includeNoAutoJoin?: boolean } = {}): Chapter[] | null {
  const loose = [...story.chapters].sort((a, b) => a.fromTurn - b.fromTurn);
  const eligible = opts.includeNoAutoJoin ? loose : loose.filter((c) => !c.noAutoJoin);
  if (opts.requireTrigger && eligible.length < ARC_TRIGGER) return null;
  if (eligible.length < ARC_GROUP) return null;

  for (let i = 0; i <= eligible.length - ARC_GROUP; i++) {
    const group = eligible.slice(i, i + ARC_GROUP);
    let contiguous = true;
    for (let k = 1; k < group.length; k++) {
      if (group[k]!.fromTurn !== group[k - 1]!.toTurn) { contiguous = false; break; }
    }
    if (contiguous) return group;
  }
  return null;
}

// ---------- Parsing chapter summary + Title / Threads / Lore extras (RES-18, LOR-1..6) ----------

const ALLOWED_LORE_CATS = new Set<Exclude<CodexCategory, 'character'>>(['location', 'faction', 'item', 'rule', 'lore']);

export interface ParsedSummaryResponse {
  summary: string;
  title: string | null;
  addThreads: string[];
  closeThreads: number[];
  lore: Array<{ category: Exclude<CodexCategory, 'character'>; title: string; keywords: string[]; content: string }>;
}

export function parseSummaryResponse(raw: string): ParsedSummaryResponse {
  const cleaned = raw.trim().replace(/^#{1,4}\s+Summary\s*:?\s*\r?\n+/i, '');
  const splitRe = /^#{1,4}\s+(Title|Threads|Lore)\s*:?\s*$/gim;
  const matches = [...cleaned.matchAll(splitRe)];
  const summary = (matches.length ? cleaned.slice(0, matches[0]!.index) : cleaned).trim();

  let title: string | null = null;
  const addThreads: string[] = [];
  const closeThreads: number[] = [];
  const lore: ParsedSummaryResponse['lore'] = [];

  for (let i = 0; i < matches.length; i++) {
    const heading = matches[i]![1]!.toLowerCase();
    const start = matches[i]!.index! + matches[i]![0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index! : cleaned.length;
    const body = cleaned.slice(start, end).trim();
    if (!body || /^\(none\)$/i.test(body)) continue;

    if (heading === 'title') {
      const firstLine = body.split(/\r?\n/).map((l) => l.replace(/^["'#*\-\s]+|["'*.\s]+$/g, '').trim()).find(Boolean);
      if (firstLine) title = firstLine.slice(0, 120);
    } else if (heading === 'threads') {
      for (const line of body.split(/\r?\n/)) {
        const l = line.trim();
        if (!l) continue;
        const addM = /^\+\s+(.+)$/.exec(l);
        if (addM && addThreads.length < MAX_NEW_THREADS_PER_CHAPTER) {
          const t = addM[1]!.trim().slice(0, 300);
          if (t && !addThreads.some((x) => fold(x) === fold(t))) addThreads.push(t);
          continue;
        }
        // Require explicit T<n> (or explicit close/done/resolved keyword) so `- 2 guards escaped` is never parsed as closing T2.
        const closeM = /^(?:[-−–]\s*T(\d+)(?!\d)|(?:[-*•]\s*)?(?:done|close|closed|resolved):?\s+T?(\d+)(?!\d)|T(\d+)\s+(?:done|closed|resolved))\b/i.exec(l);
        if (closeM) {
          const num = Number(closeM[1] ?? closeM[2] ?? closeM[3]);
          if (Number.isInteger(num) && num > 0 && !closeThreads.includes(num)) closeThreads.push(num);
        }
      }
    } else if (heading === 'lore') {
      for (const line of body.split(/\r?\n/)) {
        if (lore.length >= MAX_LORE_SUGGESTIONS) break;
        const l = line.replace(/^[-*•]\s*/, '').replace(/^\|+/, '').replace(/\|+$/, '').trim();
        if (!l || !l.includes('|')) continue;
        const parts = l.split('|').map((x) => x.trim());
        if (parts.length < 3) continue;
        const catRaw = parts[0]!.toLowerCase();
        if (catRaw === 'character' || !ALLOWED_LORE_CATS.has(catRaw as Exclude<CodexCategory, 'character'>)) continue;
        const itemTitle = parts[1]!.slice(0, 160);
        let keywordsRaw = parts[2]!;
        let content = parts.slice(3).join(' | ').trim();
        if (!content && keywordsRaw.includes(':')) {
          const colon = keywordsRaw.indexOf(':');
          content = keywordsRaw.slice(colon + 1).trim();
          keywordsRaw = keywordsRaw.slice(0, colon).trim();
        }
        const keywords = cleanKeys(keywordsRaw);
        content = content.slice(0, 2000);
        if (!itemTitle || !content) continue;
        lore.push({
          category: catRaw as Exclude<CodexCategory, 'character'>,
          title: itemTitle,
          keywords: keywords.length ? keywords : [itemTitle],
          content,
        });
      }
    }
  }

  return { summary, title, addThreads, closeThreads, lore };
}

// ---------- Request builders ----------

export type SummaryBuild = { ok: true; body: ChatBody } | { ok: false; reason: string };

function knownLoreTitles(story: Story): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (t: string) => {
    const clean = t.trim();
    if (!clean || seen.has(fold(clean))) return;
    seen.add(fold(clean));
    out.push(clean);
  };
  for (const e of story.codex) add(e.title);
  for (const c of story.cast) add(c.name);
  for (const s of story.codexSuggestions ?? []) add(s.title);
  for (const ig of story.ignoredSuggestions ?? []) add(ig);
  return out;
}

export function buildChapterRequest(
  story: Story,
  block: Block,
  earlierMemory: string | Pick<Chapter, 'summary'>,
  endpoint: string,
  includeUsage: boolean,
  fallbackModel = '',
  opts: {
    previousChapter?: string;
    includeExtras?: boolean;
    guidance?: string;
    threads?: readonly OpenThread[];
  } = {},
): SummaryBuild {
  const m = memoryOf(storyOnConnection(story, endpoint));
  const model = summaryModel(story, endpoint, fallbackModel);
  if (!model) return { ok: false, reason: 'Choose a summary model in the Memory panel first.' };
  const reasoning = reasoningParameters(m.reasoning, model, endpoint);
  if (!reasoning.ok) return { ok: false, reason: reasoning.reason };
  const routing = providerParameter(m.provider, model, endpoint);
  if (!routing.ok) return { ok: false, reason: routing.reason };

  const earlierText = typeof earlierMemory === 'string' ? earlierMemory : earlierMemory.summary;
  const prev = (opts.previousChapter ?? earlierText).trim() || '(none)';
  const mem = earlierText.trim() || '(none)';
  let content = render(story.prompts[PROMPT_FOR_LEVEL[m.compression]], {
    fromTurn: String(block.from + 1),
    toTurn: String(block.to),
    maxWords: String(maxWordsFor(m)),
    earlierMemory: mem,
    previousChapter: prev,
    language: story.play?.language?.trim() || 'English',
    turns: summaryTurnsText(story, block.from, block.to),
  });

  if (opts.includeExtras !== false) {
    const openThreads = (opts.threads ?? story.threads ?? []).filter((t) => t.status === 'open').slice(-MAX_OPEN_THREADS_SENT);
    const threadsList = openThreads.length ? openThreads.map((t) => `T${t.num}: ${t.text}`).join('\n') : '(none)';
    const suggestLore = m.suggestCodex !== false && story.packs?.codex !== false;
    let extrasTemplate = story.prompts.summaryExtras;
    if (!suggestLore) {
      extrasTemplate = extrasTemplate.replace(/\n+##\s+Lore[\s\S]*$/i, '').trimEnd();
    }
    const known = suggestLore ? knownLoreTitles(story) : [];
    const extras = render(extrasTemplate, {
      threads: threadsList,
      maxLore: String(MAX_LORE_SUGGESTIONS),
      knownLore: known.length ? known.join(', ') : '(none)',
    }).trim();
    if (extras) content = `${content}\n\n${extras}`;
  }

  if (opts.guidance?.trim()) {
    content = `${content}\n\n${render(story.prompts.summaryGuidance, { guidance: opts.guidance.trim() }).trim()}`;
  }

  const body: ChatBody = { model, messages: [{ role: 'user', content }], ...reasoning.params, ...routing.params, ...backgroundStream(story, includeUsage) };
  if (includeUsage) body.include_usage = true;
  const max = m.maxTokens.trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  return { ok: true, body };
}

export function buildArcRequest(
  story: Story,
  chapters: readonly Chapter[],
  endpoint: string,
  includeUsage: boolean,
  fallbackModel = '',
  guidance?: string,
): SummaryBuild {
  const m = memoryOf(storyOnConnection(story, endpoint));
  const model = summaryModel(story, endpoint, fallbackModel);
  if (!model) return { ok: false, reason: 'Choose a summary model in the Memory panel first.' };
  const reasoning = reasoningParameters(m.reasoning, model, endpoint);
  if (!reasoning.ok) return { ok: false, reason: reasoning.reason };
  const routing = providerParameter(m.provider, model, endpoint);
  if (!routing.ok) return { ok: false, reason: routing.reason };

  const sorted = [...chapters].sort((a, b) => a.fromTurn - b.fromTurn);
  const fromTurn = sorted[0]!.fromTurn;
  const toTurn = sorted.at(-1)!.toTurn;
  const chaptersText = sorted.map((c, i) => `### Chapter ${c.number ?? i + 1}: ${c.title}\n${c.summary.trim()}`).join('\n\n');
  let content = render(story.prompts.summaryArc, {
    fromTurn: String(fromTurn + 1),
    toTurn: String(toTurn),
    maxWords: String(maxArcWordsFor(m, sorted.length)),
    chapters: chaptersText,
  });
  if (guidance?.trim()) {
    content = `${content}\n\n${render(story.prompts.summaryGuidance, { guidance: guidance.trim() }).trim()}`;
  }
  const body: ChatBody = { model, messages: [{ role: 'user', content }], ...reasoning.params, ...routing.params, ...backgroundStream(story, includeUsage) };
  if (includeUsage) body.include_usage = true;
  const max = m.maxTokens.trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  return { ok: true, body };
}

// ---------- Packaging execution & atomic freeze (RES-12..13) ----------

export interface BlockSnapshot extends Block { keys: string[]; previousKey: string }

function turnKey(t: Turn): string {
  return JSON.stringify([t.id, t.kind, t.input, t.narration, t.swipeIndex ?? 0]);
}
const latestChapter = (story: Story) => [...story.chapters].sort((a, b) => a.toTurn - b.toTurn).at(-1);
const previousKey = (chapter?: Chapter) => JSON.stringify(chapter ? [chapter.id, chapter.fromTurn, chapter.toTurn, chapter.title, chapter.summary] : null);

export const snapshotBlock = (story: Story, b: Block, previous = latestChapter(story)): BlockSnapshot => ({
  ...b, keys: story.turns.slice(b.from, b.to).map(turnKey), previousKey: previousKey(previous),
});

export interface Packaged {
  snapshot: BlockSnapshot;
  chapter: Chapter;
  extras: ParsedSummaryResponse;
}

export interface RunDeps {
  includeUsage: boolean;
  generate: (body: ChatBody, signal: AbortSignal) => Promise<TransportResult>;
  onProgress?: (index: number, total: number, block: Block) => void;
  onSent?: (label: string, body: ChatBody, response: GenerateResponse) => void;
  timeoutMs?: number;
  fallbackModel?: string;
}

export interface RunResult {
  done: Packaged[];
  arc?: { arc: StoryArc; chapterIds: string[] };
  arcs?: Array<{ arc: StoryArc; chapterIds: string[] }>;
  arcError?: string;
  requests: SpendRequest[];
  error?: string;
  stopped?: boolean;
}

const failure = (res: GenerateResponse): string => (res.ok ? '' : `${res.error.message}${res.error.detail ? ` — ${res.error.detail}` : ''}`);
const chapterTexts = (chapters: readonly Chapter[]): string => chapters.map((c) => c.summary).join('\n');

/** How models open a refusal, in the languages stories are usually written in. Matched without accents or capitals. */
const REFUSAL = new RegExp(`^(?:${[
  String.raw`(?:i['’]?m |i am )?(?:really |very |so )?sorry[,.]? (?:but )?(?:i|this|as an ai)\b`,
  String.raw`(?:unfortunately,? )?i (?:can['’]?t|cannot|can not|won['’]?t|will not) (?:help|assist|continue|comply|create|write|summari[sz]e|provide|fulfill?|generate|produce|engage|process|do that)\b`,
  String.raw`i(?:['’]m| am) (?:unable|not able|not comfortable)\b`,
  String.raw`(?:this|the|your) (?:request|content|text|story|material) (?:violates|goes against|is against)\b`,
  String.raw`(?:lo siento|lo lamento|disculpa|disculpe|perdona|perdon)[,.]? (?:pero )?(?:no|como)\b`,
  String.raw`no puedo (?:ayudar|asistir|continuar|cumplir|crear|escribir|resumir|generar|proporcionar|procesar)`,
  String.raw`(?:je suis )?(?:vraiment )?desolee?[,.]? (?:mais )?je\b`, String.raw`je ne (?:peux|puis) pas\b`,
  String.raw`(?:es )?tut mir (?:sehr )?leid\b`, String.raw`(?:leider )?(?:ich (?:kann|darf)|(?:kann|darf) ich)\b.{0,80}\bnicht\b`,
  String.raw`(?:mi dispiace|spiacente)[,.]? (?:ma )?non\b`, String.raw`non posso\b`,
  String.raw`(?:desculpe|desculpa|lamento|sinto muito)[,.]? (?:mas )?(?:eu )?nao\b`, String.raw`nao (?:posso|consigo)\b`,
  String.raw`as an? (?:ai|language model)\b.{0,60}\bi\b`, String.raw`como (?:una? |uma )?(?:ia|inteligencia artificial)\b.{0,60}\b(?:no|nao) (?:puedo|posso)\b`,
  String.raw`en tant qu['’](?:ia|intelligence artificielle)\b.{0,60}\bje\b`, String.raw`als (?:ki|kunstliche intelligenz)\b.{0,60}\bich\b`,
  String.raw`come (?:ia|intelligenza artificiale)\b.{0,60}\bnon posso\b`,
].join('|')})`);
const REFUSAL_CJK = /^(?:非常|很)?抱歉|^对不起|^我(?:无法|不能)|^申し訳|^죄송/;

/** A frozen summary replaces its turns for good, so an answer that clearly is not one must not get that far. */
export function summaryProblem(summary: string, source: string): 'refusal' | 'short' | null {
  const text = summary.trim();
  if (text.length < 800 && (REFUSAL.test(fold(text)) || REFUSAL_CJK.test(text))) return 'refusal';
  // A few turns may need a single line; a full chapter in one or two sentences has lost the story.
  return source.length >= 2000 && text.length < Math.min(200, source.length / 100) ? 'short' : null;
}

async function runSingleSummaryCall(
  body: ChatBody,
  label: string,
  deps: RunDeps,
  signal: AbortSignal | undefined,
  /** The text being summarized. */
  source: string,
): Promise<{ ok: true; text: string; model: string; usage: ReturnType<typeof normalizeUsage>; request: SpendRequest } | { ok: false; error?: string; stopped?: boolean; request: SpendRequest }> {
  const ac = new AbortController();
  let timedOut = false;
  const timeoutMs = deps.timeoutMs ?? SUMMARY_TIMEOUT_MS;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort);
  let res: TransportResult;
  try {
    res = await deps.generate(body, ac.signal);
  } catch (e) {
    res = ac.signal.aborted
      ? { aborted: true }
      : { ok: false, error: { code: 'network_error', message: e instanceof Error ? e.message : 'The summary request was interrupted.' } };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  if ('aborted' in res) {
    const request: SpendRequest = { response: res.accounting ? { ok: false, error: { code: 'aborted', message: 'Summary stopped.' }, accounting: res.accounting } : null };
    if (timedOut) return { ok: false, error: `The summary for ${label} timed out after ${Math.round(timeoutMs / 1000)} seconds. Nothing was frozen for it.`, request };
    return { ok: false, stopped: true, request };
  }
  const onSentLabel = label.startsWith('Chapter summary') || label.startsWith('Part ') ? label : `Chapter summary · ${label}`;
  const request: SpendRequest = { response: res };
  deps.onSent?.(onSentLabel, body, res);
  if (!res.ok) return { ok: false, error: `The summary for ${label} failed: ${failure(res)}`, request };
  const text = splitThinking(res.content).text.trim();
  if (res.finishReason === 'length') {
    return { ok: false, error: `The summary for ${label} was cut off by the token limit, so it was not frozen. Raise the summary token limit or use a higher compression.`, request };
  }
  if (res.finishReason === 'content_filter') {
    return { ok: false, error: `The provider's filter stopped the summary for ${label}, so it was not frozen. Choose another summary model.`, request };
  }
  if (!text) return { ok: false, error: `The model returned an empty summary for ${label}, so nothing was frozen for it.`, request };
  const { summary } = parseSummaryResponse(text);
  const problem = summary && summaryProblem(summary, source);
  if (problem) {
    return {
      ok: false, request,
      error: problem === 'refusal'
        ? `The summary for ${label} is a refusal, so it was not frozen. Choose another summary model.`
        : `The summary for ${label} is only ${summary.length} characters long, so it was not frozen. Try again or choose another summary model.`,
    };
  }
  return { ok: true, text, model: res.model || body.model, usage: normalizeUsage(res.usage, res.providerExtras), request };
}

/** Summarizes blocks oldest first, chaining memory + threads into each step, and also builds an Arc in the same job when reaching 10 loose chapters (RES-12). */
export async function packageBlocks(story: Story, blocks: Block[], endpoint: string, deps: RunDeps, signal?: AbortSignal): Promise<RunResult> {
  const m = memoryOf(story);
  const done: Packaged[] = [];
  const requests: SpendRequest[] = [];
  let simulated: Story = {
    ...story,
    chapters: [...story.chapters],
    arcs: [...(story.arcs ?? [])],
    threads: [...(story.threads ?? [])],
  };
  let nextNum = nextChapterNumber(story);
  const arcsBuilt: Array<{ arc: StoryArc; chapterIds: string[] }> = [];
  let arcError: string | undefined;

  const tryCompactArc = async (): Promise<void> => {
    while (!signal?.aborted) {
      const joinGroup = findJoinableArcChapters(simulated, { requireTrigger: true });
      if (!joinGroup) break;
      const arcBuilt = buildArcRequest(simulated, joinGroup, endpoint, deps.includeUsage, deps.fallbackModel);
      if (!arcBuilt.ok) break;
      const arcNum = nextArcNumber(simulated);
      const call = await runSingleSummaryCall(arcBuilt.body, `Part ${arcNum} summary`, deps, signal, chapterTexts(joinGroup));
      requests.push(call.request);
      if (call.ok) {
        const arc: StoryArc = {
          id: newId('arc'),
          number: arcNum,
          title: joinGroup[0]!.title,
          summary: call.text,
          fromTurn: joinGroup[0]!.fromTurn,
          toTurn: joinGroup.at(-1)!.toTurn,
          chapters: joinGroup,
          createdAt: Date.now(),
          model: call.model,
          usage: call.usage,
        };
        const ids = new Set(joinGroup.map((c) => c.id));
        arcsBuilt.push({ arc, chapterIds: [...ids] });
        simulated = {
          ...simulated,
          chapters: simulated.chapters.filter((c) => !ids.has(c.id)),
          arcs: [...(simulated.arcs ?? []), arc].sort((a, b) => a.fromTurn - b.fromTurn),
        };
      } else {
        if (call.error) arcError = call.error;
        break;
      }
    }
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (signal?.aborted) {
      return {
        done,
        ...(arcsBuilt.length ? { arc: arcsBuilt.at(-1), arcs: arcsBuilt } : {}),
        ...(arcError ? { arcError } : {}),
        requests,
        stopped: true,
      };
    }
    const previous = latestChapter(simulated);
    const snapshot = snapshotBlock(story, block, previous);
    const earlier = buildMemoryText(simulated, { upToTurn: block.from, includeThreads: false, verbatimTitleOnly: true });
    const built = buildChapterRequest(simulated, block, earlier, endpoint, deps.includeUsage, deps.fallbackModel, {
      previousChapter: previous?.summary ?? '',
      includeExtras: true,
      threads: simulated.threads,
    });
    if (!built.ok) {
      return {
        done,
        ...(arcsBuilt.length ? { arc: arcsBuilt.at(-1), arcs: arcsBuilt } : {}),
        ...(arcError ? { arcError } : {}),
        requests,
        error: built.reason,
      };
    }
    deps.onProgress?.(i, blocks.length, block);

    const call = await runSingleSummaryCall(built.body, blockLabel(block), deps, signal, summaryTurnsText(story, block.from, block.to));
    requests.push(call.request);
    if (!call.ok) {
      return {
        done,
        ...(arcsBuilt.length ? { arc: arcsBuilt.at(-1), arcs: arcsBuilt } : {}),
        ...(arcError ? { arcError } : {}),
        requests,
        ...(call.error ? { error: call.error } : {}),
        ...(call.stopped ? { stopped: true } : {}),
      };
    }

    const parsed = parseSummaryResponse(call.text);
    if (!parsed.summary) {
      return {
        done,
        ...(arcsBuilt.length ? { arc: arcsBuilt.at(-1), arcs: arcsBuilt } : {}),
        ...(arcError ? { arcError } : {}),
        requests,
        error: `The model returned no summary text for ${blockLabel(block)}, so nothing was frozen for it.`,
      };
    }
    const num = nextNum++;
    const chapter: Chapter = {
      id: newId('ch'),
      number: num,
      title: parsed.title || `Chapter ${num}`,
      summary: parsed.summary,
      fromTurn: block.from,
      toTurn: block.to,
      frozenAt: Date.now(),
      level: m.compression,
      model: call.model,
      usage: call.usage,
    };
    done.push({ snapshot, chapter, extras: parsed });
    simulated = applyChapterAndExtras(simulated, chapter, parsed);
    await tryCompactArc();
  }

  return {
    done,
    ...(arcsBuilt.length ? { arc: arcsBuilt.at(-1), arcs: arcsBuilt } : {}),
    ...(arcError ? { arcError } : {}),
    requests,
  };
}

function applyChapterAndExtras(story: Story, chapter: Chapter, extras: ParsedSummaryResponse): Story {
  const threads: OpenThread[] = [...(story.threads ?? [])];
  let tNum = nextThreadNumber(threads);
  for (const closeNum of extras.closeThreads) {
    const idx = threads.findIndex((t) => t.num === closeNum && t.status === 'open');
    if (idx >= 0) {
      threads[idx] = { ...threads[idx]!, status: 'closed', closedInChapter: chapter.id };
    }
  }
  for (const text of extras.addThreads) {
    if (threads.some((t) => fold(t.text) === fold(text))) continue;
    threads.push({
      id: newId('th'),
      num: tNum++,
      text,
      status: 'open',
      openedInChapter: chapter.id,
      createdAt: Date.now(),
    });
  }

  const known = new Set(knownLoreTitles(story).map(fold));
  const suggestions: CodexSuggestion[] = [...(story.codexSuggestions ?? [])];
  const chLabel = `Chapter ${chapter.number ?? story.chapters.length + 1}`;
  for (const item of story.packs?.codex === false ? [] : extras.lore) {
    if (known.has(fold(item.title))) continue;
    known.add(fold(item.title));
    suggestions.push({
      id: newId('sug'),
      chapterId: chapter.id,
      chapterLabel: chLabel,
      category: item.category,
      title: item.title,
      keywords: item.keywords,
      content: item.content,
      createdAt: Date.now(),
    });
  }

  return {
    ...story,
    chapters: [...story.chapters, chapter],
    ...(threads.length ? { threads } : {}),
    ...(suggestions.length ? { codexSuggestions: suggestions } : {}),
  };
}

export interface FreezeResult {
  story: Story;
  frozen: Chapter[];
  arcFrozen?: StoryArc;
  discarded?: string;
}

export function freezeChapters(
  current: Story,
  done: Packaged[],
  arcResult?: { arc: StoryArc; chapterIds: string[] } | ReadonlyArray<{ arc: StoryArc; chapterIds: string[] }>,
): FreezeResult {
  let story = current;
  const frozen: Chapter[] = [];
  let arcFrozen: StoryArc | undefined;
  const finish = (discarded?: string): FreezeResult => {
    if (frozen.length || arcFrozen) story = { ...story, codexBase: codexOf(stableCodex(story)) };
    return { story, frozen, ...(arcFrozen ? { arcFrozen } : {}), ...(discarded ? { discarded } : {}) };
  };
  for (const p of done) {
    const { from, to, keys } = p.snapshot;
    const label = blockLabel({ from, to });
    if (from !== memoryEndTurn(story)) return finish(`The chapters changed while ${label} was being summarized, so the summary was discarded.`);
    if (previousKey(latestChapter(story)) !== p.snapshot.previousKey) return finish(`The previous chapter changed while ${label} was being summarized, so the summary was discarded.`);
    const keep = reservedTurnsOf(story.memory);
    if (to > story.turns.length - keep) return finish(`${label} is now inside the last ${keep} turns, so the summary was discarded.`);
    const now = story.turns.slice(from, to).map(turnKey);
    if (now.length !== keys.length || now.some((k, i) => k !== keys[i])) return finish(`The turns in ${label} changed while they were being summarized, so the summary was discarded.`);
    story = applyChapterAndExtras(story, p.chapter, p.extras);
    frozen.push(p.chapter);
  }
  const arcItems = arcResult ? (Array.isArray(arcResult) ? arcResult : [arcResult]) : [];
  for (const item of arcItems) {
    const ids = new Set(item.chapterIds);
    const expectedById = new Map<string, Chapter>(item.arc.chapters.map((c: Chapter) => [c.id, c]));
    // F12: Verify not only chapter IDs, but exact title, summary, and turn bounds so concurrent edits are never overwritten.
    const unchanged = item.chapterIds.every((id: string) => {
      const cur = story.chapters.find((c) => c.id === id);
      const exp = expectedById.get(id);
      if (!cur || !exp) return false;
      return cur.title === exp.title && cur.summary === exp.summary && cur.fromTurn === exp.fromTurn && cur.toTurn === exp.toTurn;
    });
    if (unchanged) {
      story = {
        ...story,
        chapters: story.chapters.filter((c) => !ids.has(c.id)),
        arcs: [...(story.arcs ?? []), item.arc].sort((a, b) => a.fromTurn - b.fromTurn),
      };
      arcFrozen = item.arc;
    } else {
      return finish(`One or more chapters were edited while creating Part ${item.arc.number}, so the Part was discarded to keep your edits.`);
    }
  }
  return finish();
}

export function deleteChapter(story: Story, chapterId: string): Story {
  const target = story.chapters.find((c) => c.id === chapterId);
  if (!target) return story;
  const remainingChapters = story.chapters.filter((c) => c.id !== chapterId);
  const isLatest = target.toTurn >= memoryEndTurn(story);

  let deletedRanges = [...(story.deletedRanges ?? [])];
  if (!isLatest) {
    deletedRanges.push({ id: newId('vr'), fromTurn: target.fromTurn, toTurn: target.toTurn });
    deletedRanges.sort((a, b) => a.fromTurn - b.fromTurn);
  } else {
    let maxKeep = 0;
    for (const c of remainingChapters) if (c.toTurn > maxKeep) maxKeep = c.toTurn;
    for (const a of story.arcs ?? []) if (a.toTurn > maxKeep) maxKeep = a.toTurn;
    deletedRanges = deletedRanges.filter((r) => r.toTurn <= maxKeep);
  }

  const threads = (story.threads ?? [])
    .filter((t) => !(t.openedInChapter === chapterId && !t.userTouched))
    .map((t) => (t.closedInChapter === chapterId && !t.userTouched ? { ...t, status: 'open' as const, closedInChapter: null } : t));

  const codexSuggestions = (story.codexSuggestions ?? []).filter((s) => s.chapterId !== chapterId);

  return {
    ...story,
    // These turns are back in the live history. Automatic chapters would summarize them again at once, so they wait for the player.
    ...(isLatest && story.memory?.auto ? { memory: { ...story.memory, auto: false } } : {}),
    chapters: remainingChapters,
    ...(deletedRanges.length ? { deletedRanges } : { deletedRanges: undefined }),
    ...(threads.length ? { threads } : { threads: undefined }),
    ...(codexSuggestions.length ? { codexSuggestions } : { codexSuggestions: undefined }),
    updatedAt: Date.now(),
  };
}

export function splitArc(story: Story, arcId: string): Story {
  const arc = (story.arcs ?? []).find((a) => a.id === arcId);
  if (!arc) return story;
  const restored = arc.chapters.map((c) => ({ ...c, noAutoJoin: true }));
  const nextArcs = (story.arcs ?? []).filter((a) => a.id !== arcId);
  const nextChapters = [...story.chapters, ...restored].sort((a, b) => a.fromTurn - b.fromTurn);
  return {
    ...story,
    chapters: nextChapters,
    arcs: nextArcs.length ? nextArcs : undefined,
    updatedAt: Date.now(),
  };
}

export function restoreVerbatimRangeAsChapter(story: Story, rangeId: string, chapter: Chapter): Story {
  const deletedRanges = (story.deletedRanges ?? []).filter((r) => r.id !== rangeId);
  const chapters = [...story.chapters, chapter].sort((a, b) => a.fromTurn - b.fromTurn);
  return {
    ...story,
    chapters,
    deletedRanges: deletedRanges.length ? deletedRanges : undefined,
    updatedAt: Date.now(),
  };
}

export async function rewriteSummary(
  story: Story,
  target: { kind: 'chapter'; chapter: Chapter } | { kind: 'arc'; arc: StoryArc } | { kind: 'verbatim'; range: VerbatimRange },
  guidance: string,
  endpoint: string,
  deps: RunDeps,
  signal?: AbortSignal,
): Promise<{ ok: true; summary: string; model: string; usage: ReturnType<typeof normalizeUsage>; request: SpendRequest } | { ok: false; error: string; request: SpendRequest }> {
  let built: SummaryBuild;
  let label: string;
  let source: string;
  if (target.kind === 'arc') {
    built = buildArcRequest(story, target.arc.chapters, endpoint, deps.includeUsage, deps.fallbackModel, guidance);
    label = `Rewrite Part ${target.arc.number}`;
    source = chapterTexts(target.arc.chapters);
  } else {
    const block: Block = target.kind === 'chapter'
      ? { from: target.chapter.fromTurn, to: target.chapter.toTurn }
      : { from: target.range.fromTurn, to: target.range.toTurn };
    const earlier = buildMemoryText(story, { upToTurn: block.from, includeThreads: false, verbatimTitleOnly: true });
    built = buildChapterRequest(story, block, earlier, endpoint, deps.includeUsage, deps.fallbackModel, {
      includeExtras: false,
      guidance,
    });
    label = target.kind === 'chapter' ? `Rewrite ${target.chapter.title}` : `Summarize ${blockLabel(block)}`;
    source = summaryTurnsText(story, block.from, block.to);
  }
  if (!built.ok) return { ok: false, error: built.reason, request: { response: null } };
  const call = await runSingleSummaryCall(built.body, label, deps, signal, source);
  if (!call.ok) return { ok: false, error: call.error ?? 'Stopped.', request: call.request };
  return { ok: true, summary: call.text, model: call.model, usage: call.usage, request: call.request };
}

export async function joinOldestFiveChapters(
  story: Story,
  endpoint: string,
  deps: RunDeps,
  signal?: AbortSignal,
): Promise<{ ok: true; arc: StoryArc; chapterIds: string[]; request: SpendRequest } | { ok: false; error: string; request: SpendRequest }> {
  const group = findJoinableArcChapters(story, { requireTrigger: false, includeNoAutoJoin: true });
  if (!group) return { ok: false, error: 'At least 5 consecutive loose chapters are needed to join into a Part.', request: { response: null } };
  const built = buildArcRequest(story, group, endpoint, deps.includeUsage, deps.fallbackModel);
  if (!built.ok) return { ok: false, error: built.reason, request: { response: null } };
  const num = nextArcNumber(story);
  const call = await runSingleSummaryCall(built.body, `Join Part ${num}`, deps, signal, chapterTexts(group));
  if (!call.ok) return { ok: false, error: call.error ?? 'Stopped.', request: call.request };
  const arc: StoryArc = {
    id: newId('arc'),
    number: num,
    title: group[0]!.title,
    summary: call.text,
    fromTurn: group[0]!.fromTurn,
    toTurn: group.at(-1)!.toTurn,
    chapters: group,
    createdAt: Date.now(),
    model: call.model,
    usage: call.usage,
  };
  return { ok: true, arc, chapterIds: group.map((c) => c.id), request: call.request };
}
