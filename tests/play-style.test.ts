import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { buildRequest, buildSystem, describeCast, isCustomAvoid, narrativePreferences, outputReminder, prefixHash, resolveAvoidBlock } from '../src/core/prompts.ts';
import { buildImpersonateRequest, impersonateStyleCue } from '../src/core/impersonate.ts';
import { buildMemoryText, hasMemoryContent } from '../src/core/chapters.ts';
import { formatFateCue, pickPlotNudge, rollFate } from '../src/core/fate.ts';
import { isNotesOnlyReply, narratorNotes, narratorPlan, repairReplyMarkup, visibleNarration } from '../src/core/notes.ts';
import { loadSettings, parsePlay, parseStory } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { DEFAULT_PLAY_STYLE, FLAVOR_OPTIONS, FRAMING_OPTIONS, PLAY_PRESETS, PROSE_OPTIONS, authoringLanguageOptions, cleanLanguage, composerPlaceholder, defaultStylePrompt, parsePlayStyle, presetOf, resolveStylePrompt, styleOf, withStylePromptOverride } from '../src/core/playStyle.ts';
import { ANTI_SLOP_PROMPTS, COMPACT_SYSTEM_PROMPT, DEFAULT_PROMPTS, DEFAULT_SETTINGS, V016_SUMMARY, V016_SUMMARY_DETAILED, V022_SUMMARY_EXTRAS, parseResponseLength } from '../src/core/defaults.ts';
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

describe('preset-inspired upgrades (Packages A, B & C)', () => {
  it('applies world friction, earned romance, tonal stability, profiles as floor, concise reasoning, non-English idiom fidelity, minimal reminder and compact core', () => {
    const base = createSampleStory();
    expect(narrativePreferences(base)).not.toContain('World friction:');
    expect(narrativePreferences(base)).not.toContain('Tonal stability:');

    const s = withStyle({
      friction: 2,
      earnedRomance: true,
      tonalStability: 'lighthearted',
      profilesAsFloor: true,
      conciseReasoning: true,
      minimalReminder: true,
      compactCore: true,
      language: 'Spanish (Spain)',
    });
    const prefs = narrativePreferences(s);
    expect(prefs).toContain('World friction: high.');
    expect(prefs).toContain('romance and attraction are earned gradually');
    expect(prefs).toContain('without forcing dark twists, trauma-dumping or melodrama');
    expect(prefs).toContain('starting floor, not a ceiling');
    expect(prefs).toContain('never draft, rehearse or rewrite prose inside reasoning');
    expect(prefs).toContain('Use native idioms, cadence, and dialogue punctuation for Spanish (Spain)');
    expect(narrativePreferences(withStyle({ language: 'English' }))).not.toContain('Use native idioms');

    expect(outputReminder(s)).toBe('3–5 short prose paragraphs max.');
    const compactSys = buildSystem(s);
    expect(compactSys).toContain(COMPACT_SYSTEM_PROMPT);
    expect(compactSys.length).toBeLessThan(buildSystem(base).length - 2000);
    s.prompts.system = 'Custom system core.';
    expect(buildSystem(s)).toContain('Custom system core.');
    expect(buildSystem(s)).not.toContain(COMPACT_SYSTEM_PROMPT);
  });

  it('sends top_p and min_p only when configured and omits min_p on strict api.openai.com', () => {
    const s = createSampleStory();
    s.play = { ...s.play!, topP: '0.92', minP: '0.05' };
    const nano = buildRequest(s, DEFAULT_SETTINGS, 'Step inside.');
    expect(nano.ok && nano.body.top_p).toBe(0.92);
    expect(nano.ok && nano.body.min_p).toBe(0.05);

    const openai = buildRequest(s, { ...DEFAULT_SETTINGS, preset: 'custom', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1', reasoning: undefined, provider: undefined }, 'Step inside.');
    expect(openai.ok && openai.body.top_p).toBe(0.92);
    expect(openai.ok && 'min_p' in openai.body).toBe(false);
  });

  it('supports pre-prose <plan> blocks, self-repairing markup, core memories and upgraded chapter summary prompts', () => {
    const s = createSampleStory();
    s.play = { ...s.play!, notes: true, notesMode: 'plan', menus: { enabled: true } };
    const sys = buildSystem(s);
    expect(sys).toContain('## Pre-prose scene plan');
    expect(sys).toContain('Menus (none, or which enabled card is justified)');
    expect(sys).not.toContain('Sheets (confirmed state changes');

    const raw = '<plan>\n- Intent: press the warden.\n</plan>\n\nThe lantern flickers.\n\n<notes>\nNow: midnight.\n</notes>';
    expect(visibleNarration(raw)).toBe('The lantern flickers.');
    expect(narratorPlan(raw)).toContain('Intent: press the warden.');
    expect(narratorNotes(raw)).toBe('Now: midnight.');
    expect(isNotesOnlyReply('<plan>Only a plan</plan>')).toBe(true);

    expect(repairReplyMarkup('<notes><notes>\nNow: dusk')).toBe('<notes>\nNow: dusk\n</notes>');
    expect(repairReplyMarkup('<t>Compact notice\n<notes>Now: dusk</notes>')).toBe('<t>Compact notice</t>\n<notes>Now: dusk</notes>');
    expect(repairReplyMarkup('Plain prose stays untouched.')).toBe('Plain prose stays untouched.');
    // An unclosed plan ends where the prose starts, not after the private notes.
    const open = repairReplyMarkup('<plan>\n- Intent: wait\n- Pacing: quiet\n\nRain falls.\n\nShe waits.\n<notes>Secret.</notes>');
    expect(visibleNarration(open)).toBe('Rain falls.\n\nShe waits.');
    expect(narratorPlan(open)).toContain('Pacing: quiet');

    const memStory = { ...createSampleStory(), coreMemories: ['Swore never to reveal Mara’s true name.'] };
    expect(hasMemoryContent(memStory)).toBe(true);
    expect(buildMemoryText(memStory)).toContain('### Core memories\n- Swore never to reveal Mara’s true name.');

    const legacy = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, any>;
    legacy.prompts.summary = V016_SUMMARY;
    legacy.prompts.summaryDetailed = V016_SUMMARY_DETAILED;
    legacy.prompts.summaryExtras = V022_SUMMARY_EXTRAS;
    const migrated = parseStory(legacy)!;
    expect(migrated.prompts.summary).toBe(DEFAULT_PROMPTS.summary);
    expect(migrated.prompts.summaryDetailed).toBe(DEFAULT_PROMPTS.summaryDetailed);
    expect(V022_SUMMARY_EXTRAS).toContain('Up to {{maxLore}} places');
    expect(migrated.prompts.summaryExtras).toBe(DEFAULT_PROMPTS.summaryExtras);
    expect(DEFAULT_PROMPTS.summary).toContain('who knows which secrets');
  });

  it('runs local RNG Fate Rolls without breaking prompt cache, picks plot nudges, builds Scene Pivots and round-trips v3 imports', () => {
    expect(rollFate(() => 0).tier).toBe('critical_fail');
    expect(rollFate(() => 0.2).tier).toBe('fail');
    expect(rollFate(() => 0.5).tier).toBe('mixed');
    expect(rollFate(() => 0.8).tier).toBe('success');
    expect(rollFate(() => 0.99).tier).toBe('critical_success');

    const s = createSampleStory();
    const fate = rollFate(() => 0.2);
    const plain = buildRequest(s, DEFAULT_SETTINGS, 'Pick the lock.');
    const rolled = buildRequest(s, DEFAULT_SETTINGS, 'Pick the lock.', { fate });
    expect(plain.ok && rolled.ok && prefixHash(plain.body) === prefixHash(rolled.body)).toBe(true);
    if (rolled.ok) expect(rolled.body.messages.at(-1)!.content).toContain(formatFateCue(fate));

    const n1 = pickPlotNudge(undefined, () => 0);
    const n2 = pickPlotNudge(n1, () => 0);
    expect(n2).not.toBe(n1);

    s.turns = [{ id: 't1', kind: 'opening', input: '', narration: 'Rain hammers the quay.', createdAt: 1, source: 'author', model: null, usage: null, toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null }];
    s.threads = [{ id: 'th1', num: 1, text: 'The ferryman owes a debt.', status: 'open', createdAt: 1 }];
    const pivots = buildImpersonateRequest(s, DEFAULT_SETTINGS, 'pivots');
    expect(pivots.ok).toBe(true);
    if (pivots.ok) {
      expect(pivots.body.messages[0]!.content).toContain('The ferryman owes a debt.');
      expect(pivots.body.messages.at(-1)!.content).toContain('bracketed scene directions');
      expect(pivots.body.messages[0]!.content).not.toContain('player message');
    }

    const v3 = parseStoryImport(JSON.stringify({
      format: 'sillynexus.story',
      version: 3,
      story: {
        title: 'T',
        premise: 'P',
        coreMemories: ['Never trust the harbormaster.'],
        play: {
          friction: 3,
          earnedRomance: true,
          tonalStability: 'steady',
          profilesAsFloor: true,
          conciseReasoning: true,
          minimalReminder: true,
          compactCore: true,
          notesMode: 'plan',
          fateRoll: true,
          topP: '0.9',
          minP: '0.05',
        },
      },
    }));
    expect(v3.ok).toBe(true);
    if (v3.ok) {
      expect(v3.stories[0]!.coreMemories).toEqual(['Never trust the harbormaster.']);
      expect(v3.stories[0]!.play).toMatchObject({
        friction: 3,
        earnedRomance: true,
        tonalStability: 'steady',
        profilesAsFloor: true,
        conciseReasoning: true,
        minimalReminder: true,
        compactCore: true,
        notesMode: 'plan',
        fateRoll: true,
        topP: '0.9',
        minP: '0.05',
      });
    }
  });

  it('supports per-option editable stylePrompts overrides with clean isolation and reset to default', () => {
    const edited = withStylePromptOverride(undefined, 'prose:0', 'Use short sentences under 15 words.');
    expect(edited).toEqual({ 'prose:0': 'Use short sentences under 15 words.' });
    // Editing prose:0 affects prose level 0 without leaking into prose level 3.
    const s0 = withStyle({ prose: 0, stylePrompts: edited });
    expect(narrativePreferences(s0)).toContain('Use short sentences under 15 words.');
    const s3 = withStyle({ prose: 3, stylePrompts: edited });
    expect(narrativePreferences(s3)).not.toContain('Use short sentences under 15 words.');
    expect(narrativePreferences(s3)).toContain('rich, vivid literary prose');

    // Editing antiSlop:1 and compactCore flows directly into buildSystem, and resetting clears the map to undefined.
    const custom = withStyle({
      antiSlop: 1,
      compactCore: true,
      minimalReminder: true,
      stylePrompts: { 'antiSlop:1': 'Custom light craft rule.', compactCore: 'My compact core.', minimalReminder: 'Max {{paragraphMax}} paras.' },
    });
    expect(resolveAvoidBlock(custom)).toBe('Custom light craft rule.');
    expect(buildSystem(custom)).toContain('My compact core.');
    expect(outputReminder(custom)).toBe('Max 5 paras.');
    expect(withStylePromptOverride(edited, 'prose:0', defaultStylePrompt('prose:0'))).toBeUndefined();
    expect(resolveStylePrompt(parsePlay({ stylePrompts: { 'friction:2': 'Extra tough NPCs.', __proto__: 'bad' } }), 'friction:2')).toBe('Extra tough NPCs.');

    const v3Override = parseStoryImport(JSON.stringify({
      format: 'sillynexus.story',
      version: 3,
      story: { title: 'T', premise: 'P', play: { prose: 0, stylePrompts: { 'prose:0': 'Simple B1 English only.' } } },
    }));
    expect(v3Override.ok).toBe(true);
    if (v3Override.ok) expect(v3Override.stories[0]!.play!.stylePrompts).toEqual({ 'prose:0': 'Simple B1 English only.' });
  });
});
