import { authoredOpening, clone, takeSnapshot } from './factory.ts';
import { visibleProseOnly } from './notes.ts';
import { wakeWaitingSheets } from './sheets.ts';
import type { AuthoredOpening, Story, Swipe, Turn } from './types.ts';

/** Expands `{{user}}` in authored opening prose using the protagonist's name (or "you" when unnamed) (F20). */
export function resolveOpeningUser(text: string, story: Story): string {
  if (!text.includes('{{user}}')) return text;
  const protag = story.cast.find((c) => c.isPlayer)?.name?.trim();
  const replacement = protag || (story.play?.perspective === 'third' ? 'the protagonist' : 'you');
  return text.replace(/\{\{user\}\}/g, replacement);
}

export function hasOpeningChoice(story: Story): story is Story & { openings: AuthoredOpening[] } {
  return story.turns.length === 0 && (story.openings?.length ?? 0) > 0;
}

/** Every alternative starts from the same pre-choice state, not from the one the player picked. */
export function openingTurn(story: Story, openingId: string, at = Date.now()): { story: Story; turn: Turn } | string {
  if (story.turns.length) return 'This story has already started. Undo to the beginning to choose an opening.';
  if (!hasOpeningChoice(story)) return 'This story has no authored openings.';
  const index = story.openings.findIndex((o) => o.id === openingId);
  if (index < 0) return 'That opening is no longer available. Choose another opening.';

  const snapshot = takeSnapshot(story);
  const allNames = [...new Set([...story.cast.map((c) => c.name), ...(story.sheets?.list.map((s) => s.name) ?? [])])];
  const swipes = story.openings.map((o) => {
    const resolvedNarration = resolveOpeningUser(o.narration, story);
    const after = clone(snapshot);
    if (o.scene) after.scene = clone(o.scene);
    const present = o.present ? new Set(o.present) : null;
    if (present) {
      for (const c of after.cast) c.present = present.has(c.id);
    }
    if (after.sheets && story.sheets?.settings.enabled) {
      // FIC-16 & IMP-5: characters marked present or named in the opening wake immediately.
      after.sheets = wakeWaitingSheets(after.sheets, allNames, visibleProseOnly(resolvedNarration), story, present).sheets;
    }
    return {
      narration: resolvedNarration, source: 'author', openingId: o.id, createdAt: at,
      reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null, guidance: '', after,
    } satisfies Swipe;
  });
  const chosen = swipes[index]!;
  const turn: Turn = { ...authoredOpening(chosen.narration, at), reasoning: null, snapshot, swipes, swipeIndex: index };
  return {
    story: {
      ...story,
      cast: clone(story.cast).map((c, i) => ({ ...c, present: chosen.after.cast[i]!.present })),
      scene: clone(chosen.after.scene),
      ...(story.sheets && chosen.after.sheets ? { sheets: { ...story.sheets, list: clone(chosen.after.sheets) } } : {}),
      turns: [turn],
      updatedAt: at,
    },
    turn,
  };
}
