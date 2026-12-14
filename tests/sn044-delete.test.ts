import { describe, expect, it } from 'vitest';
import { deleteFrom, deleteMessage, editTurn, retryLast, continueLast } from '../src/core/actions.ts';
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

describe('SN-044 delete one message', () => {
  it('keeps the input of the latest turn, drops its reply and restores the pre-turn state', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    expect(s.turns[i]!.snapshot).toBeTruthy();
    const before = JSON.stringify(s);
    const next = deleteMessage(s, i)!;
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
    const next = deleteMessage(s, i)!;
    expect(next.turns[i]).toMatchObject({ input: 'First input', narration: '' });
    expect(next.turns[i + 1]).toEqual(s.turns[i + 1]);
    expect(next.scene).toEqual(s.scene);
    expect(next.mechanics).toEqual(s.mechanics);
  });

  it('retains the input in the next request and chapter, without the deleted reply or an empty assistant message', async () => {
    const s = await twoActions();
    const i = s.turns.length - 2;
    const next = deleteMessage(s, i)!;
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
    const next = deleteMessage(s, i)!;
    const back = hydrateStory(JSON.parse(JSON.stringify(next)));
    if (!back) throw Error('Could not reopen the synthetic story.');
    expect(back.turns[i]).toMatchObject({ input: 'Second input', narration: '' });
    expect(back.turns[i]!.swipes ?? []).toHaveLength(0);
    expect(back.turns).toHaveLength(next.turns.length);
  });

  it('retries a deleted action turn without an empty swipe and edits the input', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    const next = deleteMessage(s, i)!;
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
    const next = deleteMessage(s, s.turns.length - 1)!;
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
    const next = deleteMessage(s, i)!;
    expect(next.turns).toHaveLength(s0.turns.length);
    expect(next.turns.map((t) => t.id)).toEqual(s0.turns.map((t) => t.id));
  });

  it('deletes message by message: reply, input, then the reply before it', async () => {
    const s = await twoActions();
    const n = s.turns.length;
    const noReply = deleteMessage(s, n - 1)!;
    const noInput = deleteMessage(noReply, n - 1)!;
    expect(noInput.turns).toEqual(s.turns.slice(0, -1));
    expect(noInput.scene).toEqual(s.turns[n - 1]!.snapshot!.scene);
    expect(noInput.spend).toEqual(s.spend);
    expect(deleteMessage(noInput, n - 2)!.turns.at(-1)).toMatchObject({ input: 'First input', narration: '' });
    const built = buildRequest(noInput, settings, 'Next');
    if (!built.ok) throw Error(built.reason);
    expect(JSON.stringify(built.body)).not.toContain('Second');
  });

  it('deletes the input of an earlier turn without touching later turns or state', async () => {
    const s = await twoActions();
    const i = s.turns.length - 2;
    const next = deleteMessage(deleteMessage(s, i)!, i)!;
    expect(next.turns.map((t) => t.id)).toEqual(s.turns.filter((_, k) => k !== i).map((t) => t.id));
    expect(next.scene).toEqual(s.scene);
  });

  it('keeps what changed by hand between deleting the reply and deleting the input', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    const noReply = deleteMessage(s, i)!;
    const edited = { ...noReply, scene: { ...noReply.scene, time: 'storm' as const } };
    expect(deleteMessage(edited, i)!.scene).toEqual(edited.scene);
  });

  it('never deletes a message covered by a frozen chapter, or one that does not exist', async () => {
    const s = await twoActions();
    expect(deleteMessage(s, s.turns.length)).toBeNull();
    expect(deleteMessage(s, -1)).toBeNull();
    const frozen = { ...s, chapters: [{ id: 'c', fromTurn: 0, toTurn: s.turns.length, title: 'One', summary: 'Done.' }] } as unknown as Story;
    expect(deleteMessage(frozen, s.turns.length - 1)).toBeNull();
  });

  it('deletes only the input and keeps its reply, as a turn the narrator wrote alone', async () => {
    const s = await twoActions();
    const i = s.turns.length - 1;
    const next = deleteMessage(s, i, 'input')!;
    expect(next.turns[i]).toMatchObject({ kind: 'continue', input: s.prompts.advance, narration: 'Second reply.' });
    expect(next.scene).toEqual(s.scene);
    const built = buildRequest(next, settings, 'Next');
    if (!built.ok) throw Error(built.reason);
    expect(JSON.stringify(built.body)).not.toContain('Second input');
    expect(built.body.messages.map((m) => m.role).join()).not.toMatch(/user,user|assistant,assistant/);
    expect(hydrateStory(JSON.parse(JSON.stringify(next)))!.turns[i]).toMatchObject({ kind: 'continue', narration: 'Second reply.' });
    expect(deleteMessage(next, i)!.turns).toHaveLength(i);
  });

  it('turns the first message of a story without its input into an opening', async () => {
    const s0 = { ...createSampleStory(), turns: [] };
    const s = done(await runTurn(s0, settings, 'First input', script(reply('First reply.')).transport)).story;
    expect(deleteMessage(s, 0, 'input')!.turns[0]).toMatchObject({ kind: 'opening', input: '', narration: 'First reply.' });
  });

  it('rewinds from the reply, keeping the input before it', async () => {
    const s = await twoActions();
    const i = s.turns.length - 2;
    const next = deleteFrom(s, i, 'reply')!;
    expect(next.turns).toHaveLength(i + 1);
    expect(next.turns[i]).toMatchObject({ input: 'First input', narration: '' });
    expect(next.scene).toEqual(s.turns[i]!.snapshot!.scene);
    expect(deleteFrom(s, i)!.turns).toHaveLength(i);
  });
});
