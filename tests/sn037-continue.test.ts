import { describe, expect, it, vi } from 'vitest';
import { continueLast, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, firstDiff, prefixHash, summaryTurnsText } from '../src/core/prompts.ts';
import { rollFate } from '../src/core/fate.ts';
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
    // The order was for that reply only: later requests keep the fact, not permission to play the protagonist.
    expect(next.body.messages.at(-3)).toEqual({ role: 'user', content: '[The player asked to continue.]' });
    expect(JSON.stringify(next.body.messages.slice(1))).not.toContain('you play the protagonist freely');
    expect(next.body.messages.at(-1)?.content).toContain('Spoken input: I open the case.');
    expect(undoLast(r.story)?.turns).toEqual(s.turns);
  });

  it.each(['directed', 'free'] as const)('keeps world-only Continue consistent with the tool prompt and old stock instructions (%s)', async control => {
    const s = createSampleStory();
    s.packs = { narratorTools: true };
    const previous = completed(await send(s, script(reply('A door creaks.')).transport)).story;
    previous.play = { ...previous.play!, protagonistControl: control, continueControl: 'world' };
    const before = buildRequest(previous, settings, 'Wait.');
    if (!before.ok) throw Error(before.reason);
    const mock = script(reply('Footsteps approach.'));
    const step = completed(await send(previous, mock.transport));
    const b = mock.bodies[0]!;
    expect(b.tools?.length).toBeGreaterThan(0);
    expect(prefixHash(b)).toEqual(prefixHash(before.body));
    expect(b.messages[0]?.content).toContain('advance ONLY the world');
    expect(step.turn.input).toContain('Advance only the world');
    expect(b.messages.at(-1)?.content).toContain(step.turn.input);
    expect(JSON.stringify(b.messages)).not.toContain('you play the protagonist freely');
    expect(step.story.turns.at(-2)?.input).toBe(DEFAULT_PROMPTS.advance);
    const retry = script(reply('The hinges groan.'));
    completed(await retryLast(previous, settings, retry.transport));
    expect(retry.bodies[0]!.messages.at(-1)?.content).toContain(step.turn.input);
    previous.prompts.advance = '[Move the tide forward one hour.]';
    expect(completed(await send(previous, script(reply('The tide rises.')).transport)).turn.input).toBe(previous.prompts.advance);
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

  it('never tells the narrator both to play the protagonist and to leave them alone', async () => {
    const s = createSampleStory();
    s.play = { ...s.play!, protagonistControl: 'own', framing: 'novel' };
    const tail = async (control: 'protagonist' | 'world') => {
      s.play!.continueControl = control;
      const mock = script(reply('The clock stops.'));
      completed(await send(s, mock.transport));
      return mock.bodies[0]!.messages.at(-1)!.content;
    };
    expect(await tail('protagonist')).toContain('you play the protagonist freely');
    expect(await tail('protagonist')).not.toContain('never write the protagonist');
    expect(await tail('world')).toContain('never write the protagonist');
    const step = completed(await send(s, script(reply('The clock stops.')).transport)).story;
    step.play!.continueControl = 'protagonist';
    const retry = script(reply('It starts again.'));
    completed(await retryLast(step, settings, retry.transport));
    expect(retry.bodies[0]!.messages.at(-1)!.content).toContain('you play the protagonist freely');
  });

  it('repeats the Fate roll and the one-turn direction on Retry, and Undo gives the direction back', async () => {
    const s = createSampleStory();
    const direction = { text: 'Let the lamp fail.', scope: 'next_turn' as const };
    s.sceneDirection = direction;
    const fateRoll = rollFate(() => 0);
    const first = completed(await runTurn(s, settings, 'I climb.', script(reply('She slips.')).transport, { fateRoll }));
    expect(first.story.sceneDirection).toBeUndefined();
    const saved = hydrateStory(structuredClone(first.story))!;
    expect(undoLast(saved)?.sceneDirection).toEqual(direction);
    // A nudge queued for the next turn is not this turn's.
    saved.sceneDirection = { text: 'Bring news.', scope: 'next_turn' };
    const retry = script(reply('She falls.'));
    const again = completed(await retryLast(saved, settings, retry.transport));
    const tail = retry.bodies[0]!.messages.at(-1)!.content;
    expect(tail).toContain('Fate roll · d20 = 1');
    expect(tail).toContain('Let the lamp fail.');
    expect(tail).not.toContain('Bring news.');
    expect(again.story.sceneDirection?.text).toBe('Bring news.');
    const extend = script(reply('And lands.'));
    const extended = completed(await continueLast(again.story, settings, extend.transport));
    expect(extend.bodies[0]!.messages.at(-1)!.content).not.toContain('Bring news.');
    expect(extended.story.sceneDirection?.text).toBe('Bring news.');
    const ooc = script(reply('Because the wick is wet.'));
    const asked = completed(await runTurn(extended.story, settings, '[OOC: Why?]', ooc.transport));
    expect(ooc.bodies[0]!.messages.at(-1)!.content).not.toContain('Bring news.');
    expect(asked.story.sceneDirection?.text).toBe('Bring news.');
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

  it('uses a fresh snapshot for each new turn and restores state cleanly on Undo', async () => {
    const s = createSampleStory();
    const first = completed(await runTurn(s, settings, 'Pay one toll.', script(reply('She pays one toll.')).transport));
    const next = completed(await send(first.story, script(reply('She pays the next toll.')).transport));
    expect(next.story.turns).toHaveLength(first.story.turns.length + 1);
    expect(next.story.turns.at(-2)).toEqual(first.turn);
    const undone = undoLast(next.story)!;
    expect(undone.turns).toHaveLength(first.story.turns.length);
    expect(undone.turns.at(-1)?.narration).toBe('She pays one toll.');
  });
});
