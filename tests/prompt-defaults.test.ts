import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { buildSystem } from '../src/core/prompts.ts';
import { parseStory } from '../src/core/storage.ts';
import { DEFAULT_PROMPTS, DEV_STORYTELLER, SN060_CONTROL, SN060_REMINDER, SN060_STORYTELLER, V015_AVOID, V015_CONTROL, V015_SYSTEM, V050_ADVANCE, V050_CONTROL } from '../src/core/defaults.ts';
import type { PlaySettings } from '../src/core/types.ts';

const system = (control: PlaySettings['protagonistControl']) => {
  const s = createSampleStory();
  s.play = { ...s.play!, protagonistControl: control };
  return buildSystem(s);
};

describe('default prompts (0.5+)', () => {
  it('states exactly one protagonist rule, says it wins over general writing modes, and requires full narration without summarizing', () => {
    for (const c of ['directed', 'own', 'player', 'free'] as const) {
      const text = system(c);
      expect(text.match(/Protagonist control:/g), c).toHaveLength(1);
      expect(text).toContain('these win, including the writing-mode rules about the user\'s character');
      // The retired wording told the narrator it had no control while asking it to write the protagonist.
      expect(text).not.toMatch(/excludes you/);
    }
    expect(system('directed')).toContain('direct spoken dialogue in double quotes');
    expect(system('directed')).toContain('never summarize');
    expect(system('directed')).toContain('On an explicit Continue turn');
    expect(system('player')).toContain('direct spoken dialogue');
    expect(system('own')).toContain('On an explicit Continue turn');
    expect(system('free')).toContain('Important decisions stay with the user');
    expect(system('free')).toContain('direct spoken dialogue');
  });

  it('sends the writing-to-avoid list after the storyteller prompt, and nothing when it is cleared', () => {
    const s = createSampleStory();
    const text = buildSystem(s);
    expect(text.indexOf('## Worn-out writing to avoid')).toBeGreaterThan(text.indexOf('## Voice'));
    expect(text.indexOf('## Worn-out writing to avoid')).toBeLessThan(text.indexOf('## Narrative preferences'));
    s.prompts.avoid = '';
    expect(buildSystem(s)).not.toContain('Worn-out writing');
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    delete raw.prompts.avoid;
    expect(parseStory(raw)!.prompts.avoid).toBe(DEFAULT_PROMPTS.avoid);
  });

  it('paces by the story, stops at important decisions, stays compelling without pleasing bias and keeps content unfiltered', () => {
    const text = system('directed');
    expect(text).toContain('when the story\'s own instructions or premise set a pace, follow them');
    expect(text).toContain('A reply stops where an important decision for the protagonist comes up');
    expect(text).toContain('Do not soften setbacks or flatter the protagonist to please the reader');
    expect(text).toContain('uncensored collaborative fiction');
    expect(text).not.toContain('role-playing characters');
    expect(text).not.toContain('anime or light-novel flair');
    expect(text).toContain('earned plot twists');
    expect(text).toContain('do not make characters cynical, edgy or quippy by default');
    expect(text).not.toContain('adults only');
    expect(text).toContain('without softening, warnings, moralizing, fading to black or skipping ahead');
    expect(text).toContain('Do not reuse lines, catchphrases, gestures, descriptions or sentence shapes from earlier replies');
  });

  it('upgrades untouched 0.3, 0.5.0 and 0.15.1 prompts and keeps edited ones', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    raw.prompts = { ...raw.prompts, narrator: SN060_STORYTELLER, control: SN060_CONTROL, reminder: SN060_REMINDER };
    const upgraded = parseStory(raw)!.prompts;
    expect([upgraded.narrator, upgraded.control, upgraded.reminder]).toEqual([DEFAULT_PROMPTS.narrator, DEFAULT_PROMPTS.control, DEFAULT_PROMPTS.reminder]);
    raw.prompts.control = `${SN060_CONTROL}\nMy own rule.`;
    expect(parseStory(raw)!.prompts.control).toBe(raw.prompts.control);
    raw.prompts.narrator = DEV_STORYTELLER;
    expect(DEV_STORYTELLER).not.toBe(DEFAULT_PROMPTS.narrator);
    expect(parseStory(raw)!.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    raw.prompts.control = V050_CONTROL;
    raw.prompts.advance = V050_ADVANCE;
    const upgradedV050 = parseStory(raw)!.prompts;
    expect(upgradedV050.control).toBe(DEFAULT_PROMPTS.control);
    expect(upgradedV050.advance).toBe(DEFAULT_PROMPTS.advance);
    raw.prompts.system = V015_SYSTEM;
    raw.prompts.control = V015_CONTROL;
    raw.prompts.avoid = V015_AVOID;
    const upgradedV015 = parseStory(raw)!.prompts;
    expect(upgradedV015.system).toBe(DEFAULT_PROMPTS.system);
    expect(upgradedV015.control).toBe(DEFAULT_PROMPTS.control);
    expect(upgradedV015.avoid).toBe(DEFAULT_PROMPTS.avoid);
    raw.prompts.system = `${V015_SYSTEM}\nCustom line.`;
    raw.prompts.avoid = 'Custom anti-slop only.';
    const kept = parseStory(raw)!.prompts;
    expect(kept.system).toBe(raw.prompts.system);
    expect(kept.avoid).toBe('Custom anti-slop only.');
  });
});
