import { MAX_CAST, newCharacter } from './factory.ts';
import { createProtectedPreset } from './protectedPreset.ts';
import type { Character, Snapshot, Story } from './types.ts';

export const PROTAGONIST_LIMITS = { name: 120, role: 200, appearance: 2000, personality: 2000, notes: 4000 } as const;
export type ProtagonistProfile = Pick<Character, keyof typeof PROTAGONIST_LIMITS>;

function profileOf(value: unknown): ProtagonistProfile {
  if (!value || typeof value !== 'object') throw new Error('Invalid protagonist profile.');
  const field = (key: keyof ProtagonistProfile) => {
    const raw: unknown = Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
    if (typeof raw !== 'string' || raw.length > PROTAGONIST_LIMITS[key]) throw new Error(`Invalid protagonist ${key}.`);
    return raw.trim();
  };
  const name = field('name');
  if (!name) throw new Error('Give the protagonist a name.');
  return { name, role: field('role'), appearance: field('appearance'), personality: field('personality'), notes: field('notes') };
}
export const protagonistPreset = createProtectedPreset<ProtagonistProfile>({
  id: 'saved-protagonist', title: 'Saved protagonist', storageKey: 'sillynexus.savedProtagonist.v1',
  pack: value => JSON.stringify(profileOf(value)),
  unpack(text) {
    let value: unknown;
    try { value = JSON.parse(text); } catch (e) { if (e instanceof SyntaxError) throw new Error('The saved protagonist is damaged.'); throw e; }
    return profileOf(value);
  },
});

/** Applying is an explicit copy, not a relationship between a campaign and the saved preset. */
export function applyProtagonist(story: Story, value: ProtagonistProfile): Story {
  const profile = profileOf(value);
  const player = story.cast.find(c => c.isPlayer);
  const template = newCharacter({ ...profile, ...(player ? { id: player.id } : {}), isPlayer: true, present: true });
  const castFor = (cast: Character[]): Character[] => {
    const target = cast.find(c => c.id === template.id);
    if (cast.some(c => c.isPlayer && c.id !== template.id)) throw new Error('This story has conflicting protagonists. Choose one in the source or import without the saved protagonist.');
    if (cast.some(c => c.id !== template.id && c.name.trim().toLowerCase() === profile.name.toLowerCase())) {
      throw new Error('Another cast member already uses this name. Rename the saved protagonist or import without it.');
    }
    if (!target && cast.length >= MAX_CAST) throw new Error('The cast is full. Free a cast slot or import without the saved protagonist.');
    return target ? cast.map(c => c.id === target.id ? { ...c, ...profile, isPlayer: true } : c)
      : [...cast, { ...template }];
  };
  // Readable saved-game imports may already contain undo/alternative states. Keep their IDs, media,
  // sheet links and presence, including in an opening whose saved presence differs from the current one.
  const snapshot = (s: Snapshot): Snapshot => ({ ...s, cast: castFor(s.cast) });
  const cast = castFor(story.cast);
  const attached: Story = { ...story, cast, turns: story.turns.map(t => ({
    ...t, ...(t.snapshot ? { snapshot: snapshot(t.snapshot) } : {}),
    ...(t.swipes ? { swipes: t.swipes.map(v => v.after ? { ...v, after: snapshot(v.after) } : v) } : {}),
  })) };
  // A new copy must not send the old protagonist from the source campaign's cached profile list.
  delete attached.profileBase;
  return attached;
}
