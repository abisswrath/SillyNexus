import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn, undoLast, type Transport } from '../src/core/runTurn.ts';
import { deleteFrom, forkStoryAtTurn, retryLast, selectSwipe } from '../src/core/actions.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { shouldAutoRunSheetAi } from '../src/core/sheetAi.ts';
import { recordSpend } from '../src/core/spend.ts';
import { buildTelemetryEntry } from '../src/core/telemetryLog.ts';
import type { ChatBody, GenerateOk, Story, ToolCall } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'test', baseUrl: OPENROUTER_BASE_URL, provider: undefined, reasoning: undefined };
const call = (id: string, name: string, args: object): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (content: string, ...calls: ToolCall[]): GenerateOk => ({
  ok: true, content, request: { url: 'mock:', body: '' }, requestId: null, model: 'test', providerExtras: {},
  finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls, usage: { cost: 0.001, currency: 'USD' },
});
const preview = (s: Story, input: string) => {
  const b = buildRequest(s, settings, input);
  if (!b.ok) throw new Error(b.reason);
  return b.body;
};
const ledger = () => {
  const s = createSampleStory();
  s.packs = { narratorTools: true, codex: true };
  s.codex = [
    { id: 'x_note', title: 'The writ', category: 'item', slug: 'writ', description: 'private author note',
      writable: false, origin: 'author', content: 'Only {{user}} may sail.', pinned: false, revealed: false, unlockable: true,
      readOnce: true, callWhen: 'Someone claims the ferry', negativeKeywords: ['dream'], lockedHint: 'player teaser' },
    { id: 'x_log', title: 'Toll', category: 'record', slug: 'toll', description: '',
      writable: true, origin: 'author', content: 'Unpaid', pinned: true, revealed: true },
  ];
  return s;
};

describe('native tools before narration', () => {
  it('keeps a stable catalogue, forwards full reasoning and IDs in order, and commits only the final version', async () => {
    const s = ledger();
    const first = preview(s, 'Cross.');
    expect(first.provider).toEqual({ require_parameters: true });
    expect(first.messages.at(-1)?.content).toContain('Someone claims the ferry');
    expect(JSON.stringify(first)).not.toMatch(/may sail|private author note|player teaser/);
    const signed = [{ type: 'reasoning.encrypted', data: 'opaque-payload' }];
    const dice = { notation: '1d20', check: 'Cross', target: 11 };
    const queue = [
      { ...reply('', call('a', 'roll_dice', dice), call('b', 'read_codex', { phrase: 'Someone claims the ferry' })), reasoningDetails: signed },
      { ...reply('', call('c', 'update_codex', { slug: 'toll', content: 'Paid' }), call('d', 'roll_dice', dice)),
        reasoning: 'display only', replayReasoning: ' exact replay ', reasoningField: 'reasoning_content' as const },
      reply('The ferry casts off.'),
    ];
    const bodies: ChatBody[] = [];
    const result = await runTurn(s, settings, 'Cross.', async body => { bodies.push(body); return queue.shift()!; });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(bodies).toHaveLength(3);
    expect(bodies.every(b => JSON.stringify(b.tools) === JSON.stringify(first.tools))).toBe(true);
    expect(bodies[2]!.messages.slice(0, bodies[1]!.messages.length)).toEqual(bodies[1]!.messages);
    expect(bodies[2]!.messages.slice(-6)).toMatchObject([
      { role: 'assistant', reasoning_details: signed }, { role: 'tool', tool_call_id: 'a' },
      { role: 'tool', tool_call_id: 'b', content: expect.stringContaining('Only You may sail.') },
      { role: 'assistant', reasoning_content: ' exact replay ' }, { role: 'tool', tool_call_id: 'c' },
      { role: 'tool', tool_call_id: 'd', content: expect.stringContaining('Already handled') },
    ]);
    expect(result.turn.receipts?.filter(r => r.rolls)).toHaveLength(1);
    expect(result.turn.narration).toBe('The ferry casts off.');
    expect(result.turn.stats).toMatchObject({ toolCalls: 4, rounds: 3 });
    const loaded = hydrateStory(JSON.parse(JSON.stringify(result.story)))!;
    expect(loaded.codex[0]).toMatchObject({ consumed: true, revealed: true });
    expect(loaded.turns.at(-1)?.receipts).toEqual(result.turn.receipts);
    const next = preview(loaded, 'Leave.');
    expect(prefixHash(next)).toBe(prefixHash(first));
    expect(JSON.stringify(next)).toContain('Paid');
    expect(JSON.stringify(next)).not.toMatch(/Unpaid|may sail|opaque-payload|exact replay|Someone claims the ferry/);
    const reroll = await retryLast(loaded, settings, async () => reply('We wait.'));
    if (!reroll.ok) throw new Error('retry failed');
    expect(reroll.story.codex[1]?.content).toBe('Unpaid');
    expect(reroll.story.codex[0]?.revealed).toBe(false);
    const selected = selectSwipe(reroll.story, 1, 0)!;
    expect(selected.codex[1]?.content).toBe('Paid');
    expect(undoLast(selected)?.codex[1]?.content).toBe('Unpaid');
    expect(forkStoryAtTurn(selected, 0)?.codex[0]?.revealed).toBe(false);
    expect(deleteFrom(selected, 1)?.codex[1]?.content).toBe('Unpaid');
    const metrics = buildTelemetryEntry({ requests: result.requests, level: 'metrics', label: 'Turn', kind: 'action', wallMs: 2, prefixHash: null, firstDiff: null });
    expect(metrics.rounds[1]?.toolCalls?.[1]).toEqual({ name: 'roll_dice', ok: false });
    expect(JSON.stringify(metrics)).not.toMatch(/may sail|opaque-payload|Unpaid|exact replay/);
  });

  it('denies suppressed, read-only and unregistered calls without executing any legacy tools', async () => {
    const s = ledger();
    s.codex[1]!.callWhen = 'Track the fare';
    s.codex[1]!.pinned = false;
    s.codex[1]!.writable = false;
    const queued = [
      reply('', call('a', 'read_codex', { slug: 'writ' }), call('b', 'read_codex', { slug: 'toll' }),
        call('c', 'update_codex', { slug: 'toll', content: 'Paid' }), call('d', 'edit_sheets', {})),
      reply('The dream fades.'),
    ];
    const result = await runTurn(s, settings, 'A dream', async () => queued.shift()!);
    if (!result.ok) throw new Error('tool feedback failed');
    expect(result.turn.receipts?.map(r => r.ok)).toEqual([false, true, false, false]);
    expect(JSON.stringify(result.requests[1]!.body)).not.toContain('may sail');
    expect(result.story.codex).toEqual(s.codex);
    s.packs!.codex = false;
    expect(preview(s, 'A dream').tools?.map(t => t.function.name)).toEqual(['roll_dice']);
    s.packs!.narratorTools = false;
    expect(preview(s, 'Cross.').tools).toBeUndefined();
  });

  it('does not run calls alongside prose or after streamed prose, and rolls back a failed final round', async () => {
    const s = ledger();
    const write = call('w', 'update_codex', { slug: 'toll', content: 'Paid' });
    for (const streamed of [true, false]) {
      const r = await runTurn(s, settings, 'Go', async (_body, _signal, onDelta) => {
        if (streamed) onDelta?.({ content: 'We left.' });
        return reply(streamed ? '' : 'We left.', write);
      });
      expect(r.ok).toBe(false);
      expect(r.requests).toHaveLength(1);
      expect(r.requests[0]!.receipts).toBeUndefined();
    }
    let attempts = 0;
    const r = await runTurn(s, settings, 'Go', async () => attempts++ === 0 ? reply('', write) : { aborted: true });
    expect(r).toMatchObject({ ok: false, aborted: true });
    const notes = [reply('', write), reply('<notes>Plan a scene.</notes>')];
    const incomplete = await runTurn(s, settings, 'Go', async () => notes.shift()!);
    expect(incomplete).toMatchObject({ ok: false, aborted: false, message: expect.stringContaining('only private notes') });
    expect(s.codex[1]?.content).toBe('Unpaid');
    expect(preview(s, '[OOC: clarify]').tools).toBeUndefined();
    const extend = buildRequest(s, settings, '', { continue: true });
    expect(extend.ok && extend.body.tools).toBeUndefined();
  });

  it('uses the separate Sheet AI once across off-scene sheets, without returning their private text or double billing', async () => {
    const parsed = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 3, story: {
      title: 'Port', premise: 'A rough harbour.', opening: 'Dawn.', packs: { theatre: false },
      play: { sheets: { enabled: true, updates: 'narrator', model: 'clerk' } },
      cast: [
        { name: 'Ada', isPlayer: true, sheet: 'Money:\nGold: 9' },
        { name: 'Mina', cover: 'mina.png', sheet: 'Money:\nGold: 2\n!Gems: 10', sheetOptions: { send: 'never' } },
        { name: 'Rin', cover: 'rin.png', sheet: 'Vitals:\nHP: 12/14', sheetOptions: { aiUpdates: false } },
      ],
    } }), new Map([['mina.png', 'a'.repeat(32)], ['rin.png', 'b'.repeat(32)]]));
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    const s = parsed.stories[0]!;
    const responses = [
      { ...reply('', call('s', 'sheet_ai', { changes: 'Ada paid Mina one gold.' }), call('s2', 'sheet_ai', { changes: 'Spend one more.' })), reasoning: 'before the update' },
      reply('## Ada\nMoney:\nGold: 8\n## Mina\nMoney:\nGold: 3\nGems: 0\n## Rin\nVitals:\nHP: 9/14'),
      reply('A coin changes hands.'),
    ];
    const transport: Transport = async () => responses.shift()!;
    const result = await runTurn(s, settings, 'Pay her.', transport);
    if (!result.ok) throw new Error('Failed to call Sheet AI');
    const [first, clerk, last] = result.requests;
    expect(first!.body.tools?.map(t => t.function.name)).toEqual(['sheet_ai']);
    expect(clerk!.body.model).toBe('clerk');
    expect(clerk!.body.tools).toBeUndefined();
    expect(JSON.stringify(clerk!.body)).toContain('Gems: 10');
    expect(JSON.stringify(clerk!.body)).not.toContain('HP: 12');
    expect(last!.body.messages.at(-3)).toMatchObject({ role: 'assistant', reasoning: 'before the update' });
    expect(JSON.stringify(last!.body)).not.toContain('Gems: 10');
    expect(result.story.sheets!.list.map(sh => sh.text)).toEqual(['Money:\nGold: 8', 'Money:\nGold: 3\n!Gems: 10', 'Vitals:\nHP: 12/14']);
    expect(shouldAutoRunSheetAi(result.story)).toBe(false);
    expect(result.turn.stats).toMatchObject({ rounds: 3, costUsd: 0.003 });
    expect(result.turn.rounds.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
    expect(recordSpend(undefined, 0, result.requests)).toMatchObject({ narration: { requests: 2 }, sheets: { requests: 1 } });
    expect(undoLast(result.story)?.sheets?.history).toEqual([]);
    expect(undoLast(result.story)?.sheets?.list[0]!.text).toContain('Gold: 9');
    const other = await retryLast(result.story, settings, async () => reply('She waives the fee.'));
    if (!other.ok) throw new Error('Could not retry a turn with Sheet AI');
    expect(other.story.sheets?.history).toEqual([]);
    expect(other.story.sheets?.list[0]?.text).toContain('Gold: 9');
    const restored = selectSwipe(hydrateStory(structuredClone(other.story))!, 1, 0)!;
    expect(restored.sheets?.list[0]?.text).toContain('Gold: 8');
    expect(restored.sheets?.history).toEqual(result.story.sheets?.history);
    expect(restored.turns.at(-1)?.rounds.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
  });
});
