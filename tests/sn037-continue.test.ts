import { describe, expect, it, vi } from 'vitest';
import { continueLast, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { createSheet, defaultMechanics } from '../src/core/mechanics/index.ts';
import { buildRequest, firstDiff, prefixHash, summaryTurnsText } from '../src/core/prompts.ts';
import { runTurn, undoLast, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
function completed(r: RunResult) {
  if (!r.ok) throw Error(r.aborted ? 'Unexpected cancellation' : r.message);
  return r;
}
const send = (story: Story, transport: Transport) => runTurn(story, settings, '', transport, { advance: true });
const reply = (content: string, patch: Partial<GenerateOk> = {}): GenerateOk => ({
  ok: true, model: settings.model, content, finishReason: 'stop', usage: null, requestId: null, providerExtras: {},
  request: { url: 'mock:', body: '' }, ...patch,
});
function script(...responses: GenerateOk[]) {
  const bodies: ChatBody[] = [];
  const transport: Transport = async (b) => {
    bodies.push(b);
    const r = responses.shift();
    if (!r) throw Error('Unexpected request');
    return r;
  };
  return { bodies, transport };
}

describe('composer Continue vs inline Extend', () => {
  it.each(['directed', 'player', 'own', 'free'] as const)('starts a new passage with protagonist control via the volatile turn message without mutating the cached system prefix (%s)', async (control) => {
    const s = createSampleStory();
    s.play = { ...s.play!, protagonistControl: control, perspective: 'third', responseLength: 'long' };
    s.prompts.turn = 'Spoken input: {{input}}';
    const prior = structuredClone(s.turns[0]);
    const beforeNormal = buildRequest(s, settings, 'I inspect the door.');
    if (!beforeNormal.ok) throw Error(beforeNormal.reason);
    const mock = script(reply('Ada winds the clock.'));
    const r = completed(await runTurn(s, settings, 'UNSENT DRAFT', mock.transport, { advance: true }));
    expect(mock.bodies).toHaveLength(1);
    const b = mock.bodies[0]!;
    // Critical prompt-cache invariant: Continue NEVER changes messages[0] or prefixHash!
    expect(b.messages[0]).toEqual(beforeNormal.body.messages[0]);
    expect(prefixHash(b)).toBe(prefixHash(beforeNormal.body));
    expect(b.messages[0]?.content).toContain('Narrate in third person');
    expect(b.messages[0]?.content).toContain('6–8 paragraphs');
    expect(b.messages.at(-1)?.content).toContain(DEFAULT_PROMPTS.advance);
    expect(b.messages.at(-1)?.content).toContain('you play the protagonist freely');
    expect(b.messages.at(-2)).toEqual({ role: 'assistant', content: prior!.narration });
    expect(JSON.stringify(b)).not.toContain('UNSENT DRAFT');
    expect(b).not.toHaveProperty('tools');
    expect(r.story.turns).toHaveLength(2);
    expect(r.story.turns[0]).toEqual(prior);
    expect(r.turn.id).not.toBe(prior!.id);
    expect(r.turn).toMatchObject({ kind: 'continue', input: DEFAULT_PROMPTS.advance, narration: 'Ada winds the clock.' });
    expect(r.story.play).toEqual(s.play);
    const next = buildRequest(r.story, settings, 'I open the case.');
    if (!next.ok) throw Error(next.reason);
    // Next normal turn STILL keeps the exact same system prompt and prefixHash (append-only cache!).
    expect(next.body.messages[0]).toEqual(b.messages[0]);
    expect(prefixHash(next.body)).toBe(prefixHash(b));
    expect(firstDiff(b, next.body)).not.toContain('messages[0]');
    expect(next.body.messages.at(-3)).toEqual({ role: 'user', content: DEFAULT_PROMPTS.advance });
    expect(next.body.messages.at(-1)?.content).toContain('Spoken input: I open the case.');
    expect(undoLast(r.story)?.turns).toEqual(s.turns);
  });

  it('replays the captured instruction on Retry and reopen, not the current prompt or an invented player action', async () => {
    const s = createSampleStory();
    s.prompts.advance = '[Take the next step as the protagonist.]';
    s.prompts.continue = '[Append to this passage.]';
    const r = completed(await send(s, script(reply('A new passage.')).transport));
    const restored = hydrateStory(JSON.parse(JSON.stringify(r.story)))!;
    restored.prompts.advance = '[A later revision.]';
    expect(restored.turns.at(-1)?.kind).toBe('continue');
    const mock = script(reply('An alternative.'));
    const retry = completed(await retryLast(restored, settings, mock.transport));
    expect(mock.bodies[0]!.messages.at(-1)?.content).toContain('[Take the next step as the protagonist.]');
    expect(mock.bodies[0]!.messages.at(-1)?.content).not.toContain('[A later revision.]');
    expect(mock.bodies[0]!.messages[0]?.content).toContain('On an explicit Continue turn');
    expect(retry.story.turns).toHaveLength(2);
    expect(retry.turn.id).toBe(r.turn.id);
    expect(selectSwipe(retry.story, 1, 0)?.turns[1]!.narration).toBe('A new passage.');
    expect(summaryTurnsText(retry.story)).not.toContain('Take the next step');
    const extend = script(reply('More of the same passage.'));
    const extended = completed(await continueLast(retry.story, settings, extend.transport));
    expect(extend.bodies[0]?.messages.at(-1)?.content).toContain('[Append to this passage.]');
    expect(extended.turn.id).toBe(r.turn.id);
    expect(extended.story.turns).toHaveLength(2);
    expect(extended.turn.narration).toContain('An alternative.');
    expect(extended.turn.narration).toContain('More of the same passage.');
    // Removing only the opening's text must not make an otherwise retained Continue snapshot unretryable.
    const firstSurvivor = { ...restored, turns: restored.turns.slice(1) };
    expect(completed(await retryLast(firstSurvivor, settings, script(reply('A different first passage.')).transport)).turn.kind).toBe('continue');
  });

  it('does not open a story, send an empty instruction, or save a failed autonomous turn', async () => {
    const transport = vi.fn<Transport>(async () => ({ aborted: true }));
    const s = createSampleStory();
    const prior = structuredClone(s);
    expect((await send(createSampleStory(false), transport)).ok).toBe(false);
    expect((await send({ ...s, prompts: { ...s.prompts, advance: ' ' } }, transport)).ok).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(await send(s, transport)).toMatchObject({ ok: false, aborted: true });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(s).toEqual(prior);
  });

  it('uses a fresh receipt ledger and snapshot for each new turn rather than deduplicating across turns', async () => {
    const s = createSampleStory();
    const m = defaultMechanics();
    Object.assign(m.settings, { enabled: true, functions: true });
    const ready = createSheet(m, { name: 'Ada', kind: 'npc', stats: [{ name: 'Gold', value: 3 }] });
    if (typeof ready === 'string') throw Error(ready);
    s.mechanics = ready;
    const call = reply('', { finishReason: 'tool_calls', toolCalls: [{ id: 'tool1', type: 'function',
      function: { name: 'edit_sheets', arguments: JSON.stringify({ ops: [{ op: 'add_stat', sheet: 'Ada', name: 'Gold', amount: -1 }] }) } }] });
    const gold = (story: Story) => story.mechanics!.sheets[0]!.stats[0]!.value;
    const first = completed(await runTurn(s, settings, 'Pay one toll.', script(call, reply('She pays.')).transport));
    const next = completed(await send(first.story, script(call, reply('She pays the next toll.')).transport));
    expect(gold(first.story)).toBe(2);
    expect(gold(next.story)).toBe(1);
    expect(next.turn.receipts).toHaveLength(1);
    expect(next.turn.receipts?.[0]).toMatchObject({ id: '1', ok: true });
    expect(next.story.turns.at(-2)).toEqual(first.turn);
    expect(gold(undoLast(next.story)!)).toBe(2);
  });
});
