import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseStoryImport as parseImport, collectImagePaths } from '../src/core/storyImport.ts';
import { buildRequest, buildSystem } from '../src/core/prompts.ts';
import { DEFAULT_MEDIA_PROMPT, DEFAULT_MEDIA_TURN, DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { hasOpeningChoice, openingTurn } from '../src/core/openings.ts';
import { MECH_TOOLS } from '../src/core/types.ts';
import type { Story } from '../src/core/types.ts';

const dir = new URL('../public/story-authoring/', import.meta.url);
const exampleText = readFileSync(new URL('example.story.json', dir), 'utf8');
const guide = readFileSync(new URL('SKILL.md', dir), 'utf8');
const parseStoryImport = (text: string) => {
  const found = collectImagePaths(JSON.parse(text));
  return parseImport(text, new Map(found.map((f, i) => [f.path, i.toString(16).padStart(32, '0')] as [string, string])));
};
const doc = (story: Record<string, unknown>) => JSON.stringify({ format: 'sillynexus.story', version: 2, story });
const minimal = { title: 'T', premise: 'P' };

function imported(text: string): { story: Story; warnings: string[] } {
  const r = parseStoryImport(text);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return { story: r.stories[0]!, warnings: r.warnings };
}
function errorsOf(text: string): string[] {
  const r = parseStoryImport(text);
  expect(r.ok).toBe(false);
  return r.ok ? [] : r.errors;
}

describe('SN-030 pinned references', () => {
  it('sends a pinned entry in full even while it is hidden, and no index of the others', () => {
    const { story } = imported(exampleText);
    const keeper = story.codex.find((e) => e.title === 'The Lantern Keeper')!;
    expect(buildSystem(story)).not.toContain('### The Lantern Keeper');
    keeper.pinned = true;
    expect(buildSystem(story)).toContain('### The Lantern Keeper');
    expect(buildSystem(story)).not.toContain('Harbor ledger —');
  });
});

describe('SN-009 example story', () => {
  it('imports with its scene foreground and a hidden codex entry', () => {
    const { story, warnings } = imported(exampleText);
    expect(story.scene.foreground).toBeTruthy();
    expect(story.scene.background).toBe('harbor dusk');
    expect(story.codex.find((e) => e.title === 'The Lantern Keeper')?.revealed).toBe(false);
    expect(warnings.join('\n')).not.toMatch(/not in the cast|has no \{\{|is empty/);
  });

  it('guide documents behaviour, costs and the import steps', () => {
    for (const anchor of [
      'What reaches the model',
      'Sheets only',
      'Sheets + DM functions',
      'ignored with a warning',
      '`scene.foreground`',
      '`{{premise}}`',
      '`{{guidance}}`',
      '**on by default**',
      'Import and protect',
      'History sent per request',
    ]) expect(guide).toContain(anchor);
    for (const name of MECH_TOOLS) expect(guide).toContain(`\`${name}\``);
  });

  it('imports all four first-message examples from the downloadable guide, with the advertised starting behaviour', () => {
    const section = guide.match(/^## 9\.[\s\S]*?(?=^## 10\.)/m)?.[0] ?? '';
    const starts = [...section.matchAll(/^```json\r?\n([\s\S]*?)\r?\n```/gm)].map(([, text]) => {
      const result = parseImport(text!); // The examples promise standalone JSON, without ZIP media or save metadata.
      if (!result.ok) throw new Error(result.errors.join('; '));
      expect(result.warnings).toEqual([]);
      return result.stories[0]!;
    });
    expect(starts).toHaveLength(4);
    const [fixed, choice, history, generated] = starts;
    expect(fixed!.turns).toMatchObject([{ kind: 'opening', source: 'author', rounds: [] }]);
    expect(hasOpeningChoice(choice!)).toBe(true);
    const [first, second] = choice!.openings!;
    const picked = openingTurn(choice!, second!.id);
    if (typeof picked === 'string') throw new Error(picked);
    expect(picked.turn).toMatchObject({ narration: second!.narration, source: 'author', rounds: [] });
    expect(picked.story.scene).toEqual(second!.scene);
    expect(picked.story.cast.filter(c => c.present).map(c => c.id).sort()).toEqual([...second!.present!].sort());
    const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', reasoning: undefined, provider: undefined };
    const next = buildRequest(picked.story, settings, 'Look around.');
    if (!next.ok) throw new Error(next.reason);
    expect(next.body.messages.filter(m => m.role === 'assistant').map(m => m.content)).toEqual([second!.narration]);
    expect(JSON.stringify(next.body.messages)).not.toContain(first!.narration);
    expect(next.body.tools).toBeUndefined();
    expect(history!.turns.map(t => t.kind)).toEqual(['opening', 'action']);
    expect(history!.turns[1]!.input.trim()).not.toBe('');
    expect(generated!.turns).toEqual([]);
    expect(hasOpeningChoice(generated!)).toBe(false);
    const opening = buildRequest(generated!, settings, null);
    if (!opening.ok) throw new Error(opening.reason);
    expect(opening.body.messages.at(-1)?.content).toContain(generated!.prompts.opening);
  });

  it('guide names exactly the placeholders the app fills, and foregrounds by label', () => {
    const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!);
    const filled = new Set([...Object.values(DEFAULT_PROMPTS).flatMap(vars), ...vars(DEFAULT_MEDIA_PROMPT), ...vars(DEFAULT_MEDIA_TURN), 'user', 'char']);
    const documented = new Set(vars(guide));
    expect([...documented].filter((v) => !filled.has(v)), 'documented but never filled').toEqual([]);
    expect([...filled].filter((v) => !documented.has(v)), 'filled but undocumented').toEqual([]);
    expect(guide).not.toMatch(/scene\.foreground`[^.\n]*(cast|character'?s?) name/);
    expect(guide.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')).toMatch(/^---\nname: sillynexus-story-authoring\ndescription: .{20,1024}\n---\n/);
  });
});

describe('SN-009 importer references', () => {
  it('checks scene references and normalizes their spelling', () => {
    const scened = (scene: object) =>
      doc({ ...minimal, cast: [{ name: 'Wren', isPlayer: true }, { name: 'Captain Odalys', cover: 'images/odalys.png' }], backgrounds: [{ label: 'harbor dusk', image: 'images/dusk.png' }], foregrounds: [{ label: 'Odalys pose', image: 'images/pose.png' }], scene });
    const { story } = imported(scened({ background: 'Harbor Dusk', foreground: 'odalys POSE' }));
    expect(story.scene.background).toBe('harbor dusk');
    expect(story.scene.foreground).toBeTruthy();
    expect(errorsOf(scened({ background: 'lighthouse' })).join()).toMatch(/scene\.background/);
    expect(errorsOf(scened({ foreground: 'Wren' })).join()).toMatch(/scene\.foreground/);
    expect(errorsOf(scened({ foreground: 'Nobody' })).join()).toMatch(/scene\.foreground/);
  });

  it('warns when an overridden prompt loses its placeholders or is empty', () => {
    const { warnings } = imported(
      doc({ ...minimal, prompts: { context: '# {{title}}', narrator: ' ', state: '{{cast}}\n{{codex}}' }, play: { media: { prompt: 'Pick one.' } } }),
    );
    const text = warnings.join('\n');
    expect(text).toMatch(/prompts\.context has no \{\{premise\}\}/);
    expect(text).toMatch(/prompts\.narrator is empty/);
    expect(text).not.toMatch(/prompts\.state has no/);
    expect(text).toMatch(/play\.media\.prompt has no \{\{foregroundOptions\}\}, \{\{backgroundOptions\}\}/);
    expect(imported(doc({ ...minimal, prompts: { turn: 'Act: {{input}}' } })).warnings).toEqual([]);
  });
});
