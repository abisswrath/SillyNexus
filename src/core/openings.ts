import { authoredOpening, clone, takeSnapshot } from './factory.ts';
import type { AuthoredOpening, Story, Swipe, Turn } from './types.ts';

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
  const swipes = story.openings.map((o) => {
    const after = clone(snapshot);
    if (o.scene) after.scene = clone(o.scene);
    if (o.present) {
      const present = new Set(o.present);
      for (const c of after.cast) c.present = present.has(c.id);
    }
    return {
      narration: o.narration, source: 'author', openingId: o.id, createdAt: at,
      reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null, guidance: '', after,
    } satisfies Swipe;
  });
  const chosen = swipes[index]!;
  const turn: Turn = { ...authoredOpening(chosen.narration, at), reasoning: null, snapshot, swipes, swipeIndex: index };
  return {
    story: { ...story, cast: clone(chosen.after.cast), scene: clone(chosen.after.scene), turns: [turn], updatedAt: at },
    turn,
  };
}
