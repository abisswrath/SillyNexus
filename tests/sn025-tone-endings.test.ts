import { describe, expect, it } from 'vitest';
import type { ChatBody } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';
import {
  DEFAULT_PROMPTS, DEFAULT_SETTINGS, LEGACY_CONTROL, LEGACY_OPENING, LEGACY_REMINDER, SN021_REMINDER, SN046_CONTROL,
} from '../src/core/defaults.ts';
import { buildRequest, buildSystem, narrativePreferences, outputReminder } from '../src/core/prompts.ts';
import { hydrateStory, parseStory } from '../src/core/storage.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined };
const TONE = 'Tone: write with the feel of an anime or light novel.';
const DECISION_POINT = /director can act|next decision|decision point|what do you do/i;
const lastUser = (b: ChatBody) => b.messages[b.messages.length - 1]!.content ?? '';
function body(s = createSampleStory(), input: string | null = 'I look around.'): ChatBody {
  const built = buildRequest(s, settings, input);
  if (!built.ok) throw new Error(built.reason);
  return built.body;
}

describe('SN-025 natural endings', () => {
  it('leaves the beat open without an artificial handoff or a decision menu in any control mode', () => {
    for (const control of ['directed', 'free', 'player'] as const) {
      const s = createSampleStory();
      s.play = { ...s.play!, protagonistControl: control };
      const b = body(s);
      for (const m of b.messages.slice(0, 2)) expect(m.content ?? '').not.toMatch(DECISION_POINT);
      expect(lastUser(b)).not.toMatch(DECISION_POINT);
    }
    for (const key of ['opening', 'control', 'reminder', 'continue'] as const) {
      expect(DEFAULT_PROMPTS[key]).not.toMatch(DECISION_POINT);
    }
  });

  it('ends the newest message with the natural-ending reminder', () => {
    const s = createSampleStory();
    expect(DEFAULT_PROMPTS.reminder).toContain('End on a natural beat');
    expect(DEFAULT_PROMPTS.reminder).toContain('never close by laying out the protagonist\'s options');
    expect(lastUser(body(s)).endsWith(outputReminder(s))).toBe(true);
  });

  it('keeps the new opening request before the opening narration in every later request', () => {
    const s = createSampleStory();
    s.turns.push({ ...s.turns[0]!, id: 't-action', kind: 'action', input: 'I climb the tower.', narration: 'You climb.' });
    const b = body(s);
    expect(b.messages[1]).toEqual({ role: 'user', content: DEFAULT_PROMPTS.opening });
    expect(DEFAULT_PROMPTS.opening).not.toContain('second person');
  });

  it('asks player mode to leave decisions to the reader without prompting for them', () => {
    const s = createSampleStory();
    s.play = { ...s.play!, protagonistControl: 'player' };
    expect(narrativePreferences(s)).toContain('Leave every other choice, thought and reaction of the protagonist to the user, without prompting for them');
  });
});

describe('SN-025 adaptive tone', () => {
  it('puts the tone line once in the cached system message, even under a custom narrator', () => {
    const s = createSampleStory();
    s.prompts.narrator = 'My own narrator. Write vivid fantasy.';
    const system = buildSystem(s);
    expect(system.split(TONE)).toHaveLength(2);
    expect(system.indexOf(TONE)).toBeGreaterThan(system.indexOf('## Narrative preferences'));
    expect(narrativePreferences(s)).toMatch(/playful in everyday moments, tense in danger, tender in quiet ones, heavy in real loss/);
  });

  it('leaves the tone editable: a custom control template replaces it exactly', () => {
    const s = createSampleStory();
    s.prompts.control = '## Narrative preferences\n{{perspective}}\nTone: grim and quiet.';
    const system = buildSystem(s);
    expect(system).toContain('Tone: grim and quiet.');
    expect(system).not.toContain(TONE);
  });
});

describe('SN-047 start of reply and System notices', () => {
  it('keeps the rules in the stable system prefix only, for opening, ordinary and continue requests', () => {
    const s = createSampleStory();
    s.prompts.narrator = 'A quiet, original fantasy.';
    s.prompts.reminder = 'Preserve the current scene.';
    for (const built of [
      buildRequest(s, settings, null), buildRequest(s, settings, 'I look around.'),
      buildRequest(s, settings, '', { advance: s.prompts.advance }), buildRequest(s, settings, '', { continue: true }),
    ]) {
      if (!built.ok) throw Error(built.reason);
      const { messages, tools } = built.body;
      const prefix = messages[0]!.content;
      expect(prefix).toContain(s.prompts.narrator);
      expect(prefix).toContain('not a routine time/place heading');
      expect(prefix).toContain('> on each line');
      expect(prefix).toContain('a separate later event gets another notice');
      expect(prefix).toContain('Otherwise omit notices unless the player requests a readout');
      expect(messages.slice(1).some(m => m.content?.includes('System notices:'))).toBe(false);
      expect(messages.at(-1)!.content?.endsWith(s.prompts.reminder)).toBe(true);
      expect(tools).toBeUndefined();
    }
  });

  it('upgrades the exact previous control and keeps customised ones byte-identical', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    raw.prompts.control = SN046_CONTROL;
    expect(parseStory(raw)!.prompts.control).toBe(DEFAULT_PROMPTS.control);
    raw.prompts.control = `${SN046_CONTROL}\nKeep headers.`;
    expect(parseStory(raw)!.prompts.control).toBe(raw.prompts.control);
  });
});

describe('SN-025 migration', () => {
  it('upgrades untouched old opening, control and reminder defaults', () => {
    for (const reminder of [LEGACY_REMINDER, SN021_REMINDER]) {
      const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
      raw.prompts.opening = LEGACY_OPENING;
      raw.prompts.control = LEGACY_CONTROL;
      raw.prompts.reminder = reminder;
      const up = parseStory(raw)!;
      expect(up.prompts.opening).toBe(DEFAULT_PROMPTS.opening);
      expect(up.prompts.control).toBe(DEFAULT_PROMPTS.control);
      expect(up.prompts.reminder).toBe(DEFAULT_PROMPTS.reminder);
      expect(body(up).messages[1]!.content).toBe(DEFAULT_PROMPTS.opening);
      const reopened = hydrateStory(JSON.parse(JSON.stringify(raw)))!;
      expect([reopened.prompts.opening, reopened.prompts.control, reopened.prompts.reminder])
        .toEqual([DEFAULT_PROMPTS.opening, DEFAULT_PROMPTS.control, DEFAULT_PROMPTS.reminder]);
    }
  });

  it('never touches customised prompts', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    raw.prompts.opening = `${LEGACY_OPENING} Keep it short.`;
    raw.prompts.control = `${LEGACY_CONTROL}\nTone: grim.`;
    raw.prompts.reminder = `${SN021_REMINDER} Stop before their next decision.`;
    const kept = parseStory(raw)!;
    expect(kept.prompts.opening).toBe(raw.prompts.opening);
    expect(kept.prompts.control).toBe(raw.prompts.control);
    expect(kept.prompts.reminder).toBe(raw.prompts.reminder);
  });
});
