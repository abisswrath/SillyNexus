import type { ChatBody, MediaOutcome, Scenery, Story } from './types.ts';
import { backgroundStream } from './providers.ts';
import { render } from './prompts.ts';
import { DEFAULT_PICKER_OUTPUT_LIMIT, PICKER_OUTPUT_LIMITS, pickerOutputLimit } from './defaults.ts';

const SCENERY_LABELS: Record<Scenery, string> = {
  harbor: 'Waterfront, open air, harbor or shore',
  woods: 'Forest, garden or wooded path',
  rooftops: 'Town, city street or rooftops',
  hall: 'Indoors, room, hall or enclosed building',
};

export interface ForegroundOption { key: string; description: string; character?: string }
export interface BackgroundOption { key: string; description: string }

const norm = (s: string) => s.trim().toLowerCase();
const SCENERIES: readonly Scenery[] = ['harbor', 'woods', 'rooftops', 'hall'];

/** Only images the story actually owns are offered; the procedural sceneries are a fallback for stories without image backgrounds. */
export function mediaOptions(story: Story) {
  const foregrounds: ForegroundOption[] = [];
  story.foregrounds.forEach((f, i) => {
    if (f.media) foregrounds.push({ key: `f${i}`, description: f.label, ...(f.character ? { character: f.character } : {}) });
  });
  const images: BackgroundOption[] = [];
  story.backgrounds.forEach((b, i) => {
    if (b.media) images.push({ key: `b${i}`, description: b.label });
  });
  const backgrounds: BackgroundOption[] = images.length
    ? [...images]
    : Object.entries(SCENERY_LABELS).map(([key, description]) => ({ key: `simple:${key}`, description }));
  const wanted = norm(story.scene.background ?? '');
  const image = wanted ? images.find((b) => norm(b.description) === wanted) : undefined;
  const simple = `simple:${story.scene.scenery}`;
  let currentBackground: string;
  if (image) currentBackground = image.key;
  else {
    currentBackground = simple;
    // The visible procedural scenery stays selectable next to uploaded images, so the picker can keep it.
    if (!backgrounds.some((b) => b.key === simple)) {
      backgrounds.push({ key: simple, description: `Current simple scenery: ${SCENERY_LABELS[story.scene.scenery]}` });
    }
  }
  const current = story.scene.foreground ?? '';
  const fg = current && current !== '@figure' ? foregrounds.find((f) => norm(f.description) === norm(current)) : undefined;
  const currentForeground = current === '@figure' ? 'unlisted' : fg ? fg.key : 'none';
  return { foregrounds, backgrounds, currentForeground, currentBackground };
}

const hasVar = (text: string, name: string) => text.includes(`{{${name}}}`);

/**
 * Required picker data always reaches the model exactly once: wherever the author placed a variable, or appended as plain data when
 * no template mentions it. Authored templates are never rewritten.
 */
export function buildMediaRequest(story: Story, narration: string, narrationModel: string, includeUsage: boolean, provider?: string): ChatBody | null {
  const media = story.play?.media;
  if (!media?.enabled) return null;
  const options = mediaOptions(story);
  const vars: Record<string, string> = {
    foregroundOptions: JSON.stringify(options.foregrounds),
    backgroundOptions: JSON.stringify(options.backgrounds),
    currentForeground: options.currentForeground,
    currentBackground: options.currentBackground,
    narration,
  };
  const authored = `${media.prompt}\n${media.turnTemplate}`;
  const missing = (name: string) => !hasVar(authored, name);
  let system = render(media.prompt, vars);
  if (missing('foregroundOptions')) system += `\n\nFOREGROUNDS:\n${vars.foregroundOptions}`;
  if (missing('backgroundOptions')) system += `\n\nBACKGROUNDS:\n${vars.backgroundOptions}`;
  if (!/["']foreground["']\s*:/i.test(authored) || !/["']background["']\s*:/i.test(authored)) {
    system += `\n\nREPLY FORMAT (example): ${JSON.stringify({ foreground: 'none', background: options.currentBackground, name: '' })}`;
  }
  let user = render(media.turnTemplate, vars);
  if (missing('currentForeground')) user += `${user ? '\n' : ''}Current foreground: ${vars.currentForeground}`;
  if (missing('currentBackground')) user += `${user ? '\n' : ''}Current background: ${vars.currentBackground}`;
  if (missing('narration')) user += `${user ? '\n\n' : ''}Latest complete narration:\n${narration}`;
  return {
    model: media.model.trim() || narrationModel,
    ...(provider ? { provider } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: pickerOutputLimit(media.maxOutputTokens),
    ...backgroundStream(story, includeUsage),
    ...(includeUsage ? { include_usage: true } : {}),
  };
}

const KEPT = 'Your previous visuals were kept.';

/** Validate every selection before changing anything. A failed picker never invalidates the story turn. */
export function applyMediaSelection(story: Story, raw: string): MediaOutcome {
  if (!raw.trim()) {
    return { status: 'error', message: `The media picker returned an empty answer. ${KEPT} Try another picker model in Visuals.` };
  }
  let value: unknown;
  try {
    value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return { status: 'error', message: `The media picker did not answer with valid JSON (it must be {"foreground":…,"background":…}). ${KEPT} Try another picker model in Visuals.` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { status: 'error', message: `The media picker answered with JSON that is not an object with "foreground" and "background". ${KEPT}` };
  }
  const v = value as Record<string, unknown>;
  if (typeof v.foreground !== 'string' || typeof v.background !== 'string' || (v.name !== undefined && typeof v.name !== 'string')) {
    return { status: 'error', message: `The media picker JSON lacked a text "foreground" or "background" key. ${KEPT}` };
  }
  const options = mediaOptions(story);
  const background = options.backgrounds.find((b) => b.key === v.background);
  const foreground = options.foregrounds.find((f) => f.key === v.foreground);
  const special = v.foreground === 'none' || v.foreground === 'unlisted';
  if (!background || (!foreground && !special)) {
    const bad = !background ? `background "${v.background.slice(0, 60)}"` : `foreground "${v.foreground.slice(0, 60)}"`;
    return { status: 'error', message: `The media picker chose ${bad}, which is not an offered key. ${KEPT}` };
  }
  const ambiguous = (list: { key: string; description: string }[], chosen: { key: string; description: string }, current: string) =>
    chosen.key !== current && list.some((o) => o.key !== chosen.key && norm(o.description) === norm(chosen.description));
  if ((foreground && ambiguous(options.foregrounds, foreground, options.currentForeground))
    || (!background.key.startsWith('simple:') && ambiguous(options.backgrounds, background, options.currentBackground))) {
    return { status: 'error', message: `The media picker chose an image whose label is shared by another image, so the choice would be ambiguous. ${KEPT} Give gallery images distinct labels.` };
  }
  const name = typeof v.name === 'string' ? v.name.trim().slice(0, 120) : '';
  if (v.foreground === 'unlisted' && (!name || /^(you|player|protagonist|yourself)$/i.test(name)
    || story.cast.some((c) => c.isPlayer && c.name.toLowerCase() === name.toLowerCase()))) {
    return { status: 'error', message: `The media picker chose "unlisted" without a usable non-player name. ${KEPT}` };
  }
  if (background.key.startsWith('simple:')) {
    const scenery = background.key.slice(7) as Scenery;
    if (SCENERIES.includes(scenery)) story.scene.scenery = scenery;
    delete story.scene.background;
  } else {
    story.scene.background = background.description;
  }
  story.scene.foreground = foreground?.description ?? (v.foreground === 'unlisted' ? '@figure' : '');
  story.scene.foregroundLabel = v.foreground === 'unlisted' ? name : '';
  return {
    status: 'selected',
    message: `${foreground?.description ?? (v.foreground === 'unlisted' ? name : 'No foreground')} / ${background.description}`,
  };
}

/** Picker-specific wording for a provider or transport failure; never retried and never swapped to another model. */
export function mediaFailureMessage(model: string, error: { code: string; message: string }, limit = DEFAULT_PICKER_OUTPUT_LIMIT): string {
  if (error.code === 'length') return pickerLimitMessage(model, limit);
  if (error.code === 'empty_response') return `The media picker model "${model}" returned no selection. ${KEPT} Check the picker model in Visuals.`;
  return `The media picker model "${model}" failed (${error.code}): ${error.message} The completed narration was saved. ${KEPT} Choose another picker model in Visuals, or use the narration model.`;
}

const pickerLimitMessage = (model: string, limit: number) => {
  const advice = limit < Math.max(...PICKER_OUTPUT_LIMITS) ? 'Increase "Picker output limit" in Visuals, or choose a lighter picker model.' : 'Choose a lighter picker model in Visuals.';
  return `The media picker model "${model}" reached an output limit without a usable selection. Requested: ${limit} tokens, including any reasoning. ${KEPT} ${advice}`;
};

/** Interprets a successful picker response. A length stop is accepted only when the complete answer passes the full validator. */
export function applyMediaResponse(story: Story, model: string, content: string, finishReason: string | null, limit = DEFAULT_PICKER_OUTPUT_LIMIT): MediaOutcome {
  if (finishReason === 'length') {
    const applied = applyMediaSelection(story, content);
    return applied.status === 'selected' ? applied : { status: 'error', message: pickerLimitMessage(model, limit) };
  }
  return applyMediaSelection(story, content);
}