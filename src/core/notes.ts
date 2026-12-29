import type { Story, Turn } from './types.ts';

/**
 * The narrator's private notes & optional pre-prose plan: `<notes>...</notes>` leaves a short ongoing plan after a reply,
 * while `<plan>...</plan>` (or `<scene_plan>`) lets non-reasoning/low-reasoning models plan the current turn before prose.
 * Both are hidden in the reader and stripped from history; only the newest `<notes>` is fed back to the next turn.
 */
const HIDDEN_BLOCK = /\s*<(notes|hidden|plan|scene_plan)>([\s\S]*?)<\/\1>\s*/gi;
const HIDDEN_OPENED = /\s*<(?:notes|hidden|plan|scene_plan)>([\s\S]*)$/i;
const HIDDEN_TAG = /<\/?(?:notes|hidden|plan|scene_plan)>/gi;
const NOTES_BLOCK = /\s*<(notes|hidden)>([\s\S]*?)<\/\1>\s*/gi;
const NOTES_OPENED = /\s*<(?:notes|hidden)>([\s\S]*)$/i;
const PLAN_BLOCK = /\s*<(plan|scene_plan)>([\s\S]*?)<\/\1>\s*/gi;
const PLAN_OPENED = /\s*<(?:plan|scene_plan)>([\s\S]*)$/i;
const GROWING = /<\/?([a-z_]*)$/i;
const HIDDEN_NAMES = ['notes', 'hidden', 'plan', 'scene_plan'] as const;
const LOOK_BACK = 10;
const MAX_SENT = 2000;
const PREPARE = /^[ \t]*(?:[-*][ \t]*)?Prepare:[ \t]*([^\r\n]*)$/gim;
const SCENE_CAST = /^[ \t]*(?:[-*•][ \t]+)?[*_]{0,2}Scene cast[*_]{0,2}[ \t]*:[*_]{0,2}[ \t]*([^\r\n]*)$/im;
const THINKING = /\s*<think(?:ing)?>([\s\S]*?)(?:<\/think(?:ing)?>\s*|$)/gi;
const THINKING_START = /<think(?:ing)?>/i;
const THINKING_END = /<\/think(?:ing)?>\s*/i;

/**
 * Some models write their reasoning into the reply, between <think> and </think>. Returns the reply without it, and the reasoning.
 * A closing tag alone ends reasoning that the provider had already opened, unless nothing follows it. An unclosed one is reasoning
 * to the end. `partial`: the text is still arriving, so half a tag at its end stays out too.
 */
export function splitThinking(text: string, partial = false): { text: string; thinking: string } {
  if (!/<\/?t/i.test(text) && !(partial && /<\/?$/.test(text))) return { text, thinking: '' };
  const thoughts: string[] = [];
  let out = text;
  const end = THINKING_END.exec(out), start = THINKING_START.exec(out);
  const answer = end && !(start && start.index < end.index) ? out.slice(end.index + end[0].length) : '';
  if (end && answer) {
    thoughts.push(out.slice(0, end.index));
    out = answer;
  }
  out = out.replace(THINKING, (m, body: string, at: number) => {
    thoughts.push(body);
    return at === 0 || at + m.length === out.length ? '' : '\n\n';
  }).replace(THINKING_END, '');
  if (partial) {
    const tail = GROWING.exec(out);
    if (tail && 'thinking'.startsWith(tail[1]!.toLowerCase())) out = out.slice(0, tail.index);
  }
  return { text: out, thinking: thoughts.map((t) => t.trim()).filter(Boolean).join('\n\n') };
}

/**
 * The reply as the reader shows it. Without hidden tags the text comes back untouched. `partial`: the text is still arriving,
 * so a tag that is only half there stays out of sight too.
 */
export function visibleNarration(reply: string, partial = false): string {
  if (!partial && !reply.includes('<')) return reply;
  // Replies saved before 0.22.0 may still hold the model's reasoning.
  const { text } = splitThinking(reply, partial);
  let out = text.replace(HIDDEN_BLOCK, (m, _tag, _body, at: number) => (at === 0 || at + m.length === text.length ? '' : '\n\n')).replace(HIDDEN_OPENED, '');
  if (partial) {
    const tail = GROWING.exec(out);
    if (tail && HIDDEN_NAMES.some((t) => t.startsWith(tail[1]!.toLowerCase()))) out = out.slice(0, tail.index);
    return out.trimEnd();
  }
  out = out.replace(HIDDEN_TAG, '');
  // Nothing but hidden tags: better to show them than an empty reply.
  return out.trim() || !text.trim() ? out : text.replace(HIDDEN_TAG, '').trim();
}

/** True when a reply contains private `<notes>`/`<hidden>`/`<plan>` blocks or reasoning, and zero visible narration prose outside them (F21). */
export function isNotesOnlyReply(reply: string): boolean {
  if (!reply.trim() || !reply.includes('<')) return false;
  const { text, thinking } = splitThinking(reply);
  const stripped = text.replace(HIDDEN_BLOCK, '').replace(HIDDEN_OPENED, '').replace(HIDDEN_TAG, '').trim();
  return stripped.length === 0 && (thinking.length > 0 || narratorNotes(text).length > 0 || narratorPlan(text).length > 0);
}

/**
 * Visible prose strictly excluding private `<notes>`/`<hidden>`/`<plan>` blocks, returning '' for notes-only replies
 * so private narrator secrets are never leaked into future conversation history (F21).
 */
export function visibleProseOnly(text: string): string {
  return isNotesOnlyReply(text) ? '' : visibleNarration(text);
}

/** Match what was written, never a Continue template, format labels, private plans or previous injections. */
export function visibleTurnText(turn: Turn, narration = turn.narration): string {
  return [turn.kind === 'action' ? turn.input : '', visibleProseOnly(narration)].filter(Boolean).join('\n');
}

/** The ongoing `<notes>`/`<hidden>` left in a reply (excluding pre-prose `<plan>`), or ''. */
export function narratorNotes(text: string): string {
  if (!text.includes('<')) return '';
  const closed = [...text.matchAll(NOTES_BLOCK)].at(-1)?.[2]?.trim();
  return closed || (NOTES_OPENED.exec(text.replace(NOTES_BLOCK, '\n\n'))?.[1]?.trim() ?? '');
}

/** Only a closed final notes block can report presence. Inspect it before cropping or repairing markup. */
export function sceneCastLine(reply: string): string | undefined {
  const last = [...reply.matchAll(HIDDEN_BLOCK)].filter(m => m[1]?.toLowerCase() === 'notes').at(-1);
  if (!last || /<notes>/i.test(reply.slice(last.index + last[0].length))) return undefined;
  const line = last[2]!.trimEnd().split(/\r\n?|\n/).at(-1) ?? '';
  return SCENE_CAST.exec(line)?.[1];
}

function withoutSceneCast(notes: string): string {
  return notes.replace(new RegExp(SCENE_CAST, 'gim'), '').trim();
}

/** The roster comes from the saved scene, never from the raw line. */
export function retryNotes(reply: string, cast = ''): string {
  return reply.replace(NOTES_BLOCK, (block, _tag, body: string) =>
    SCENE_CAST.test(body) ? block.replace(body, () => `\n${[withoutSceneCast(body), cast].filter(Boolean).join('\n')}\n`) : block);
}

/** The pre-prose `<plan>`/`<scene_plan>` left in a reply, or ''. */
export function narratorPlan(text: string): string {
  if (!text.includes('<')) return '';
  const closed = [...text.matchAll(PLAN_BLOCK)].at(-1)?.[2]?.trim();
  return closed || (PLAN_OPENED.exec(text.replace(PLAN_BLOCK, '\n\n'))?.[1]?.trim() ?? '');
}

/**
 * Self-repairs minor structural markup glitches in a completed reply (doubled tags, unclosed `<plan>`, `<notes>`,
 * `<hidden>`, or `<t>`) before saving so one malformed turn never trains the model to repeat broken formatting.
 */
export function repairReplyMarkup(text: string): string {
  if (!text.includes('<')) return text;
  let out = text;
  for (const tag of ['plan', 'scene_plan', 'notes', 'hidden', 't'] as const) {
    out = out
      .replace(new RegExp(`(<${tag}>)(?:\\s*<${tag}>)+`, 'gi'), `$1`)
      .replace(new RegExp(`(<\\/${tag}>)(?:\\s*<\\/${tag}>)+`, 'gi'), `$1`);
  }
  // Close an unclosed <t> before any trailing <notes>/<hidden> block or EOF.
  const openT = (out.match(/<t>/gi) ?? []).length;
  const closeT = (out.match(/<\/t>/gi) ?? []).length;
  if (openT > closeT) {
    const trailingNotes = /\s*<(?:notes|hidden)>/i.exec(out);
    if (trailingNotes) {
      out = `${out.slice(0, trailingNotes.index).trimEnd()}</t>${out.slice(trailingNotes.index)}`;
    } else {
      out = `${out.trimEnd()}</t>`;
    }
  }
  // A plan comes before the prose. Closing it at the end would hide the whole passage and show the private text instead.
  for (const tag of ['plan', 'scene_plan'] as const) {
    const open = new RegExp(`<${tag}>`, 'i').exec(out);
    if (!open || new RegExp(`<\\/${tag}>`, 'i').test(out)) continue;
    const from = open.index + open[0].length;
    const rest = out.slice(from);
    const end = /\S[^\n]*\n[ \t]*\n/.exec(rest);
    const blank = end ? rest.slice(end.index).search(/\n[ \t]*\n/) + end.index : -1;
    if (blank >= 0 && rest.slice(blank).replace(/<(?:notes|hidden)>[\s\S]*/i, '').trim()) out = `${out.slice(0, from + blank)}\n</${tag}>${out.slice(from + blank)}`;
  }
  // Close an unclosed hidden block cleanly at the end of the reply.
  for (const tag of ['notes', 'hidden', 'plan', 'scene_plan'] as const) {
    const opens = (out.match(new RegExp(`<${tag}>`, 'gi')) ?? []).length;
    const closes = (out.match(new RegExp(`<\\/${tag}>`, 'gi')) ?? []).length;
    if (opens > closes) {
      out = `${out.trimEnd()}\n</${tag}>`;
    }
  }
  return out;
}

export const withNotes = (narration: string, notes: string): string => (notes ? `${narration}\n\n<notes>\n${notes}\n</notes>` : narration);

export const notesOn = (story: Story): boolean => story.play?.notes === true;
export const planOn = (story: Story): boolean => notesOn(story) && story.play?.notesMode === 'plan';

/** A preparation is a one-request instruction, not part of the narrator's ongoing plan. */
export function preparationNames(narration: string): string[] {
  return [...withoutSceneCast(narratorNotes(narration)).slice(0, MAX_SENT).matchAll(PREPARE)].flatMap((line) => line[1]!.split(/[;,]/));
}

export function ongoingNotes(story: Story, notes: string): string {
  const plan = withoutSceneCast(notes);
  return story.packs?.dynamicCast === undefined ? plan : plan.replace(PREPARE, '').trim();
}

/** The newest notes still standing; a reply without any (an OOC answer, an edit) leaves the earlier ones in force. */
export function latestNotes(story: Story): string {
  for (let i = story.turns.length - 1; i >= Math.max(0, story.turns.length - LOOK_BACK); i--) {
    const raw = narratorNotes(story.turns[i]!.narration);
    if (!raw) continue;
    const notes = withoutSceneCast(raw);
    return notes.length > MAX_SENT ? `${notes.slice(0, MAX_SENT).trimEnd()}…` : notes;
  }
  return '';
}
