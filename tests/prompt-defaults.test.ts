import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { buildSystem } from '../src/core/prompts.ts';
import { parseStory } from '../src/core/storage.ts';
import { DEFAULT_PROMPTS, SN060_CONTROL, SN060_REMINDER, SN060_STORYTELLER } from '../src/core/defaults.ts';
import type { PlaySettings } from '../src/core/types.ts';

const system = (control: PlaySettings['protagonistControl'], autonomous = false) => {
  const s = createSampleStory();
  s.play = { ...s.play!, protagonistControl: control };
  return buildSystem(s, autonomous);
};

describe('default prompts (0.4.0)', () => {
  it('states exactly one protagonist rule and says it wins over the general writing modes', () => {
    for (const c of ['directed', 'own', 'player', 'free'] as const) {
      const text = system(c);
      expect(text.match(/Protagonist control:/g), c).toHaveLength(1);
      expect(text).toContain('these win: they replace the writing-mode rules about the user\'s character');
      // The retired wording told the narrator it had no control while asking it to write the protagonist.
      expect(text).not.toMatch(/excludes you/);
    }
    expect(system('own', true)).toContain('Protagonist control: you also play the protagonist.');
  });

  it('keeps pacing inside the current moment, tone adaptive and content unfiltered for adults', () => {
    const text = system('directed');
    expect(text).toContain('one turn is one beat');
    expect(text).toContain('Change scene or skip time only when the user directs it');
    expect(text).toContain('do not make characters cynical, edgy or quippy by default');
    expect(text).toContain('Nothing is off-limits, with one exception: sexual content involves adults only.');
    expect(text).toContain('without softening, warnings, moralizing, fading to black or skipping ahead');
    expect(text).toContain('Do not reuse lines, catchphrases, gestures, descriptions or sentence shapes from earlier replies');
  });

  it('upgrades untouched 0.3 prompts and keeps edited ones', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    raw.prompts = { ...raw.prompts, narrator: SN060_STORYTELLER, control: SN060_CONTROL, reminder: SN060_REMINDER };
    const upgraded = parseStory(raw)!.prompts;
    expect([upgraded.narrator, upgraded.control, upgraded.reminder]).toEqual([DEFAULT_PROMPTS.narrator, DEFAULT_PROMPTS.control, DEFAULT_PROMPTS.reminder]);
    raw.prompts.control = `${SN060_CONTROL}\nMy own rule.`;
    expect(parseStory(raw)!.prompts.control).toBe(raw.prompts.control);
  });
});
