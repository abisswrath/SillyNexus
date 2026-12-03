import { describe, expect, it } from 'vitest';
import { deleteTurnOnly, editTurn, retryLast, continueLast } from '../src/core/actions.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, summaryTurnsText } from '../src/core/prompts.ts';
import { runTurn, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const done = (r: RunResult) => {
  if (!r.ok) throw Error(r.aborted ? 'cancelled' : r.message);
  return r;
};
const reply = (content: string): GenerateOk => ({
  ok: true, model: settings.model, content, finishReason: 'stop', usage: null, requestId: null, providerExtras: {},
  request: { url: 'mock:', body: '' },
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
async function twoActions(): Promise<Story> {
  const s0 = createSampleStory();
  const m = script(reply('First reply.'), reply('Second reply.'));
  const s1 = done(await runTurn(s0, settings, 'First input', m.transport)).story;
  return done(await runTurn(s1, settings, 'Second input', m.transport)).story;
}

describe('SN-044 delete reply only', () => {
  it('keeps the input of the latest turn, drops its reply and restores the pre-turn state', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    expect(s.turns[i]!.snapshot).toBeTruthy();
    const before = JSON.stringify(s);
    const next = deleteTurnOnly(s, i)!;
    expect(JSON.stringify(s)).toBe(before);
    expect(next.turns).toHaveLength(s.turns.length);
    expect(next.turns[i]).toMatchObject({ kind: 'action', input: 'Second input', narration: '', rounds: [], toolEvents: [], exchange: [] });
    expect(next.turns[i]!.swipes).toBeUndefined();
    expect(next.turns[i - 1]).toEqual(s.turns[i - 1]);
    expect(next.spend).toEqual(s.spend);
  });

  it('deletes an earlier reply without touching later turns or state', async () => {
    const s = await twoActions();
    const i = s.turns.length - 2;
    const next = deleteTurnOnly(s, i)!;
    expect(next.turns[i]).toMatchObject({ input: 'First input', narration: '' });
    expect(next.turns[i + 1]).toEqual(s.turns[i + 1]);
    expect(next.scene).toEqual(s.scene);
    expect(next.mechanics).toEqual(s.mechanics);
  });

  it('retains the input in the next request and chapter, without the deleted reply or an empty assistant message', async () => {
    const s = await twoActions();
    const i = s.turns.length - 2;
    const next = deleteTurnOnly(s, i)!;
    const built = buildRequest(next, settings, 'Next');
    if (!built.ok) throw Error(built.reason);
    expect(built.body.messages.some((m) => m.role === 'assistant' && !m.content)).toBe(false);
    expect(built.body.messages.find(m => m.role === 'user' && m.content.includes('First input'))?.content).toContain('Second input');
    expect(JSON.stringify(built.body)).not.toContain('First reply.');
    const text = summaryTurnsText(next, 0, next.turns.length);
    expect(text).toContain('Director: First input');
    expect(text).not.toContain('First reply.');
    expect(text).toContain('Second reply.');
  });

  it('persists the kept input and empty reply without resurrecting a swipe', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    const next = deleteTurnOnly(s, i)!;
    const back = hydrateStory(JSON.parse(JSON.stringify(next)));
    if (!back) throw Error('Could not reopen the synthetic story.');
    expect(back.turns[i]).toMatchObject({ input: 'Second input', narration: '' });
    expect(deleteTurnOnly(back, i)).toBeNull();
    expect(back.turns[i]!.swipes ?? []).toHaveLength(0);
    expect(back.turns).toHaveLength(next.turns.length);
  });

  it('retries a deleted action turn without an empty swipe and edits the input', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    const next = deleteTurnOnly(s, i)!;
    const edited = editTurn(next, i, { input: 'Second input, changed' })!;
    expect(edited.turns[i]).toMatchObject({ input: 'Second input, changed', narration: '' });
    expect(editTurn(next, i, { narration: '  ' })).toBeNull();
    const m = script(reply('Fresh reply.'));
    const r = done(await retryLast(edited, settings, m.transport, ''));
    expect(r.story.turns[i]).toMatchObject({ input: 'Second input, changed', narration: 'Fresh reply.' });
    expect(r.story.turns[i]!.swipes?.every((sw) => sw.narration)).toBe(true);
    expect(JSON.stringify(m.bodies[0])).toContain('Second input, changed');
    expect(m.bodies[0]!.messages.some((x) => x.role === 'assistant' && !x.content)).toBe(false);
  });

  it('refuses to extend a deleted reply and generates nothing', async () => {
    const s = await twoActions();
    const next = deleteTurnOnly(s, s.turns.length - 1)!;
    const m = script();
    const r = await continueLast(next, settings, m.transport);
    expect(r.ok).toBe(false);
    expect(m.bodies).toHaveLength(0);
  });

  it('removes a continue turn entirely and restores state, leaving no phantom turn', async () => {
    const s0 = await twoActions();
    const m = script(reply('More.'));
    const s = done(await runTurn(s0, settings, '', m.transport, { advance: true })).story;
    const i = s.turns.length - 1;
    expect(s.turns[i]!.kind).toBe('continue');
    const next = deleteTurnOnly(s, i)!;
    expect(next.turns).toHaveLength(s0.turns.length);
    expect(next.turns.map((t) => t.id)).toEqual(s0.turns.map((t) => t.id));
  });
});
