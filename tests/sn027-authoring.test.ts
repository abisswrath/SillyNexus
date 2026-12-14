import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseStoryImport as parseImport, collectImagePaths } from '../src/core/storyImport.ts';
import type { Story } from '../src/core/types.ts';

const dir = new URL('../public/story-authoring/', import.meta.url);
const exampleText = readFileSync(new URL('example.story.json', dir), 'utf8');
const guide = readFileSync(new URL('SKILL.md', dir), 'utf8');
const schema = JSON.parse(readFileSync(new URL('story.schema.json', dir), 'utf8'));
const parse = (text: string) => {
  const found = collectImagePaths(JSON.parse(text));
  return parseImport(text, new Map(found.map((f, i) => [f.path, i.toString(16).padStart(32, '0')] as [string, string])));
};
const doc = (story: Record<string, unknown>) => JSON.stringify({ format: 'sillynexus.story', version: 2, story });
const minimal = { title: 'T', premise: 'P' };
const ok = (text: string): { story: Story; warnings: string[]; images: number } => {
  const r = parse(text);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return { story: r.stories[0]!, warnings: r.warnings, images: collectImagePaths(JSON.parse(text)).length };
};

describe('SN-027 authoring suite', () => {
  it('schema has no retired fields and every property is documented', () => {
    const text = JSON.stringify(schema);
    for (const gone of ['"world":', '"relationships":', '"situation":', '"location":', 'toolWorld', 'toolRelationships']) expect(text).not.toContain(gone);
    const names = new Set<string>();
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      if (o.properties && typeof o.properties === 'object') for (const [k, v] of Object.entries(o.properties)) { names.add(k); walk(v); }
      for (const v of Object.values(o)) walk(v);
    };
    walk(schema);
    const free = new Set(['descriptions', '$schema']);
    const missing = [...names].filter((n) => !free.has(n) && !guide.includes(n));
    expect(missing).toEqual([]);
    expect(schema.definitions.prompts.properties.system).toBeTruthy();
  });

  it('documented prompt keys exist and no mechanics are advertised', () => {
    const prompts = Object.keys(schema.definitions.prompts.properties);
    for (const k of ['system', 'narrator', 'control', 'turn', 'codex', 'state', 'menus', 'sheets', 'sheetUpdate', 'summaryArc']) expect(prompts).toContain(k);
    for (const k of ['rpg', 'functionsFirst', 'finalRound']) expect(prompts).not.toContain(k);
    expect(JSON.stringify(schema)).not.toMatch(/\brpg\b|"tools"/i);
  });

  it('the example imports clean with its images and no mechanics', () => {
    const { story, warnings, images } = ok(exampleText);
    expect(warnings).toEqual([]);
    expect(images).toBe(7);
    expect(story.legacy).toBeUndefined();
    expect(story.codex.length).toBeGreaterThan(0);
  });

  it('the previous example still imports with exactly one retired-fields warning', () => {
    // The example shipped before the format retired its old fields (formerly commit fff8d46).
    const old = readFileSync(new URL('./reference/example-v1.story.json', import.meta.url), 'utf8');
    const { warnings } = ok(old);
    expect(warnings.filter((w) => w.includes('no longer uses'))).toHaveLength(1);
  });

  it('applies minimal defaults', () => {
    const { story } = ok(doc(minimal));
    expect(story.legacy).toBeUndefined();
    expect(story.codex).toEqual([]);
  });
});
describe('SN-027 scene words', () => {
  it('known words import silently', () => {
    expect(ok(doc({ ...minimal, scene: { time: 'night', scenery: 'woods' } })).warnings).toEqual([]);
  });

  it('unknown words warn once and fall back', () => {
    const { story, warnings } = ok(doc({ ...minimal, scene: { time: 'noon', scenery: 'desert' } }));
    expect(warnings).toHaveLength(1);
    expect(story.scene.time).toBe('dusk');
    expect(story.scene.scenery).toBe('harbor');
  });
});
