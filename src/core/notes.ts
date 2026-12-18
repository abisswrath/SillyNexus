import type { Story, Turn } from './types.ts';

/**
 * The narrator's private notes: a short plan it leaves after a reply, between <notes> and </notes>. They are saved inside
 * the reply (so Erase, Retry and alternatives carry the right ones), the reader hides them, and only the newest set is
 * sent back, with the newest message. `<hidden>` is read the same way, because models reach for it on their own.
 */
const BLOCK = /\s*<(notes|hidden)>([\s\S]*?)<\/\1>\s*/gi;
const OPENED = /\s*<(?:notes|hidden)>([\s\S]*)$/i;
const TAG = /<\/?(?:notes|hidden)>/gi;
const GROWING = /<\/?([a-z]*)$/i;
const LOOK_BACK = 10;
const MAX_SENT = 2000;
const PREPARE = /^[ \t]*(?:[-*][ \t]*)?Prepare:[ \t]*([^\r\n]*)$/gim;

/**
 * The reply as the reader shows it. Without notes the text comes back untouched. `partial`: the text is still arriving,
 * so a tag that is only half there stays out of sight too.
 */
export function visibleNarration(text: string, partial = false): string {
  if (!partial && !text.includes('<')) return text;
  let out = text.replace(BLOCK, (m, _tag, _body, at: number) => (at === 0 || at + m.length === text.length ? '' : '\n\n')).replace(OPENED, '');
  if (partial) {
    const tail = GROWING.exec(out);
    if (tail && ['notes', 'hidden'].some((t) => t.startsWith(tail[1]!.toLowerCase()))) out = out.slice(0, tail.index);
    return out.trimEnd();
  }
  out = out.replace(TAG, '');
  // Nothing but notes: better to show them than an empty reply.
  return out.trim() || !text.trim() ? out : text.replace(TAG, '').trim();
}

/** True when a reply contains private `<notes>`/`<hidden>` blocks and zero visible narration prose outside them (F21). */
export function isNotesOnlyReply(text: string): boolean {
  if (!text.trim() || !text.includes('<')) return false;
  const stripped = text.replace(BLOCK, '').replace(OPENED, '').replace(TAG, '').trim();
  return stripped.length === 0 && narratorNotes(text).length > 0;
}

/**
 * Visible prose strictly excluding private `<notes>`/`<hidden>` blocks, returning '' for notes-only replies
 * so private narrator secrets are never leaked into future conversation history (F21).
 */
export function visibleProseOnly(text: string): string {
  return isNotesOnlyReply(text) ? '' : visibleNarration(text);
}

/** Match what was written, never a Continue template, format labels, private plans or previous injections. */
export function visibleTurnText(turn: Turn, narration = turn.narration): string {
  return [turn.kind === 'action' ? turn.input : '', visibleProseOnly(narration)].filter(Boolean).join('\n');
}

/** The notes left in a reply, or ''. */
export function narratorNotes(text: string): string {
  if (!text.includes('<')) return '';
  const closed = [...text.matchAll(BLOCK)].at(-1)?.[2]?.trim();
  return closed || (OPENED.exec(text.replace(BLOCK, '\n\n'))?.[1]?.trim() ?? '');
}

export const withNotes = (narration: string, notes: string): string => (notes ? `${narration}\n\n<notes>\n${notes}\n</notes>` : narration);

export const notesOn = (story: Story): boolean => story.play?.notes === true;

/** A preparation is a one-request instruction, not part of the narrator's ongoing plan. */
export function preparationNames(narration: string): string[] {
  return [...narratorNotes(narration).slice(0, MAX_SENT).matchAll(PREPARE)].flatMap((line) => line[1]!.split(/[;,]/));
}

export function ongoingNotes(story: Story, notes: string): string {
  return story.packs?.dynamicCast === undefined ? notes : notes.replace(PREPARE, '').trim();
}

/** The newest notes still standing; a reply without any (an OOC answer, an edit) leaves the earlier ones in force. */
export function latestNotes(story: Story): string {
  for (let i = story.turns.length - 1; i >= Math.max(0, story.turns.length - LOOK_BACK); i--) {
    const notes = narratorNotes(story.turns[i]!.narration);
    if (notes) return notes.length > MAX_SENT ? `${notes.slice(0, MAX_SENT).trimEnd()}…` : notes;
  }
  return '';
}
