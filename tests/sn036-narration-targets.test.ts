import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, FULL_STORYTELLER_PROMPT, PRE_PACING_ADVANCE, PRE_PACING_CONTROL, PRE_PACING_EXTEND, PRE_PACING_REMINDER, PRE_PACING_STORYTELLER, SN035_REMINDER } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { buildRequest, outputReminder } from '../src/core/prompts.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { hydrateStory, parseStory } from '../src/core/storage.ts';
import type { ChatBody, ResponseLength, Settings } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

describe('narration preferences on the wire', () => {
  it.each([['short', '1–2', 2], ['medium', '3–5', 5], ['long', '6–8', 8], ['2-8', '2–8', 8], ['12-20', '12–20', 20]] as const)('sends the %s budget adjacent to the latest action, never into saved history or provider token limits', (responseLength, range, max) => {
    const story = createSampleStory();
    story.play = { ...story.play!, responseLength, maxTokens: '' };
    for (const [input, continuation] of [[null, false], ['I listen.', false], ['', true], ['[OOC: Where are we?]', false]] as const) {
      const r = buildRequest(story, { ...DEFAULT_SETTINGS, maxTokens: '' }, input, { continue: continuation });
      if (!r.ok) throw new Error(r.reason);
      const [system, ...rest] = r.body.messages;
      const matches = system!.content!.match(/Narration length: write (\d+–\d+) paragraphs/g);
      expect(matches).toEqual([`Narration length: write ${range} paragraphs`]);
      expect(system!.content).toContain('On Continue count only the new passage');
      expect(rest.every((m) => !m.content?.includes('Narration length: write'))).toBe(true);
      expect(rest.at(-1)?.content).toContain('out-of-character question, answer as the writer without advancing the scene');
      const instruction = `${range} short prose paragraphs for this passage; stop by paragraph ${max}`;
      expect(rest.at(-1)?.content).toContain(instruction);
      expect(rest.slice(0, -1).every(m => !m.content?.includes(instruction))).toBe(true);
      expect(system?.content).toContain('More paragraphs mean more detail, not more plot');
      expect(system?.content).toContain('stay in the exchange across turns');
      expect(system?.content).toContain('Follow an implicit exit');
      expect(JSON.stringify(r.body)).not.toMatch(/\{\{paragraph|\{\{previousOverrun/);
      expect(r.body).not.toHaveProperty('max_tokens');
      expect(r.body).not.toHaveProperty('tools');
    }
  });

  it('lets the model choose the length without any number, and never calls the last reply too long', () => {
    const story = createSampleStory();
    story.play = { ...story.play!, responseLength: 'auto' };
    story.turns.at(-1)!.source = 'api';
    story.turns.at(-1)!.narration = Array.from({ length: 12 }, (_, i) => `Line ${i}.`).join('\n\n');
    const r = buildRequest(story, DEFAULT_SETTINGS, 'I listen.');
    if (!r.ok) throw new Error(r.reason);
    const system = r.body.messages[0]!.content!, last = r.body.messages.at(-1)!.content!;
    expect(system).toContain('Narration length: you choose it for every reply');
    expect(system).not.toMatch(/Narration length: write/);
    expect(last).toContain('For narration: as many short prose paragraphs as this moment needs');
    expect(last).not.toMatch(/stop by paragraph|Previous passage/);
    expect(JSON.stringify(r.body)).not.toMatch(/\{\{/);
  });

  it('words a single paragraph and a fixed count naturally', () => {
    const story = createSampleStory();
    const at = (responseLength: ResponseLength) => {
      const r = buildRequest({ ...story, play: { ...story.play!, responseLength } }, DEFAULT_SETTINGS, 'I listen.');
      if (!r.ok) throw new Error(r.reason);
      return `${r.body.messages[0]!.content}\n${r.body.messages.at(-1)!.content}`;
    };
    expect(at('1-1')).toContain('write 1 paragraph of new prose'); expect(at('1-1')).toContain('1 short prose paragraph for this passage.');
    expect(at('4-4')).toContain('write 4 paragraphs of new prose'); expect(at('4-4')).toContain('4 short prose paragraphs for this passage; stop by paragraph 4');
  });

  it('counts only prose in the selected generated passage and corrects the next request without clipping or regenerating', async () => {
    const story = createSampleStory(false);
    story.play = { ...story.play!, responseLength: 'short', media: { ...story.play!.media, enabled: false } };
    const nine = Array.from({ length: 9 }, (_, i) => `The clerk sets down letter ${i + 1}.`).join('\n\n');
    const passage = `${nine}\n\n> Job board\n> Open offers: 3\n\n> No job accepted`;
    const bodies: ChatBody[] = [];
    const result = await runTurn(story, DEFAULT_SETTINGS, 'Walk to the guild.', async b => {
      bodies.push(b);
      return { ok: true, content: passage, reasoning: nine, finishReason: 'stop', model: 'fixture', usage: null, providerExtras: {}, requestId: null, request: { url: 'mock:', body: '' } };
    });
    if (!result.ok) throw Error('The synthetic turn should succeed.');
    expect(bodies).toHaveLength(1);
    expect(result.turn.narration).toBe(passage);
    const reloaded = hydrateStory(JSON.parse(JSON.stringify(result.story)))!;
    const next = buildRequest(reloaded, DEFAULT_SETTINGS, 'Listen to the offer.');
    if (!next.ok) throw Error(next.reason);
    expect(next.body.messages.at(-1)?.content).toContain('Previous passage: 9 prose paragraphs. For narration: 1–2');
    expect(next.body.messages.slice(0, -1).some(m => m.content?.includes('Previous passage:'))).toBe(false);
    reloaded.turns[0]!.narration = `One.\n\n"Two."\n\n> Notice`;
    expect(outputReminder(reloaded)).not.toContain('Previous passage:');
    reloaded.turns[0]!.narration = passage;
    reloaded.turns[0]!.source = 'author';
    expect(outputReminder(reloaded)).not.toContain('Previous passage:');
    reloaded.turns[0]!.source = 'api';
    reloaded.turns[0]!.rounds.push({ ...reloaded.turns[0]!.rounds[0]! }); // An extended reply, not a single passage.
    expect(outputReminder(reloaded)).not.toContain('Previous passage:');
  });

  it('upgrades the previous shipped writing prompts independently; custom prompts and fixed openings survive', () => {
    const previous = { narrator: PRE_PACING_STORYTELLER, control: PRE_PACING_CONTROL, reminder: PRE_PACING_REMINDER, advance: PRE_PACING_ADVANCE, continue: PRE_PACING_EXTEND };
    for (const load of [hydrateStory, parseStory]) {
      const s = createSampleStory();
      Object.assign(s.prompts, previous);
      const fixed = s.turns[0]!.narration;
      const updated = load(s)!;
      for (const key of Object.keys(previous) as (keyof typeof previous)[]) {
        expect(updated.prompts[key]).toBe(DEFAULT_PROMPTS[key]);
        s.prompts[key] = previous[key] + '\nMy own wording.';
      }
      expect(updated.turns[0]!.narration).toBe(fixed);
      expect(load(s)!.prompts).toEqual(s.prompts);
    }
  });

  it('can keep the full writing modes without double-sending them, including after reload', () => {
    const story = createSampleStory();
    const compact = story.prompts.narrator;
    expect(compact).toContain('do not stack sound effects');
    expect(compact.length).toBeLessThan(FULL_STORYTELLER_PROMPT.length / 2);
    story.prompts.narrator = FULL_STORYTELLER_PROMPT;
    const opened = hydrateStory(JSON.parse(JSON.stringify(story)))!;
    expect(opened.prompts.narrator).toBe(FULL_STORYTELLER_PROMPT);
    const r = buildRequest(opened, DEFAULT_SETTINGS, 'Go.');
    if (!r.ok) throw new Error(r.reason);
    expect(r.body.messages[0]!.content).toContain(FULL_STORYTELLER_PROMPT.trim());
    expect(r.body.messages[0]!.content).not.toContain(compact.trim());
  });

  it('migrates only the exact old reminder and respects an authored template without the length variable', () => {
    const story = createSampleStory();
    story.prompts.reminder = SN035_REMINDER;
    expect(hydrateStory(story)!.prompts.reminder).toBe(DEFAULT_PROMPTS.reminder);
    story.prompts.reminder += ' ';
    story.prompts.control = 'Write this story in verse.\r\n';
    const opened = hydrateStory(story)!;
    expect(opened.prompts.reminder).toBe(SN035_REMINDER + ' ');
    expect(opened.prompts.control).toBe(story.prompts.control);
    const r = buildRequest(opened, DEFAULT_SETTINGS, 'Go.');
    if (!r.ok) throw new Error(r.reason);
    expect(r.body.messages[0]!.content).not.toContain('Narration length: write');
  });

  it.each([false, true])('can direct visible prose in the tail without switching model controls (reasoning: %s)', async (thinking) => {
    const story = createSampleStory();
    story.play = { ...story.play!, model: '', media: { ...story.play!.media, enabled: false } };
    const model = thinking ? 'synthetic/ink' : 'synthetic/glass';
    const config: Settings = { ...DEFAULT_SETTINGS, model, baseUrl: OPENROUTER_BASE_URL, provider: undefined,
      reasoning: thinking ? { model, endpoint: OPENROUTER_BASE_URL, supported: true, mode: 'on', effort: '', efforts: null } : undefined };
    const requests: ChatBody[] = [];
    for (const direction of ['Show the stated fear from inside the scene.', 'Show the stated fear through visible actions only.']) {
      const attempt = await runTurn({ ...story, prompts: { ...story.prompts, reminder: `${story.prompts.reminder}\n${direction}` } }, config,
        'I fear opening the letter, but I open it.', async (b) => {
          requests.push(b);
          return { ok: true, content: 'The seal breaks.', finishReason: 'stop', model, usage: null, providerExtras: {}, requestId: null, request: { url: 'mock:', body: JSON.stringify(b) } };
        });
      expect(attempt.ok).toBe(true);
      expect(requests.at(-1)?.messages.at(-1)?.content).toContain(direction);
    }
    expect(requests).toHaveLength(2); // One synthetic request per independent director choice.
    const [a, b] = requests as [ChatBody, ChatBody];
    expect({ ...a, messages: a.messages.slice(0, -1) }).toEqual({ ...b, messages: b.messages.slice(0, -1) });
    expect(a.messages.at(-1)?.content?.split('\n').slice(0, -1)).toEqual(b.messages.at(-1)?.content?.split('\n').slice(0, -1));
    expect(a.reasoning).toEqual(thinking ? { enabled: true } : undefined);
    expect(a.tools).toBeUndefined();
  });
});
