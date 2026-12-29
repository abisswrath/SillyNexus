import { describe, expect, it } from 'vitest';
import { auxiliaryCast } from '../src/core/contextSettings.ts';
import { newCharacter } from '../src/core/factory.ts';
import { loreBlock } from '../src/core/lore.ts';
import { expandMacros } from '../src/core/macros.ts';
import { openingTurn } from '../src/core/openings.ts';
import { buildSystem } from '../src/core/prompts.ts';
import { applyProtagonist } from '../src/core/protagonist.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { buildStoryFromStudio, type StudioDraft } from '../src/core/storyStudio.ts';
import { planStoryUpdate, writeNames } from '../src/core/storyUpdate.ts';
import type { Story } from '../src/core/types.ts';

const anna = { name: 'Anna', role: '', appearance: '', personality: '', notes: '' };
const card = JSON.stringify({ spec: 'chara_card_v2', data: {
  name: 'Seraphine', description: '{{char}} distrusts {{user}}.', scenario: '{{user}} arrives at the lighthouse and finds {{char}}.',
  first_mes: 'Again, {{user}}?', alternate_greetings: ["{{char}} takes {{user}}'s hand."], system_prompt: 'Never speak for {{user}}.',
} });
const pack = (over: Record<string, unknown> = {}) => JSON.stringify({ format: 'sillynexus.story', version: 3, story: {
  title: 'Keep', premise: '{{user}} guards the keep.', opening: '{{user}} wakes up. "{{user}}?"', ...over,
} });
const read = (text: string): Story => {
  const r = parseStoryImport(text);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.stories[0]!;
};

describe('{{user}} and {{char}}', () => {
  it.each([
    ['{{user}} arrives at the inn and sees {{char}}.', 'You arrive at the inn and see Mara.', 'Anna arrives at the inn and sees Mara.', 'The protagonist arrives at the inn and sees Mara.'],
    ["{{char}} likes {{user}}'s hat. {{User}}’s dog barks.", 'Mara likes your hat. Your dog barks.', 'Mara likes Anna\'s hat. Anna’s dog barks.', "Mara likes the protagonist's hat. The protagonist’s dog barks."],
    ["{{ user }} isn't {{char}}'s guest, but {{user}} always tries to help.", "You aren't Mara's guest, but you always try to help.", "Anna isn't Mara's guest, but Anna always tries to help.", "The protagonist isn't Mara's guest, but the protagonist always tries to help."],
    // Only a verb of {{user}} changes: not what someone else does, not a noun, not another language.
    ['{{char}} looks at {{user}} as {{user}} walks in and smiles.', 'Mara looks at you as you walk in and smiles.', 'Mara looks at Anna as Anna walks in and smiles.', 'Mara looks at the protagonist as the protagonist walks in and smiles.'],
    ['{{char}} tells {{user}} lies.', 'Mara tells you lies.', 'Mara tells Anna lies.', 'Mara tells the protagonist lies.'],
    ['{{user}} les regarde.', 'You les regarde.', 'Anna les regarde.', 'The protagonist les regarde.'],
    ['{{roll:d20}} stays', '{{roll:d20}} stays', '{{roll:d20}} stays', '{{roll:d20}} stays'],
  ])('%s', (text, you, named, third) => {
    expect(expandMacros(text, { char: 'Mara' })).toBe(you);
    expect(expandMacros(text, { user: 'Anna', char: 'Mara' })).toBe(named);
    expect(expandMacros(text, { char: 'Mara', thirdPerson: true })).toBe(third);
  });

  it('gives a card the name of the protagonist chosen in the import, everywhere', () => {
    const story = writeNames(applyProtagonist(read(card), anna));
    expect(story.premise).toBe('Anna arrives at the lighthouse and finds Seraphine.');
    expect(story.openings!.map((o) => o.narration)).toEqual(['Again, Anna?', "Seraphine takes Anna's hand."]);
    const sent = buildSystem(story);
    expect(sent).toContain('Seraphine distrusts Anna.');
    expect(sent).toContain('Never speak for Anna.');
    expect(sent).not.toContain('{{user}}');
  });

  it('says "you" without a protagonist, and uses the name of one who comes later', () => {
    const story = writeNames(read(card));
    expect(story.premise).toBe('You arrive at the lighthouse and find Seraphine.');
    expect(buildSystem(story)).toContain('Seraphine distrusts you.');
    const later: Story = { ...story, cast: [...story.cast, newCharacter({ name: 'Anna', isPlayer: true })] };
    expect(buildSystem(later)).toContain('Seraphine distrusts Anna.');
    expect(auxiliaryCast(later).find((c) => c.name === 'Seraphine')!.notes).toBe('Seraphine distrusts Anna.');
    const begun = openingTurn(later, later.openings![0]!.id);
    expect(typeof begun === 'string' ? begun : begun.turn.narration).toBe('Again, Anna?');
  });

  it('fills in the only opening and the premise of a package, and a later edition still updates them', () => {
    const story = writeNames(applyProtagonist(read(pack()), anna));
    expect(story.turns[0]!.narration).toBe('Anna wakes up. "Anna?"');
    expect(story.premise).toBe('Anna guards the keep.');
    const next = read(pack({ premise: '{{user}} rules the keep.' }));
    expect(planStoryUpdate(story, next).story.premise).toBe('Anna rules the keep.');
    expect(planStoryUpdate({ ...story, premise: 'My own.' }, next).story.premise).toBe('My own.');
  });

  it('never rewrites a story that has been played, and still sends it with the names', () => {
    const story = applyProtagonist(read(pack()), anna);
    const played: Story = { ...story, turns: [...story.turns, { ...story.turns[0]!, id: 't_2', kind: 'action', source: 'api', input: 'I look around.' }] };
    expect(writeNames(played)).toBe(played);
    expect(buildSystem(played)).toContain('Anna guards the keep.');
  });

  it('fills in what the creator and the Codex offer it for', () => {
    const draft: StudioDraft = {
      title: 'T', premise: '{{user}} is late.', narratorPrompt: '', scenery: 'hall', time: 'dusk', playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none', codex: [],
      cast: [{ ...anna, isPlayer: true, hue: 1 }], openings: [{ title: 'O', narration: 'Welcome, {{user}}.' }], artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
    };
    const story = buildStoryFromStudio(draft);
    expect([story.premise, story.openings![0]!.narration]).toEqual(['Anna is late.', 'Welcome, Anna.']);
    expect(loreBlock({ title: 'Oath of {{user}}', content: "{{user}} has a debt. It is {{user}}'s alone." })).toBe('### Oath of you\nYou have a debt. It is your alone.');
  });
});
