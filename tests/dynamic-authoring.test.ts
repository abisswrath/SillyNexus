import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { collectImagePaths, parseStoryImport } from '../src/core/storyImport.ts';
import { DEFAULT_PROMPTS, PICKER_OUTPUT_LIMITS } from '../src/core/defaults.ts';
import { resolveStoryPacks } from '../src/core/packs.ts';
import { EXPANSION_PACK_IDS } from '../src/core/types.ts';
import type { Story } from '../src/core/types.ts';

const dir = new URL('../public/story-authoring/', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('story.schema.json', dir), 'utf8'));
const exampleText = readFileSync(new URL('example.story.json', dir), 'utf8');
const guide = readFileSync(new URL('SKILL.md', dir), 'utf8');
const minimal = { title: 'T', premise: 'P' };

const doc = (story: Record<string, unknown>, version = 3) => JSON.stringify({ format: 'sillynexus.story', version, story });
function imported(text: string): { story: Story; warnings: string[] } {
  const found = collectImagePaths(JSON.parse(text));
  const r = parseStoryImport(text, new Map(found.map((f, i) => [f.path, i.toString(16).padStart(32, '0')] as [string, string])));
  if (!r.ok) throw new Error(r.errors.join('; '));
  return { story: r.stories[0]!, warnings: r.warnings };
}
const rejected = (text: string): string => {
  const r = parseStoryImport(text);
  expect(r.ok, 'expected the import to be refused').toBe(false);
  return r.ok ? '' : r.errors.join('\n');
};

describe('SN-DC3 schema', () => {
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

  it('supports versions 2 and 3 and accepts the example', () => {
    expect(schema.properties.version.enum).toEqual([2, 3]);
    expect(validate(JSON.parse(exampleText)), JSON.stringify(validate.errors)).toBe(true);
    expect(JSON.parse(exampleText).version).toBe(3);
  });

  it('mirrors the parser limits', () => {
    const d = schema.definitions;
    expect(d.dynamicCast.properties.keepTurns).toMatchObject({ minimum: 0, maximum: 20 });
    expect(d.dynamicCast.properties.maxPrepare).toMatchObject({ minimum: 0, maximum: 5 });
    expect(d.dynamicCast.properties.budgetTokens).toMatchObject({ minimum: 0, maximum: 64000 });
    expect(d.story.properties.localRules.maxItems).toBe(32);
    expect(d.localRule.properties.name.maxLength).toBe(100);
    expect(d.localRule.properties.text.maxLength).toBe(4000);
    expect(d.castContext.properties.summary.maxLength).toBe(600);
    expect(d.castContext.properties.aliases).toMatchObject({ maxItems: 20 });
    expect(d.castContext.properties.fields.maxItems).toBe(32);
    expect(d.profileField.properties.label.maxLength).toBe(80);
    expect(d.profileField.properties.text.maxLength).toBe(20000);
    expect(d.triggerWords).toMatchObject({ maxItems: 32, items: { maxLength: 120 } });
    expect(d.recordOptions.properties.context.properties.rules.maxItems).toBe(64);
    expect(d.recordRule.properties.section.maxLength).toBe(120);
    expect(Object.keys(d.packs.properties)).toEqual([...EXPANSION_PACK_IDS]);
    expect(d.play.properties.media.properties.maxOutputTokens.enum).toEqual([...PICKER_OUTPUT_LIMITS]);
  });

  it('documents every new field in the guide', () => {
    for (const name of ['packs', 'dynamicCast', 'narratorGuide', 'localRules', 'writing', 'sheetOptions', 'continueControl', 'maxOutputTokens', 'Prepare:']) {
      expect(guide).toContain(name);
    }
    for (const id of EXPANSION_PACK_IDS) expect(guide).toContain(id);
  });
});

describe('SN-DC3 defaults and compatibility', () => {
  it('a version 3 story has Dynamic Cast and the narrator guide on unless it opts out', () => {
    const { story } = imported(doc(minimal));
    expect(story.packs).toEqual({ dynamicCast: true });
    expect(story.narratorGuide).toBe(true);
    const out = imported(doc({ ...minimal, packs: { dynamicCast: false }, narratorGuide: false })).story;
    expect(out.packs).toEqual({ dynamicCast: false });
    expect(out.narratorGuide).toBe(false);
  });

  it('versions 1 and 2 keep their previous behaviour', () => {
    const v2 = imported(doc(minimal, 2)).story;
    expect(v2.packs).toBeUndefined();
    expect(v2.narratorGuide).toBeUndefined();
    expect(v2.dynamicCast).toBeUndefined();
    expect(resolveStoryPacks(v2).dynamicCast).toBe(false);
    expect(imported(doc(minimal, 1)).story.packs).toBeUndefined();
  });

  it('refuses version 2 documents that use version 3 fields, and unknown versions', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['story.packs', { packs: { codex: true } }],
      ['story.dynamicCast', { dynamicCast: {} }],
      ['story.narratorGuide', { narratorGuide: true }],
      ['story.localRules', { localRules: [{ name: 'a', text: 'b' }] }],
      ['story.writing', { writing: { system: { mode: 'append', text: 'x' } } }],
      ['story.cast.0.context', { cast: [{ name: 'A', context: { mode: 'auto' } }] }],
      ['story.cast.0.sheetOptions', { cast: [{ name: 'A', sheet: 'Notes:\nx', sheetOptions: { send: 'never' } }] }],
      ['story.codex.0.spoiler', { codex: [{ title: 'X', spoiler: true }] }],
      ['story.codex.0.category', { codex: [{ title: 'X', category: 'achievement' }] }],
      ['story.play.continueControl', { play: { continueControl: 'world' } }],
      ['story.play.media.maxOutputTokens', { play: { media: { maxOutputTokens: 2048 } } }],
      ['story.play.sheets.model', { play: { sheets: { model: 'm' } } }],
      ['story.memory.maxTokens', { memory: { maxTokens: '2000' } }],
    ];
    for (const [at, extra] of cases) expect(rejected(doc({ ...minimal, ...extra }, 2)), at).toContain(`${at}: requires "version": 3`);
    expect(rejected(JSON.stringify({ format: 'sillynexus.story', version: 4, story: minimal }))).toContain('1, 2 or 3');
  });

  it('keeps version 2 prompt overrides in a version 3 story', () => {
    const { story } = imported(doc({ ...minimal, prompts: { system: 'Mine', narrator: 'Also mine', turn: 'Act: {{input}}' } }));
    expect(story.prompts.system).toBe('Mine');
    expect(story.prompts.narrator).toBe('Also mine');
    expect(story.prompts.turn).toBe('Act: {{input}}');
  });

  it('imports the example with every authored setting and no warnings', () => {
    const { story, warnings } = imported(exampleText);
    expect(warnings).toEqual([]);
    expect(story.packs).toEqual(JSON.parse(exampleText).story.packs);
    expect(story.dynamicCast).toMatchObject({ budgetTokens: 1200, keepTurns: 3, maxPrepare: 2, delivery: 'history' });
    expect(story.localRules).toHaveLength(2);
    expect(story.sheets?.list.map((s) => s.name)).toEqual(['Wren', 'Captain Odalys']);
    expect(story.sheets?.list.every((s) => s.castId && story.cast.some((c) => c.id === s.castId))).toBe(true);
    expect(story.play?.continueControl).toBe('protagonist');
    expect(story.play?.media?.maxOutputTokens).toBe(4096);
    expect(story.codex.find((e) => e.title === 'The Lantern Keeper')).toMatchObject({ spoiler: true, revealed: false });
    expect(story.memory?.maxTokens).toBe('4096');
  });
});

describe('SN-DC3 packs', () => {
  it('applies every pack through its own setting without deleting stored data', () => {
    const off = Object.fromEntries(EXPANSION_PACK_IDS.map((id) => [id, false]));
    const { story } = imported(doc({
      ...minimal,
      packs: off,
      play: { menus: { enabled: true, off: ['loot'] }, media: { enabled: true, model: 'm' }, notes: true, sheets: { enabled: true, every: 4 } },
      cast: [{ name: 'A', isPlayer: true, sheet: 'Notes:\nkept' }],
    }));
    expect(story.packs).toEqual(off);
    expect(resolveStoryPacks(story)).toEqual(off);
    expect(story.play?.menus).toMatchObject({ enabled: false, off: ['loot'] });
    expect(story.play?.media).toMatchObject({ enabled: false, model: 'm' });
    expect(story.play?.notes).toBe(false);
    expect(story.sheets?.settings).toMatchObject({ enabled: false, every: 4 });
    expect(story.sheets?.list[0]?.text).toBe('Notes:\nkept');
    expect(story.memory?.auto).toBe(false);
  });

  it('turns packs on and keeps unspecified packs derived from the story', () => {
    const { story } = imported(doc({ ...minimal, packs: { theatre: true, sheets: true, functions: true } }));
    expect(story.packs).toEqual({ dynamicCast: true, theatre: true, sheets: true, functions: true });
    expect(story.play?.media?.enabled).toBe(true);
    expect(story.sheets?.settings.enabled).toBe(true);
    expect(resolveStoryPacks(story)).toMatchObject({ theatre: true, sheets: true, functions: true, menus: true, notes: true, memory: true });
  });

  it('keeps an authored manual memory schedule when the memory pack is on', () => {
    const { story } = imported(doc({ ...minimal, packs: { memory: true }, memory: { auto: false, chapterTurns: 30 } }));
    expect(story.memory).toMatchObject({ auto: false, chapterTurns: 30 });
    expect(story.packs?.memory).toBe(true);
    expect(imported(doc({ ...minimal, memory: { auto: false } })).story.memory?.auto).toBe(false);
  });

  it('warns when a pack contradicts the setting it controls, and uses the pack', () => {
    const { story, warnings } = imported(doc({ ...minimal, packs: { menus: false }, play: { menus: { enabled: true } } }));
    expect(story.play?.menus?.enabled).toBe(false);
    expect(warnings.join('\n')).toMatch(/story\.packs\.menus conflicts with story\.play\.menus\.enabled/);
  });

  it('rejects unknown packs and non-boolean values', () => {
    expect(rejected(doc({ ...minimal, packs: { apiKey: true } }))).toMatch(/unsupported field "apiKey"/);
    expect(rejected(doc({ ...minimal, packs: { codex: 'yes' } }))).toMatch(/packs\.codex: must be of type boolean/);
  });
});

describe('SN-DC3 Dynamic Cast and character context', () => {
  const context = {
    summary: 'Short',
    mode: 'auto',
    manualActive: false,
    preload: true,
    delivery: 'temporary',
    keepTurns: 5,
    aliases: ['Cap'],
    keywords: ['harbor'],
    negativeKeywords: ['statue'],
    rules: { role: { mode: 'always' }, notes: { mode: 'manual', enabled: true } },
    fields: [{ label: 'Secret', text: 'Hidden', mode: 'keyword', keywords: ['key'] }],
  };

  it('keeps settings, context, rules and fields exactly as authored', () => {
    const settings = { matchNames: false, reinject: false, prepare: false, keepTurns: 0, maxPrepare: 5, budgetTokens: 64000, delivery: 'temporary' };
    const { story } = imported(doc({ ...minimal, dynamicCast: settings, cast: [{ name: 'A', isPlayer: true, context }] }));
    expect(story.dynamicCast).toEqual(settings);
    expect(story.cast[0]!.context).toEqual(context);
  });

  it('stores only what was authored, so the app defaults apply', () => {
    const { story } = imported(doc({ ...minimal, dynamicCast: { keepTurns: 2 } }));
    expect(story.dynamicCast).toEqual({ keepTurns: 2 });
  });

  it('keeps context, settings and local rules inert but saved when the pack is off, with a warning', () => {
    const { story, warnings } = imported(doc({ ...minimal, packs: { dynamicCast: false }, dynamicCast: { keepTurns: 1 }, cast: [{ name: 'A', isPlayer: true, context }] }));
    expect(story.cast[0]!.context?.fields).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/dynamicCast is false/);
  });

  it('warns that Prepare needs the narrator notes', () => {
    expect(imported(doc({ ...minimal, packs: { notes: false } })).warnings.join('\n')).toMatch(/prepare needs the narrator notes/);
    expect(imported(doc({ ...minimal, packs: { notes: false }, dynamicCast: { maxPrepare: 0 } })).warnings).toEqual([]);
    expect(imported(doc(minimal)).warnings.join('\n')).not.toMatch(/prepare/);
  });

  it('rejects out-of-range, malformed and duplicate values instead of truncating', () => {
    const at = (c: Record<string, unknown>) => doc({ ...minimal, cast: [{ name: 'A', context: c }] });
    for (const bad of [
      { keepTurns: 21 }, { keepTurns: -1 }, { keepTurns: 1.5 }, { summary: 'x'.repeat(601) }, { mode: 'sometimes' },
      { aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) }, { aliases: ['x'.repeat(81)] },
      { keywords: Array.from({ length: 33 }, (_, i) => `k${i}`) }, { keywords: ['x'.repeat(121)] }, { keywords: [' '] },
      { rules: { role: {} } }, { rules: { role: { mode: 'sometimes' } } }, { rules: { mood: { mode: 'always' } } },
      { fields: Array.from({ length: 33 }, (_, i) => ({ label: `L${i}`, text: 't', mode: 'always' })) },
      { fields: [{ label: 'x'.repeat(81), text: 't', mode: 'always' }] },
      { fields: [{ label: 'L', text: 'x'.repeat(20001), mode: 'always' }] },
      { fields: [{ label: 'L', text: 't' }] },
      { endpoint: 'https://x' },
    ]) rejected(at(bad));
    expect(rejected(at({ fields: [{ label: 'Dup', text: 'a', mode: 'always' }, { label: ' dup ', text: 'b', mode: 'never' }] }))).toMatch(/context\.fields: duplicate labels/);
    for (const bad of [{ keepTurns: 21 }, { maxPrepare: 6 }, { budgetTokens: 64001 }, { delivery: 'later' }, { matchNames: 'yes' }, { apiKey: 'x' }]) {
      rejected(doc({ ...minimal, dynamicCast: bad }));
    }
  });
});

describe('SN-DC3 local rules', () => {
  it('keeps names, text and triggers, and warns while the Functions pack is off', () => {
    const rules = [{ name: 'Fog', text: 'Fog hides things.' }, { name: 'Gate', text: 'Closed at night.', keywords: ['gate'], negativeKeywords: ['open'] }];
    const off = imported(doc({ ...minimal, localRules: rules }));
    expect(off.story.localRules).toEqual(rules);
    expect(off.warnings.join('\n')).toMatch(/localRules are saved but sent only while the Functions pack is on/);
    const on = imported(doc({ ...minimal, localRules: rules, packs: { functions: true } }));
    expect(on.warnings).toEqual([]);
    expect(on.story.mechanics).toBeUndefined();
  });

  it('rejects over-limit, blank, duplicate and executable-looking input', () => {
    const rules = (list: unknown[]) => doc({ ...minimal, localRules: list });
    rejected(rules(Array.from({ length: 33 }, (_, i) => ({ name: `R${i}`, text: 't' }))));
    rejected(rules([{ name: 'x'.repeat(101), text: 't' }]));
    rejected(rules([{ name: 'n', text: 'x'.repeat(4001) }]));
    rejected(rules([{ name: 'n', text: ' ' }]));
    rejected(rules([{ name: 'n', text: 't', code: 'x' }]));
    rejected(rules([{ name: 'n', text: 't', keywords: Array.from({ length: 33 }, (_, i) => `k${i}`) }]));
    expect(rejected(rules([{ name: 'A', text: 't' }, { name: 'a', text: 'u' }]))).toMatch(/localRules: duplicate names/);
  });
});

describe('SN-DC3 text sheet options', () => {
  const sheet = 'Resources:\nMarks: 6\nNotes:\nBrave.';

  it('maps options onto the text sheet and keeps the link to the character', () => {
    const options = {
      aliases: ['Cap'], status: 'archived', send: 'never', aiUpdates: false,
      context: { keywords: ['k'], negativeKeywords: ['n'], keepTurns: 2, rules: [{ section: 'Notes', field: 'Brave', mode: 'keyword', keywords: ['b'] }] },
    };
    const { story } = imported(doc({ ...minimal, cast: [{ name: 'Ann', isPlayer: true, sheet, sheetOptions: options }] }));
    const s = story.sheets!.list[0]!;
    expect(s).toMatchObject({ name: 'Ann', aliases: ['Cap'], status: 'archived', send: 'never', aiUpdates: false, text: sheet, castId: story.cast[0]!.id, isProtagonist: true });
    expect(s.context).toEqual(options.context);
  });

  it('keeps the earlier defaults without options', () => {
    const { story } = imported(doc({ ...minimal, cast: [{ name: 'Ann', isPlayer: true, sheet }, { name: 'Bo', cover: 'bo.png', sheet }] }));
    expect(story.sheets!.list.map((s) => [s.status, s.send, s.aiUpdates, s.aliases])).toEqual([['active', 'auto', true, []], ['waiting', 'auto', true, []]]);
  });

  it('applies sheet model, temperature and token limits as authored', () => {
    const { story } = imported(doc({ ...minimal, cast: [{ name: 'A', isPlayer: true, sheet }], play: { sheets: { model: 'my/model', temperature: '0.3', maxTokens: '2048' } } }));
    expect(story.sheets!.settings).toMatchObject({ model: 'my/model', temperature: '0.3', maxTokens: '2048' });
  });

  it('refuses options without sheet text and invalid option values', () => {
    expect(rejected(doc({ ...minimal, cast: [{ name: 'A', sheetOptions: { send: 'auto' } }] }))).toMatch(/cast\.0\.sheetOptions: requires a non-blank "sheet"/);
    const bad = (options: Record<string, unknown>) => doc({ ...minimal, cast: [{ name: 'A', sheet, sheetOptions: options }] });
    for (const o of [
      { status: 'gone' }, { send: 'sometimes' }, { aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) },
      { context: { rules: [{ mode: 'always' }] } }, { context: { rules: Array.from({ length: 65 }, () => ({ section: 'S', mode: 'always' })) } },
      { context: { keepTurns: 21 } }, { context: { rules: [{ section: 'x'.repeat(121), mode: 'always' }] } }, { model: 'x' },
    ]) rejected(bad(o));
    expect(rejected(bad({ context: { rules: [{ section: 'Vitals', field: 'HP', mode: 'never' }, { section: 'Vitals:', field: 'hp:', mode: 'always' }] } }))).toContain('duplicate rule');
    const missing = imported(doc({ ...minimal, cast: [{ name: 'A', isPlayer: true, sheet, sheetOptions: { context: { rules: [{ section: 'Vitals', mode: 'keyword' }] } } }] }));
    expect(missing.warnings.join()).toContain('keyword field without any keywords');
    const longSection = imported(doc({ ...minimal, cast: [{ name: 'A', isPlayer: true, sheet, sheetOptions: { context: { rules: [{ section: 'x'.repeat(41), mode: 'always' }] } } }] }));
    expect(longSection.warnings.join('\n')).toMatch(/rules\.0\.section: exceeds 40 characters/);
    const longLine = imported(doc({ ...minimal, cast: [{ name: 'A', isPlayer: true, sheet: `Notes:\nDetail: ${'a'.repeat(300)}` }] }));
    expect(longLine.warnings.join('\n')).toMatch(/cast\.0\.sheet: has a line longer than 300 characters/);
    const readonlyLongLine = imported(doc({ ...minimal, cast: [{ name: 'A', isPlayer: true, sheet: `Notes:\nDetail: ${'a'.repeat(300)}`, sheetOptions: { aiUpdates: false } }] }));
    expect(readonlyLongLine.warnings.join('\n')).not.toMatch(/longer than 300 characters/);
    const longMenuUses = imported(doc({
      ...minimal,
      play: { menus: { enabled: true, uses: { quest: 'q'.repeat(121) }, custom: [{ name: 'dispatch', use: 'u'.repeat(121), base: 'message' }] } },
    }));
    expect(longMenuUses.warnings.join('\n')).toMatch(/play\.menus\.uses\.quest: exceeds 120 characters/);
    expect(longMenuUses.warnings.join('\n')).toMatch(/play\.menus\.custom\.0\.use: exceeds 120 characters/);
    const exactMenuUses = imported(doc({
      ...minimal,
      play: { menus: { enabled: true, uses: { quest: 'q'.repeat(120) }, custom: [{ name: 'dispatch', use: 'u'.repeat(120), base: 'message' }] } },
    }));
    expect(exactMenuUses.warnings.join('\n')).not.toMatch(/exceeds 120 characters/);
    for (const options of [{ temperature: '-1' }, { temperature: 'high' }, { temperature: '2.01' }, { maxTokens: '0' }, { maxTokens: '1000001' }]) {
      rejected(doc({ ...minimal, play: { sheets: options } }));
    }
    rejected(doc({ ...minimal, memory: { maxTokens: 'a lot' } }));
  });
});

describe('SN-DC3 writing customization', () => {
  const writing = (w: Record<string, unknown>, extra: Record<string, unknown> = {}) => imported(doc({ ...minimal, writing: w, ...extra }));

  it('appends to or replaces only the System and Storyteller prompts', () => {
    const { story } = writing({ system: { mode: 'append', text: 'Be brief.' }, storyteller: { mode: 'replace', text: 'Write plainly.' } });
    expect(story.prompts.system).toBe(`${DEFAULT_PROMPTS.system}\n\nBe brief.`);
    expect(story.prompts.narrator).toBe('Write plainly.');
    const rest = { ...story.prompts, system: '', narrator: '' };
    expect(rest).toEqual({ ...DEFAULT_PROMPTS, system: '', narrator: '' });
  });

  it('customizes one prompt and leaves the other at its default', () => {
    const { story } = writing({ storyteller: { mode: 'append', text: 'Short scenes.' } });
    expect(story.prompts.system).toBe(DEFAULT_PROMPTS.system);
    expect(story.prompts.narrator).toBe(`${DEFAULT_PROMPTS.narrator}\n\nShort scenes.`);
  });

  it('refuses a second customization of the same prompt', () => {
    expect(rejected(doc({ ...minimal, writing: { system: { mode: 'append', text: 'x' } }, prompts: { system: 'y' } }))).toMatch(/writing\.system: conflicts with story\.prompts\.system/);
    expect(rejected(doc({ ...minimal, writing: { storyteller: { mode: 'replace', text: 'x' } }, prompts: { narrator: 'y' } }))).toMatch(/writing\.storyteller: conflicts with story\.prompts\.narrator/);
    expect(imported(doc({ ...minimal, writing: { system: { mode: 'append', text: 'x' } }, prompts: { narrator: 'y' } })).story.prompts.narrator).toBe('y');
  });

  it('warns about text the app already manages, and about replacing a default', () => {
    const { warnings } = writing({ storyteller: { mode: 'replace', text: 'Always write in second person, present tense, with a menu and dice.' } });
    const text = warnings.join('\n');
    expect(text).toMatch(/story\.writing\.storyteller replaces the whole default Storyteller prompt/);
    expect(text).toMatch(/story\.writing\.storyteller mentions .*"second person".*"menu".*"dice"/);
    expect(writing({ system: { mode: 'append', text: 'Prefer short, concrete sentences.' } }).warnings).toEqual([]);
  });

  it('rejects other targets, blank text and unknown modes', () => {
    expect(rejected(doc({ ...minimal, writing: { reminder: { mode: 'append', text: 'x' } } }))).toMatch(/unsupported field "reminder"/);
    rejected(doc({ ...minimal, writing: { system: { mode: 'append', text: ' ' } } }));
    rejected(doc({ ...minimal, writing: { system: { mode: 'insert', text: 'x' } } }));
    rejected(doc({ ...minimal, writing: { system: { text: 'x' } } }));
    rejected(doc({ ...minimal, writing: { system: { mode: 'append', text: 'x'.repeat(20001) } } }));
  });
});

describe('SN-DC3 other version 3 settings', () => {
  it('imports codex flags and play and memory options', () => {
    const { story } = imported(doc({
      ...minimal,
      codex: [{ title: 'Medal', category: 'achievement', negativeKeywords: ['fake'], autoExpand: true, readOnce: true, unlockable: true, hiddenFromPlayer: true, spoiler: true, lockedHint: 'A shine.' }],
      play: { continueControl: 'world', media: { maxOutputTokens: 8192 } },
      memory: { model: 'm/x', maxTokens: '1500' },
    }));
    expect(story.codex[0]).toMatchObject({ category: 'achievement', negativeKeywords: ['fake'], autoExpand: true, readOnce: true, unlockable: true, hiddenFromPlayer: true, spoiler: true, lockedHint: 'A shine.' });
    expect(story.codex[0]!.consumed).toBeUndefined();
    expect(story.play?.continueControl).toBe('world');
    expect(story.play?.media?.maxOutputTokens).toBe(8192);
    expect(story.memory).toMatchObject({ model: 'm/x', maxTokens: '1500' });
  });

  it('refuses runtime and private fields', () => {
    for (const extra of [
      { codex: [{ title: 'X', consumed: true }] },
      { play: { media: { maxOutputTokens: 100 } } },
      { play: { provider: { id: 'x' } } },
      { play: { reasoning: 'high' } },
      { memory: { provider: 'x' } },
      { memory: { reasoning: 'high' } },
      { play: { sheets: { provider: 'x' } } },
      { mechanics: {} },
      { cast: [{ name: 'A', id: 'c1' }] },
    ]) rejected(doc({ ...minimal, ...extra }));
  });
});
