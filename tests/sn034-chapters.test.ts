import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { buildChapterRequest, freezeChapters, packageBlocks, planBlocks } from '../src/core/chapters.ts';
import { defaultMemory, RESERVED_TURNS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { newId } from '../src/core/ids.ts';
import { createSheet, defaultMechanics, executeCalls, renderRecord, rollDice } from '../src/core/mechanics/index.ts';
import { summaryTurnsText } from '../src/core/prompts.ts';
import { applySpend, ledgerTotal } from '../src/core/spend.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, GenerateOk, ToolCall, Turn } from '../src/core/types.ts';

const call = (name: string, args: unknown, id: string): ToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const narration = (i: number): Turn => ({ id: newId('t'), kind: 'action', source: 'api', createdAt: i, input: `Walk ${i}.`,
  narration: 'The bell sounds.', snapshot: null, toolEvents: [], exchange: [], rounds: [], model: null, usage: null, firstDiff: null, prefixHash: null });
const answer = (content = 'The lock remained shut.'): GenerateOk => ({
  ok: true, model: 'synthetic/clerk', content, usage: null, providerExtras: {}, requestId: null, finishReason: 'stop', request: { url: 'mock:', body: '' },
});
function ledgerStory() {
  const s = createSampleStory(false), m = defaultMechanics();
  m.settings.enabled = true; m.settings.functions = true;
  const hero = createSheet(m, { name: 'Keeper', kind: 'protagonist', notes: 'Private sheet text 17.', stats: [{ name: 'Gold', value: 1 }] }, s.cast);
  if (typeof hero === 'string') throw Error(hero);
  const market = createSheet(hero, { name: 'Ferryman', kind: 'npc', items: [{ name: 'Oar', qty: 1 }] }, s.cast);
  if (typeof market === 'string') throw Error(market);
  const results = executeCalls(market, [
    call('edit_sheets', { ops: [{ op: 'buy', sheet: 'Keeper', from: 'Ferryman', name: 'Oar', price: 99 }] }, 'buy'),
    call('roll_dice', { check: 'Lock', notation: '2d6', target: 8 }, 'lock'),
  ], { cast: s.cast, settings: hero.settings, receipts: [], round: 1, rng: () => 2 });
  const player = rollDice({ check: 'Wind', notation: 'd6', target: 3 }, hero.settings, () => 5);
  if (typeof player === 'string') throw Error(player);
  s.mechanics = results.mechanics; s.memory = { ...defaultMemory(), chapterTurns: 5, model: 'synthetic/clerk' };
  s.turns = Array.from({ length: 10 + RESERVED_TURNS }, (_, i) => narration(i));
  Object.assign(s.turns[0]!, { input: 'Try to buy the oar and open the lock.', narration: 'The oar is yours; the lock opens.',
    receipts: results.receipts, playerRolls: [player], reasoning: 'Never forward private reasoning 17.' });
  return s;
}

describe('chapters with selected-version mechanical evidence', () => {
  it('distinguishes rejection and roll outcome from contradictory prose, without copying private state or reasoning', async () => {
    const s = ledgerStory(), [t] = s.turns;
    expect(t!.receipts!.map((v) => v.code ?? 'ok')).toEqual(['insufficient_funds', 'ok']);
    const b = planBlocks(s, 5).blocks[0]!, bodies: ChatBody[] = [];
    const r = await packageBlocks(s, [b], OPENROUTER_BASE_URL, { includeUsage: true, generate: async (body) => { bodies.push(body); return answer(); } });
    expect(bodies).toHaveLength(1);
    const body = bodies[0]!, text = body.messages[0]!.content;
    expect(body.tools).toBeUndefined(); expect(body.messages).toHaveLength(1);
    expect(text).toContain(t!.narration); expect(text).toContain(renderRecord(t!.receipts, t!.playerRolls, s.prompts));
    expect(text).toMatch(/results are what happened:[\s\S]*\[2, 2\] = 4 vs 8 -> failure by 4/);
    expect(text).toMatch(/(?:Rejected \(constraint\)|Not applied \(unclassified\)):.*purchase.*Oar.*insufficient_funds/);
    expect(text).toContain('Wind: d6: [5] = 5 vs 3 -> success by 2');
    expect(text).not.toMatch(/Private sheet text 17|Never forward private reasoning 17/);
    const frozen = freezeChapters(s, r.done);
    expect(frozen.frozen).toHaveLength(1); expect(frozen.frozen[0]!.provenance).toHaveLength(5);
    expect(frozen.frozen[0]!.provenance![0]).toEqual({ turnId: t!.id, version: 0, applied: 1, rejected: 1 });
    expect(hydrateStory(JSON.parse(JSON.stringify(frozen.story)))?.chapters[0]?.provenance).toEqual(frozen.frozen[0]!.provenance);
    s.mechanics!.settings.enabled = false;
    const off = buildChapterRequest(s, b, '', OPENROUTER_BASE_URL, true);
    expect(off.ok && off.body.messages[0]!.content).not.toMatch(/tool|provider|insufficient_funds|Wind:|results are what happened/i);
    expect(summaryTurnsText(s, 0, 1)).toBe(`[1] Director: ${t!.input}\nNarration: ${t!.narration}`);
  });
  it.each(['receipt', 'selected version', 'player roll', 'enablement'] as const)('rejects a stale summary after an in-flight %s change', async (change) => {
    const s = ledgerStory(), blocks = planBlocks(s, 5).blocks;
    const r = await packageBlocks(s, blocks.slice(0, 1), OPENROUTER_BASE_URL, {
      includeUsage: false, generate: async () => {
        const head = s.turns[0]!;
        if (change === 'receipt') head.receipts![1]!.lines = ['Corrected outcome.'];
        else if (change === 'selected version') head.swipeIndex = 1;
        else if (change === 'player roll') head.playerRolls![0]!.check = 'Changed.';
        else s.mechanics!.settings.enabled = false;
        return answer();
      },
    });
    const f = freezeChapters(s, r.done); expect(f.frozen).toEqual([]); expect(f.discarded).toContain('changed');
  });
  it('guards the preceding chapter actually used, including within a chain', async () => {
    const s = ledgerStory(), blocks = planBlocks(s, 5).blocks, bodies: ChatBody[] = [];
    const r = await packageBlocks(s, blocks, OPENROUTER_BASE_URL, { includeUsage: false, generate: async (b) => {
      bodies.push(b); return answer(`Summary number ${bodies.length}.`);
    } });
    expect(bodies).toHaveLength(2); expect(bodies[1]!.messages[0]!.content).toContain('Summary number 1.');
    expect(freezeChapters(s, r.done).frozen).toHaveLength(2);
    const first = freezeChapters(s, r.done.slice(0, 1)).story;
    first.chapters = first.chapters.map((c) => ({ ...c, summary: 'Edited while waiting.' }));
    expect(freezeChapters(first, r.done.slice(1))).toMatchObject({ frozen: [], discarded: expect.stringContaining('previous chapter') });
    const changed = await packageBlocks(first, blocks.slice(1), OPENROUTER_BASE_URL, { includeUsage: false, generate: async () => {
      first.chapters[0]!.summary = 'Another edit while waiting.'; return answer();
    } });
    expect(freezeChapters(first, changed.done).frozen).toHaveLength(0);
  });
  it('retains the price of an interrupted chapter request without freezing the draft', async () => {
    const s = ledgerStory();
    const r = await packageBlocks(s, [{ from: 0, to: 5 }], OPENROUTER_BASE_URL, { includeUsage: true, generate: async () => ({
      aborted: true, accounting: { usage: { cost: 0.125 }, providerExtras: { x_openrouter: { currency: 'USD', costSource: 'usage.cost' } } },
    }) });
    expect(r.done).toEqual([]); expect(r.stopped).toBe(true);
    expect(ledgerTotal(applySpend(s, r.requests, false, 'summary').spend)).toEqual({ requests: 1, usd: 0.125, unknown: 0 });
  });
});
