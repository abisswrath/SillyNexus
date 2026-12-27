import { DEFAULT_SETTINGS, DEFAULT_SUMMARY_MODEL } from './defaults.ts';
import { isOpenCode, NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, OPENROUTER_BASE_URL, validateEndpoint } from './endpoint.ts';
import type { ProviderChoice, ReasoningPreference, Settings, Story } from './types.ts';

interface Choice { model: string; provider?: ProviderChoice | null; reasoning?: ReasoningPreference }

/** Where a choice was made, when it is known: picking a model from a list, or a provider for it, records the address. */
function madeOn(c: Choice): string | undefined {
  const model = c.model.trim();
  return c.reasoning?.model === model ? c.reasoning.endpoint : c.provider?.model === model ? c.provider.endpoint : undefined;
}

/**
 * OpenCode names models without a vendor ("deepseek-v4-pro") and has no provider to choose, so a choice made there does not work
 * elsewhere, nor the other way round. For a model typed by hand, a vendor in its name gives it away.
 */
function usable<T extends Choice>(choice: T, url: string, instead = ''): T {
  const here = isOpenCode(url), from = madeOn(choice), at = choice.reasoning?.endpoint;
  const foreign = choice.model.trim() !== '' && (from ? isOpenCode(from) !== here : here && choice.model.includes('/'));
  const reasoning = at && at !== url && (here || isOpenCode(at)) ? undefined : choice.reasoning;
  const provider = here ? undefined : choice.provider;
  if (!foreign && reasoning === choice.reasoning && provider === choice.provider) return choice;
  return { ...choice, model: foreign ? instead : choice.model, provider, reasoning };
}

/** Whether something the story chose on another service is waiting there. Changing it here would lose that choice. */
export const isSetAside = (saved: Choice | undefined, shown: Choice): boolean =>
  !!saved && (saved.model.trim() !== shown.model.trim() || (!!saved.reasoning && !shown.reasoning));

/**
 * The story as this connection can run it: models chosen for a service that is not connected step aside and the default model does
 * their work. Only for reading. The saved story keeps every choice, so all of them count again after switching back.
 */
export function storyOnConnection(story: Story, endpoint: string): Story {
  const ep = validateEndpoint(endpoint);
  if (!ep.ok) return story;
  const { play, memory, sheets } = story;
  const narration = play && usable(play, ep.url), media = play && usable(play.media, ep.url);
  // The factory summary model means "use the narration model" away from NanoGPT.
  const summary = memory && usable(memory, ep.url, DEFAULT_SUMMARY_MODEL), sheet = sheets && usable(sheets.settings, ep.url);
  if (narration === play && media === play?.media && summary === memory && sheet === sheets?.settings) return story;
  return {
    ...story,
    ...(narration && media ? { play: { ...narration, media } } : {}),
    ...(summary ? { memory: summary } : {}),
    ...(sheets && sheet ? { sheets: { ...sheets, settings: sheet } } : {}),
  };
}

export function settingsOnConnection(settings: Settings): Settings {
  const ep = validateEndpoint(settings.baseUrl);
  return ep.ok ? usable(settings, ep.url) : settings;
}

/** The model that narrates this story on this connection, or '' when none was chosen for it. */
export const narrationModel = (story: Story, settings: Settings): string =>
  (storyOnConnection(story, settings.baseUrl).play?.model || settingsOnConnection(settings).model).trim();

export const noModelReason = (settings: Settings): string => settings.model.trim()
  ? `“${settings.model.trim()}” belongs to another service. Choose a model for this connection in Settings → Connection first.`
  : 'Set a model ID in Settings first.';

const address = (url: string): string => url.trim().replace(/\/+$/, '');
const SERVICES = [NANOGPT_BASE_URL, OPENROUTER_BASE_URL, OPENCODE_GO_BASE_URL, OPENCODE_BASE_URL];

/** Moves to another connection. Each service gets back the default model, provider and reasoning last chosen on it. */
export function changeConnection(settings: Settings, preset: Settings['preset'], baseUrl: string): Settings {
  const from = address(settings.baseUrl), to = address(baseUrl);
  if (from === to) return { ...settings, preset, baseUrl };
  const { provider, reasoning, ...rest } = settings;
  const model = settingsOnConnection(settings).model;
  const choices = { ...settings.choices, ...(SERVICES.includes(from) && model ? { [from]: { model, ...(provider ? { provider } : {}), ...(reasoning ? { reasoning } : {}) } } : {}) };
  const { model: factory, provider: route, reasoning: thinking } = DEFAULT_SETTINGS;
  const first = isOpenCode(from) === isOpenCode(to) ? {} : to === NANOGPT_BASE_URL ? { model: factory, provider: route, reasoning: thinking } : { model: '' };
  return { ...rest, ...(Object.hasOwn(choices, to) ? choices[to] : first), preset, baseUrl, choices };
}
