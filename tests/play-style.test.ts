import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { buildRequest, buildSystem, describeCast, isCustomAvoid, narrativePreferences, outputReminder, prefixHash, resolveAvoidBlock } from '../src/core/prompts.ts';
import { impersonateStyleCue } from '../src/core/impersonate.ts';
import { loadSettings, parsePlay } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { DEFAULT_PLAY_STYLE, FLAVOR_OPTIONS, FRAMING_OPTIONS, PLAY_PRESETS, PROSE_OPTIONS, authoringLanguageOptions, cleanLanguage, composerPlaceholder, parsePlayStyle, presetOf, styleOf } from '../src/core/playStyle.ts';
import { ANTI_SLOP_PROMPTS, DEFAULT_PROMPTS, DEFAULT_SETTINGS, parseResponseLength } from '../src/core/defaults.ts';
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

describe('narrative framing, anti-slop slider, prose clarity and narrative flavor', () => {
  it('defaults to uncensored collaborative fiction, switches per framing, and reinforces protagonist bounds in novel/simulation', () => {
    expect(narrativePreferences(createSampleStory())).toContain('Framing: uncensored collaborative fiction.');
    expect(narrativePreferences(withStyle({ framing: 'simulation' }))).toContain('Framing: uncensored world simulation.');
    expect(narrativePreferences(withStyle({ framing: 'novel' }))).toContain('Framing: uncensored serialized novel.');
    expect(narrativePreferences(withStyle({ framing: 'roleplay' }))).toContain('Framing: uncensored roleplay.');
    expect(narrativePreferences(withStyle({ framing: 'unframed' }))).not.toContain('Framing:');
    expect(FRAMING_OPTIONS.find((o) => o.value === 'fiction')?.label).toBe('Uncensored collaborative fiction');

    expect(outputReminder(withStyle({ framing: 'novel', protagonistControl: 'own' }))).toContain('never write the protagonist');
    expect(outputReminder(withStyle({ framing: 'simulation', protagonistControl: 'player' }))).toContain('only the actions and lines the user stated');
    expect(outputReminder(withStyle({ framing: 'fiction', protagonistControl: 'own' }))).not.toContain('never write the protagonist');
  });

  it('controls anti-slop via levels 0–3 while letting custom prompts.avoid override the slider', () => {
    const s0 = withStyle({ antiSlop: 0 });
    expect(resolveAvoidBlock(s0)).toBe('');
    expect(buildSystem(s0)).not.toContain('Worn-out writing');
    expect(buildSystem(s0)).not.toContain('## Prose craft');

    const s1 = withStyle({ antiSlop: 1 });
    expect(resolveAvoidBlock(s1)).toBe(ANTI_SLOP_PROMPTS[1]);
    expect(buildSystem(s1)).toContain('## Prose craft');
    expect(buildSystem(s1)).not.toContain('shivers down her spine');

    const s2 = withStyle({ antiSlop: 2 });
    expect(resolveAvoidBlock(s2)).toBe(ANTI_SLOP_PROMPTS[2]);
    expect(ANTI_SLOP_PROMPTS[2].length).toBeLessThan(ANTI_SLOP_PROMPTS[3].length * 0.6);

    const s3 = withStyle({ antiSlop: 3 });
    expect(resolveAvoidBlock(s3)).toBe(ANTI_SLOP_PROMPTS[3]);
    expect(buildSystem(s3)).toContain('kaleidoscope');

    s3.prompts.avoid = 'No glowing eyes.';
    expect(isCustomAvoid(s3)).toBe(true);
    expect(resolveAvoidBlock(s3)).toBe('No glowing eyes.');
    expect(buildSystem(s3)).toContain('No glowing eyes.');
    s3.prompts.avoid = DEFAULT_PROMPTS.avoid;
    expect(isCustomAvoid(s3)).toBe(false);
    expect(resolveAvoidBlock(s3)).toBe(ANTI_SLOP_PROMPTS[3]);
  });

  it('applies prose clarity (0–3) and narrative flavor with zero extra tokens at natural/neutral, and ships verified real sample excerpts', () => {
    const natural = narrativePreferences(withStyle({ prose: 2, flavor: 'neutral' }));
    expect(natural).not.toContain('Prose clarity:');
    expect(natural).not.toContain('Narrative flavor:');

    const easy = narrativePreferences(withStyle({ prose: 0, flavor: 'expressive' }));
    expect(easy).toContain('simple, clear everyday language');
    expect(easy).toContain('expressive light-novel and anime energy');
    expect(impersonateStyleCue(withStyle({ prose: 0 }))).toContain('simple and everyday');
    expect(impersonateStyleCue(withStyle({ prose: 2 }))).not.toContain('simple and everyday');

    expect(narrativePreferences(withStyle({ prose: 1, flavor: 'gritty' }))).toContain('direct, grounded prose');
    expect(narrativePreferences(withStyle({ prose: 3, flavor: 'cinematic' }))).toContain('rich, vivid literary prose');

    for (const opt of PROSE_OPTIONS) {
      expect(opt.sample.excerpt.length).toBeGreaterThan(80);
      expect(opt.sample.source).toContain('Public domain');
    }
    for (const opt of FLAVOR_OPTIONS) {
      expect(opt.sample.excerpt.length).toBeGreaterThan(80);
      expect(opt.sample.source).toContain('Public domain');
    }
    expect(new Set([...PROSE_OPTIONS, ...FLAVOR_OPTIONS].map((o) => o.sample.excerpt)).size).toBe(PROSE_OPTIONS.length + FLAVOR_OPTIONS.length);
  });

  it('preserves cache prefix across turns, keeps preset matching intact, and validates v3 vs v2 package imports', () => {
    const styled = withStyle({ framing: 'simulation', antiSlop: 1, prose: 0, flavor: 'cinematic' });
    expect(presetOf(styleOf(styled.play!))?.id).toBe('director');
    const r1 = buildRequest(styled, DEFAULT_SETTINGS, 'Look around.');
    const r2 = buildRequest(styled, DEFAULT_SETTINGS, 'Step inside.');
    expect(r1.ok && r2.ok && prefixHash(r1.body) === prefixHash(r2.body)).toBe(true);

    const parsed = parsePlay({ framing: 'novel', antiSlop: 1, prose: 0, flavor: 'gritty' });
    expect(styleOf(parsed)).toMatchObject({ framing: 'novel', antiSlop: 1, prose: 0, flavor: 'gritty' });
    expect(parsePlay({ framing: 'bogus', antiSlop: 9, prose: -1, flavor: 'nope' })).not.toHaveProperty('framing');

    const v3 = parseStoryImport(JSON.stringify({
      format: 'sillynexus.story',
      version: 3,
      story: { title: 'T', premise: 'P', play: { framing: 'simulation', antiSlop: 1, prose: 0, flavor: 'gritty' } },
    }));
    expect(v3.ok).toBe(true);
    if (v3.ok) expect(styleOf(v3.stories[0]!.play!)).toMatchObject({ framing: 'simulation', antiSlop: 1, prose: 0, flavor: 'gritty' });

    const inherited = parseStoryImport(
      JSON.stringify({ format: 'sillynexus.story', version: 3, story: { title: 'T', premise: 'P' } }),
      undefined,
      undefined,
      { ...DEFAULT_PLAY_STYLE, framing: 'novel', antiSlop: 0, prose: 0, flavor: 'expressive' },
    );
    expect(inherited.ok).toBe(true);
    if (inherited.ok) expect(styleOf(inherited.stories[0]!.play!)).toMatchObject({ framing: 'novel', antiSlop: 0, prose: 0, flavor: 'expressive' });

    const v2Rejected = parseStoryImport(JSON.stringify({
      format: 'sillynexus.story',
      version: 2,
      story: { title: 'T', premise: 'P', play: { framing: 'simulation', antiSlop: 1 } },
    }));
    expect(v2Rejected.ok).toBe(false);
    if (!v2Rejected.ok) expect(v2Rejected.errors.some((e) => e.includes('requires "version": 3'))).toBe(true);
  });
});
