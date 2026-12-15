import { describe, expect, it } from 'vitest';
import {
  ARC_GROUP,
  ARC_TRIGGER,
  buildMemoryText,
  deleteChapter,
  findJoinableArcChapters,
  freezeChapters,
  historyLimitWarning,
  joinOldestFiveChapters,
  MAX_OPEN_THREADS_SENT,
  maxWordsFor,
  memoryEndTurn,
  nextChapterNumber,
  orderedMemoryPieces,
  packageBlocks,
  parseSummaryResponse,
  planBlocks,
  reservedTurnsOf,
  restoreVerbatimRangeAsChapter,
  rewriteSummary,
  splitArc,
} from '../src/core/chapters.ts';
import { defaultMemory } from '../src/core/defaults.ts';
import { buildSystem } from '../src/core/prompts.ts';
import { parseSave, serializeSave } from '../src/core/storage.ts';
import type { Chapter, GenerateOk, OpenThread, Story, Turn } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const makeTurn = (i: number): Turn => ({
  id: `t${i}`,
  kind: 'action',
  input: `Player action ${i + 1}`,
  narration: `Narration event ${i + 1}.`,
  createdAt: i + 1,
  source: 'api',
  model: null,
  usage: null,
  toolEvents: [],
  exchange: [],
  snapshot: null,
  rounds: [],
  prefixHash: null,
  firstDiff: null,
});

const ok = (content: string): GenerateOk => ({
  ok: true,
  content,
  model: 'cheap/summary',
  finishReason: 'stop',
  usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280, cost: 0.0001 },
  providerExtras: {},
  requestId: null,
  request: { url: 'mock:', body: '' },
});

const makeChapter = (num: number, fromTurn: number, toTurn: number): Chapter => ({
  id: `ch_${num}`,
  number: num,
  title: `Chapter ${num} Title`,
  summary: `Summary for chapter ${num}.`,
  fromTurn,
  toTurn,
  frozenAt: num * 100,
});

describe('Entrega 4 — Multi-level memory, 5-chapter Arcs, Open Threads & Codex suggestions', () => {
  it('parses structured summary responses (## Title, ## Threads, ## Lore) cleanly', () => {
    const raw = [
      'The harbor bell rang three times while Kael struck a deal with the lantern smugglers.',
      '',
      '## Title',
      'The Third Bell',
      '',
      '## Threads',
      '+ Debt owed to the lantern smugglers',
      'done T1',
      '',
      '## Lore',
      '- location | Glass Pier | pier, glass, dock: An old jetty paved with melted bottle shards.',
      '- faction | Lantern Smugglers | lantern, smugglers: Night couriers who bypass harbor tolls.',
      '- character | Ignored Person | person: Characters do not belong in lore suggestions.',
      '- item | Brass Whistle | whistle: Summons the fog ferry.',
      '- item | Extra Fourth | extra: Over the max 3 limit.',
    ].join('\n');

    const parsed = parseSummaryResponse(raw);
    expect(parsed.summary).toContain('The harbor bell rang three times');
    expect(parsed.title).toBe('The Third Bell');
    expect(parsed.addThreads).toEqual(['Debt owed to the lantern smugglers']);
    expect(parsed.closeThreads).toEqual([1]);
    expect(parsed.lore).toHaveLength(3);
    expect(parsed.lore.map((l) => l.title)).toEqual(['Glass Pier', 'Lantern Smugglers', 'Brass Whistle']);
    expect(parsed.lore[0]!.keywords).toEqual(['pier', 'glass', 'dock']);
  });

  it('follows Table 9.3 Arc progression: triggers at 10 loose chapters, folds oldest 5 into Part 1, and freezes atomically', async () => {
    expect(ARC_TRIGGER).toBe(10);
    expect(ARC_GROUP).toBe(5);

    // Start with 9 existing loose chapters (turns 0..90) + 120 total turns (so turns 90..100 are ready to become chapter 10!)
    const base: Story = {
      ...createSampleStory(false),
      turns: Array.from({ length: 120 }, (_, i) => makeTurn(i)),
      chapters: Array.from({ length: 9 }, (_, i) => makeChapter(i + 1, i * 10, (i + 1) * 10)),
      threads: [{ id: 'th_1', num: 1, text: 'Find the harbor key', status: 'open', createdAt: 1 }],
      memory: { ...defaultMemory(), chapterTurns: 10, model: 'cheap/summary', auto: true, suggestCodex: true },
    };

    expect(findJoinableArcChapters(base, { requireTrigger: true })).toBeNull();
    const plan = planBlocks(base, 10);
    expect(plan.blocks).toEqual([{ from: 90, to: 100 }]);

    let callCount = 0;
    const responses = [
      // Call 1: Chapter 10 summary + extras
      ok([
        'Kael unlocked the lighthouse gate and lit the signal beacon.',
        '## Title',
        'The Beacon Lit',
        '## Threads',
        'done T1',
        '+ Who answered the beacon from across the bay?',
        '## Lore',
        '- location | North Lighthouse | lighthouse, beacon: An abandoned tower overlooking the channel.',
      ].join('\n')),
      // Call 2: Automatic Part 1 Arc folding chapters 1..5!
      ok('Across the first five chapters, Kael arrived in the fog-choked harbor and uncovered the smugglers.'),
    ];

    const res = await packageBlocks(base, plan.blocks, 'https://api.example/v1', {
      includeUsage: true,
      generate: async () => responses[callCount++]!,
    });

    expect(res.error).toBeUndefined();
    expect(res.done).toHaveLength(1);
    expect(res.arc).toBeTruthy();
    expect(res.arc!.arc.number).toBe(1);
    expect(res.arc!.chapterIds).toEqual(['ch_1', 'ch_2', 'ch_3', 'ch_4', 'ch_5']);
    expect(callCount).toBe(2);

    const frozen = freezeChapters(base, res.done, res.arc);
    expect(frozen.discarded).toBeUndefined();
    expect(frozen.frozen).toHaveLength(1);
    expect(frozen.arcFrozen?.number).toBe(1);

    const next = frozen.story;
    // 1 Part (chapters 1..5) + 5 loose chapters (6..10)
    expect(next.arcs).toHaveLength(1);
    expect(next.chapters).toHaveLength(5);
    expect(next.chapters.map((c) => c.number)).toEqual([6, 7, 8, 9, 10]);
    expect(memoryEndTurn(next)).toBe(100);
    expect(nextChapterNumber(next)).toBe(11);

    // Threads updated cleanly: T1 closed, T2 opened
    expect(next.threads?.find((t) => t.num === 1)?.status).toBe('closed');
    expect(next.threads?.find((t) => t.num === 2)?.text).toContain('beacon');

    // Codex suggestion proposed (not auto-added to codex!)
    expect(next.codexSuggestions).toHaveLength(1);
    expect(next.codexSuggestions![0]!.title).toBe('North Lighthouse');
    expect(next.codex.some((c) => c.title === 'North Lighthouse')).toBe(false);

    // LOR-4: Accepting a codex suggestion as unpinned with keywords leaves buildSystem() byte-identical!
    const sysBefore = buildSystem(next);
    const sug = next.codexSuggestions![0]!;
    const withAccepted: Story = {
      ...next,
      codex: [...next.codex, {
        id: 'x_new', slug: 'north-lighthouse', title: sug.title, description: 'From Chapter 10',
        content: sug.content, category: sug.category, writable: true, origin: 'ai',
        pinned: false, revealed: true, keywords: sug.keywords,
      }],
      codexSuggestions: [],
    };
    expect(buildSystem(withAccepted)).toBe(sysBefore);

    // Save v3 round-trip preserves arcs, threads, codexSuggestions
    const round = parseSave(serializeSave([next]));
    expect(round.ok).toBe(true);
    if (round.ok) {
      expect(round.stories[0]!.arcs).toHaveLength(1);
      expect(round.stories[0]!.threads).toHaveLength(2);
      expect(round.stories[0]!.codexSuggestions).toHaveLength(1);
    }
  });

  it('supports splitting an Arc, deleting a middle chapter into a VerbatimRange, reverting threads, rewriting, and summarizing again', async () => {
    const base: Story = {
      ...createSampleStory(false),
      turns: Array.from({ length: 80 }, (_, i) => makeTurn(i)),
      chapters: [
        makeChapter(1, 0, 10),
        makeChapter(2, 10, 20),
        makeChapter(3, 20, 30),
        makeChapter(4, 30, 40),
        makeChapter(5, 40, 50),
      ],
      threads: [
        { id: 'th_1', num: 1, text: 'Opened in ch 2', status: 'open', openedInChapter: 'ch_2', createdAt: 1 },
        { id: 'th_2', num: 2, text: 'Closed in ch 2', status: 'closed', closedInChapter: 'ch_2', createdAt: 1 },
        { id: 'th_3', num: 3, text: 'User edited thread', status: 'open', openedInChapter: 'ch_2', userTouched: true, createdAt: 1 },
      ],
      memory: { ...defaultMemory(), chapterTurns: 10, model: 'cheap/summary' },
    };

    // Delete middle chapter 2 -> becomes VerbatimRange [10..20], reverts untouched threads, keeps userTouched!
    const afterDel = deleteChapter(base, 'ch_2');
    expect(afterDel.chapters.map((c) => c.id)).toEqual(['ch_1', 'ch_3', 'ch_4', 'ch_5']);
    expect(afterDel.deletedRanges).toHaveLength(1);
    expect(afterDel.deletedRanges![0]).toMatchObject({ fromTurn: 10, toTurn: 20 });
    expect(afterDel.threads?.some((t) => t.id === 'th_1')).toBe(false);
    expect(afterDel.threads?.find((t) => t.id === 'th_2')?.status).toBe('open');
    expect(afterDel.threads?.some((t) => t.id === 'th_3')).toBe(true);

    // Chronological memory pieces include verbatim range in place between ch 1 and ch 3
    const pieces = orderedMemoryPieces(afterDel);
    expect(pieces.map((p) => p.kind)).toEqual(['chapter', 'verbatim', 'chapter', 'chapter', 'chapter']);
    const memText = buildMemoryText(afterDel);
    expect(memText).toContain('Turns 11–20, in full');
    expect(memText).toContain('Player action 11');

    // Summarize deleted verbatim range again -> restores chapter in chronological order
    const range = afterDel.deletedRanges![0]!;
    const rewritten = await rewriteSummary(afterDel, { kind: 'verbatim', range }, 'Focus on the harbor deal', 'https://api.example/v1', {
      includeUsage: true,
      generate: async () => ok('Restored summary for turns 11–20.'),
    });
    expect(rewritten.ok).toBe(true);
    if (!rewritten.ok) return;
    const restored = restoreVerbatimRangeAsChapter(afterDel, range.id, {
      id: 'ch_6', number: 6, title: 'Chapter 6', summary: rewritten.summary, fromTurn: 10, toTurn: 20, frozenAt: 999,
    });
    expect(restored.deletedRanges).toBeUndefined();
    expect(restored.chapters.map((c) => c.fromTurn)).toEqual([0, 10, 20, 30, 40]);

    // Manual Join now folds 5 consecutive loose chapters into Part 1, and splitArc splits them back with noAutoJoin
    const joined = await joinOldestFiveChapters(restored, 'https://api.example/v1', {
      includeUsage: true,
      generate: async () => ok('Combined Part 1 summary.'),
    });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    const withArc: Story = {
      ...restored,
      arcs: [joined.arc],
      chapters: [],
    };
    const afterSplit = splitArc(withArc, joined.arc.id);
    expect(afterSplit.arcs).toBeUndefined();
    expect(afterSplit.chapters).toHaveLength(5);
    expect(afterSplit.chapters.every((c) => c.noAutoJoin === true)).toBe(true);
    // Auto-join skips split chapters, while manual Join now still allows rejoining them
    expect(findJoinableArcChapters(afterSplit, { requireTrigger: false, includeNoAutoJoin: false })).toBeNull();
    expect(findJoinableArcChapters(afterSplit, { requireTrigger: false, includeNoAutoJoin: true })).toHaveLength(5);
  });

  it('caps sent open threads at MAX_OPEN_THREADS_SENT (30) keeping the newest', () => {
    const threads: OpenThread[] = Array.from({ length: 35 }, (_, i) => ({
      id: `th_${i + 1}`,
      num: i + 1,
      text: `Thread number ${i + 1}`,
      status: 'open',
      createdAt: i + 1,
    }));
    const s: Story = {
      ...createSampleStory(false),
      chapters: [makeChapter(1, 0, 10)],
      threads,
    };
    const text = buildMemoryText(s);
    expect(MAX_OPEN_THREADS_SENT).toBe(30);
    expect(text).not.toContain('- Thread number 1\n');
    expect(text).not.toContain('- Thread number 5\n');
    expect(text).toContain('- Thread number 6');
    expect(text).toContain('- Thread number 35');
  });

  it('supports editable verbatim reserve (reservedTurns), realistic compression budgets, and customMaxWords override', () => {
    const base = { ...defaultMemory(), chapterTurns: 20 };
    expect(reservedTurnsOf(base)).toBe(20);
    expect(maxWordsFor({ ...base, compression: 'high' })).toBe(300);
    expect(maxWordsFor({ ...base, compression: 'medium' })).toBe(700);
    expect(maxWordsFor({ ...base, compression: 'detailed' })).toBe(1500);
    expect(maxWordsFor({ ...base, compression: 'detailed', customMaxWords: 2200 })).toBe(2200);

    const s: Story = {
      ...createSampleStory(false),
      turns: Array.from({ length: 45 }, (_, i) => makeTurn(i)),
      memory: { ...base, reservedTurns: 30, customMaxWords: 1800 },
    };
    // With 45 turns and 30 reserved -> 15 eligible (<20 chapterTurns) -> 0 blocks ready
    expect(planBlocks(s, 20).blocks).toEqual([]);
    expect(planBlocks(s, 20).reserved).toBe(30);
    // With 10 reserved -> 35 eligible -> 1 block ready (turns 0..20)
    expect(planBlocks({ ...s, memory: { ...base, reservedTurns: 10 } }, 20).blocks).toEqual([{ from: 0, to: 20 }]);
    expect(historyLimitWarning(40, 20, 30)).toContain('49');
    expect(historyLimitWarning(49, 20, 30)).toBeNull();

    // Persists reservedTurns and customMaxWords through save v3 round-trip
    const round = parseSave(serializeSave([s]));
    expect(round.ok).toBe(true);
    if (round.ok) {
      expect(round.stories[0]!.memory?.reservedTurns).toBe(30);
      expect(round.stories[0]!.memory?.customMaxWords).toBe(1800);
    }
  });
});
