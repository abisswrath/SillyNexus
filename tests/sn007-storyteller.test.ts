import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, LEGACY_NARRATOR, SN006_NARRATOR, SN030_PREV_STORYTELLER } from '../src/core/defaults.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { parseSave, parseStory, serializeSave } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

describe('system and storyteller defaults', () => {
  it('keep universal principles in the System prompt and style in the Storyteller prompt', () => {
    expect(DEFAULT_PROMPTS.system.startsWith('OBJECTIVE AND PERSONA')).toBe(true);
    expect(DEFAULT_PROMPTS.narrator.startsWith('## Writing modes')).toBe(true);
    expect(DEFAULT_PROMPTS.narrator).not.toContain('OBJECTIVE AND PERSONA');
    for (const p of [DEFAULT_PROMPTS.system, DEFAULT_PROMPTS.narrator]) expect(p).not.toMatch(/\b(roll_dice|read_codex|update_codex|create_codex|delete_codex|read_character_stats|update_character_stats|create_character)\b/);
  });
  it.each([LEGACY_NARRATOR, SN006_NARRATOR, SN030_PREV_STORYTELLER])('migrates an exact old default on load/import without touching story content', (old) => {
    const s = createSampleStory();
    s.prompts.narrator = old;
    const content = s.turns.map((t) => t.narration);
    const loaded = parseStory(s)!;
    expect(loaded.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    expect(loaded.turns.map((t) => t.narration)).toEqual(content);
    const saved = parseSave(serializeSave([loaded]));
    expect(saved.ok && saved.stories[0]!.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    expect(s.prompts.narrator).toBe(old);
  });
  it('preserves custom instructions, including an edited old default', () => {
    for (const custom of ['A deliberately custom storyteller.', SN006_NARRATOR + '\nOnly narrate in first person.']) {
      const s = createSampleStory();
      s.prompts.narrator = custom;
      expect(parseStory(s)!.prompts.narrator).toBe(custom);
    }
  });
  it('places the System prompt, then the Storyteller prompt, once in the system prefix, not every user message', () => {
    const s = createSampleStory();
    s.prompts = { ...DEFAULT_PROMPTS };
    const r = buildRequest(s, DEFAULT_SETTINGS, 'I open the window.');
    if (!r.ok) throw new Error(r.reason);
    expect(r.body.messages[0]!.role).toBe('system');
    expect(r.body.messages[0]!.content?.startsWith(`${DEFAULT_PROMPTS.system.trim()}\n\n${DEFAULT_PROMPTS.narrator.trim()}\n\n`)).toBe(true);
    expect(r.body.messages.filter((m) => m.content?.includes('OBJECTIVE AND PERSONA'))).toHaveLength(1);
    expect(r.body.messages.filter((m) => m.content?.includes('## Writing modes'))).toHaveLength(1);
    expect('tools' in r.body).toBe(false);
    expect('tool_choice' in r.body).toBe(false);
  });
});
