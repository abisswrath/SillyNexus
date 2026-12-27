import { DEFAULT_SUMMARY_MODEL } from './defaults.ts';
import { isOpenCode, validateEndpoint } from './endpoint.ts';
import type { ProviderChoice, ReasoningPreference, Settings, Story } from './types.ts';

interface Choice { model: string; provider?: ProviderChoice | null; reasoning?: ReasoningPreference }

/**
 * OpenCode names models without a vendor ("deepseek-v4-pro") and has no provider to choose. "deepseek/deepseek-v4-pro" is another
 * service's name for one, unless it was picked from OpenCode's own list.
 */
function usable<T extends Choice>(choice: T, url: string, instead = ''): T {
  const reasoning = choice.reasoning?.endpoint === url ? choice.reasoning : undefined;
  return { ...choice, model: choice.model.includes('/') && !reasoning ? instead : choice.model, provider: undefined, reasoning };
}

const openCodeUrl = (endpoint: string): string | null => {
  const ep = validateEndpoint(endpoint);
  return ep.ok && isOpenCode(ep.url) ? ep.url : null;
};

/**
 * The story as this connection can run it: on OpenCode, models chosen for another service step aside and the default model does their work.
 * Only for reading. The saved story keeps every choice, so all of them count again after switching back.
 */
export function storyOnConnection(story: Story, endpoint: string): Story {
  const url = openCodeUrl(endpoint);
  if (!url) return story;
  const { play, memory, sheets } = story;
  return {
    ...story,
    ...(play ? { play: { ...usable(play, url), media: usable(play.media, url) } } : {}),
    // The factory summary model already means "use the narration model" away from NanoGPT.
    ...(memory ? { memory: usable(memory, url, DEFAULT_SUMMARY_MODEL) } : {}),
    ...(sheets ? { sheets: { ...sheets, settings: usable(sheets.settings, url) } } : {}),
  };
}

export function settingsOnConnection(settings: Settings): Settings {
  const url = openCodeUrl(settings.baseUrl);
  return url ? usable(settings, url) : settings;
}

/** The model that narrates this story on this connection, or '' when none was chosen for it. */
export const narrationModel = (story: Story, settings: Settings): string =>
  (storyOnConnection(story, settings.baseUrl).play?.model || settingsOnConnection(settings).model).trim();

export const noModelReason = (settings: Settings): string => settings.model.trim()
  ? `OpenCode has no model called “${settings.model.trim()}”. Choose one of its models in Settings → Connection first.`
  : 'Set a model ID in Settings first.';
