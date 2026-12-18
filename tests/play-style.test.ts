import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { describeCast, narrativePreferences } from '../src/core/prompts.ts';
import { loadSettings, parsePlay } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { DEFAULT_PLAY_STYLE, PLAY_PRESETS, authoringLanguageOptions, cleanLanguage, composerPlaceholder, parsePlayStyle, presetOf, styleOf } from '../src/core/playStyle.ts';
import { parseResponseLength } from '../src/core/defaults.ts';
import type { PlayStyle, Story } from '../src/core/types.ts';

const withStyle = (style: Partial<PlayStyle>): Story => {
  const s = createSampleStory();
  return { ...s, play: { ...s.play!, ...style } };
};

describe('play styles', () => {
  it('keeps the original default: second person, present tense, directed', () => {
    const s = createSampleStory();
    expect(styleOf(s.play!)).toEqual(DEFAULT_PLAY_STYLE);
    expect(presetOf(DEFAULT_PLAY_STYLE)?.id).toBe('director');
    expect(narrativePreferences(s)).toContain('Narrate in second person, present tense, addressing the protagonist as "you".');
  });

  it('tells the narrator the chosen tense and viewpoint', () => {
    expect(narrativePreferences(withStyle({ perspective: 'third', tense: 'past' }))).toContain('Narrate in third person, past tense. Refer to the protagonist by name');
    expect(narrativePreferences(withStyle({ perspective: 'first', tense: 'past' }))).toContain('Narrate in first person, past tense');
  });

  it('in "you write your character" mode forbids retelling or writing the protagonist', () => {
    const text = narrativePreferences(withStyle({ protagonistControl: 'own' }));
    expect(text).toContain('already part of the story exactly as written');
    expect(text).toContain('do not retell, quote, paraphrase or summarize it');
    expect(text).toContain('never write the protagonist\'s actions, dialogue, thoughts or feelings.');
    // The stable system prompt states the Continue exception without mutating messages[0] on Continue turns.
    expect(text).toContain('On an explicit Continue turn, you temporarily play the protagonist');
  });

  it('labels the player character to match the viewpoint', () => {
    expect(describeCast(withStyle({ perspective: 'second' }))).toMatch(/— the protagonist \("you"\)/);
    const third = describeCast(withStyle({ perspective: 'third' }));
    expect(third).toMatch(/— the protagonist, played by the user\n/);
    expect(third).not.toContain('("you")');
    expect(describeCast(withStyle({ perspective: 'first' }))).toContain('played by the user ("I")');
  });

  it('stores the new control mode and tense, and ignores unknown values', () => {
    const play = parsePlay({ protagonistControl: 'own', tense: 'past', perspective: 'third' });
    expect(styleOf(play)).toEqual({ perspective: 'third', tense: 'past', protagonistControl: 'own', responseLength: 'medium' });
    const old = parsePlay({ protagonistControl: 'bogus', tense: 'future' });
    expect(old.protagonistControl).toBe('directed');
    expect(old.tense).toBeUndefined();
    expect(styleOf(old).tense).toBe('present');
    expect(parsePlayStyle({ perspective: 'x', tense: 'past' })).toEqual({ ...DEFAULT_PLAY_STYLE, tense: 'past' });
  });

  it('saves the default play style in settings', () => {
    const style = PLAY_PRESETS.find((p) => p.id === 'roleplay')!.style;
    const store = { getItem: () => JSON.stringify({ playStyle: style }), setItem() {}, removeItem() {} };
    expect(loadSettings(store).playStyle).toEqual(style);
    const none = { getItem: () => JSON.stringify({}), setItem() {}, removeItem() {} };
    expect(loadSettings(none).playStyle).toBeUndefined();
  });

  it('every preset is distinct and recognised', () => {
    for (const p of PLAY_PRESETS) expect(presetOf(p.style)?.id).toBe(p.id);
    expect(new Set(PLAY_PRESETS.map((p) => JSON.stringify(p.style))).size).toBe(PLAY_PRESETS.length);
  });

  it('matches the composer hint to who writes the protagonist', () => {
    expect(composerPlaceholder('own')).toBe('Write your character’s part…');
    expect(composerPlaceholder('directed')).toContain('Direct the scene');
  });
});

describe('narration length', () => {
  it('reads presets, auto and typed ranges', () => {
    for (const ok of ['auto', 'short', 'medium', 'long'] as const) expect(parseResponseLength(ok)).toBe(ok);
    expect(['3-6', ' 2 – 8 ', '8-2', '4', '12-20'].map(parseResponseLength)).toEqual(['3-6', '2-8', '2-8', '4-4', '12-20']);
    for (const bad of ['', '0-3', '3-', '-3', '3-600', 'toString', 'a lot', 3, null]) expect(parseResponseLength(bad)).toBeNull();
  });
  it('survives saved settings, saved stories and packages, and an unknown value falls back', () => {
    for (const responseLength of ['auto', '2-8'] as const) {
      expect(parsePlayStyle({ responseLength }).responseLength).toBe(responseLength);
      expect(parsePlay({ responseLength }).responseLength).toBe(responseLength);
      expect(presetOf({ ...DEFAULT_PLAY_STYLE, responseLength })).toBeUndefined();
      const r = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title: 'T', premise: 'P', play: { responseLength } } }));
      expect(r.ok && r.stories[0]!.play!.responseLength).toBe(responseLength);
    }
    expect(parsePlay({ responseLength: 'huge' }).responseLength).toBe('medium');
    expect(parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title: 'T', premise: 'P', play: { responseLength: '0-3' } } })).ok).toBe(false);
  });
});

describe('play style on import', () => {
  const style: PlayStyle = { perspective: 'third', tense: 'past', protagonistControl: 'own', responseLength: 'long' };
  const pkg = (play?: Record<string, unknown>) => JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title: 'T', premise: 'P', ...(play ? { play } : {}) } });
  const first = (text: string, s?: PlayStyle) => {
    const r = parseStoryImport(text, undefined, undefined, s);
    if (!r.ok) throw new Error(r.errors.join('; '));
    return styleOf(r.stories[0]!.play!);
  };

  it('uses the player\'s style when the package leaves it out', () => {
    expect(first(pkg(), style)).toEqual(style);
  });

  it('keeps every field the package sets', () => {
    expect(first(pkg({ perspective: 'second', protagonistControl: 'directed' }), style)).toEqual({ perspective: 'second', tense: 'past', protagonistControl: 'directed', responseLength: 'long' });
  });

  it('accepts the new fields in packages', () => {
    expect(first(pkg({ protagonistControl: 'own', tense: 'past' }))).toMatchObject({ protagonistControl: 'own', tense: 'past' });
  });

  it('without a default style, behaves as before', () => {
    expect(first(pkg())).toEqual(DEFAULT_PLAY_STYLE);
  });
});

describe('story language', () => {
  it('offers English labels without replacing the language in an existing draft or library card', () => {
    expect(authoringLanguageOptions('Español').filter((l) => l.label === 'Spanish')).toEqual([{ value: 'Español', label: 'Spanish' }]);
    expect(authoringLanguageOptions('English')).toContainEqual({ value: 'Spanish', label: 'Spanish' });
    expect(authoringLanguageOptions('Spanish (Spain)')).toContainEqual({ value: 'Spanish (Spain)', label: 'Spanish (Spain)' });
  });

  it('asks for the chosen language in the cached system part, and says nothing when unset', () => {
    const s = withStyle({ language: 'Spanish (Spain)' });
    expect(narrativePreferences(s)).toContain('Story language: write all narration, dialogue, System notices and OOC answers in Spanish (Spain)');
    expect(narrativePreferences(createSampleStory())).not.toContain('Story language');
  });

  it('cleans what is typed and stores it with the story and the default style', () => {
    expect(cleanLanguage('  Spanish\n(Spain)\u0007 ')).toBe('Spanish (Spain)');
    expect(cleanLanguage('x'.repeat(80))).toHaveLength(60);
    expect(cleanLanguage(42)).toBe('');
    expect(parsePlay({ language: 'Japanese' }).language).toBe('Japanese');
    expect(parsePlay({ language: '   ' })).not.toHaveProperty('language');
    expect(parsePlayStyle({ language: 'French' }).language).toBe('French');
    expect(styleOf({ ...DEFAULT_PLAY_STYLE, language: 'German' })).toEqual({ ...DEFAULT_PLAY_STYLE, language: 'German' });
    // A preset is about how you play, not the language: it still matches.
    expect(presetOf({ ...DEFAULT_PLAY_STYLE, language: 'German' })?.id).toBe('director');
  });

  it('lets packages set it, or follows the player when they do not', () => {
    const pkg = (play?: Record<string, unknown>) => JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title: 'T', premise: 'P', ...(play ? { play } : {}) } });
    const lang = (text: string, s?: PlayStyle) => {
      const r = parseStoryImport(text, undefined, undefined, s);
      if (!r.ok) throw new Error(r.errors.join('; '));
      return r.stories[0]!.play!.language;
    };
    expect(lang(pkg({ language: 'Italian' }), { ...DEFAULT_PLAY_STYLE, language: 'Spanish (Spain)' })).toBe('Italian');
    expect(lang(pkg(), { ...DEFAULT_PLAY_STYLE, language: 'Spanish (Spain)' })).toBe('Spanish (Spain)');
    expect(lang(pkg())).toBeUndefined();
  });
});
