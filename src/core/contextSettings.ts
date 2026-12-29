import { firstMention } from './lore.ts';
import { namedCast } from './macros.ts';
import type { Character, ContextFieldRule, ContextTriggers, DynamicCastSettings, ProfileKey, Story } from './types.ts';

export const DEFAULT_DYNAMIC_CAST: Required<DynamicCastSettings> = {
  matchNames: true, reinject: true, keepTurns: 3, prepare: true, maxPrepare: 2, budgetTokens: 0, delivery: 'history',
};

export const PROFILE_KEYS: readonly ProfileKey[] = ['role', 'appearance', 'personality', 'notes'];

export function profileMode(character: Character) {
  return character.context?.mode ?? (character.isPlayer ? 'permanent' : 'auto');
}

export function matchesTrigger(trigger: ContextTriggers, text: string): boolean {
  return !!trigger.keywords?.length && firstMention({ keywords: trigger.keywords }, text) >= 0;
}

export function blocked(trigger: ContextTriggers | undefined, text: string): boolean {
  return !!trigger?.negativeKeywords?.length && firstMention({ keywords: trigger.negativeKeywords }, text) >= 0;
}

export function includeField(rule: ContextFieldRule, active: boolean, scan: string): boolean {
  switch (rule.mode) {
    case 'never': return false;
    case 'manual': return rule.enabled === true;
    case 'keyword': return matchesTrigger(rule, scan) && !blocked(rule, scan);
    case 'active': return active && !blocked(rule, scan);
    case 'always': return true;
  }
}

/** Only public or ordinary profile data can be shared with secondary models. */
export function auxiliaryCast(story: Story, scan = ''): Character[] {
  const cast = namedCast(story);
  if (!story.packs?.dynamicCast && !cast.some((c) => c.context)) return cast;
  return cast.filter((c) => profileMode(c) !== 'dormant').map((c) => {
    const copy = { ...c };
    const mode = profileMode(c);
    const active = mode === 'permanent' || (mode === 'manual' ? !!c.context?.manualActive : !blocked(c.context, scan));
    for (const key of PROFILE_KEYS) {
      const rule = c.context?.rules?.[key] ?? { mode: key === 'role' ? 'always' : 'active' };
      if ((!active && rule.mode !== 'always') || !includeField(rule, active, scan)) copy[key] = '';
    }
    delete copy.context;
    return copy;
  });
}
