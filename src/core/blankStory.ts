import type { PlayStyle, Story } from './types.ts';
import { DEFAULT_PROMPTS, defaultMemory, defaultPlay } from './defaults.ts';
import { authoredOpening, defaultRpg, newCharacter } from './factory.ts';
import { newId } from './ids.ts';
import { DEFAULT_PLAY_STYLE } from './playStyle.ts';

/** A story from the New story form. It writes its own chapters; one saved without that setting stays manual. */
export function blankStory(title: string, premise: string, opening: string, media: boolean, endpoint?: string, style: PlayStyle = DEFAULT_PLAY_STYLE, protagonist = ''): Story {
  const now = Date.now();
  return {
    id: newId('s'),
    title,
    engine: 'api',
    premise,
    packs: { dynamicCast: true },
    narratorGuide: true,
    prompts: { ...DEFAULT_PROMPTS },
    scene: { time: 'dusk', scenery: 'harbor' },
    cast: protagonist.trim() ? [newCharacter({ name: protagonist.trim().slice(0, 120), isPlayer: true, present: true })] : [],
    turns: opening.trim() ? [authoredOpening(opening.trim(), now)] : [],
    codex: [],
    rpg: defaultRpg(false),
    chapters: [],
    memory: { ...defaultMemory(), auto: true, suggestCodex: true },
    play: { ...defaultPlay(media, endpoint), ...style, notes: true, menus: { enabled: true } },
    backgrounds: [],
    foregrounds: [],
    createdAt: now,
    updatedAt: now,
  };
}
