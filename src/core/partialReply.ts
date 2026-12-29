import { visibleNarration } from './notes.ts';
import type { RunResult, Transport } from './runTurn.ts';
import type { Story } from './types.ts';

/** Saved as the finish reason of a reply that never ended and that the player kept anyway. */
export const INTERRUPTED = 'interrupted';
export const KEEP_OR_DISCARD = 'Keep what arrived, or discard it.';

const OPEN_TAG = /<\/?[a-z_]*$/i;
const OPEN_NOTES = /\s*<(?:notes|hidden)>(?:(?!<\/(?:notes|hidden)>)[\s\S])*$/i;

/** What can be kept of a reply that was cut, or '' if there was nothing to read yet. Half a tag and half the private notes go. */
export function keepableText(arrived: string): string {
  const text = arrived.replace(OPEN_TAG, '').replace(OPEN_NOTES, '').trimEnd();
  return visibleNarration(text, true).trim() ? text : '';
}

/** The error of a reply that is still there to keep, so it must not say that it was lost. */
export const errorWithOffer = (error: string): string => `${error.replace(/ The (?:incomplete|partial) reply was not saved(?:\.|; (\w))/g, (_all, next?: string) => (next ? ` ${next.toUpperCase()}` : ''))} ${KEEP_OR_DISCARD}`;

/**
 * Saves an interrupted reply through the same steps as a whole one, so Undo, Retry and the other versions work on it. `finish`
 * runs the interrupted operation again; what arrived answers it, so no provider is asked and nothing is added to the spending.
 */
export async function keepPartial(
  story: Story, arrived: { text: string; reasoning: string }, finish: (story: Story, transport: Transport) => Promise<RunResult>,
): Promise<RunResult> {
  const transport: Transport = async () => ({
    ok: true, content: arrived.text, reasoning: arrived.reasoning || null, finishReason: INTERRUPTED,
    model: null, usage: null, providerExtras: {}, requestId: null, request: { url: '', body: '' },
  });
  // Choosing the pictures is another paid request. Extending the reply makes it later.
  const { play } = story;
  if (!play?.media.enabled) return finish(story, transport);
  const res = await finish({ ...story, play: { ...play, media: { ...play.media, enabled: false } } }, transport);
  return res.ok ? { ...res, story: { ...res.story, play } } : res;
}
