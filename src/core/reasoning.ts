import type { ModelDescriptor } from './models.ts';
import type { ChatBody, ReasoningEffort, ReasoningPreference } from './types.ts';
import { REASONING_EFFORTS } from './types.ts';
import { isOpenRouter, localKeyApplies, validateEndpoint } from './endpoint.ts';

export const isReasoningEffort = (v: unknown): v is ReasoningEffort =>
  typeof v === 'string' && REASONING_EFFORTS.some((effort) => effort === v);

export function reasoningProfile(model: ModelDescriptor, endpoint: string): ReasoningPreference {
  const ep = validateEndpoint(endpoint);
  return {
    mode: 'default', effort: '', model: model.id, endpoint: ep.ok ? ep.url : endpoint,
    supported: model.capabilities.reasoning,
    efforts: model.reasoningEfforts?.filter(isReasoningEffort) ?? null,
  };
}

export function reasoningParameters(preference: ReasoningPreference | undefined, model: string, endpoint: string):
  { ok: true; params: Pick<ChatBody, 'reasoning' | 'reasoning_effort'> } | { ok: false; reason: string } {
  if (!preference || preference.mode === 'default') return { ok: true, params: {} };
  const ep = validateEndpoint(endpoint);
  if (preference.model !== model || !ep.ok || preference.endpoint !== ep.url) {
    return { ok: false, reason: 'Reasoning preferences belong to another model or connection. Select the model again or reset reasoning to Provider default.' };
  }
  if (preference.supported !== true) return { ok: false, reason: 'This model does not advertise configurable reasoning. Use Provider default.' };
  // OpenRouter's unified control is the `reasoning` object (https://openrouter.ai/docs/guides/best-practices/reasoning-tokens).
  const openRouter = isOpenRouter(ep.url);
  if (preference.mode === 'off') {
    if (!preference.efforts?.includes('none')) return { ok: false, reason: 'This model does not advertise an Off reasoning mode. Use Provider default or On.' };
    return { ok: true, params: openRouter ? { reasoning: { effort: 'none' } } : { reasoning_effort: 'none' } };
  }
  if (preference.effort) {
    if (!preference.efforts?.includes(preference.effort)) return { ok: false, reason: 'The selected reasoning effort is not advertised by this model.' };
    return { ok: true, params: openRouter ? { reasoning: { effort: preference.effort } } : { reasoning_effort: preference.effort } };
  }
  if (openRouter || localKeyApplies(ep.url)) return { ok: true, params: { reasoning: { enabled: true } } };
  return { ok: false, reason: 'Choose an advertised reasoning effort for this custom endpoint, or use Provider default.' };
}
