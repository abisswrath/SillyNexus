import { describe, expect, it } from 'vitest';
import { continueLast, deleteMessage, editTurn, retryLast } from '../src/core/actions.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, V090_RETRY, defaultPlay } from '../src/core/defaults.ts';
import { latestNotes, narratorNotes, splitThinking, visibleNarration } from '../src/core/notes.ts';
import { buildRequest, buildSystem, summaryTurnsText } from '../src/core/prompts.ts';
import { runTurn, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { formatPassageTurn } from '../src/core/sheetAi.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { cutReason, replyCut } from '../src/core/stream.ts';
import type { ChatBody, GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const done = (r: RunResult) => { if (!r.ok) throw Error(r.aborted ? 'cancelled' : r.message); return r; };
const ok = (content: string): GenerateOk => ({ ok: true, model: settings.model, content, finishReason: 'stop', usage: null, requestId: null, providerExtras: {}, request: { url: 'mock:', body: '' } });
function script(...replies: string[]) {
  const bodies: ChatBody[] = [];
  const transport: Transport = async (b) => { bodies.push(b); return ok(replies.shift() ?? 'More.'); };
  return { bodies, transport };
}
const noted = (text: string, notes: string) => `${text}\n\n<notes>\n${notes}\n</notes>`;
const story = (notes = true): Story => ({ ...createSampleStory(), prompts: { ...DEFAULT_PROMPTS }, play: { ...defaultPlay(false), notes } });
const request = (s: Story, input = 'Next') => { const b = buildRequest(s, settings, input); if (!b.ok) throw Error(b.reason); return b.body; };
const text = (b: ChatBody, i: number) => String(b.messages.at(i)!.content);

describe('hidden notes in a reply', () => {
  it('hides the block, keeps the prose and reads the notes back', () => {
    const full = noted('She smiles.', 'Mara lies about the key.');
    expect(visibleNarration(full)).toBe('She smiles.');
    expect(narratorNotes(full)).toBe('Mara lies about the key.');
    expect(visibleNarration('One.\n\n<hidden>x</hidden>\n\nTwo.')).toBe('One.\n\nTwo.');
    expect(visibleNarration('<NOTES>x</NOTES>\nTwo.')).toBe('Two.');
    expect(visibleNarration('She smiles.\n<notes>never closed')).toBe('She smiles.');
    expect(narratorNotes('She smiles.\n<notes>never closed')).toBe('never closed');
  });

  it('leaves every other text alone, unknown tags included', () => {
    for (const s of ['Plain.  \n', 'I <3 you', '<t>Small</t> talk', '<b>bold</b>', 'a < b > c', '<noted> is not a tag']) {
      expect(visibleNarration(s)).toBe(s);
      expect(narratorNotes(s)).toBe('');
    }
  });

  it('never shows an empty reply: notes alone come out as text', () => {
    expect(visibleNarration('<notes>Only a plan.</notes>')).toBe('Only a plan.');
  });

  it('shows no piece of a tag or of the notes while the reply streams, and the text only grows', () => {
    const full = noted('She smiles.\n\n"Come in," she says.', 'Mara lies.');
    let shown = '';
    for (let i = 1; i <= full.length; i++) {
      const now = visibleNarration(full.slice(0, i), true);
      expect(now.startsWith(shown)).toBe(true);
      expect(now).not.toMatch(/<|Mara lies/);
      shown = now;
    }
    expect(shown).toBe('She smiles.\n\n"Come in," she says.');
  });
});

describe('reasoning written into the reply', () => {
  it('is split off wherever it sits, without ever losing a passage', () => {
    for (const [reply, passage, thinking] of [
      ['<think>\nShe lies.\n</think>\n\nShe smiles.', 'She smiles.', 'She lies.'],
      ['She smiles.\n\n<thinking>Later.</thinking>\n\nHe nods.', 'She smiles.\n\nHe nods.', 'Later.'],
      ['She lies.\n</think>\n\nShe smiles.', 'She smiles.', 'She lies.'], // The provider had already opened the tag.
      ['She smiles.\n</think>', 'She smiles.\n', ''],
      ['<THINK>Still going', '', 'Still going'],
      ['<t>Small</t> I think so.', '<t>Small</t> I think so.', ''],
    ] as const) expect(splitThinking(reply), reply).toEqual({ text: passage, thinking });
  });

  it('streams as reasoning and stays out of the turn, the next request, the chapters and the sheets', async () => {
    const full = '<think>\nShe lies.\n</think>\n\nShe smiles.';
    const live: Transport = async (_body, _signal, onDelta) => { for (const content of full) onDelta?.({ content }); return ok(full); };
    let reasoning = '';
    const r = done(await runTurn(story(), settings, 'One', live, { onProgress: (p) => {
      expect(p.content).not.toMatch(/<|lies/);
      reasoning = p.reasoning;
    } }));
    expect([reasoning, r.turn.reasoning, r.turn.narration]).toEqual(['She lies.', 'She lies.', 'She smiles.']);
    // A reply saved by an earlier version still has it inside.
    const old = editTurn(r.story, r.story.turns.length - 1, { narration: full })!;
    const last = old.turns.at(-1)!;
    for (const sent of [JSON.stringify(request(old)), summaryTurnsText(old), formatPassageTurn(last, 1), visibleNarration(last.narration)]) {
      expect(sent).toContain('She smiles.');
      expect(sent).not.toContain('She lies.');
    }
    expect(await runTurn(story(), settings, 'One', script('<think>She lies.').transport)).toMatchObject({ ok: false, message: expect.stringContaining('only its reasoning') });
  });
});

describe('a reply that ended before it was finished', () => {
  it('is saved and marked until Extend brings its end', async () => {
    const replies = [{ ...ok('She turns to the'), finishReason: 'length' }, { ...ok('window and'), finishReason: 'content_filter' }, ok('waits.')];
    const transport: Transport = async () => replies.shift()!;
    const first = done(await runTurn(story(false), settings, 'One', transport));
    expect(first.turn.narration).toBe('She turns to the');
    expect(cutReason(first.turn)).toContain('output token limit');
    // The picture picker answers after the passage and says nothing about it.
    expect(replyCut({ rounds: [...first.turn.rounds, { ...first.turn.rounds[0]!, purpose: 'media', finishReason: 'stop' }] })).toBe(true);
    const second = done(await continueLast(first.story, settings, transport));
    expect(cutReason(second.turn)).toContain('filter');
    const third = done(await continueLast(second.story, settings, transport));
    expect([third.turn.narration, replyCut(third.turn)]).toEqual(['She turns to the window and waits.', false]);
  });
});

describe('notes in the request', () => {
  it('asks for them right after the System prompt and at the very end, only when they are on', () => {
    const on = request(story());
    const system = text(on, 0);
    expect(system.indexOf('STAY INSIDE THE FICTION.')).toBeGreaterThanOrEqual(0);
    expect(system.indexOf('## Your notes')).toBeGreaterThan(system.indexOf('STAY INSIDE THE FICTION.'));
    expect(system.indexOf('## Your notes')).toBeLessThan(system.indexOf('## Writing modes'));
    expect(text(on, -1)).toContain('(none yet)');
    expect(text(on, -1).endsWith('between <notes> and </notes>.')).toBe(true);
    for (const off of [request(story(false)), request({ ...story(), play: defaultPlay(false) })]) expect(JSON.stringify(off)).not.toContain('<notes>');
  });

  it('sends only the newest notes, next to the new message, and keeps the history clean and cacheable', async () => {
    const m = script(noted('First.', 'Plan A'), noted('Second.', 'Plan B'));
    const one = done(await runTurn(story(), settings, 'One', m.transport)).story;
    const two = done(await runTurn(one, settings, 'Two', m.transport)).story;
    expect(two.turns.at(-1)!.narration).toContain('Plan B');
    const body = request(two);
    expect(text(body, -1)).toContain('Plan B');
    expect(JSON.stringify(body)).not.toContain('Plan A');
    // The current notes also close the latest reply, so the narrator keeps seeing where they go. Older replies stay clean.
    expect(text(body, -2)).toBe(noted('Second.', 'Plan B'));
    expect(JSON.stringify(body.messages.slice(0, -2))).not.toContain('Plan B');
    // The cached prefix still holds up to the end of the previous reply's prose.
    const before = m.bodies[1]!.messages;
    expect(body.messages.slice(0, before.length - 2)).toEqual(before.slice(0, -2));
    expect(before.at(-2)!.content.startsWith(body.messages[before.length - 2]!.content)).toBe(true);
    expect(summaryTurnsText(two)).not.toContain('Plan');
  });

  it('follows the story: deleting or editing a reply changes the plan in force', async () => {
    const m = script(noted('First.', 'Plan A'), noted('Second.', 'Plan B'), '[answer]');
    const two = done(await runTurn(done(await runTurn(story(), settings, 'One', m.transport)).story, settings, 'Two', m.transport)).story;
    expect(latestNotes(deleteMessage(two, two.turns.length - 1)!)).toBe('Plan A');
    expect(latestNotes(editTurn(two, two.turns.length - 1, { narration: noted('Second.', 'My plan') })!)).toBe('My plan');
    expect(latestNotes(done(await runTurn(two, settings, '[OOC: why?]', m.transport)).story)).toBe('Plan B');
  });

  it('keeps one block at the end of an extended reply', async () => {
    const m = script(noted('First.', 'Plan A'), noted('And more.', 'Plan B'), 'Yet more.');
    const s = done(await runTurn(story(), settings, 'One', m.transport)).story;
    const more = done(await continueLast(s, settings, m.transport)).story;
    expect(more.turns.at(-1)!.narration).toBe(noted('First.\n\nAnd more.', 'Plan B'));
    expect(done(await continueLast(more, settings, m.transport)).turn.narration).toBe(noted('First.\n\nAnd more.\n\nYet more.', 'Plan B'));
  });

  it('survives saving; stories from before stay without notes', () => {
    const open = (s: Story) => hydrateStory(JSON.parse(JSON.stringify(s)))!;
    expect(open(story()).play!.notes).toBe(true);
    expect(open({ ...story(), play: defaultPlay(false) }).play!.notes).toBeUndefined();
  });
});

describe('Retry+ rewrites the scene on screen', () => {
  const guidance = 'She refuses, politely.';
  it('sends the original request, the reply being rewritten and the guidance', async () => {
    const m = script('She agrees.', 'She refuses.');
    const s = done(await runTurn(story(false), settings, 'I ask her.', m.transport)).story;
    const r = done(await retryLast(s, settings, m.transport, guidance));
    const [first, again] = m.bodies;
    expect(again!.messages.slice(0, -2)).toEqual(first!.messages);
    expect(again!.messages.at(-2)).toEqual({ role: 'assistant', content: 'She agrees.' });
    expect(text(again!, -1)).toContain('This is the same scene');
    expect(text(again!, -1)).toContain(`Direction: ${guidance}`);
    expect(text(again!, -1)).not.toMatch(/\{\{|\n\n|functions/);
    expect(r.turn.swipes).toHaveLength(2);
    expect(JSON.stringify(request(r.story))).not.toContain(guidance);
  });

  it('uses the edited input, and a plain retry sends no previous reply', async () => {
    const m = script('She agrees.', 'New.', 'Newer.');
    const s = done(await runTurn(story(false), settings, 'I ask her.', m.transport)).story;
    const edited = editTurn(s, s.turns.length - 1, { input: 'I beg her.' })!;
    const plain = done(await retryLast(edited, settings, m.transport));
    expect(JSON.stringify(m.bodies[1])).toContain('I beg her.');
    expect(JSON.stringify(m.bodies[1])).not.toContain('I ask her.');
    expect(JSON.stringify(m.bodies[1])).not.toContain('She agrees.');
    await retryLast(plain.story, settings, m.transport, guidance);
    expect(m.bodies[2]!.messages.at(-2)!.content).toBe('New.');
  });

  it('adds the guidance to the input when the reply was deleted', async () => {
    const m = script('She agrees.', 'New.');
    const s = done(await runTurn(story(false), settings, 'I ask her.', m.transport)).story;
    await retryLast(deleteMessage(s, s.turns.length - 1)!, settings, m.transport, guidance);
    expect(m.bodies[1]!.messages).toHaveLength(m.bodies[0]!.messages.length);
    expect(text(m.bodies[1]!, -1).endsWith(`[${guidance}]`)).toBe(true);
  });

  it('updates the shipped Retry+ text in saved stories and keeps an edited one', () => {
    const open = (retry: string) => hydrateStory(JSON.parse(JSON.stringify({ ...story(), prompts: { ...DEFAULT_PROMPTS, retry } })))!.prompts.retry;
    expect(open(V090_RETRY)).toBe(DEFAULT_PROMPTS.retry);
    expect(open('Mine: {{guidance}}')).toBe('Mine: {{guidance}}');
    expect(buildSystem(story(false))).not.toContain('## Your notes');
  });
});
