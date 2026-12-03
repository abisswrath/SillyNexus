import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, SN029_SYSTEM_PROMPT } from '../src/core/defaults.ts';
import { buildRequest, buildSystem } from '../src/core/prompts.ts';
import { oocInput } from '../src/core/actions.ts';
import { parseStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

const ACTIVE = () => [DEFAULT_PROMPTS.system, DEFAULT_PROMPTS.narrator, DEFAULT_PROMPTS.control, DEFAULT_PROMPTS.reminder, DEFAULT_PROMPTS.continue, DEFAULT_PROMPTS.opening].join('\n');

describe('SN-030 narrator defaults (existing persona, no app functions)', () => {
  it('never advertise functions, tools or RPG mechanics', () => {
    expect(ACTIVE()).not.toMatch(/\b(tool|tools|function|functions|tool call|rpg|dice|character sheet)\b/i);
  });

  it('arrive in the real outgoing request, text only', () => {
    const story = createSampleStory(true);
    const built = buildRequest(story, DEFAULT_SETTINGS, 'I open the door.');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = built.body as unknown as Record<string, unknown>;
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    const sys = built.body.messages[0]!.content ?? '';
    expect(sys).toContain(story.prompts.control.split('\n')[0]!);
    expect(built.body.messages.every((m) => ['system', 'user', 'assistant'].includes(m.role))).toBe(true);
  });

  it('frame protagonist control in the system message', () => {
    for (const [control, phrase] of [['directed', 'control of the protagonist excludes you'], ['free', 'control includes the protagonist'], ['player', 'Write only the protagonist actions']] as const) {
      const s = createSampleStory(true);
      s.play = { ...s.play!, protagonistControl: control };
      expect(buildSystem(s)).toContain(phrase);
    }
  });

  it('frames OOC input with the recognized marker', () => {
    expect(oocInput('  why did she leave? ')).toBe('[OOC: why did she leave?]');
    expect(oocInput('   ')).toBe('');
  });

  it('migrates the untouched earlier system default and preserves custom prompts byte for byte', () => {
    const base = createSampleStory(true);
    const raw = (p: Record<string, string>) => parseStory({ ...JSON.parse(JSON.stringify(base)), prompts: p })!.prompts;
    expect(raw({ system: SN029_SYSTEM_PROMPT }).system).toBe(DEFAULT_PROMPTS.system);
    const custom = { system: 'My own rules.\r\n', narrator: DEFAULT_PROMPTS.narrator + ' ', reminder: 'Short.', continue: 'Keep going.' };
    expect(raw(custom)).toMatchObject(custom);
  });
});
