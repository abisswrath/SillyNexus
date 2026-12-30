import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseStoryImport, collectImagePaths } from '../src/core/storyImport.ts';
import { DEFAULT_PROMPTS, V022_SYSTEM } from '../src/core/defaults.ts';
import { hydrateStory, parseStory, serializeSave } from '../src/core/storage.ts';
import { packageBaseOf, planStoryUpdate } from '../src/core/storyUpdate.ts';
import { takeSnapshot } from '../src/core/factory.ts';

const dir = new URL('../public/story-authoring/', import.meta.url);
const read = (n: string) => readFileSync(new URL(n, dir), 'utf8');
const example = () => JSON.parse(read('example.story.json')) as { story: Record<string, any> } & Record<string, any>;
const schema = JSON.parse(read('story.schema.json'));
const guide = read('SKILL.md');

const doc = (story: Record<string, unknown>) => JSON.stringify({ format: 'sillynexus.story', version: 2, story });
const imagesFor = (text: string) => {
  const found = collectImagePaths(JSON.parse(text));
  return new Map(found.map((f, i) => [f.path, `${i.toString(16).padStart(32, '0')}`] as [string, string]));
};
const minimal = { title: 'T', premise: 'P' };

describe('updating an open story from an authored package', () => {
  const imported = (fields: Record<string, unknown>) => {
    const text = JSON.stringify({ format: 'sillynexus.story', version: 3, story: { ...minimal, ...fields } });
    const result = parseStoryImport(text, imagesFor(text));
    if (!result.ok) throw new Error(result.errors.join('; '));
    return result.stories[0]!;
  };
  it('accepts typed v3 fields, protects edited values across formats and refuses ambiguous or invalid rows', () => {
    const character = { name: 'Ada', isPlayer: true, sheetRecords: [
      { section: 'Vitals', name: 'HP', value: 8, max: 10 },
      { section: 'Inventory', name: 'Bottle', quantity: 2, locked: true },
      { section: 'Spells', name: 'Light', tag: 'I', detail: '2 MP' },
      { section: 'Special actions', name: 'Roll', detail: '3 Focus' },
    ] };
    const s = imported({ cast: [{ ...character, sheetOptions: { send: 'always' } }] });
    expect(s.sheets!.list[0]).toMatchObject({ send: 'always', records: {
      stats: [{ name: 'HP', value: '8', max: '10' }],
      inventory: [{ name: 'Bottle', quantity: 2, locked: true }],
      abilities: [{ section: 'Spells', tag: 'I' }, { section: 'Special actions', detail: '3 Focus' }],
    } });
    s.sheets!.list[0]!.text = s.sheets!.list[0]!.text.replace('8/10', '4/10');
    const next = planStoryUpdate(s, imported({ cast: [{ name: 'Ada', isPlayer: true, sheet: 'Vitals:\nHP: 10/10\nMP: 6/6' }] })).story;
    expect(next.sheets!.list[0]!.records?.stats).toMatchObject([{ value: '4' }, { name: 'MP', value: '6' }]);
    expect(next.sheets!.list[0]!.records?.inventory[0]).toMatchObject({ name: 'Bottle', quantity: 2 });
    for (const extra of [
      { sheet: 'HP 1' }, { sheetRecords: [character.sheetRecords[0], character.sheetRecords[0]] },
      { sheetRecords: [{ section: 'Notes', name: 'Plan' }] },
      { sheetRecords: [{ section: 'Inventory', name: 'Herb', quantity: 0 }] },
      { sheetRecords: [{ section: 'Spells', name: 'Ward', detail: 'One\nNotes:\nother' }] },
    ]) {
      expect(() => imported({ cast: [{ ...character, ...extra }] })).toThrow(/sheet/i);
    }
    expect(parseStoryImport(doc({ ...minimal, cast: [character] })).ok).toBe(false);
  });
  it('overlays author changes onto saved progress, including replayable sheets, LIVE text and stable references', () => {
    const source = imported({
      opening: 'Keep this opening.', cast: [{ name: 'Nia', isPlayer: true, sheet: 'Vitals:\nHP: 10/10\nMP: 2/5\n!Rank: 1\nInventory:\nKey x1' }],
      codex: [{ title: 'Toll', slug: 'toll', content: 'Pending', writable: true }, { title: 'Port', slug: 'port', content: 'Old' }],
    });
    source.turns[0]!.snapshot = takeSnapshot(source);
    source.sheets!.list[0]!.text = 'Vitals:\nHP: 4/10\nMP: 2/5\n!Rank: 1';
    source.sheets!.readToTurn = 1;
    source.codex[0]!.content = 'Paid on day 2';
    source.app_global_policy = { text: 'Local only', updatedAt: 123 };
    source.chapters = [{ id: 'ch_1', number: 1, title: 'Port', fromTurn: 0, toTurn: 1, summary: 'Remember.', frozenAt: 4 }];
    source.telemetry = { level: 'metrics', maxEntries: 200, persistToDisk: false };
    source.play!.model = 'my-route';
    const s = hydrateStory(structuredClone(source))!;
    const incoming = imported({
      title: 'Updated port', premise: 'New rules.', packs: { narratorTools: true },
      openings: [{ title: 'First', narration: 'Not played.', present: ['Nia', 'Jo'] }],
      cast: [
        { name: 'Nia', isPlayer: true, role: 'Pilot', sheet: 'Vitals:\nHP: 20/20\nMP: 5/5\nRank: 9\nStamina: 6\nInventory:\nKey x1' },
        { name: 'Jo', cover: 'jo.png', sheet: 'Vitals:\nHP: 5/5' },
      ],
      codex: [
        { title: 'Harbor', slug: 'port', content: 'Updated', writable: false },
        { title: 'Fees', slug: 'toll', content: 'New start', callWhen: 'Cross the river', writable: true },
      ],
    });
    const before = structuredClone(s);
    const plan = planStoryUpdate(s, incoming);
    expect(s).toEqual(before);
    const updated = hydrateStory(structuredClone(plan.story))!;
    expect(updated).toMatchObject({ id: s.id, createdAt: s.createdAt, title: 'Updated port', premise: 'New rules.',
      app_global_policy: s.app_global_policy, telemetry: s.telemetry, chapters: s.chapters, spend: s.spend, play: { model: 'my-route' }, packs: { narratorTools: true } });
    expect(updated.cast[0]).toMatchObject({ id: s.cast[0]!.id, role: 'Pilot' });
    expect(updated.turns[0]!.narration).toBe('Keep this opening.');
    expect(updated.openings![0]!.present).toEqual(updated.cast.map(c => c.id));
    expect(updated.sheets?.list).toHaveLength(2);
    expect(updated.sheets!.list[0]!.text).toContain('HP: 4/10\nMP: 5/5\n!Rank: 1\nStamina: 6');
    expect(updated.sheets!.list[0]!.text).not.toContain('Key');
    expect(updated.sheets!.list.map(sh => sh.castId)).toEqual(updated.cast.map(c => c.id));
    expect(updated.turns[0]!.snapshot!.sheets![0]!.text).toContain('HP: 20/20');
    expect(updated.codex[0]).toMatchObject({ id: s.codex[0]!.id, content: 'Paid on day 2', callWhen: 'Cross the river' });
    expect(updated.codex[1]?.content).toBe('Updated');
    const again = planStoryUpdate(updated, incoming).story;
    expect(again.sheets!.list).toEqual(updated.sheets!.list);
    expect(again.codex).toEqual(updated.codex);
  });

  it('keeps an older save without a known template and refuses ambiguous identities', () => {
    const s = imported({ opening: 'We won.', cast: [{ name: 'Alex', isPlayer: true, sheet: 'Money:\nGold: 77' }] });
    delete s.packageBase;
    const incoming = imported({ opening: 'Restart.', cast: [{ name: 'Hero', isPlayer: true, sheet: 'Money:\nGold: 0' }] });
    const next = planStoryUpdate(s, incoming).story;
    expect(next.cast[0]?.name).toBe('Alex');
    expect(next.sheets!.list[0]!.text).toBe('Money:\nGold: 77');
    expect(next.turns[0]!.narration).toBe('We won.');
    s.cast.push({ ...s.cast[0]!, id: 'c_other', isPlayer: false });
    expect(() => planStoryUpdate(s, incoming)).toThrow(/duplicate character name/);
  });

  it('asks before replacing what it cannot attribute, and keeps the chosen groups', () => {
    const fields = {
      cover: 'cover.png', cast: [{ name: 'Kael', isPlayer: true }, { name: 'Mara', cover: 'mara.png', notes: 'Old' }],
      localRules: [{ name: 'Toll', text: 'Two' }], prompts: { narrator: 'Voice' }, codex: [{ title: 'Port', content: 'Old' }],
    };
    const s = imported(fields);
    delete s.packageBase;
    s.prompts.narrator = 'My voice';
    s.premise = 'My premise';
    s.cast[1]!.notes = 'My notes';
    s.cast[1]!.portrait = 'c'.repeat(32);
    s.codex[0]!.content = 'My port';
    s.localRules!.push({ ...s.localRules![0]!, name: 'House rule', text: 'No PvP' });
    s.localRules![0]!.text = 'My toll';
    const incoming = imported(fields);
    const plan = planStoryUpdate(s, incoming);
    expect(plan.unknown).toMatchObject({ writing: ['Premise', expect.any(String)], characters: ['Mara'], rules: ['Toll'], codex: ['Port'], images: ['Mara'] });
    expect(plan.story).toMatchObject({ premise: 'P', prompts: { narrator: 'Voice' }, codex: [{ content: 'Old' }] });
    expect(plan.story.localRules?.map(r => r.name)).toEqual(['Toll', 'House rule']);
    const kept = planStoryUpdate(s, incoming, new Set(['writing', 'characters', 'rules', 'codex', 'images'])).story;
    expect(kept).toMatchObject({ premise: 'My premise', prompts: { narrator: 'My voice' }, codex: [{ content: 'My port' }] });
    expect(kept.cast[1]).toMatchObject({ notes: 'My notes', portrait: 'c'.repeat(32) });
    expect(kept.localRules?.[0]?.text).toBe('My toll');
    // From now on the package is on record, so nothing needs asking.
    expect(planStoryUpdate(hydrateStory(structuredClone(kept))!, incoming).unknown).toEqual({});
  });

  it('does not take a prompt that the app has renewed for a change of the player', () => {
    const saved = (edit = '') => {
      const s = imported({});
      s.prompts.system = V022_SYSTEM;
      s.packageBase = packageBaseOf(s);
      s.prompts.system += edit;
      return hydrateStory(structuredClone(s))!;
    };
    const edition = imported({ prompts: { system: 'A new voice.' } });
    expect(planStoryUpdate(saved(), edition).story.prompts.system).toBe('A new voice.');
    expect(planStoryUpdate(saved('\nMine.'), edition).story.prompts.system).toBe(`${V022_SYSTEM}\nMine.`);
  });

  it('recognises renames, deletions, own images and revised memories from the last package', () => {
    const fields = {
      cover: 'cover.png', coreMemories: ['The king lives.', 'The bridge fell.'],
      cast: [{ name: 'Kael', isPlayer: true, role: 'Cadet' }, { name: 'Mara', cover: 'mara.png', role: 'Clerk' }, { name: 'Tom', cover: 'tom.png', sheet: 'Vitals:\nHP: 3/3' }],
      codex: [{ title: 'Port', content: 'Old', keywords: ['port'] }, { title: 'Mill', content: 'Grinds' }],
    };
    const s = imported(fields);
    s.cast[0]!.name = 'Lyra';
    s.cast[1]!.name = 'Mara the Bold';
    s.cast[1]!.portrait = 'd'.repeat(32);
    s.cast.splice(2, 1);
    s.sheets!.list = [];
    s.codex.splice(1, 1);
    s.codex[0]!.pinned = true;
    s.coreMemories = ['The king lives.', 'I swore an oath.'];
    const plan = planStoryUpdate(hydrateStory(structuredClone(s))!, imported({ ...fields,
      coreMemories: ['The king is dead.', 'The bridge fell.'],
      cast: [{ name: 'Kael', isPlayer: true, role: 'Captain' }, { name: 'Mara', cover: 'mara.png', role: 'Judge' }, fields.cast[2]!],
      codex: [{ title: 'Port', content: 'New', keywords: ['port', 'harbour'] }, fields.codex[1]!],
    }));
    expect(plan.story.cast).toMatchObject([{ name: 'Lyra', role: 'Captain' }, { name: 'Mara the Bold', role: 'Judge', portrait: 'd'.repeat(32) }]);
    expect(plan.story.sheets?.list ?? []).toEqual([]);
    expect(plan.story.codex).toMatchObject([{ title: 'Port', content: 'New', keywords: ['port', 'harbour'], pinned: true }]);
    expect(plan.story.coreMemories).toEqual(['I swore an oath.', 'The king is dead.']);
    expect(plan.unknown).toEqual({});
    expect(plan.warnings.join(' ')).toMatch(/deleted this character: Tom[\s\S]*Codex · Mill/);
  });

  it('applies successive editions without losing local writing, rules, permissions or protagonist changes', () => {
    const original = imported({
      packs: { functions: true, narratorTools: true },
      cast: [{ name: 'Ada', isPlayer: true, role: 'Cadet', notes: 'First day' }],
      prompts: { system: 'First system', narrator: 'First voice' },
      play: { language: 'English', responseLength: 'short' },
      localRules: [{ name: 'Toll', text: 'Two' }, { name: 'Weather', text: 'Clear' }, { name: 'Gone', text: 'Delete me' }],
      codex: [{ title: 'Old harbor', content: 'Removed next edition' }, { title: 'Key', content: 'Brass', writable: true, pinned: true }],
    });
    original.cast[0]!.notes = 'Became a captain';
    original.prompts.narrator = 'My voice';
    original.play!.language = 'Spanish';
    original.packs!.narratorTools = false;
    original.localRules![0]!.text = 'Exempt';
    original.codex[1]!.writable = false;
    const revised = (edition: string) => imported({
      packs: { functions: true, narratorTools: true },
      cast: [{ name: 'Ada', isPlayer: true, role: edition, notes: 'Tutorial' }],
      prompts: { system: edition, narrator: 'Package voice' },
      play: { language: 'French', responseLength: 'long' },
      localRules: [{ name: 'Toll', text: 'Three' }, { name: 'Weather', text: edition }],
      codex: [{ title: 'Key', content: edition, writable: true, pinned: true }],
    });
    let saved = original;
    for (const edition of ['Second', 'Third']) {
      const copy = parseStory(JSON.parse(JSON.stringify(saved)))!;
      const result = planStoryUpdate(copy, revised(edition));
      saved = hydrateStory(structuredClone(result.story))!;
      expect(saved.prompts).toMatchObject({ system: edition, narrator: 'My voice' });
      expect(saved.play).toMatchObject({ language: 'Spanish', responseLength: 'long' });
      expect(saved.cast[0]).toMatchObject({ role: edition, notes: 'Became a captain' });
      expect(saved.localRules?.map(r => r.text)).toEqual(['Exempt', edition]);
      expect(saved.codex).toMatchObject([{ title: 'Key', content: edition, writable: false }]);
      expect(saved.packs?.narratorTools).toBe(false);
      if (edition === 'Second') expect(result.warnings.join(' ')).toContain('Old harbor');
    }
  });
});
const fail = (text: string) => {
  const r = parseStoryImport(text);
  expect(r.ok).toBe(false);
  return r.ok ? [] : r.errors;
};

describe('SN-008J precompiled validator', () => {
  const root = new URL('../', import.meta.url);
  const importer = readFileSync(new URL('src/core/storyImport.ts', root), 'utf8');

  it('importer uses the generated validator and needs no browser code generation', () => {
    expect(importer).toContain("./storyValidator.generated.js");
    expect(importer).not.toMatch(/new Ajv|\.compile\(|new Function|eval\(/);
    expect(importer).not.toMatch(/^import (?!type\b).*from 'ajv/m);
    expect(importer).not.toContain('story.schema.json');
  });

  it('generated module exists, is fresh against the schema, and is eval-free', () => {
    const generated = readFileSync(new URL('src/core/storyValidator.generated.js', root), 'utf8').replace(/\r\n/g, '\n');
    expect(generated).toContain('@generated');
    expect(generated).not.toMatch(/new Function|\beval\(/);
    expect(generated).not.toMatch(/from ["']ajv["']/);
    const check = spawnSync(process.execPath, ['scripts/build-story-validator.mjs', '--check'], {
      cwd: fileURLToPath(root),
      encoding: 'utf8',
    });
    expect(check.status, check.stderr).toBe(0);
  }, 30_000); // spawns a Node build script: about 0.6 s idle, over 5 s when the machine is busy
});

describe('SN-008J story import', () => {
  it('accepts the minimal document with defaults', () => {
    const r = parseStoryImport(doc(minimal));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.stories[0]!;
    expect(s.title).toBe('T');
    expect(s.turns).toHaveLength(0);
    expect(s.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
  });

  it('accepts the full example and preserves content', () => {
    const src = example();
    const text = JSON.stringify(src);
    const r = parseStoryImport(text, imagesFor(text));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const s = r.stories[0]!;
    expect(s.cast.map((c) => c.name)).toEqual(src.story.cast.map((c: any) => c.name));
    expect(s.turns.map((t) => t.narration)).toEqual(src.story.turns.map((t: any) => t.narration));
    expect('world' in s).toBe(false);
    expect(s.codex.length).toBe(src.story.codex.length);
    expect('relationships' in s).toBe(false);
    expect(s.prompts.turn).toBe(src.story.prompts.turn);
    expect(s.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    expect(s.backgrounds.length).toBe(src.story.backgrounds.length);
    expect(s.backgrounds.every((b) => b.media !== '')).toBe(true);
    expect(s.foregrounds.length).toBe(src.story.foregrounds.length);
    expect(s.cast.every((c) => c.isPlayer || c.portrait)).toBe(true);
    expect(r.warnings.some((w) => /placeholder/.test(w))).toBe(false);

    const alone = parseStoryImport(text);
    expect(alone.ok).toBe(false);
    expect(alone.ok ? '' : alone.errors.join()).toMatch(/\.zip package/);
  });

  it('creates new ids on every import', () => {
    const a = parseStoryImport(doc(minimal));
    const b = parseStoryImport(doc(minimal));
    expect(a.ok && b.ok && a.stories[0]?.id !== b.stories[0]?.id).toBe(true);
  });

  it('turns opening into an authored opening turn and rejects opening+turns', () => {
    const r = parseStoryImport(doc({ ...minimal, opening: 'Hello.' }));
    expect(r.ok && r.stories[0]?.turns[0]?.kind).toBe('opening');
    expect(r.ok && r.stories[0]?.turns[0]?.source).toBe('author');
    expect(fail(doc({ ...minimal, opening: 'x', turns: [{ narration: 'y' }] })).join()).toMatch(/opening/);
  });

  it('enforces {{input}} in an overridden turn prompt', () => {
    expect(fail(doc({ ...minimal, prompts: { turn: 'no placeholder' } })).join()).toMatch(/\{\{input\}\}/);
    expect(parseStoryImport(doc({ ...minimal, prompts: { turn: 'Act: {{input}}', narrator: 'Custom' } })).ok).toBe(true);
  });

  it('ignores authored function/RPG fields with one warning and keeps no mechanics', () => {
    const r = parseStoryImport(doc({
      ...minimal,
      rpg: { enabled: true, stats: [{ name: 'HP' }] },
      prompts: { rpg: 'x', functionsFirst: 'y', finalRound: 'z' },
      cast: [{ name: 'A', isPlayer: true, sheet: { stats: {} } }],
    }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.warnings.filter((w) => w.includes('no longer uses'))).toHaveLength(1);
    expect(JSON.stringify(r.stories[0]!.prompts)).not.toContain('"x"');
    expect(Object.keys(schema.definitions).filter((k) => /rpg|tool|sheet/i.test(k))).toEqual([]);
  });

  it('rejects unsupported fields, functions and values', () => {
    const cases: Record<string, unknown>[] = [
      { ...minimal, apiKey: 'x' },
      { ...minimal, endpoint: 'https://x' },
      { ...minimal, usage: {} },
      { ...minimal, play: { perspective: 'fourth' } },
      { ...minimal, scene: { time: 5 } },
      { ...minimal, turns: [{ narration: 'x', usage: {} }] },
      { ...minimal, backgrounds: [{ label: 'a', media: 'data:image/png;base64,AAAA' }] },
      { ...minimal, backgrounds: [{ label: 'a', image: 'data:image/png;base64,AAAA' }] },
      { ...minimal, backgrounds: [{ label: 'a', image: '../a.png' }] },
      { ...minimal, backgrounds: [{ label: 'a', image: '/a.png' }] },
      { ...minimal, backgrounds: [{ label: 'a', image: 'x\\a.png' }] },
      { ...minimal, cast: [{ name: 'A', expressions: { x: 'https://x/y.png' } }] },
      { ...minimal, title: undefined },
      { ...minimal, premise: 5 },
    ];
    for (const c of cases) fail(doc(c));
  });

  it('rejects over-limit values instead of truncating', () => {
    fail(doc({ ...minimal, title: 'x'.repeat(201) }));
    fail(doc({ ...minimal, premise: 'x'.repeat(20001) }));
    fail(doc({ ...minimal, cast: Array.from({ length: 41 }, (_, i) => ({ name: `C${i}` })) }));
    fail(doc({ ...minimal, backgrounds: Array.from({ length: 201 }, (_, i) => ({ label: `b${i}`, image: `b${i}.png` })) }));
    fail(doc({ ...minimal, turns: Array.from({ length: 2001 }, () => ({ narration: 'x' })) }));
  });

  it('imports a Codex of any size', () => {
    const words = Array.from({ length: 50 }, (_, i) => `${'w'.repeat(80)} ${i}`);
    const big = { title: 't'.repeat(400), description: 'd'.repeat(400), content: 'c'.repeat(30_000), callWhen: 'w'.repeat(400), lockedHint: 'h'.repeat(400), keywords: words, negativeKeywords: words };
    const r = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 3, story: { ...minimal, codex: [big, ...Array.from({ length: 700 }, (_, i) => ({ title: `Entry ${i}` }))] } }));
    if (!r.ok) throw new Error(r.errors.join('; '));
    expect(r.stories[0]!.codex).toHaveLength(701);
    expect(r.stories[0]!.codex[0]).toMatchObject(big);
  });

  it('rejects prototype keys', () => {
    fail(`{"format":"sillynexus.story","version":2,"story":{"title":"T","premise":"P","prompts":{"__proto__":"x"}}}`);
    fail(`{"format":"sillynexus.story","version":2,"story":{"title":"T","premise":"P","cast":[{"name":"A","expressions":{"constructor":""}}]}}`);
  });

  it('rejects duplicates', () => {
    expect(fail(doc({ ...minimal, cast: [{ name: 'Ann' }, { name: ' ann ' }] })).join()).toMatch(/duplicate character/);
    const dupBg = doc({ ...minimal, backgrounds: [{ label: 'Quay', image: 'a.png' }, { label: 'quay', image: 'b.png' }] });
    const r = parseStoryImport(dupBg, imagesFor(dupBg));
    expect(r.ok ? '' : r.errors.join()).toMatch(/duplicate/);
  });

  it('refuses v1 files that carry image placeholders and upgrades clean v1 files', () => {
    const v1 = (story: unknown) => JSON.stringify({ format: 'sillynexus.story', version: 1, story });
    const r = parseStoryImport(v1({ ...minimal, backgrounds: [{ label: 'harbor dusk', media: '' }] }));
    expect(r.ok).toBe(false);
    expect(parseStoryImport(v1({ ...minimal, cast: [{ name: 'A', expressions: { calm: '' } }] })).ok).toBe(false);
    const clean = parseStoryImport(v1({ ...minimal, cast: [{ name: 'A' }] }));
    expect(clean.ok && clean.stories[0]?.cast[0]?.name).toBe('A');
  });

  it('does not echo private content in errors', () => {
    const errors = fail(doc({ ...minimal, secretField: 'TOPSECRET-VALUE', cast: [{ name: 'TOPSECRET-NAME', role: 5 }] }));
    expect(errors.join()).not.toContain('TOPSECRET-VALUE');
    expect(errors.join()).not.toContain('TOPSECRET-NAME');
  });

  it('reports malformed input', () => {
    fail('```json\n{}\n```');
    fail('[]');
    fail(JSON.stringify({ format: 'other', version: 1 }));
    fail(JSON.stringify({ format: 'sillynexus.story', version: 4, story: minimal }));
  });

  it('imports ordinary save backups through parseSave', () => {
    const story = parseStory({ title: 'Legacy', premise: 'Old' });
    expect(story).not.toBeNull();
    const r = parseStoryImport(serializeSave([story!]));
    expect(r.ok && r.stories[0]?.title).toBe('Legacy');
    expect(r.ok && r.stories[0]?.id).not.toBe(story!.id);
    expect(fail(JSON.stringify({ format: 'sillynexus.save', version: 2, stories: [] }))[0]).toMatch(/no stories/);
  });

  it('keeps guide, schema and example in agreement', () => {
    const props = Object.keys(schema.definitions.story.properties);
    for (const p of props) expect(guide).toContain(p === 'turns' ? 'turns' : p);
    for (const k of Object.keys(schema.definitions.prompts.properties)) expect(guide).toContain(k);
    expect(guide).toContain('sillynexus.story');
    expect(example().format).toBe('sillynexus.story');
    expect(schema.required).toEqual(expect.arrayContaining(['format', 'version', 'story']));
    expect(schema.properties.version.enum).toEqual([2, 3]);
    expect(schema.definitions.story.required.sort()).toEqual(['premise', 'title']);
  });
});

describe('SN-008J native ESM and UTF-16 bounds', () => {
  const gen = fileURLToPath(new URL('../src/core/storyValidator.generated.js', import.meta.url));
  it('generated validator imports in plain Node ESM with no require', () => {
    const src = readFileSync(gen, 'utf8');
    expect(src).not.toMatch(/(?:=|\()\s*require\(/);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const m=await import(${JSON.stringify('file:///' + gen.replace(/\\/g, '/'))});` +
      `process.stdout.write(String(m.default({format:'sillynexus.story',version:2,story:{title:'t',premise:'p'}})))`], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe('true');
  });
  it('rejects, not halves, a premise whose UTF-16 length exceeds the parser limit', () => {
    const r = parseStoryImport(doc({ title: 'T', premise: String.fromCodePoint(0x1f600).repeat(20000) }));
    expect(r.ok).toBe(false);
  });
  it('preserves a premise exactly at the limit', () => {
    const premise = 'a'.repeat(20000);
    const r = parseStoryImport(doc({ title: 'T', premise }));
    expect(r.ok && r.stories[0]?.premise).toBe(premise);
  });
  it('rejects astral overflow in other bounded strings', () => {
    const emoji = String.fromCodePoint(0x1f600);
    for (const [p, n] of [['title', 101], ['opening', 50001]] as const) {
      const r = parseStoryImport(doc({ title: 'T', premise: 'P', [p]: emoji.repeat(n) }));
      expect(r.ok).toBe(false);
    }
  });
});