import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseStoryImport, collectImagePaths } from '../src/core/storyImport.ts';
import { DEFAULT_PROMPTS } from '../src/core/defaults.ts';
import { serializeSave } from '../src/core/storage.ts';
import { parseStory } from '../src/core/storage.ts';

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