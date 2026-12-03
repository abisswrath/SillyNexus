import { createProtectedPreset } from './protectedPreset.ts';

export { decideSync } from './protectedPreset.ts';
export type { LocalPreset as LocalExtra, ServerPreset as ServerExtra, PresetStatus as ExtraStatus, SyncDecision, SyncResult } from './protectedPreset.ts';
export const EXTRA_PROMPT_ID = 'extra-prompt';
export const EXTRA_PROMPT_TITLE = 'Extra storyteller prompt';
export const EXTRA_PROMPT_MAX_CHARS = 20_000;

export const extraPromptPreset = createProtectedPreset<string>({
  id: EXTRA_PROMPT_ID, title: EXTRA_PROMPT_TITLE, storageKey: 'sillynexus.extraPrompt.v1',
  pack: text => JSON.stringify({ text }),
  unpack(text) {
    let v: unknown;
    try { v = JSON.parse(text); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (v && typeof v === 'object' && 'text' in v && typeof v.text === 'string') return v.text;
    throw new Error('The extra storyteller prompt is damaged.');
  },
});
export const { loadLocal, status: extraStatus, subscribe: subscribeExtra, sync: syncExtraPrompt, set: setExtraPrompt,
  read: readExtraPrompt, edit: editExtraPrompt, remove: removeExtraPrompt } = extraPromptPreset;

export function applyExtraPrompt<T extends { prompts: { narrator: string } }>(story: T, text: string): T {
  const extra = text.trim();
  if (!extra) return story;
  return { ...story, prompts: { ...story.prompts, narrator: `${story.prompts.narrator.trimEnd()}\n\n${extra}` } };
}
export async function applyProtectedExtra<T extends { prompts: { narrator: string } }>(story: T, password: string): Promise<T> {
  return applyExtraPrompt(story, await readExtraPrompt(password));
}
