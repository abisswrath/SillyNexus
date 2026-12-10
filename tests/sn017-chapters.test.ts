import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_PROMPTS, LEGACY_SUMMARY, RESERVED_TURNS, defaultMemory } from '../src/core/defaults.ts';
import { SUMMARY_TIMEOUT_MS, buildChapterRequest, clampChapterTurns, freezeChapters, historyLimitWarning, packageBlocks, planBlocks, summaryModelCost } from '../src/core/chapters.ts';
import { parseModel } from '../src/core/models.ts';
import { parseStory } from '../src/core/storage.ts';
import { applySpend, ledgerTotal } from '../src/core/spend.ts';
import type { Chapter, GenerateOk, GenerateResponse, MemorySettings, Story, Turn } from '../src/core/types.ts';

const turn = (i: number): Turn => ({
  id: `t${i}`, kind: 'action', input: `input ${i}`, narration: `narration ${i}`, createdAt: i, source: 'api', model: null, usage: null,
  toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null,
});
const chapter = (from: number, to: number): Chapter => ({ id: `c${from}`, title: `C${from}`, summary: `sum ${from}`, fromTurn: from, toTurn: to, frozenAt: 1 });
const mk = (turns: number, memory: Partial<MemorySettings> = {}, chapters: Chapter[] = []): Story => ({
  ...createSampleStory(false),
  turns: Array.from({ length: turns }, (_, i) => turn(i)),
  chapters,
  memory: { ...defaultMemory(), ...memory },
});
const ok = (content: string, extra: Partial<GenerateOk> = {}): GenerateOk => ({
  ok: true, content, usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0001 },
  providerExtras: {}, requestId: null, model: 'z-ai/glm-5.3-uncensored', finishReason: 'stop', request: { url: '', body: '' }, ...extra,
});
const deps = (replies: Array<GenerateResponse | 'abort'>, bodies: unknown[] = []) => {
  let i = 0;
  return { includeUsage: true, generate: async (b: unknown) => { bodies.push(b); const r = replies[i++]!; return r === 'abort' ? { aborted: true as const } : r; } };
};

describe('SN-017 block arithmetic', () => {
  it('keeps 20 turns and packages whole blocks only', () => {
    expect(planBlocks(mk(39), 20).blocks).toHaveLength(0);
    expect(planBlocks(mk(40), 20).blocks).toEqual([{ from: 0, to: 20 }]);
    expect(planBlocks(mk(70), 20).blocks).toHaveLength(2);
    expect(planBlocks(mk(70), 20).remainder).toBe(10);
    expect(planBlocks(mk(90), 20).blocks).toHaveLength(3);
    expect(planBlocks(mk(90), 20).remainder).toBe(10);
  });
  it('works for other sizes and never touches the reserve', () => {
    for (const n of [5, 10, 100]) {
      for (const total of [0, 19, 20, 24, 25, 120, 140, 143, 400]) {
        const p = planBlocks(mk(total), n);
        const last = p.blocks.at(-1)?.to ?? 0;
        expect(last).toBeLessThanOrEqual(Math.max(0, total - RESERVED_TURNS));
        expect(p.blocks.length).toBe(Math.floor(Math.max(0, total - 20) / n));
        expect(p.reserved).toBe(Math.min(total, 20));
      }
    }
  });
  it('continues after existing chapters', () => {
    const p = planBlocks(mk(70, {}, [chapter(0, 20)]), 10);
    expect(p.frozen).toBe(20);
    expect(p.blocks).toEqual([{ from: 20, to: 30 }, { from: 30, to: 40 }, { from: 40, to: 50 }]);
  });
  it('warns when the history limit is too small', () => {
    expect(historyLimitWarning(30, 20)).toContain('39');
    expect(historyLimitWarning(39, 20)).toBeNull();
    expect(historyLimitWarning(0, 20)).toBeNull();
  });
  it('clamps a typed chapter size only when committed', () => {
    expect(clampChapterTurns('30')).toBe(30);
    expect(clampChapterTurns('3')).toBe(5);
    expect(clampChapterTurns('500')).toBe(100);
    expect(clampChapterTurns('')).toBeNull();
    expect(clampChapterTurns('abc')).toBeNull();
  });
});

describe('SN-017 summary model cost', () => {
  const raw = { id: 'z-ai/glm-5.3-uncensored', pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 0.3, completion: 1.2 }, subscription: { included: false } };
  it('shows catalogue prices and the subscription exclusion', () => {
    const lines = summaryModelCost(parseModel(raw)!);
    expect(lines).toEqual(['Input $0.30/M · output $1.20/M', 'Not included in the subscription — billed from your balance']);
  });
  it('shows nothing it does not know', () => {
    expect(summaryModelCost(undefined)).toEqual([]);
    expect(summaryModelCost(parseModel({ id: 'x' })!)).toEqual([]);
    expect(summaryModelCost(parseModel({ ...raw, subscription: { included: true } })!)).toEqual(['Input $0.30/M · output $1.20/M']);
    expect(summaryModelCost(parseModel({ ...raw, pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 0.3 } })!)).toEqual(['Input $0.30/M', 'Not included in the subscription — billed from your balance']);
  });
});

describe('SN-017 request', () => {
  it('uses the summary model, omits max_tokens by default for thinking models, and honours an explicit cap', () => {
    const s = mk(40);
    const r = buildChapterRequest(s, { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body.model).toBe('z-ai/glm-5.3-uncensored');
    expect(r.body.max_tokens).toBeUndefined();
    const capped = buildChapterRequest(mk(40, { maxTokens: '4096' }), { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
    expect(capped.ok && capped.body.max_tokens).toBe(4096);
    expect(SUMMARY_TIMEOUT_MS).toBeGreaterThanOrEqual(300_000);
    const raw = JSON.stringify(r.body);
    expect(raw).not.toMatch(/tools|reasoning|provider|cache/i);
    expect(r.body.messages).toHaveLength(1);
    expect(raw).toContain('input 0');
    expect(raw).not.toContain('input 20');
  });
  it('exposes {{language}} to custom chapter summary templates', () => {
    const s = mk(40);
    s.play = { ...s.play!, language: 'Spanish (Spain)' };
    s.prompts = { ...s.prompts, summary: 'Write in {{language}}: {{turns}}' };
    const r = buildChapterRequest(s, { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
    expect(r.ok && String(r.body.messages[0]!.content)).toContain('Write in Spanish (Spain):');
  });
  it('renders each level, the word budget and the previous chapter', () => {
    for (const compression of ['high', 'medium', 'detailed'] as const) {
      const s = mk(40, { compression });
      const r = buildChapterRequest(s, { from: 0, to: 20 }, 'PREVIOUS TEXT', 'https://nano-gpt.com/api/v1', true);
      if (!r.ok) throw new Error(r.reason);
      const text = String(r.body.messages[0]!.content);
      expect(text).toContain('PREVIOUS TEXT');
      expect(text).not.toContain('{{');
      expect(text).toMatch(/\d+/);
    }
    const words = (c: 'high' | 'medium' | 'detailed') => {
      const r = buildChapterRequest(mk(40, { compression: c }), { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
      return r.ok ? String(r.body.messages[0]!.content) : '';
    };
    expect(words('high')).not.toBe(words('detailed'));
  });
  it('every default template keeps the pronoun rule and placeholders', () => {
    for (const k of ['summary', 'summaryHigh', 'summaryDetailed'] as const) {
      for (const v of ['{{turns}}', '{{fromTurn}}', '{{toTurn}}', '{{maxWords}}', '{{previousChapter}}']) expect(DEFAULT_PROMPTS[k]).toContain(v);
      expect(DEFAULT_PROMPTS[k]).toMatch(/never assume a gender/i);
    }
  });
  it('off NanoGPT, the untouched NanoGPT summary default falls back to the narration model', () => {
    const local = 'http://localhost:11434/v1';
    const viaConnection = buildChapterRequest(mk(40), { from: 0, to: 20 }, '', local, false, 'llama3.1:8b');
    expect(viaConnection.ok && viaConnection.body.model).toBe('llama3.1:8b');
    const s = mk(40);
    s.play = { ...s.play!, model: 'story/model' };
    const viaStory = buildChapterRequest(s, { from: 0, to: 20 }, '', local, false, 'llama3.1:8b');
    expect(viaStory.ok && viaStory.body.model).toBe('story/model');
    const chosen = buildChapterRequest(mk(40, { model: 'my/summarizer' }), { from: 0, to: 20 }, '', local, false, 'llama3.1:8b');
    expect(chosen.ok && chosen.body.model).toBe('my/summarizer');
    expect(buildChapterRequest(mk(40), { from: 0, to: 20 }, '', local, false).ok).toBe(false);
  });
  it('reports a missing model instead of building', () => {
    expect(buildChapterRequest(mk(40, { model: '' }), { from: 0, to: 20 }, '', 'https://x/v1', true).ok).toBe(false);
  });
  it('asks for usage only when the connection setting is on (D4)', async () => {
    const on = buildChapterRequest(mk(40), { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
    const off = buildChapterRequest(mk(40), { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', false);
    expect(on.ok && on.body.include_usage).toBe(true);
    expect(off.ok && 'include_usage' in off.body).toBe(false);
    const bodies: Array<{ include_usage?: boolean }> = [];
    const s = mk(40);
    await packageBlocks(s, planBlocks(s, 20).blocks, 'https://nano-gpt.com/api/v1', { ...deps([ok('A')], bodies), includeUsage: false });
    expect(bodies).toHaveLength(1);
    expect('include_usage' in bodies[0]!).toBe(false);
  });
  it('sends reasoning only when chosen', () => {
    const s = mk(40, { reasoning: { mode: 'effort', effort: 'low' } as never });
    const r = buildChapterRequest(s, { from: 0, to: 20 }, '', 'https://nano-gpt.com/api/v1', true);
    if (r.ok) expect(JSON.stringify(r.body)).toMatch(/reasoning/);
  });
});

describe('SN-017 runs', () => {
  const endpoint = 'https://nano-gpt.com/api/v1';
  it('chains each summary into the next request', async () => {
    const s = mk(80, { chapterTurns: 20 });
    const bodies: unknown[] = [];
    const res = await packageBlocks(s, planBlocks(s, 20).blocks, endpoint, deps([ok('FIRST'), ok('SECOND'), ok('THIRD')], bodies));
    expect(res.done.map((d) => d.chapter.summary)).toEqual(['FIRST', 'SECOND', 'THIRD']);
    expect(JSON.stringify(bodies[1])).toContain('FIRST');
    expect(JSON.stringify(bodies[2])).toContain('SECOND');
    expect(res.requests).toHaveLength(3);
  });
  it('a failure in block 3 keeps blocks 1 and 2', async () => {
    const s = mk(80, { chapterTurns: 20 });
    const res = await packageBlocks(s, planBlocks(s, 20).blocks, endpoint, deps([ok('A'), ok('B'), { ok: false, error: { code: 'x', message: 'boom' } }]));
    expect(res.done).toHaveLength(2);
    expect(res.error).toContain('boom');
    expect(res.requests).toHaveLength(3);
    const f = freezeChapters(s, res.done);
    expect(f.story.chapters).toHaveLength(2);
  });
  it('treats length and empty content as failures', async () => {
    const s = mk(40);
    const blocks = planBlocks(s, 20).blocks;
    expect((await packageBlocks(s, blocks, endpoint, deps([ok('cut', { finishReason: 'length' })]))).done).toHaveLength(0);
    expect((await packageBlocks(s, blocks, endpoint, deps([ok('  ')]))).error).toMatch(/empty/);
  });
  it('discards results when the turns changed', async () => {
    const s = mk(40);
    const res = await packageBlocks(s, planBlocks(s, 20).blocks, endpoint, deps([ok('A')]));
    const edited = { ...s, turns: s.turns.map((t, i) => (i === 3 ? { ...t, narration: 'changed' } : t)) };
    const f = freezeChapters(edited, res.done);
    expect(f.frozen).toHaveLength(0);
    expect(f.discarded).toBeTruthy();
    const trimmed = { ...s, turns: s.turns.slice(0, 30) };
    expect(freezeChapters(trimmed, res.done).discarded).toBeTruthy();
  });
  it('records spend for every request, including discarded ones', async () => {
    const s = mk(40);
    const res = await packageBlocks(s, planBlocks(s, 20).blocks, endpoint, deps([ok('A')]));
    const edited = { ...s, turns: [] };
    const f = freezeChapters(edited, res.done);
    const spent = applySpend(f.story, res.requests, false, 'summary');
    expect(f.frozen).toHaveLength(0);
    expect(spent.spend?.summary.requests).toBe(1);
    expect(ledgerTotal(spent.spend).requests).toBe(1);
  });
  it('stops on abort', async () => {
    const s = mk(40);
    const res = await packageBlocks(s, planBlocks(s, 20).blocks, endpoint, deps(['abort']));
    expect(res.stopped).toBe(true);
    expect(res.done).toHaveLength(0);
  });
});

describe('SN-017 storage upgrades', () => {
  const roundtrip = (s: Story): Story => parseStory(JSON.parse(JSON.stringify(s)))!;
  it('upgrades the old default summary prompt and keeps edited text', () => {
    const old = { ...mk(1), prompts: { ...DEFAULT_PROMPTS, summary: LEGACY_SUMMARY } };
    expect(roundtrip(old).prompts.summary).toBe(DEFAULT_PROMPTS.summary);
    const edited = { ...mk(1), prompts: { ...DEFAULT_PROMPTS, summary: 'my custom {{turns}}' } };
    expect(roundtrip(edited).prompts.summary).toBe('my custom {{turns}}');
  });
  it('keeps old chapters and defaults memory settings', () => {
    const s = { ...mk(3, {}, [chapter(0, 2)]) } as Story;
    delete (s as { memory?: unknown }).memory;
    const r = roundtrip(s);
    expect(r.chapters).toHaveLength(1);
    expect(r.chapters[0]!.summary).toBe('sum 0');
  });
  it('clamps chapter size', () => {
    expect(roundtrip(mk(1, { chapterTurns: 1000 })).memory?.chapterTurns).toBe(100);
    expect(roundtrip(mk(1, { chapterTurns: 1 })).memory?.chapterTurns).toBe(5);
  });
});
